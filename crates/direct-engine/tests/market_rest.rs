use browser_contract::{BarsPage, Fundamentals, OrderBook, Period, ProgramTradeTimeline, SymbolDaySummary, TradeTape, Venue};
use contract::Broker;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::BrokerAccountNo;
use contract::secret::SecretText;
use direct_engine::{Command, Engine, EngineEvent, HttpCall, HttpResult, Input, MarketQuery, MarketQueryError, MarketQueryOutcome, Output};
use domain::{KstDate, KstTime, TimeOfDay};
use serde::de::DeserializeOwned;

const IP_8050_BODY: &str = r#"{"return_code":3,"return_msg":"지정단말기 인증에 실패했습니다[8050:지정단말기 인증실패]"}"#;

fn key_id(n: u8) -> BrokerKeyFingerprint {
    BrokerKeyFingerprint::from_bytes([n; 32])
}

fn broker_key(n: u8) -> BrokerKey {
    BrokerKey {
        broker: Broker::Kiwoom,
        label: format!("키{n}"),
        app_key: SecretText::new(format!("APPKEY-{n}")),
        app_secret: SecretText::new(format!("APPSECRET-{n}")),
        hts_id: None,
        account_no: Some(BrokerAccountNo::parse(&format!("5000000{n}")).unwrap()),
    }
}

fn kst_ms(y: i32, m: u8, d: u8, hh: u32, mm: u32, ss: u32) -> i64 {
    let date = KstDate::new(y, m, d).unwrap();
    let time = TimeOfDay::hms(hh, mm, ss).unwrap();
    KstTime::from_kst_civil(date, time).unix() * 1000
}

fn answer(body: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: None, continues_without_key: false }
}

fn answer_next(body: &str, next: &str) -> HttpResult {
    HttpResult::Answered { status: 200, body: body.to_owned(), next_key: Some(next.to_owned()), continues_without_key: false }
}

fn http_calls(outputs: &[Output]) -> Vec<HttpCall> {
    outputs.iter().filter_map(|output| if let Output::Http(call) = output { Some(call.clone()) } else { None }).collect()
}

fn market_results(outputs: &[Output]) -> Vec<(u64, MarketQueryOutcome)> {
    outputs
        .iter()
        .filter_map(|output| match output {
            Output::Event(EngineEvent::MarketQueryResult { request, outcome }) => Some((*request, outcome.clone())),
            _ => None,
        })
        .collect()
}

fn ok_dto<T: DeserializeOwned>(outputs: &[Output], expected_request: u64) -> T {
    let results = market_results(outputs);
    let [(request, MarketQueryOutcome::Ok { json })] = results.as_slice() else { panic!("{outputs:?}") };
    assert_eq!(*request, expected_request);
    serde_json::from_str(json).unwrap()
}

struct Rig {
    engine: Engine,
    now_ms: i64,
}

impl Rig {
    fn at(now_ms: i64) -> Rig {
        Rig { engine: Engine::new(now_ms), now_ms }
    }

    fn add_authed_key(&mut self, n: u8) {
        let out = self.engine.step(self.now_ms, Input::Command(Command::AddKey { id: key_id(n), key: broker_key(n) }));
        let token_call = http_calls(&out).into_iter().find(|c| c.api_id == "au10001").unwrap();
        let token_body = format!(
            r#"{{"expires_dt":"20991231235959","token_type":"bearer","token":"TOKEN-{n}","return_code":0,"return_msg":"정상적으로 처리되었습니다"}}"#
        );
        self.engine.step(self.now_ms, Input::Http { id: token_call.id, result: answer(&token_body) });
    }

    fn query(&mut self, request: u64, query: MarketQuery) -> Vec<Output> {
        self.engine.step(self.now_ms, Input::Command(Command::QueryMarket { request, query }))
    }

    fn cancel(&mut self, request: u64) -> Vec<Output> {
        self.engine.step(self.now_ms, Input::Command(Command::CancelMarketQuery { request }))
    }

    fn reply(&mut self, call_id: u64, result: HttpResult) -> Vec<Output> {
        self.engine.step(self.now_ms, Input::Http { id: call_id, result })
    }

    fn tick_at(&mut self, at_ms: i64) -> Vec<Output> {
        self.now_ms = at_ms;
        self.engine.step(self.now_ms, Input::Tick)
    }
}

fn order_book_json() -> String {
    let mut map = serde_json::Map::new();
    map.insert("return_code".into(), 0.into());
    map.insert("return_msg".into(), "".into());
    map.insert("bid_req_base_tm".into(), "093005".into());
    map.insert("tot_sel_req".into(), "1200".into());
    map.insert("tot_buy_req".into(), "1500".into());
    map.insert("ovt_sel_req".into(), "10".into());
    map.insert("ovt_buy_req".into(), "20".into());
    map.insert("exp_cntr_pric".into(), "71000".into());
    map.insert("exp_cntr_qty".into(), "50".into());
    for rank in 1..=10usize {
        let (sp, sq, bp, bq) = if rank == 1 {
            ("sel_fpr_bid".to_owned(), "sel_fpr_req".to_owned(), "buy_fpr_bid".to_owned(), "buy_fpr_req".to_owned())
        } else {
            (format!("sel_{rank}th_pre_bid"), format!("sel_{rank}th_pre_req"), format!("buy_{rank}th_pre_bid"), format!("buy_{rank}th_pre_req"))
        };
        if rank == 1 {
            map.insert(sp, "+71100".into());
            map.insert(sq, "300".into());
            map.insert(bp, "+71000".into());
            map.insert(bq, "400".into());
        } else {
            map.insert(sp, "".into());
            map.insert(sq, "".into());
            map.insert(bp, "".into());
            map.insert(bq, "".into());
        }
    }
    serde_json::Value::Object(map).to_string()
}

#[test]
fn today_queries_return_valid_browser_contract_dtos() {
    let monday_morning = kst_ms(2026, 11, 9, 9, 30, 30);
    let mut rig = Rig::at(monday_morning);
    rig.add_authed_key(1);

    let out = rig.query(1, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 100 });
    let call = http_calls(&out).pop().unwrap();
    assert_eq!(call.api_id, "ka10080");
    assert_eq!(call.path, "/api/dostk/chart");
    let bars_body = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "stk_min_pole_chart_qry": [
            { "cntr_tm": "20261109093000", "open_pric": "+71100", "high_pric": "+71200", "low_pric": "+71000", "cur_prc": "+71150", "trde_qty": "250" },
            { "cntr_tm": "20261109092900", "open_pric": "+71000", "high_pric": "+71100", "low_pric": "+70900", "cur_prc": "+71100", "trde_qty": "500" }
        ]
    })
    .to_string();
    let res = rig.reply(call.id, answer(&bars_body));
    let page: BarsPage = ok_dto(&res, 1);
    assert_eq!(page.symbol.0, "005930");
    assert_eq!(page.venue, Some(Venue::Combined));
    assert_eq!(page.period, Period::M1);
    assert_eq!(page.bars.len(), 1);
    assert_eq!(page.bars[0].c, 71100.0);
    assert!(page.current.is_some());
    assert_eq!(page.current.unwrap().c, 71150.0);
    assert_eq!(page.next_before, None);

    let out = rig.query(2, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Krx });
    let call = http_calls(&out).pop().unwrap();
    assert_eq!(call.api_id, "ka10004");
    let res = rig.reply(call.id, answer(&order_book_json()));
    let book: OrderBook = ok_dto(&res, 2);
    assert_eq!(book.symbol.0, "005930");
    assert_eq!(book.asks[0].price, 71100);
    assert_eq!(book.bids[0].price, 71000);
    assert_eq!(book.total_ask_quantity, 1200);
    assert_eq!(book.book_time.as_deref(), Some("09:30:05"));

    let out = rig.query(3, MarketQuery::DaySummary { symbol: "005930".into(), venue: Venue::Combined });
    let call = http_calls(&out).pop().unwrap();
    assert_eq!(call.api_id, "ka10095");
    let quote_body = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "atn_stk_infr": [{
            "stk_cd": "005930_AL",
            "cur_prc": "+71200",
            "base_pric": "70500",
            "open_pric": "+70800",
            "high_pric": "+71500",
            "low_pric": "+70700",
            "trde_qty": "123456",
            "trde_prica": "8800",
            "dt": "20261109",
            "cntr_tm": "093005"
        }]
    })
    .to_string();
    let res = rig.reply(call.id, answer(&quote_body));
    let summary: SymbolDaySummary = ok_dto(&res, 3);
    assert_eq!(summary.symbol.0, "005930");
    assert_eq!(summary.venue, Venue::Combined);
    assert_eq!(summary.price, Some(71200.0));
    assert_eq!(summary.previous_close, Some(70500.0));
    assert_eq!(summary.trade_value_won, Some(8_800_000_000));

    let out = rig.query(4, MarketQuery::Fundamentals { symbol: "005930".into() });
    let call = http_calls(&out).pop().unwrap();
    assert_eq!(call.api_id, "ka10001");
    let basic_body = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "stk_cd": "005930_AL",
        "stk_nm": "삼성전자",
        "mac": "4200000",
        "flo_stk": "5969782",
        "per": "14.50",
        "pbr": "1.25",
        "roe": "9.10",
        "eps": "4900",
        "bps": "56800",
        "for_exh_rt": "52.30",
        "crd_rt": "0.18",
        "250hgst": "88800",
        "250lwst": "49900",
        "upl_pric": "91600",
        "lst_pric": "49400"
    })
    .to_string();
    let res = rig.reply(call.id, answer(&basic_body));
    let fund: Fundamentals = ok_dto(&res, 4);
    assert_eq!(fund.symbol.0, "005930");
    assert_eq!(fund.market_cap, Some(420_000_000_000_000));
    assert_eq!(fund.per, Some(14.5));
    assert_eq!(fund.upper_limit, Some(91600));

    let out = rig.query(5, MarketQuery::Trades { symbol: "005930".into(), venue: Venue::Combined, limit: 2, pages: 5, min_amount: 100_000 });
    let call1 = http_calls(&out).pop().unwrap();
    assert_eq!(call1.api_id, "ka10003");
    let page1 = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "cntr_infr": [
            { "tm": "093005", "cur_prc": "+71000", "cntr_trde_qty": "+1", "cntr_str": "105.00", "stex_tp": "KRX" },
            { "tm": "093004", "cur_prc": "+71000", "cntr_trde_qty": "+2", "cntr_str": "106.50", "stex_tp": "KRX" }
        ]
    })
    .to_string();
    let out2 = rig.reply(call1.id, answer_next(&page1, "TR-P2"));
    let call2 = http_calls(&out2).pop().unwrap();
    assert_eq!(call2.continue_key.as_deref(), Some("TR-P2"));
    let page2 = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "cntr_infr": [
            { "tm": "093003", "cur_prc": "+70900", "cntr_trde_qty": "-3", "cntr_str": "104.25", "stex_tp": "NXT" }
        ]
    })
    .to_string();
    let res = rig.reply(call2.id, answer(&page2));
    let tape: TradeTape = ok_dto(&res, 5);
    assert_eq!(tape.symbol.0, "005930");
    assert_eq!(tape.trades.len(), 2);
    assert_eq!(tape.trades[0].time, "09:30:04");
    assert_eq!(tape.trades[0].quantity, 2);
    assert_eq!(tape.trades[1].time, "09:30:03");
    assert_eq!(tape.trades[1].quantity, -3);
    assert_eq!(tape.trades[1].exchange, Some(Venue::Nxt));

    let out = rig.query(6, MarketQuery::ProgramTrades { symbol: "005930".into(), pages: None });
    let today_call = http_calls(&out).pop().unwrap();
    assert_eq!(today_call.api_id, "ka90008");
    assert!(today_call.body.expose().contains("\"date\":\"20261109\""));
    let empty_prog = r#"{"return_code":0,"return_msg":"","stk_tm_prm_trde_trnsn":[]}"#;
    let out_prev = rig.reply(today_call.id, answer(empty_prog));
    let friday_call = http_calls(&out_prev).pop().unwrap();
    assert!(friday_call.body.expose().contains("\"date\":\"20261106\""));
    let friday_prog = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "stk_tm_prm_trde_trnsn": [
            { "tm": "153000", "cur_prc": "+70500", "prm_sell_qty": "100", "prm_buy_qty": "300", "prm_netprps_qty": "+200", "prm_sell_amt": "7", "prm_buy_amt": "21", "prm_netprps_amt": "+14" }
        ]
    })
    .to_string();
    let res = rig.reply(friday_call.id, answer(&friday_prog));
    let timeline: ProgramTradeTimeline = ok_dto(&res, 6);
    assert_eq!(timeline.symbol.0, "005930");
    assert_eq!(timeline.date.as_deref(), Some("20261106"));
    assert_eq!(timeline.points.len(), 1);
    assert_eq!(timeline.points[0].net_amount, 14_000_000);
}

#[test]
fn adr_0035_burst_12_ka10080_never_exceeds_5_in_any_1050ms_window() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let mut sent_times = Vec::new();
    for i in 1..=12u64 {
        let out = rig.query(i, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 10 });
        for call in http_calls(&out) {
            assert_eq!(call.api_id, "ka10080");
            sent_times.push(rig.now_ms - base_ms);
        }
    }
    assert_eq!(sent_times, vec![0, 0, 0, 0, 0]);
    assert_eq!(rig.engine.next_wake_ms(), Some(base_ms + 1_050));

    let early = rig.tick_at(base_ms + 1_049);
    assert!(http_calls(&early).is_empty());

    let wave2 = rig.tick_at(base_ms + 1_050);
    for call in http_calls(&wave2) {
        assert_eq!(call.api_id, "ka10080");
        sent_times.push(rig.now_ms - base_ms);
    }
    assert_eq!(sent_times.len(), 10);
    assert_eq!(&sent_times[5..10], &[1_050, 1_050, 1_050, 1_050, 1_050]);
    assert_eq!(rig.engine.next_wake_ms(), Some(base_ms + 2_100));

    let wave3 = rig.tick_at(base_ms + 2_100);
    for call in http_calls(&wave3) {
        assert_eq!(call.api_id, "ka10080");
        sent_times.push(rig.now_ms - base_ms);
    }
    assert_eq!(sent_times.len(), 12);
    assert_eq!(&sent_times[10..12], &[2_100, 2_100]);

    for &t in &sent_times {
        let count_in_window = sent_times.iter().filter(|&&x| x >= t && x < t + 1_050).count();
        assert!(count_in_window <= 5, "window starting at {t} had {count_in_window} sends");
    }
}

#[test]
fn cross_tr_is_non_blocking_while_ka10080_is_full() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    for i in 1..=6u64 {
        let out = rig.query(i, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 10 });
        if i <= 5 {
            assert_eq!(http_calls(&out).len(), 1);
        } else {
            assert!(http_calls(&out).is_empty());
        }
    }

    let book_out = rig.query(100, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
    let book_calls = http_calls(&book_out);
    assert_eq!(book_calls.len(), 1);
    assert_eq!(book_calls[0].api_id, "ka10004");
}

#[test]
fn priority_lanes_reserve_two_slots_for_screen_and_preempt_screen_bulk() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let mut page1_calls = Vec::new();
    for i in 1..=3u64 {
        let out = rig.query(i, MarketQuery::Trades { symbol: "005930".into(), venue: Venue::Combined, limit: 100, pages: 5, min_amount: 0 });
        page1_calls.push(http_calls(&out).pop().unwrap());
    }
    assert_eq!(page1_calls.len(), 3);

    let one_trade = r#"{"return_code":0,"return_msg":"","cntr_infr":[{"tm":"100000","cur_prc":"+71000","cntr_trde_qty":"+1","cntr_str":"100.00","stex_tp":"KRX"}]}"#;
    let bulk_out = rig.reply(page1_calls[0].id, answer_next(one_trade, "P2"));
    assert!(http_calls(&bulk_out).is_empty());

    let screen4 = rig.query(4, MarketQuery::Trades { symbol: "000660".into(), venue: Venue::Combined, limit: 100, pages: 1, min_amount: 0 });
    let screen5 = rig.query(5, MarketQuery::Trades { symbol: "035420".into(), venue: Venue::Combined, limit: 100, pages: 1, min_amount: 0 });
    assert_eq!(http_calls(&screen4).len(), 1);
    assert_eq!(http_calls(&screen5).len(), 1);

    let queued_screen = rig.query(6, MarketQuery::Trades { symbol: "005380".into(), venue: Venue::Combined, limit: 100, pages: 1, min_amount: 0 });
    assert!(http_calls(&queued_screen).is_empty());

    let next_wave = rig.tick_at(base_ms + 1_050);
    let calls = http_calls(&next_wave);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].continue_key, None);
    assert!(calls[0].body.expose().contains("005380"));
    assert_eq!(calls[1].continue_key.as_deref(), Some("P2"));
}

#[test]
fn rate_limit_429_shrinks_window_and_fails_after_third_429() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let rate_body = r#"{"return_code":5,"return_msg":"허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=3, API ID=ka10004]"}"#;
    let out1 = rig.query(1, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
    let call1 = http_calls(&out1).pop().unwrap();

    let after_429_1 = rig.reply(call1.id, HttpResult::Answered { status: 429, body: rate_body.to_owned(), next_key: None, continues_without_key: false });
    assert!(http_calls(&after_429_1).is_empty());
    assert!(market_results(&after_429_1).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(base_ms + 1_050));

    for i in 2..=5u64 {
        let extra = rig.query(i, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
        assert!(http_calls(&extra).is_empty());
    }

    let wave2 = rig.tick_at(base_ms + 1_050);
    let calls2 = http_calls(&wave2);
    assert_eq!(calls2.len(), 3);
    let retry1 = &calls2[0];

    let after_429_2 = rig.reply(retry1.id, HttpResult::Answered { status: 429, body: rate_body.to_owned(), next_key: None, continues_without_key: false });
    assert!(http_calls(&after_429_2).is_empty());
    assert!(market_results(&after_429_2).is_empty());

    let wave3 = rig.tick_at(base_ms + 2_100);
    let calls3 = http_calls(&wave3);
    assert_eq!(calls3.len(), 3);
    let retry2 = &calls3[0];

    let after_429_3 = rig.reply(retry2.id, HttpResult::Answered { status: 429, body: rate_body.to_owned(), next_key: None, continues_without_key: false });
    assert!(http_calls(&after_429_3).is_empty());
    assert_eq!(market_results(&after_429_3), vec![(1, MarketQueryOutcome::Err { reason: MarketQueryError::RateLimited })]);
}

#[test]
fn two_keys_spread_up_to_ten_sends_per_window_with_five_per_key() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);
    rig.add_authed_key(2);

    let mut per_token = std::collections::BTreeMap::<String, usize>::new();
    let mut immediate = 0usize;
    for i in 1..=12u64 {
        let out = rig.query(i, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
        for call in http_calls(&out) {
            immediate += 1;
            let token = call.token.unwrap().expose().to_owned();
            *per_token.entry(token).or_default() += 1;
        }
    }
    assert_eq!(immediate, 10);
    assert_eq!(per_token.get("TOKEN-1"), Some(&5));
    assert_eq!(per_token.get("TOKEN-2"), Some(&5));

    let next_wave = rig.tick_at(base_ms + 1_050);
    assert_eq!(http_calls(&next_wave).len(), 2);
}

#[test]
fn disconnected_ip_rejected_and_cancelled_queries_terminate_cleanly() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);

    let no_key = rig.query(1, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
    assert_eq!(market_results(&no_key), vec![(1, MarketQueryOutcome::Err { reason: MarketQueryError::NotConnected })]);

    rig.add_authed_key(1);
    let mut calls = Vec::new();
    for i in 10..=16u64 {
        let out = rig.query(i, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
        calls.extend(http_calls(&out));
    }
    assert_eq!(calls.len(), 5);

    let cancelled_queued = rig.cancel(16);
    assert_eq!(market_results(&cancelled_queued), vec![(16, MarketQueryOutcome::Err { reason: MarketQueryError::Cancelled })]);

    let cancelled_inflight = rig.cancel(11);
    assert_eq!(market_results(&cancelled_inflight), vec![(11, MarketQueryOutcome::Err { reason: MarketQueryError::Cancelled })]);
    let late_reply = rig.reply(calls[1].id, answer(&order_book_json()));
    assert!(market_results(&late_reply).is_empty());

    let ip_fail = rig.reply(calls[0].id, HttpResult::Answered { status: 200, body: IP_8050_BODY.to_owned(), next_key: None, continues_without_key: false });
    let results: std::collections::BTreeMap<u64, MarketQueryOutcome> = market_results(&ip_fail).into_iter().collect();
    assert_eq!(results.get(&10), Some(&MarketQueryOutcome::Err { reason: MarketQueryError::NotConnected }));
    assert_eq!(results.get(&12), Some(&MarketQueryOutcome::Err { reason: MarketQueryError::NotConnected }));
    assert_eq!(results.get(&13), Some(&MarketQueryOutcome::Err { reason: MarketQueryError::NotConnected }));
    assert_eq!(results.get(&14), Some(&MarketQueryOutcome::Err { reason: MarketQueryError::NotConnected }));
    assert_eq!(results.get(&15), Some(&MarketQueryOutcome::Err { reason: MarketQueryError::NotConnected }));
    assert!(!results.contains_key(&11));
    assert!(!results.contains_key(&16));
}
