use std::io::Write;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::os::unix::net::UnixDatagram;
use std::time::Duration;

use tikk_server::compose::{Binds, Inherited, Notifier, acquire, parse_activation, wait_until_answering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn loopback() -> (TcpListener, SocketAddr) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    (listener, address)
}

fn parse(listen_pid: Option<&str>, fds: Option<&str>, names: Option<&str>) -> Result<Vec<String>, String> {
    parse_activation(77, listen_pid, fds, names)
}

#[test]
fn without_listen_fds_or_for_another_process_nothing_is_inherited() {
    assert_eq!(parse(None, None, None), Ok(vec![]));
    assert_eq!(parse(Some("77"), Some(""), None), Ok(vec![]));
    assert_eq!(parse(Some("77"), Some("0"), None), Ok(vec![]));
    assert_eq!(parse(Some("78"), Some("1"), Some("edge")), Ok(vec![]));
}

#[test]
fn names_follow_the_descriptor_order() {
    assert_eq!(parse(Some("77"), Some("3"), Some("account:feed:edge")), Ok(vec!["account".to_owned(), "feed".to_owned(), "edge".to_owned()]));
    assert_eq!(parse(None, Some("1"), Some("edge")), Ok(vec!["edge".to_owned()]));
}

#[test]
fn a_socket_unit_that_breaks_the_naming_rules_stops_the_start() {
    for (fds, names, needle) in [("1", None, "FileDescriptorName"), ("2", Some("edge"), "2개"), ("1", Some("tikk-server.socket"), "tikk-server.socket"), ("2", Some("edge:edge"), "둘 이상")] {
        let message = parse(Some("77"), Some(fds), names).unwrap_err();
        assert!(message.contains(needle), "{message}");
    }
    assert!(parse(Some("x"), Some("1"), Some("edge")).unwrap_err().contains("LISTEN_PID"));
    assert!(parse(Some("77"), Some("x"), Some("edge")).unwrap_err().contains("LISTEN_FDS"));
}

#[test]
fn inherited_sockets_must_match_the_configured_binds_and_modules() {
    let (edge, edge_address) = loopback();
    let inherited = Inherited::from_sockets(vec![("edge".to_owned(), edge)]).unwrap();
    assert_eq!(inherited.names(), ["edge"]);
    let binds = Binds { account: "127.0.0.1:8790".parse().unwrap(), feed: None, feed_health: None, edge: Some(edge_address) };
    inherited.check_against(&binds).unwrap();
    let moved = Binds { edge: Some("127.0.0.1:8781".parse().unwrap()), ..binds };
    assert!(inherited.check_against(&moved).unwrap_err().contains("설정은 127.0.0.1:8781"));
    let off = Binds { edge: None, ..binds };
    assert!(inherited.check_against(&off).unwrap_err().contains("꺼져 있다"));
}

#[test]
fn from_sockets_refuses_unknown_names() {
    let (listener, _) = loopback();
    assert!(Inherited::from_sockets(vec![("admin".to_owned(), listener)]).is_err());
}

#[tokio::test]
async fn a_connection_made_before_the_process_takes_over_is_still_served() {
    let (held_by_systemd, address) = loopback();
    let mut client = TcpStream::connect(address).unwrap();
    client.write_all(b"hello").unwrap();
    let mut inherited = Inherited::from_sockets(vec![("edge".to_owned(), held_by_systemd)]).unwrap();
    let listener = acquire(&mut inherited, "edge", address).await.unwrap();
    let (mut accepted, _) = tokio::time::timeout(Duration::from_secs(2), listener.accept()).await.unwrap().unwrap();
    let mut received = [0u8; 5];
    accepted.read_exact(&mut received).await.unwrap();
    assert_eq!(&received, b"hello");
    assert!(inherited.is_empty());
}

#[tokio::test]
async fn without_an_inherited_socket_acquire_binds_the_configured_address() {
    let (probe, address) = loopback();
    drop(probe);
    let listener = acquire(&mut Inherited::none(), "edge", address).await.unwrap();
    assert_eq!(listener.local_addr().unwrap(), address);
}

fn receive(socket: &UnixDatagram) -> String {
    let mut buffer = [0u8; 256];
    let length = socket.recv(&mut buffer).unwrap();
    String::from_utf8_lossy(&buffer[..length]).into_owned()
}

#[test]
fn the_notifier_writes_the_systemd_messages_to_a_path_socket() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("notify");
    let receiver = UnixDatagram::bind(&path).unwrap();
    receiver.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    let notifier = Notifier::from_value(Some(path.to_str().unwrap()));
    assert!(notifier.is_listening());
    notifier.ready("준비");
    assert_eq!(receive(&receiver), "READY=1\nSTATUS=준비");
    notifier.status("연결 3");
    assert_eq!(receive(&receiver), "STATUS=연결 3");
    notifier.stopping();
    assert_eq!(receive(&receiver), "STOPPING=1");
}

#[test]
fn the_notifier_also_reaches_an_abstract_socket() {
    use std::os::linux::net::SocketAddrExt;
    let name = format!("tikk-server-test-{}", std::process::id());
    let receiver = UnixDatagram::bind_addr(&std::os::unix::net::SocketAddr::from_abstract_name(name.as_bytes()).unwrap()).unwrap();
    receiver.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    Notifier::from_value(Some(&format!("@{name}"))).stopping();
    assert_eq!(receive(&receiver), "STOPPING=1");
}

#[test]
fn without_a_notify_socket_every_call_is_a_quiet_no_op() {
    for value in [None, Some(""), Some("relative/path")] {
        let notifier = Notifier::from_value(value);
        assert!(!notifier.is_listening());
        notifier.ready("x");
        notifier.status("x");
        notifier.stopping();
    }
    Notifier::from_value(Some("/nonexistent/dir/notify")).ready("x");
}

async fn answer_http_after(listener: tokio::net::TcpListener, delay: Duration) {
    tokio::time::sleep(delay).await;
    let (mut stream, _) = listener.accept().await.unwrap();
    let mut request = [0u8; 64];
    let _ = stream.read(&mut request).await.unwrap();
    stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
}

#[tokio::test]
async fn readiness_waits_for_a_module_that_starts_answering_late() {
    let (listener, address) = loopback();
    listener.set_nonblocking(true).unwrap();
    let late = tokio::spawn(answer_http_after(tokio::net::TcpListener::from_std(listener).unwrap(), Duration::from_millis(400)));
    wait_until_answering("late", address, Duration::from_secs(10)).await.unwrap();
    late.await.unwrap();
}

#[tokio::test]
async fn readiness_gives_up_on_a_socket_that_accepts_but_never_answers() {
    let (listener, address) = loopback();
    let error = wait_until_answering("silent", address, Duration::from_millis(1500)).await.unwrap_err();
    assert!(error.contains("silent") && error.contains("HTTP 응답"), "{error}");
    drop(listener);
}

#[tokio::test]
async fn readiness_gives_up_when_nothing_listens() {
    let (probe, address) = loopback();
    drop(probe);
    assert!(wait_until_answering("closed", address, Duration::from_millis(500)).await.is_err());
}
