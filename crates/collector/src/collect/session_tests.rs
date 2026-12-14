use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use broker_io::kiwoom::error::Category;
use broker_io::kiwoom::transport::HttpResponse;
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;

use super::session::{Finish, Halt, Timings, WallClock};
use super::start::exit_status;
use super::testing::*;
use crate::raw_read::{RawContent, RawItem, read_day};

const REAL_FRAME: &str = r#"{"trnm":"REAL",  "data":[{"type":"0D","item":"005930_AL","name":"주문호가","values":{"21":"090001","41":"-71000"}}]}"#;

fn timings() -> Timings {
    Timings::default()
}

async fn running_session(peer: &Peer) -> (Paths, Arc<FakeKiwoom>, Running) {
    let paths = Paths::new();
    let kiwoom = FakeKiwoom::issuing_tokens();
    let running = launch(&paths, peer, &kiwoom, timings());
    until("REG를 보냈다", || peer.count_sent("REG") >= 1).await;
    settle().await;
    (paths, kiwoom, running)
}

fn halted(finish: Result<Finish, super::start::StartError>) -> Halt {
    match finish.unwrap() {
        Finish::Halted(halt) => halt,
        Finish::Shutdown => panic!("멈춰야 하는데 정상 종료했다"),
    }
}

#[tokio::test(start_paused = true)]
async fn first_connection_logs_in_with_the_token_and_registers_every_item_as_al() {
    let peer = Peer::accepting();
    let (_paths, kiwoom, running) = running_session(&peer).await;
    let texts = peer.texts(0);
    assert!(texts[0].contains(TOKEN_ONE), "{}", texts[0]);
    assert_eq!(serde_json::from_str::<Value>(&texts[0]).unwrap(), json!({"trnm": "LOGIN", "token": TOKEN_ONE}));
    assert_eq!(
        serde_json::from_str::<Value>(&texts[1]).unwrap(),
        json!({"trnm": "REG", "grp_no": "1", "refresh": "1", "data": [{"item": ["005930_AL", "000660_AL"], "type": ["0B", "0D", "0w", "0F"]}]})
    );
    assert_eq!(peer.trnms(0), ["LOGIN", "REG"]);
    assert_eq!(kiwoom.issue_count(), 1);
    assert!(matches!(running.stop().await, Finish::Shutdown));
}

#[tokio::test(start_paused = true)]
async fn real_frames_are_stored_verbatim_and_ping_is_echoed_but_not_stored() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    tokio::time::sleep(Duration::from_millis(250)).await;
    let received_at = running.wall.now_ms();
    peer.text(0, REAL_FRAME);
    peer.text(0, r#"{"trnm":"PING"}"#);
    peer.text(0, "이건 JSON이 아니다");
    settle().await;
    let date = running.wall.date();
    running.stop().await;

    let source = raw_source(&paths.data(), date);
    assert!(source.contains(&format!("{{\"recv_ms\":{received_at},\"msg\":{REAL_FRAME}}}")), "{source}");
    assert!(!source.contains("PING"), "{source}");
    assert_eq!(peer.sent_at(0, "PING").len(), 1);
    assert_eq!(peer.texts(0).last().unwrap(), r#"{"trnm":"PING"}"#);
    let lines = raw_lines(&paths.data(), date);
    assert!(lines.iter().any(|line| line["recv_ms"] == received_at && line["text"] == "이건 JSON이 아니다"));
    let acked: Vec<&str> = lines.iter().filter_map(|line| line["msg"]["trnm"].as_str()).collect();
    assert_eq!(acked, ["LOGIN", "REG", "REAL"]);
}

#[tokio::test(start_paused = true)]
async fn nothing_secret_reaches_the_raw_files() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    peer.text(0, REAL_FRAME);
    settle().await;
    let date = running.wall.date();
    running.stop().await;
    let source = raw_source(&paths.data(), date);
    for secret in [APP_KEY, APP_SECRET, TOKEN_ONE] {
        assert!(!source.contains(secret), "{secret}");
    }
}

#[tokio::test(start_paused = true)]
async fn the_live_event_follows_the_reg_response() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    let date = running.wall.date();
    running.stop().await;
    let lines = raw_lines(&paths.data(), date);
    let position = |predicate: &dyn Fn(&Value) -> bool| lines.iter().position(predicate).unwrap();
    let reg_ack = position(&|line| line["msg"]["trnm"] == "REG");
    let live = position(&|line| line["event"] == "live");
    assert_eq!(live, reg_ack + 1);
}

fn close_frame() -> Message {
    Message::Close(Some(CloseFrame { code: 1000.into(), reason: "Bye".into() }))
}

async fn goes_down_and_comes_back(cut: impl FnOnce(&Peer), reason_part: &str) {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    cut(&peer);
    until("다시 REG를 보냈다", || peer.count_sent("REG") >= 2).await;
    settle().await;
    let date = running.wall.date();
    running.stop().await;
    let recorded = events(&raw_lines(&paths.data(), date));
    assert_eq!(recorded.len(), 4, "{recorded:?}");
    assert_eq!(recorded[0], ("live".to_owned(), None));
    let (event, reason) = &recorded[1];
    assert_eq!(event, "down");
    assert!(reason.as_deref().unwrap().contains(reason_part), "{reason:?}");
    assert_eq!(recorded[2], ("live".to_owned(), None));
    assert_eq!(recorded[3], ("down".to_owned(), Some("종료".to_owned())));
}

#[tokio::test(start_paused = true)]
async fn a_closed_connection_is_down_then_live_again() {
    goes_down_and_comes_back(|peer| peer.push(0, Ok(close_frame())), "닫았습니다").await;
}

#[tokio::test(start_paused = true)]
async fn a_transport_error_is_down_then_live_again() {
    goes_down_and_comes_back(|peer| peer.push(0, Err(WsError::Io(std::io::Error::other("reset")))), "전송 오류").await;
}

#[tokio::test(start_paused = true)]
async fn thirty_seconds_of_silence_is_down_then_live_again() {
    goes_down_and_comes_back(|_| {}, "아무 메시지도").await;
}

#[tokio::test(start_paused = true)]
async fn a_missing_reg_response_is_down_and_connects_again() {
    let peer = Peer::new(|connection, trnm, _| if connection == 0 && trnm == "REG" { Reply::Silent } else { Reply::Ack });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    until("둘째 연결의 REG", || peer.count_sent("REG") >= 2).await;
    settle().await;
    let date = running.wall.date();
    running.stop().await;
    let recorded = events(&raw_lines(&paths.data(), date));
    assert_eq!(recorded[0].0, "down");
    assert!(recorded[0].1.as_deref().unwrap().contains("REG 응답이 시간 안에 오지 않았습니다"));
    assert_eq!(recorded[1].0, "live");
}

#[tokio::test(start_paused = true)]
async fn reconnect_waits_grow_and_reset_after_a_stable_connection_and_reg_is_sent_every_time() {
    let peer = Peer::new(|connection, trnm, _| if connection < 6 && trnm == "REG" { Reply::AckThenClose } else { Reply::Ack });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    until("일곱째 연결", || peer.connect_count() == 7).await;
    settle().await;
    let waits: Vec<Duration> = peer.connect_times().windows(2).map(|pair| pair[1] - pair[0]).collect();
    assert_eq!(waits, [1, 2, 5, 10, 30, 30].map(Duration::from_secs));

    for _ in 0..7 {
        tokio::time::sleep(Duration::from_secs(10)).await;
        peer.text(6, r#"{"trnm":"PING"}"#);
        settle().await;
    }
    let closed_at = tokio::time::Instant::now();
    peer.close(6);
    until("여덟째 연결", || peer.connect_count() == 8).await;
    settle().await;
    assert_eq!(peer.connect_times()[7] - closed_at, Duration::from_secs(1));
    assert_eq!(peer.count_sent("REG"), 8);
    assert_eq!(peer.count_sent("LOGIN"), 8);
    running.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_usable_saved_token_means_no_token_request() {
    let paths = Paths::new();
    let first = FakeKiwoom::issuing_tokens();
    let first_peer = Peer::accepting();
    let running = launch(&paths, &first_peer, &first, timings());
    until("첫 실행의 REG", || first_peer.count_sent("REG") == 1).await;
    running.stop().await;
    assert_eq!(first.issue_count(), 1);

    let second = FakeKiwoom::issuing_tokens();
    let second_peer = Peer::accepting();
    let running = launch(&paths, &second_peer, &second, timings());
    until("둘째 실행의 REG", || second_peer.count_sent("REG") == 1).await;
    settle().await;
    assert_eq!(second.issue_count(), 0);
    assert!(second_peer.texts(0)[0].contains(TOKEN_ONE));
    running.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_token_the_server_calls_invalid_is_reissued_once_after_the_issue_interval() {
    let peer = Peer::new(|connection, trnm, _| if trnm == "LOGIN" && connection == 0 { Reply::Code(8005) } else { Reply::Ack });
    let paths = Paths::new();
    let kiwoom = FakeKiwoom::issuing_tokens();
    let running = launch(&paths, &peer, &kiwoom, timings());
    until("둘째 연결의 REG", || peer.count_sent("REG") == 1).await;
    settle().await;
    assert_eq!(kiwoom.issue_count(), 2);
    let times = kiwoom.issue_times();
    assert!(times[1] - times[0] >= Duration::from_secs(600), "{:?}", times[1] - times[0]);
    assert_eq!(peer.connect_count(), 2);
    assert!(peer.texts(1)[0].contains("FAKE-TOKEN-collector-0002"));
    running.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_second_invalid_token_response_stops_the_collector() {
    let peer = Peer::new(|_, trnm, _| if trnm == "LOGIN" { Reply::Code(8005) } else { Reply::Ack });
    let paths = Paths::new();
    let kiwoom = FakeKiwoom::issuing_tokens();
    let running = launch(&paths, &peer, &kiwoom, timings());
    let date = running.wall.date();
    let finish = running.finish().await;
    assert_eq!(kiwoom.issue_count(), 2);
    assert_eq!(peer.connect_count(), 2);
    let halt = halted(finish);
    assert!(matches!(halt, Halt::Login(rejection) if rejection.category == Category::TokenInvalid));
    let recorded = events(&raw_lines(&paths.data(), date));
    assert_eq!(recorded.last().unwrap().0, "down");
    assert!(recorded.last().unwrap().1.as_deref().unwrap().contains("멈춥니다"));
}

#[tokio::test(start_paused = true)]
async fn a_blocked_token_request_is_the_only_request_and_no_connection_is_tried() {
    for status in [200, 403] {
        let peer = Peer::accepting();
        let paths = Paths::new();
        let kiwoom = FakeKiwoom::new(move |_| blocked_reply(status));
        let running = launch(&paths, &peer, &kiwoom, timings());
        let date = running.wall.date();
        let finish = running.finish().await;
        assert_eq!(kiwoom.issue_count(), 1, "{status}");
        assert_eq!(peer.connect_count(), 0, "{status}");
        assert_eq!(exit_status(finish.as_ref().unwrap()), 1);
        let halt = halted(finish);
        assert!(matches!(halt, Halt::Token(_)), "{halt:?}");
        assert!(halt.action().contains("공인 IP"), "{}", halt.action());
        let recorded = events(&raw_lines(&paths.data(), date));
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].0, "down");
    }
}

#[tokio::test(start_paused = true)]
async fn a_maintenance_answer_to_the_token_request_is_waited_out_and_never_halts() {
    let peer = Peer::accepting();
    let paths = Paths::new();
    let kiwoom = FakeKiwoom::new(|number| match number {
        1 => Ok(HttpResponse { status: 200, next_key: None, body: "<html><body>서비스 점검 중</body></html>".to_owned() }),
        2 => Ok(HttpResponse { status: 503, next_key: None, body: String::new() }),
        other => token_reply(other),
    });
    let running = launch(&paths, &peer, &kiwoom, timings());
    until("REG를 보냈다", || peer.count_sent("REG") >= 1).await;
    settle().await;
    assert_eq!(kiwoom.issue_count(), 3);
    assert_eq!(peer.connect_count(), 1);
    assert!(kiwoom.issue_times().windows(2).all(|pair| pair[1] - pair[0] >= Duration::from_secs(1)), "발급 사이를 비운다");
    assert!(matches!(running.stop().await, Finish::Shutdown));
}

#[tokio::test(start_paused = true)]
async fn a_registration_limit_rejection_stops_without_connecting_again() {
    let peer = Peer::new(|_, trnm, _| if trnm == "REG" { Reply::Code(105115) } else { Reply::Ack });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    let finish = running.finish().await;
    assert_eq!(peer.connect_count(), 1);
    assert_eq!(peer.count_sent("REG"), 1);
    let halt = halted(finish);
    assert!(matches!(&halt, Halt::Register(rejection) if rejection.category == Category::RealtimeCapacity));
    assert!(halt.action().contains("--items"));
}

#[tokio::test(start_paused = true)]
async fn a_rate_limited_reg_is_sent_again_after_one_second_and_only_once() {
    let peer = Peer::new(|_, trnm, nth| if trnm == "REG" && nth == 1 { Reply::Code(105110) } else { Reply::Ack });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    until("REG 두 번", || peer.count_sent("REG") == 2).await;
    settle().await;
    let sent = peer.sent_at(0, "REG");
    assert_eq!(sent[1] - sent[0], Duration::from_secs(1));
    assert_eq!(peer.connect_count(), 1);
    let date = running.wall.date();
    running.stop().await;
    assert_eq!(events(&raw_lines(&paths.data(), date))[0].0, "live");

    let peer = Peer::new(|_, trnm, _| if trnm == "REG" { Reply::Code(105110) } else { Reply::Ack });
    let running = launch(&Paths::new(), &peer, &FakeKiwoom::issuing_tokens(), timings());
    let halt = halted(running.finish().await);
    assert!(matches!(halt, Halt::Register(rejection) if rejection.category == Category::RateLimit));
    assert_eq!(peer.count_sent("REG"), 2);
    assert_eq!(peer.connect_count(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_termination_signal_writes_down_and_leaves_a_fully_readable_file() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    peer.text(0, REAL_FRAME);
    settle().await;
    let date = running.wall.date();
    let finish = running.stop().await;
    assert_eq!(exit_status(&finish), 0);
    let items: Vec<RawItem> = read_day(&paths.data(), date).unwrap().collect();
    assert!(items.iter().all(|item| matches!(item, RawItem::Record(_))), "{items:?}");
    let Some(RawItem::Record(last)) = items.last() else { panic!("{items:?}") };
    assert_eq!(last.content, RawContent::Down { reason: "종료".into() });
    assert!(items.iter().any(|item| matches!(item, RawItem::Record(record) if record.content == RawContent::Frame(REAL_FRAME.into()))));
}

#[tokio::test(start_paused = true)]
async fn written_lines_become_readable_within_a_second_while_the_file_is_open() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    peer.text(0, REAL_FRAME);
    settle().await;
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let date = running.wall.date();
    wait_for_disk(|| {
        read_day(&paths.data(), date)
            .map(|mut items| items.any(|item| matches!(item, RawItem::Record(record) if record.content == RawContent::Frame(REAL_FRAME.into()))))
            .unwrap_or(false)
    });
    running.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_second_collector_on_the_same_lock_fails_at_once_without_touching_kiwoom() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    let second_kiwoom = FakeKiwoom::issuing_tokens();
    let second_peer = Peer::accepting();
    let second = launch(&paths, &second_peer, &second_kiwoom, timings());
    let result = second.finish().await;
    assert!(matches!(result, Err(super::start::StartError::Lock(broker_io::instance::LockError::Held { .. }))), "{result:?}");
    assert_eq!(second_kiwoom.issue_count(), 0);
    assert_eq!(second_peer.connect_count(), 0);
    running.stop().await;
}

#[tokio::test]
async fn the_real_web_socket_adapter_logs_in_registers_and_stores_a_frame_over_loopback() {
    use futures::{SinkExt, StreamExt};
    use tokio::sync::{oneshot, watch};

    async fn next_text<S>(socket: &mut S) -> String
    where
        S: futures::Stream<Item = Result<Message, WsError>> + Unpin,
    {
        loop {
            if let Message::Text(text) = socket.next().await.expect("연결이 끊겼다").unwrap() {
                return text.as_str().to_owned();
            }
        }
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}", listener.local_addr().unwrap());
    let (echoed_tx, echoed_rx) = oneshot::channel();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
        let login = next_text(&mut socket).await;
        let ack = |trnm: &str| Message::Text(json!({"trnm": trnm, "return_code": 0, "return_msg": ""}).to_string().into());
        socket.send(ack("LOGIN")).await.unwrap();
        let register = next_text(&mut socket).await;
        socket.send(ack("REG")).await.unwrap();
        socket.send(Message::Text(REAL_FRAME.into())).await.unwrap();
        socket.send(Message::Text(r#"{"trnm":"PING"}"#.into())).await.unwrap();
        assert_eq!(next_text(&mut socket).await, r#"{"trnm":"PING"}"#);
        echoed_tx.send(()).unwrap();
        while socket.next().await.is_some() {}
        (login, register)
    });

    let paths = Paths::new();
    let kiwoom = FakeKiwoom::issuing_tokens();
    let (stop, shutdown) = watch::channel(false);
    let injected = super::start::Injected {
        transport: transport(&kiwoom),
        connector: Arc::new(super::ws::WebSocketConnector::new(url)),
        wall_clock: Arc::new(super::session::SystemWallClock),
        token_clock: market_time::Clock::system(),
        timings: timings(),
    };
    let (config, data) = (paths.config(), paths.data());
    let collector = tokio::spawn(async move { super::start::execute(&config, data, &items(), injected, shutdown).await });
    echoed_rx.await.unwrap();
    stop.send(true).unwrap();
    let finish = collector.await.unwrap().unwrap();
    assert!(matches!(finish, Finish::Shutdown));
    let (login, register) = server.await.unwrap();
    assert_eq!(serde_json::from_str::<Value>(&login).unwrap(), json!({"trnm": "LOGIN", "token": TOKEN_ONE}));
    assert!(register.contains("005930_AL") && register.contains("0F"), "{register}");
    let date = crate::kst::KstTime::from_unix_ms(super::session::SystemWallClock.now_ms()).date;
    let source = raw_source(&paths.data(), date);
    assert!(source.contains(&format!(",\"msg\":{REAL_FRAME}}}")), "{source}");
}

#[tokio::test(start_paused = true)]
async fn the_down_line_is_readable_during_the_reconnect_wait() {
    let peer = Peer::new(|connection, trnm, _| if connection < 6 && trnm == "REG" { Reply::AckThenClose } else { Reply::Ack });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    until("여섯째 연결", || peer.connect_count() == 6).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let date = running.wall.date();
    wait_for_disk(|| down_count(&paths.data(), date) == 6);
    running.stop().await;
}

#[tokio::test(start_paused = true)]
async fn shutdown_during_a_reconnect_wait_does_not_repeat_down() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    peer.close(0);
    settle().await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let date = running.wall.date();
    running.stop().await;
    let names: Vec<String> = events(&raw_lines(&paths.data(), date)).into_iter().map(|(event, _)| event).collect();
    assert_eq!(names, ["live", "down"]);
}

#[tokio::test(start_paused = true)]
async fn an_unusable_data_folder_fails_before_any_token_request_or_connection() {
    let paths = Paths::new();
    std::fs::write(paths.data(), "a file, not a folder").unwrap();
    let peer = Peer::accepting();
    let kiwoom = FakeKiwoom::issuing_tokens();
    let result = launch(&paths, &peer, &kiwoom, timings()).finish().await;
    assert!(matches!(result, Err(super::start::StartError::DataFolder(_))), "{result:?}");
    assert_eq!(kiwoom.issue_count(), 0);
    assert_eq!(peer.connect_count(), 0);
}

#[tokio::test(start_paused = true)]
async fn only_a_json_object_can_be_a_ping() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    peer.text(0, r#"["PING"]"#);
    settle().await;
    let date = running.wall.date();
    running.stop().await;
    assert_eq!(peer.sent_at(0, "PING").len(), 0);
    assert!(raw_source(&paths.data(), date).contains(r#""msg":["PING"]"#));
}

#[tokio::test(start_paused = true)]
async fn frames_before_a_disconnect_are_flushed_during_the_reconnect_wait() {
    let peer = Peer::new(|connection, trnm, _| if connection < 4 && trnm == "REG" { Reply::AckThenClose } else { Reply::Ack });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    until("다섯째 연결", || peer.connect_count() == 5).await;
    settle().await;
    peer.text(4, REAL_FRAME);
    peer.close(4);
    settle().await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    let date = running.wall.date();
    wait_for_disk(|| {
        read_day(&paths.data(), date)
            .map(|mut items| items.any(|item| matches!(item, RawItem::Record(record) if record.content == RawContent::Frame(REAL_FRAME.into()))))
            .unwrap_or(false)
    });
    running.stop().await;
}

fn wait_for_disk(condition: impl Fn() -> bool) {
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    while !condition() {
        assert!(std::time::Instant::now() < deadline, "원문 쓰기 스레드가 파일을 비우지 못했습니다");
        std::thread::sleep(Duration::from_millis(1));
    }
}

fn down_count(data: &std::path::Path, date: u32) -> usize {
    read_day(data, date)
        .map(|items| {
            items
                .filter(|item| matches!(item, RawItem::Record(record) if matches!(record.content, RawContent::Down { .. })))
                .count()
        })
        .unwrap_or(0)
}

#[tokio::test(start_paused = true)]
async fn silence_is_cut_at_thirty_seconds_not_before_or_after() {
    let peer = Peer::accepting();
    let (paths, _kiwoom, running) = running_session(&peer).await;
    let date = running.wall.date();
    tokio::time::sleep(Duration::from_secs(29)).await;
    wait_for_disk(|| read_day(&paths.data(), date).is_ok());
    assert_eq!(down_count(&paths.data(), date), 0);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    wait_for_disk(|| down_count(&paths.data(), date) == 1);
    running.stop().await;
}

#[tokio::test(start_paused = true)]
async fn a_connection_open_less_than_sixty_seconds_does_not_reset_the_wait() {
    let peer = Peer::new(|connection, trnm, _| if connection == 0 && trnm == "REG" { Reply::AckThenClose } else { Reply::Ack });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    until("둘째 연결", || peer.connect_count() == 2).await;
    settle().await;
    for _ in 0..3 {
        tokio::time::sleep(Duration::from_secs(10)).await;
        peer.text(1, r#"{"trnm":"PING"}"#);
        settle().await;
    }
    let closed_at = tokio::time::Instant::now();
    peer.close(1);
    until("셋째 연결", || peer.connect_count() == 3).await;
    assert_eq!(peer.connect_times()[2] - closed_at, Duration::from_secs(2));
    running.stop().await;
}

#[tokio::test(start_paused = true)]
async fn failed_reconnects_do_not_repeat_down() {
    let peer = Peer::new(|connection, trnm, _| match (connection, trnm) {
        (0, "REG") => Reply::AckThenClose,
        (0, _) => Reply::Ack,
        (_, "LOGIN") => Reply::Silent,
        _ => Reply::Ack,
    });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    until("넷째 연결", || peer.connect_count() == 4).await;
    settle().await;
    let date = running.wall.date();
    running.stop().await;
    let names: Vec<String> = events(&raw_lines(&paths.data(), date)).into_iter().map(|(event, _)| event).collect();
    assert_eq!(names, ["live", "down"]);
}

#[tokio::test(start_paused = true)]
async fn a_halt_after_a_disconnect_records_why_it_stopped() {
    let peer = Peer::new(|connection, trnm, _| match (connection, trnm) {
        (0, "REG") => Reply::AckThenClose,
        (_, "REG") => Reply::Code(105115),
        _ => Reply::Ack,
    });
    let paths = Paths::new();
    let running = launch(&paths, &peer, &FakeKiwoom::issuing_tokens(), timings());
    let date = running.wall.date();
    halted(running.finish().await);
    let recorded = events(&raw_lines(&paths.data(), date));
    let names: Vec<&str> = recorded.iter().map(|(event, _)| event.as_str()).collect();
    assert_eq!(names, ["live", "down", "down"]);
    assert!(recorded[2].1.as_deref().unwrap().contains("REG가 거절돼 멈춥니다"));
}

struct StallingSocket {
    inner: super::ws::Socket,
    stall_send_after: Option<usize>,
    sends: usize,
    stall_close: bool,
}

impl futures::Stream for StallingSocket {
    type Item = Result<Message, WsError>;

    fn poll_next(mut self: std::pin::Pin<&mut Self>, context: &mut std::task::Context<'_>) -> std::task::Poll<Option<Self::Item>> {
        std::pin::Pin::new(&mut self.inner).poll_next(context)
    }
}

impl futures::Sink<Message> for StallingSocket {
    type Error = WsError;

    fn poll_ready(mut self: std::pin::Pin<&mut Self>, context: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), Self::Error>> {
        if self.stall_send_after.is_some_and(|limit| self.sends >= limit) {
            return std::task::Poll::Pending;
        }
        std::pin::Pin::new(&mut self.inner).poll_ready(context)
    }

    fn start_send(mut self: std::pin::Pin<&mut Self>, item: Message) -> Result<(), Self::Error> {
        self.sends += 1;
        std::pin::Pin::new(&mut self.inner).start_send(item)
    }

    fn poll_flush(mut self: std::pin::Pin<&mut Self>, context: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), Self::Error>> {
        std::pin::Pin::new(&mut self.inner).poll_flush(context)
    }

    fn poll_close(mut self: std::pin::Pin<&mut Self>, context: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), Self::Error>> {
        if self.stall_close {
            return std::task::Poll::Pending;
        }
        std::pin::Pin::new(&mut self.inner).poll_close(context)
    }
}

struct StallingConnector {
    peer: Peer,
    stall_send_on_first_after: Option<usize>,
    stall_close: bool,
    attempt: std::sync::atomic::AtomicUsize,
}

impl super::ws::Connector for StallingConnector {
    fn connect(&self) -> futures::future::BoxFuture<'_, Result<super::ws::Socket, WsError>> {
        let index = self.attempt.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let stall_send_after = if index == 0 { self.stall_send_on_first_after } else { None };
        let stall_close = self.stall_close;
        let peer = self.peer.clone();
        Box::pin(async move {
            let inner = peer.connect().await?;
            Ok(Box::new(StallingSocket { inner, stall_send_after, sends: 0, stall_close }) as super::ws::Socket)
        })
    }
}

fn launch_with_connector(
    paths: &Paths,
    connector: Arc<dyn super::ws::Connector>,
    kiwoom: &Arc<FakeKiwoom>,
    timings: Timings,
) -> (Arc<FakeWall>, tokio::sync::watch::Sender<bool>, tokio::task::JoinHandle<Result<Finish, super::start::StartError>>) {
    let wall = FakeWall::new();
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let injected = super::start::Injected {
        transport: transport(kiwoom),
        connector,
        wall_clock: wall.clone(),
        token_clock: market_time::Clock::fake(start_clock()),
        timings,
    };
    let (config, data) = (paths.config(), paths.data());
    let task = tokio::spawn(async move { super::start::execute(&config, data, &items(), injected, shutdown).await });
    (wall, stop, task)
}

#[tokio::test(start_paused = true)]
async fn hanging_ws_close_finishes_within_close_timeout_and_leaves_valid_raw_file() {
    let peer = Peer::accepting();
    let connector = Arc::new(StallingConnector {
        peer: peer.clone(),
        stall_send_on_first_after: None,
        stall_close: true,
        attempt: std::sync::atomic::AtomicUsize::new(0),
    });
    let paths = Paths::new();
    let kiwoom = FakeKiwoom::issuing_tokens();
    let timings = timings();
    let (wall, stop, task) = launch_with_connector(&paths, connector, &kiwoom, timings);
    until("REG를 보냈다", || peer.count_sent("REG") >= 1).await;
    settle().await;
    peer.text(0, REAL_FRAME);
    settle().await;
    let date = wall.date();

    let stopped_at = tokio::time::Instant::now();
    stop.send(true).unwrap();
    let finish = task.await.unwrap().unwrap();
    let elapsed = stopped_at.elapsed();

    assert!(matches!(finish, Finish::Shutdown));
    assert_eq!(elapsed, timings.close);
    let items: Vec<RawItem> = read_day(&paths.data(), date).unwrap().collect();
    assert!(items.iter().all(|item| !matches!(item, RawItem::Truncated { .. })), "{items:?}");
    assert!(items.iter().all(|item| matches!(item, RawItem::Record(_))), "{items:?}");
    assert!(items.iter().any(|item| matches!(item, RawItem::Record(record) if record.content == RawContent::Frame(REAL_FRAME.into()))));
    assert!(matches!(items.last(), Some(RawItem::Record(record)) if record.content == RawContent::Down { reason: "종료".into() }));
}

#[tokio::test(start_paused = true)]
async fn hanging_ws_send_times_out_after_control_timeout_and_reconnects() {
    let peer = Peer::accepting();
    let connector = Arc::new(StallingConnector {
        peer: peer.clone(),
        stall_send_on_first_after: Some(1),
        stall_close: false,
        attempt: std::sync::atomic::AtomicUsize::new(0),
    });
    let paths = Paths::new();
    let kiwoom = FakeKiwoom::issuing_tokens();
    let timings = timings();
    let (wall, stop, task) = launch_with_connector(&paths, connector, &kiwoom, timings);
    until("둘째 연결의 REG를 보냈다", || peer.count_sent("REG") >= 1).await;
    settle().await;

    assert_eq!(peer.connect_count(), 2);
    let connect_times = peer.connect_times();
    assert_eq!(connect_times[1] - connect_times[0], timings.control + timings.backoff[0]);

    let date = wall.date();
    stop.send(true).unwrap();
    assert!(matches!(task.await.unwrap().unwrap(), Finish::Shutdown));
    let recorded = events(&raw_lines(&paths.data(), date));
    assert_eq!(recorded[0].0, "down");
    assert!(recorded[0].1.as_deref().unwrap().contains("WebSocket 전송 시간이 초과됐습니다"), "{recorded:?}");
    assert_eq!(recorded[1].0, "live");
}
