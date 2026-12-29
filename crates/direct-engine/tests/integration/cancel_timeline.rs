use contract::Broker;
use contract::SymbolCode;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::{BrokerAccountNo, BrokerAccountRef, IdempotencyKey, OrderCommand, OrderNo};
use contract::secret::SecretText;
use direct_engine::{AccountQuery, Command, Engine, HttpResult, Input, Output};

const BROKER_ROUND_TRIP_MS: i64 = 120;
const INTENT_ROUND_TRIP_MS: i64 = 60;
const START_MS: i64 = 100_000;
const TOKEN_BODY: &str = r#"{"expires_dt":"20991231235959","token_type":"bearer","token":"FAKE-TOKEN-0000","return_code":0,"return_msg":"정상"}"#;
const ACK_BODY: &str = r#"{"ord_no":"0000999","return_code":0,"return_msg":"정상"}"#;

fn key_id() -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([1; 32])
}

fn target() -> BrokerAccountRef {
    BrokerAccountRef { broker: Broker::Kiwoom, broker_account: BrokerAccountNo::parse("50000001").unwrap() }
}

fn number(index: usize) -> String {
    format!("{:07}", 101 + index)
}

fn open_page(count: usize) -> String {
    let rows: Vec<String> = (0..count).map(|index| format!(r#"{{"ord_no":"{}","stk_cd":"005930","ord_qty":"2","ord_pric":"70000","oso_qty":"2","io_tp_nm":"-매수","trde_tp":"보통","tm":"090002","stex_tp":"1"}}"#, number(index))).collect();
    format!(r#"{{"oso":[{}],"return_code":0,"return_msg":"정상"}}"#, rows.join(","))
}

#[derive(Debug, PartialEq, Eq)]
struct Timeline {
    cancels_sent_after_click_ms: Vec<i64>,
    lookups_after_the_listing: usize,
    last_answer_after_listing_asked_ms: i64,
}

struct Clocked {
    engine: Engine,
    now: i64,
    listed: usize,
    in_flight: Vec<(i64, u64, String)>,
    sends: Vec<(i64, String)>,
    last_answer: i64,
}

impl Clocked {
    fn live(listed: usize) -> Clocked {
        let mut clocked = Clocked { engine: Engine::new(0), now: 1_000, listed, in_flight: Vec::new(), sends: Vec::new(), last_answer: 0 };
        let issued = clocked.engine.step(clocked.now, Input::Command(Command::AddKey { id: key_id(), key: BrokerKey { broker: Broker::Kiwoom, label: "키".to_owned(), app_key: SecretText::new("APPKEY-1".to_owned()), app_secret: SecretText::new("APPSECRET-1".to_owned()), hts_id: None, account_no: Some(target().broker_account) } }));
        let token = issued.iter().find_map(|output| if let Output::Http(call) = output { Some(call.id) } else { None }).unwrap();
        clocked.engine.step(clocked.now, Input::Http { id: token, result: HttpResult::Answered { status: 200, body: TOKEN_BODY.to_owned(), next_key: None, continues_without_key: false } });
        clocked.engine.step(clocked.now, Input::WsOpened { key: key_id() });
        for ack in ["LOGIN", "REG"] {
            clocked.engine.step(clocked.now, Input::WsFrame { key: key_id(), text: format!(r#"{{"trnm":"{ack}","return_code":0,"return_msg":""}}"#) });
        }
        clocked.now = START_MS;
        clocked.engine.step(clocked.now, Input::WsFrame { key: key_id(), text: r#"{"trnm":"PING"}"#.to_owned() });
        clocked
    }

    fn step(&mut self, input: Input) {
        for output in self.engine.step(self.now, input) {
            if let Output::Http(call) = output {
                let body = if call.api_id == "ka10075" { open_page(self.listed) } else { ACK_BODY.to_owned() };
                self.sends.push((self.now, call.api_id.clone()));
                self.in_flight.push((self.now + BROKER_ROUND_TRIP_MS, call.id, body));
            }
        }
    }

    fn run_until(&mut self, deadline: i64) {
        for _ in 0..1_000 {
            let reply = self.in_flight.iter().map(|(due, _, _)| *due).min();
            let wake = self.engine.next_wake_ms().map(|at| at.max(self.now));
            let Some(next) = reply.into_iter().chain(wake).min().filter(|next| *next <= deadline) else { break };
            self.now = next;
            match self.in_flight.iter().position(|(due, _, _)| *due <= next) {
                Some(at) => {
                    let (_, id, body) = self.in_flight.remove(at);
                    self.last_answer = next;
                    self.step(Input::Http { id, result: HttpResult::Answered { status: 200, body, next_key: None, continues_without_key: false } });
                }
                None => self.step(Input::Tick),
            }
        }
        self.now = deadline;
    }
}

fn cancel_all_resting(count: usize) -> Timeline {
    let mut clocked = Clocked::live(count);
    clocked.step(Input::Command(Command::QueryAccount { request: 1, target: target(), query: AccountQuery::OpenOrders }));
    let click = START_MS + BROKER_ROUND_TRIP_MS + INTENT_ROUND_TRIP_MS;
    clocked.run_until(click);
    for index in 0..count {
        let key = IdempotencyKey::parse(&format!("cancel-{index:02}-aaaaaaaaaaaaaaaaaaaaaaaa")).unwrap();
        let command = OrderCommand::Cancel { target: target(), symbol: SymbolCode::parse("005930").unwrap(), original_order_no: OrderNo::parse(&number(index)).unwrap(), quantity: None };
        clocked.step(Input::Command(Command::PlaceOrder { key, command, confirm_high_value: false }));
    }
    clocked.run_until(click + 5_000);
    Timeline {
        cancels_sent_after_click_ms: clocked.sends.iter().filter(|(_, api)| api == "kt10003").map(|(at, _)| at - click).collect(),
        lookups_after_the_listing: clocked.sends.iter().filter(|(_, api)| api == "ka10075").count() - 1,
        last_answer_after_listing_asked_ms: clocked.last_answer - START_MS,
    }
}

#[test]
fn ten_resting_orders_are_cancelled_five_at_once_and_five_when_the_write_window_reopens() {
    assert_eq!(cancel_all_resting(10), Timeline { cancels_sent_after_click_ms: [[0; 5], [1_050; 5]].concat(), lookups_after_the_listing: 0, last_answer_after_listing_asked_ms: 1_350 });
}

#[test]
fn five_resting_orders_are_cancelled_within_one_write_window() {
    assert_eq!(cancel_all_resting(5), Timeline { cancels_sent_after_click_ms: vec![0; 5], lookups_after_the_listing: 0, last_answer_after_listing_asked_ms: 300 });
}
