use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixDatagram;
use std::os::unix::process::CommandExt;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use contract::serving::ServingPorts;
use tikk_server::compose::{Assembly, Runtimes, assemble, supervise};

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

struct Dirs {
    tap: tempfile::TempDir,
    plan: tempfile::TempDir,
}

impl Dirs {
    fn new() -> Dirs {
        Dirs { tap: tempfile::tempdir().unwrap(), plan: tempfile::tempdir().unwrap() }
    }
}

fn environment(dirs: &Dirs, api_port: u16, feed_port: u16) -> Vec<(String, String)> {
    let key = contract::ticket::TicketSigner::from_seed(&[0; 32]).unwrap().public_key().to_base64url();
    [
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.example".to_owned()),
        ("TIKK_API_DEV_MEMORY_STORE", "1".to_owned()),
        ("TIKK_API_TICKET_SEED", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_owned()),
        ("TIKK_API_GOOGLE_CLIENT_ID", "client".to_owned()),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "secret-that-must-not-leak".to_owned()),
        ("TIKK_API_BIND", format!("127.0.0.1:{api_port}")),
        ("TIKK_FEED_HUB", "1".to_owned()),
        ("TIKK_FEED_TICKET_PUBLIC_KEY", key),
        ("TIKK_FEED_TAP_DIR", dirs.tap.path().display().to_string()),
        ("TIKK_FEED_COLLECTOR_PLAN_DIR", dirs.plan.path().display().to_string()),
        ("TIKK_FEED_BIND", format!("127.0.0.1:{feed_port}")),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value))
    .collect()
}

fn get(port: u16, path: &str) -> Option<(u16, String)> {
    let mut stream = TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(300)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").ok()?;
    let mut text = String::new();
    stream.read_to_string(&mut text).ok()?;
    let status = text.split_whitespace().nth(1)?.parse().ok()?;
    Some((status, text))
}

fn wait_until<T>(what: &str, mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(found) = probe() {
            return found;
        }
        assert!(Instant::now() < deadline, "{what}를 기다리다 시간이 지났다");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn binary(environment: &[(String, String)]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_tikk-server"));
    for (name, _) in std::env::vars().filter(|(name, _)| name.starts_with("TIKK_")) {
        command.env_remove(name);
    }
    command.envs(environment.iter().map(|(name, value)| (name, value))).stdin(Stdio::null());
    command
}

#[test]
fn check_config_reports_the_binds_without_starting_anything_or_echoing_secrets() {
    let dirs = Dirs::new();
    let output = binary(&environment(&dirs, 18790, 18792)).arg("check-config").output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    assert!(stdout.contains("설정 정상") && stdout.contains("127.0.0.1:18790") && stdout.contains("127.0.0.1:18792"), "{stdout}");
    assert!(!stdout.contains("secret-that-must-not-leak"));
    assert!(get(18790, "/").is_none());
}

#[test]
fn check_config_fails_on_a_broken_setting_and_names_it() {
    let dirs = Dirs::new();
    let mut broken = environment(&dirs, 18790, 18792);
    broken.retain(|(name, _)| name != "TIKK_FEED_HUB");
    let output = binary(&broken).arg("check-config").output().unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success() && stderr.contains("TIKK_FEED_HUB"), "{stderr}");
    assert!(!stderr.contains("secret-that-must-not-leak"));
    broken.push(("TIKK_SERVER_FEED".to_owned(), "off".to_owned()));
    assert!(binary(&broken).arg("check-config").output().unwrap().status.success());
}

#[test]
fn an_unknown_command_prints_the_usage_and_exits_with_two() {
    let output = binary(&[]).arg("restart").output().unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&output.stderr).contains("check-config"));
}

#[test]
fn the_api_and_the_feed_run_in_one_process_and_exit_cleanly_on_sigterm() {
    let dirs = Dirs::new();
    let (api_port, feed_port) = (free_port(), free_port());
    let mut child = binary(&environment(&dirs, api_port, feed_port)).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
    let (status, _) = wait_until("api 응답", || get(api_port, "/api/server-mode"));
    assert_eq!(status, 200);
    let (status, health) = wait_until("feed 상태", || get(feed_port, "/internal/v1/health").filter(|(status, _)| *status == 200));
    assert_eq!(status, 200, "{health}");
    Command::new("kill").arg("-TERM").arg(child.id().to_string()).status().unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let exit = loop {
        if let Some(exit) = child.try_wait().unwrap() {
            break exit;
        }
        if Instant::now() > deadline {
            child.kill().unwrap();
            panic!("SIGTERM 뒤 15초 안에 끝나지 않았다");
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert!(exit.success(), "{exit:?}");
    assert!(get(api_port, "/api/server-mode").is_none());
}

#[test]
fn the_feed_module_connects_its_stats_to_the_port_the_account_module_reads() {
    let dirs = Dirs::new();
    let (api_port, feed_port) = (free_port(), free_port());
    let values: HashMap<String, String> = environment(&dirs, api_port, feed_port).into_iter().collect();
    let assembly = Arc::new(Assembly::from_values(&HashMap::new(), values.clone(), values).unwrap());
    let runtimes = Runtimes::build(&assembly.server).unwrap();
    let ports = ServingPorts::default();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let modules = runtimes.serve.block_on(assemble(assembly, &runtimes, ports.clone(), tikk_server::compose::Inherited::none())).unwrap().modules;
    let running = runtimes.serve.spawn(supervise(modules, async move { let _ = stopped.await; }, Duration::from_secs(10)));
    wait_until("feed 통계 연결", || ports.feed_stats.get());
    assert_eq!(ports.feed_stats.get().unwrap().status().connections, 0);
    assert!(ports.account_gate.get().is_some());
    stop.send(()).unwrap();
    runtimes.serve.block_on(running).unwrap().unwrap();
    assert!(ports.feed_stats.get().is_none() && ports.account_gate.get().is_none());
}

fn socket_activate(listen: u16, fdname: &str, environment: Vec<(String, String)>) -> Command {
    let mut command = Command::new("systemd-socket-activate");
    command.arg("-l").arg(format!("127.0.0.1:{listen}")).arg(format!("--fdname={fdname}"));
    for (name, value) in environment {
        command.arg("-E").arg(format!("{name}={value}"));
    }
    if let Ok(library_path) = std::env::var("LD_LIBRARY_PATH") {
        command.arg("-E").arg(format!("LD_LIBRARY_PATH={library_path}"));
    }
    command.arg(env!("CARGO_BIN_EXE_tikk-server")).stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null()).process_group(0);
    command
}

fn stop(group_or_pid: &str) {
    Command::new("kill").arg("-TERM").arg("--").arg(group_or_pid).status().unwrap();
}

fn socket_activate_available() -> bool {
    let available = Command::new("systemd-socket-activate").arg("--version").output().is_ok();
    if !available {
        eprintln!("systemd-socket-activate가 없어 건너뛴다");
    }
    available
}

fn wait_for_exit(child: &mut std::process::Child) -> std::process::ExitStatus {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(exit) = child.try_wait().unwrap() {
            return exit;
        }
        if Instant::now() > deadline {
            child.kill().unwrap();
            panic!("멈추라는 신호 뒤 15초 안에 끝나지 않았다");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn the_process_tells_systemd_when_every_module_answers_and_again_when_it_starts_stopping() {
    let dirs = Dirs::new();
    let (api_port, feed_port) = (free_port(), free_port());
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("notify");
    let notify = UnixDatagram::bind(&path).unwrap();
    notify.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
    let mut environment = environment(&dirs, api_port, feed_port);
    environment.push(("NOTIFY_SOCKET".to_owned(), path.display().to_string()));
    let mut child = binary(&environment).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
    let mut received = Vec::new();
    let mut buffer = [0u8; 512];
    while !received.iter().any(|message: &String| message.contains("READY=1")) {
        let length = notify.recv(&mut buffer).expect("READY=1을 받지 못했다");
        received.push(String::from_utf8_lossy(&buffer[..length]).into_owned());
    }
    assert!(get(api_port, "/api/server-mode").is_some_and(|(status, _)| status == 200));
    stop(&child.id().to_string());
    while !received.iter().any(|message| message == "STOPPING=1") {
        let length = notify.recv(&mut buffer).expect("STOPPING=1을 받지 못했다");
        received.push(String::from_utf8_lossy(&buffer[..length]).into_owned());
    }
    assert!(wait_for_exit(&mut child).success());
}

#[test]
fn a_socket_unit_that_names_a_module_without_a_receiving_entry_stops_the_start_with_the_reason() {
    if !socket_activate_available() {
        return;
    }
    let dirs = Dirs::new();
    let (api_port, feed_port) = (free_port(), free_port());
    let child = socket_activate(api_port, "account", environment(&dirs, api_port, feed_port)).spawn().unwrap();
    let group = child.id().to_string();
    let trigger = wait_until("소켓 유닛 리스너", || TcpStream::connect(("127.0.0.1", api_port)).ok());
    let output = std::thread::scope(|scope| {
        let waiting = scope.spawn(|| child.wait_with_output().unwrap());
        let deadline = Instant::now() + Duration::from_secs(15);
        while !waiting.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        if !waiting.is_finished() {
            stop(&format!("-{group}"));
        }
        waiting.join().unwrap()
    });
    drop(trigger);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("tikk-server:") && stderr.contains("account"), "{stderr}");
}

#[test]
fn an_inherited_edge_socket_is_taken_over_by_the_process_and_the_queued_connection_survives() {
    if !socket_activate_available() {
        return;
    }
    let dirs = Dirs::new();
    let (api_port, feed_port, edge_port) = (free_port(), free_port(), free_port());
    let mut environment = environment(&dirs, api_port, feed_port);
    environment.extend([("TIKK_SERVER_EDGE".to_owned(), "on".to_owned()), ("TIKK_SERVER_EDGE_BIND".to_owned(), format!("127.0.0.1:{edge_port}")), ("TIKK_SERVER_LOG".to_owned(), "info".to_owned())]);
    let mut child = socket_activate(edge_port, "edge", environment).spawn().unwrap();
    let group = child.id().to_string();
    let queued = wait_until("소켓 유닛 리스너", || TcpStream::connect(("127.0.0.1", edge_port)).ok());
    let stdout = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || BufReader::new(stdout).lines().map_while(Result::ok).collect::<Vec<_>>());
    wait_until("api 응답", || get(api_port, "/api/server-mode"));
    drop(queued);
    stop(&format!("-{group}"));
    let _ = child.wait();
    let log = reader.join().unwrap().join("\n");
    assert!(log.contains("systemd가 넘긴 소켓") && log.contains("edge"), "{log}");
    assert!(!log.contains("묶지 못했다"), "{log}");
}
