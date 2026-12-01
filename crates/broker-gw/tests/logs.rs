mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

use broker_gw::*;
use common::*;
use contract::Broker;

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn logs_and_debug_output_never_show_synthetic_keys_or_tokens() {
    let captured = Captured::default();
    let writer = captured.clone();
    let subscriber = tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(move || writer.clone()).finish();
    let _default = tracing::subscriber::set_default(subscriber);

    let leases = MemoryLeases::default();
    let cell = cell_with(leases.clone(), CELL);
    let broker = SyntheticBroker::default();
    let a = tenant(1, CELL);
    connect(&cell, &broker, &a, bundle(vec![key(Broker::Kiwoom, "kw"), key(Broker::Kis, "ks")]), NOW_MS).await.unwrap();
    let _ = connect(&cell, &broker, &tenant(2, CELL), bundle(vec![key(Broker::Kiwoom, "kw")]), NOW_MS).await;
    *broker.fail.lock().unwrap() = Some(BrokerFailure::Unavailable);
    let _ = connect(&cell, &broker, &tenant(3, CELL), bundle(vec![key(Broker::Kis, "other")]), NOW_MS).await;
    let debug = format!("{:?} {:?}", cell.lock().unwrap(), leases);
    let gateway_key = GatewayKey::derive(contract::envelope::RecipientKeyId(1), &[40; 32]);
    let gateway_debug = format!("{gateway_key:?} {:?}", gateway_secret());
    let guard = ReplayGuard::default();
    let sealed = common::sealing::seal_keys(&bundle(vec![key(Broker::Kiwoom, "kw")]), &gateway_key.public_key(), gateway_key.recipient(), &a, NOW_SECS + 60, [1; 16]).to_bytes().unwrap();
    let rejected = open_keys(&gateway_key, &guard, &sealed, &tenant(9, CELL), NOW_SECS);
    tracing::warn!(rejection = ?rejected.as_ref().err(), "키 봉투를 받지 않았다");
    let opened = open_keys(&gateway_key, &guard, &sealed, &a, NOW_SECS);
    let opened_debug = format!("{opened:?}");
    cell.lock().unwrap().revoke(a.account());

    let logs = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
    assert!(logs.contains("테넌트 Actor가 생겼다") && logs.contains("토큰을 발급받지 못했다") && logs.contains("테넌트 Actor가 사라졌다"), "{logs}");
    for text in [&logs, &debug, &gateway_debug, &opened_debug] {
        assert!(!text.contains("SYNTH-"), "{text}");
    }
}
