use browser_contract::{
    BarsPage, Broker as ContractBroker, DayHistory, ForeignHoldingDay, Fundamentals, InvestorDayHistory, InvestorNetSharesDay, InvestorUnit, KiwoomThemeList, KiwoomThemeMembers,
    OrderBook, Period, ProgramTradeTimeline, RangeCoverage, SymbolDaySummary, SymbolKrxClose, TradeTape, Venue,
};
use contract::Broker;
use contract::envelope::{BrokerKey, BrokerKeyFingerprint};
use contract::gateway::BrokerAccountNo;
use contract::secret::SecretText;
use direct_engine::call::FailStage;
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

    let out = rig.query(1, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 100, regular_hours: false });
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

    let out = rig.query(6, MarketQuery::ProgramTrades { symbol: "005930".into(), pages: None, cursor: None });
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
fn adr_0035_burst_12_ka10080_never_exceeds_3_in_any_1050ms_window() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let mut sent_times = Vec::new();
    for i in 1..=12u64 {
        let symbol = format!("{:06}", 5930 + i);
        let out = rig.query(i, MarketQuery::Bars { symbol, venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 10, regular_hours: false });
        for call in http_calls(&out) {
            assert_eq!(call.api_id, "ka10080");
            sent_times.push(rig.now_ms - base_ms);
        }
    }
    assert_eq!(sent_times, vec![0, 0, 0]);
    assert_eq!(rig.engine.next_wake_ms(), Some(base_ms + 1_050));

    let early = rig.tick_at(base_ms + 1_049);
    assert!(http_calls(&early).is_empty());

    for wave in 1..=3u64 {
        let out = rig.tick_at(base_ms + (wave as i64) * 1_050);
        for call in http_calls(&out) {
            assert_eq!(call.api_id, "ka10080");
            sent_times.push(rig.now_ms - base_ms);
        }
    }
    assert_eq!(sent_times, vec![0, 0, 0, 1_050, 1_050, 1_050, 2_100, 2_100, 2_100, 3_150, 3_150, 3_150]);

    for &t in &sent_times {
        let count_in_window = sent_times.iter().filter(|&&x| x >= t && x < t + 1_050).count();
        assert!(count_in_window <= 3, "window starting at {t} had {count_in_window} sends");
    }
}

#[test]
fn cross_tr_is_non_blocking_while_ka10080_is_full() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    for i in 1..=4u64 {
        let symbol = format!("{:06}", 5930 + i);
        let out = rig.query(i, MarketQuery::Bars { symbol, venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 10, regular_hours: false });
        if i <= 3 {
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
fn two_keys_spread_up_to_six_sends_per_window_with_three_per_key_for_order_book() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);
    rig.add_authed_key(2);

    let mut per_token = std::collections::BTreeMap::<String, usize>::new();
    let mut immediate = 0usize;
    for i in 1..=8u64 {
        let out = rig.query(i, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
        for call in http_calls(&out) {
            immediate += 1;
            let token = call.token.unwrap().expose().to_owned();
            *per_token.entry(token).or_default() += 1;
        }
    }
    assert_eq!(immediate, 6);
    assert_eq!(per_token.get("TOKEN-1"), Some(&3));
    assert_eq!(per_token.get("TOKEN-2"), Some(&3));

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
    assert_eq!(calls.len(), 3);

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

#[test]
fn past_minute_bars_use_cursor_cache_and_return_beyond_direct_range_past_origin() {
    let base_ms = kst_ms(2026, 11, 9, 10, 1, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let out1 = rig.query(1, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 2, regular_hours: false });
    let call1 = http_calls(&out1).pop().unwrap();
    assert_eq!(call1.api_id, "ka10080");
    assert_eq!(call1.continue_key, None);
    let p1 = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "stk_min_pole_chart_qry": [
            { "cntr_tm": "20261109095900", "open_pric": "71000", "high_pric": "71100", "low_pric": "70900", "cur_prc": "71050", "trde_qty": "100" },
            { "cntr_tm": "20261109095800", "open_pric": "70900", "high_pric": "71000", "low_pric": "70800", "cur_prc": "71000", "trde_qty": "200" }
        ]
    })
    .to_string();
    let res1 = rig.reply(call1.id, answer_next(&p1, "MIN-C2"));
    let page1: BarsPage = ok_dto(&res1, 1);
    assert_eq!(page1.bars.len(), 2);
    let next_before = page1.next_before.unwrap().0;
    assert_eq!(next_before, page1.bars[0].t.0);

    let out2 = rig.query(2, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(next_before), limit: 2, regular_hours: false });
    let call2 = http_calls(&out2).pop().unwrap();
    assert_eq!(call2.api_id, "ka10080");
    assert_eq!(call2.continue_key.as_deref(), Some("MIN-C2"));
    let p2 = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "stk_min_pole_chart_qry": [
            { "cntr_tm": "20261109095700", "open_pric": "70800", "high_pric": "70900", "low_pric": "70700", "cur_prc": "70900", "trde_qty": "150" },
            { "cntr_tm": "20261109095600", "open_pric": "70700", "high_pric": "70800", "low_pric": "70600", "cur_prc": "70800", "trde_qty": "120" }
        ]
    })
    .to_string();
    let res2 = rig.reply(call2.id, answer(&p2));
    let page2: BarsPage = ok_dto(&res2, 2);
    assert_eq!(page2.bars.len(), 2);
    assert_eq!(page2.next_before, None);
    let earliest = page2.bars[0].t.0;

    let out3 = rig.query(3, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(earliest), limit: 2, regular_hours: false });
    assert!(http_calls(&out3).is_empty());
    assert_eq!(market_results(&out3), vec![(3, MarketQueryOutcome::Err { reason: MarketQueryError::BeyondDirectRange })]);

    let next_day_after_reset = kst_ms(2026, 11, 10, 7, 46, 0);
    rig.now_ms = next_day_after_reset;
    let out4 = rig.query(4, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(earliest), limit: 2, regular_hours: false });
    let call4 = http_calls(&out4).pop().unwrap();
    assert_eq!(call4.continue_key, None);
}

#[test]
fn daily_weekly_monthly_quarterly_yearly_and_index_bars_match_dtos() {
    let base_ms = kst_ms(2026, 11, 9, 16, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let out_d = rig.query(1, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Krx), period: Period::Day, before: None, limit: 10, regular_hours: false });
    let call_d = http_calls(&out_d).pop().unwrap();
    assert_eq!(call_d.api_id, "ka10081");
    let body_d = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "stk_dt_pole_chart_qry": [{ "dt": "20261106", "open_pric": "70000", "high_pric": "71000", "low_pric": "69500", "cur_prc": "70500", "trde_qty": "1000" }]
    })
    .to_string();
    let page_d: BarsPage = ok_dto(&rig.reply(call_d.id, answer(&body_d)), 1);
    assert_eq!(page_d.period, Period::Day);
    assert_eq!(page_d.bars.len(), 1);

    let out_w = rig.query(2, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::Week, before: None, limit: 10, regular_hours: false });
    let call_w = http_calls(&out_w).pop().unwrap();
    assert_eq!(call_w.api_id, "ka10082");
    let body_w = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "stk_stk_pole_chart_qry": [{ "dt": "20261102", "open_pric": "70000", "high_pric": "72000", "low_pric": "69000", "cur_prc": "71500", "trde_qty": "5000" }]
    })
    .to_string();
    let page_w: BarsPage = ok_dto(&rig.reply(call_w.id, answer(&body_w)), 2);
    assert_eq!(page_w.period, Period::Week);
    assert_eq!(page_w.bars.len(), 1);

    let out_m = rig.query(3, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::Month, before: None, limit: 10, regular_hours: false });
    let call_m = http_calls(&out_m).pop().unwrap();
    assert_eq!(call_m.api_id, "ka10083");
    let body_m = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "stk_mth_pole_chart_qry": [{ "dt": "20261001", "open_pric": "68000", "high_pric": "72000", "low_pric": "67000", "cur_prc": "71000", "trde_qty": "20000" }]
    })
    .to_string();
    let page_m: BarsPage = ok_dto(&rig.reply(call_m.id, answer(&body_m)), 3);
    assert_eq!(page_m.period, Period::Month);
    assert_eq!(page_m.bars.len(), 1);

    let out_q = rig.query(4, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::Quarter, before: None, limit: 2, regular_hours: false });
    let call_q1 = http_calls(&out_q).pop().unwrap();
    assert_eq!(call_q1.api_id, "ka10083");
    let q_p1 = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "stk_mth_pole_chart_qry": [
            { "dt": "20260901", "open_pric": "72000", "high_pric": "75000", "low_pric": "71000", "cur_prc": "74000", "trde_qty": "300" },
            { "dt": "20260803", "open_pric": "70000", "high_pric": "73000", "low_pric": "69000", "cur_prc": "72000", "trde_qty": "200" }
        ]
    })
    .to_string();
    let out_q2 = rig.reply(call_q1.id, answer_next(&q_p1, "MQ-2"));
    assert!(http_calls(&out_q2).is_empty());
    let call_q2 = http_calls(&rig.tick_at(rig.now_ms + 1_050)).pop().unwrap();
    assert_eq!(call_q2.api_id, "ka10083");
    assert_eq!(call_q2.continue_key.as_deref(), Some("MQ-2"));
    let q_p2 = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "stk_mth_pole_chart_qry": [
            { "dt": "20260701", "open_pric": "68000", "high_pric": "71000", "low_pric": "66000", "cur_prc": "70000", "trde_qty": "100" }
        ]
    })
    .to_string();
    let page_q: BarsPage = ok_dto(&rig.reply(call_q2.id, answer(&q_p2)), 4);
    assert_eq!(page_q.period, Period::Quarter);
    assert_eq!(page_q.bars.len(), 1);
    assert_eq!(page_q.bars[0].o, 68000.0);
    assert_eq!(page_q.bars[0].h, 75000.0);
    assert_eq!(page_q.bars[0].l, 66000.0);
    assert_eq!(page_q.bars[0].c, 74000.0);
    assert_eq!(page_q.bars[0].v, 600);

    let out_y = rig.query(5, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::Year, before: None, limit: 10, regular_hours: false });
    let call_y = http_calls(&out_y).pop().unwrap();
    assert_eq!(call_y.api_id, "ka10094");
    let body_y = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "stk_yr_pole_chart_qry": [{ "dt": "20250102", "open_pric": "55000", "high_pric": "85000", "low_pric": "50000", "cur_prc": "70000", "trde_qty": "100000" }]
    })
    .to_string();
    let page_y: BarsPage = ok_dto(&rig.reply(call_y.id, answer(&body_y)), 5);
    assert_eq!(page_y.period, Period::Year);
    assert_eq!(page_y.bars.len(), 1);

    let bad_idx = rig.query(6, MarketQuery::Bars { symbol: "IDX:001".into(), venue: Some(Venue::Krx), period: Period::Day, before: None, limit: 10, regular_hours: false });
    assert_eq!(market_results(&bad_idx), vec![(6, MarketQueryOutcome::Err { reason: MarketQueryError::InvalidRequest })]);

    let out_idx = rig.query(7, MarketQuery::Bars { symbol: "IDX:001".into(), venue: None, period: Period::Day, before: None, limit: 10, regular_hours: false });
    let call_idx = http_calls(&out_idx).pop().unwrap();
    assert_eq!(call_idx.api_id, "ka20006");
    let body_idx = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "inds_dt_pole_qry": [{ "dt": "20261106", "open_pric": "260050", "high_pric": "262000", "low_pric": "259000", "cur_prc": "261525", "trde_qty": "400000" }]
    })
    .to_string();
    let page_idx: BarsPage = ok_dto(&rig.reply(call_idx.id, answer(&body_idx)), 7);
    assert_eq!(page_idx.symbol.0, "IDX:001");
    assert_eq!(page_idx.venue, None);
    assert_eq!(page_idx.bars.len(), 1);
    assert_eq!(page_idx.bars[0].c, 2615.25);
}

#[test]
fn foreign_holdings_investor_days_and_net_shares_walk_and_mark_intraday_estimated() {
    let intraday_ms = kst_ms(2026, 11, 9, 11, 0, 0);
    let mut rig = Rig::at(intraday_ms);
    rig.add_authed_key(1);

    let out_fh = rig.query(1, MarketQuery::ForeignHoldings { symbol: "005930".into(), from: "2026-11-05".into(), to: "2026-11-09".into() });
    let fh_call1 = http_calls(&out_fh).pop().unwrap();
    assert_eq!(fh_call1.api_id, "ka10008");
    let fh_p1 = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "stk_frgnr": [{ "dt": "20261109", "poss_stkcnt": "3100000", "wght": "52.10" }]
    })
    .to_string();
    let out_fh2 = rig.reply(fh_call1.id, answer_next(&fh_p1, "FH-2"));
    let fh_call2 = http_calls(&out_fh2).pop().unwrap();
    assert_eq!(fh_call2.continue_key.as_deref(), Some("FH-2"));
    let fh_p2 = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "stk_frgnr": [{ "dt": "20261106", "poss_stkcnt": "3090000", "wght": "51.90" }]
    })
    .to_string();
    let fh: DayHistory<ForeignHoldingDay> = ok_dto(&rig.reply(fh_call2.id, answer(&fh_p2)), 1);
    assert_eq!(fh.symbol.0, "005930");
    assert_eq!(fh.source, ContractBroker::Kiwoom);
    assert_eq!(fh.days.len(), 2);
    assert_eq!(fh.days[0].day.0, KstDate::new(2026, 11, 6).unwrap());
    assert_eq!(fh.coverage, RangeCoverage::KiwoomStartsLater { first_day: browser_contract::KstDate(KstDate::new(2026, 11, 6).unwrap()) });

    let inv_row = |dt: &str| {
        serde_json::json!({
            "dt": dt,
            "cur_prc": "71000",
            "flu_rt": "120",
            "acc_trde_qty": "10000",
            "acc_trde_prica": "710",
            "ind_invsr": "-500",
            "frgnr_invsr": "+300",
            "orgn": "+200",
            "fnnc_invt": "+100",
            "insrnc": "0",
            "invtrt": "+50",
            "etc_fnnc": "0",
            "bank": "0",
            "penfnd_etc": "+50",
            "samo_fund": "0",
            "natn": "0",
            "etc_corp": "0",
            "natfor": "0"
        })
    };
    let inv_body = serde_json::json!({ "return_code": 0, "return_msg": "", "stk_invsr_orgn": [inv_row("20261109"), inv_row("20261106")] }).to_string();

    let out_id = rig.query(2, MarketQuery::InvestorDays { symbol: "005930".into(), from: "2026-11-06".into(), to: "2026-11-09".into(), unit: InvestorUnit::Amount });
    let id_call = http_calls(&out_id).pop().unwrap();
    assert_eq!(id_call.api_id, "ka10059");
    assert!(id_call.body.expose().contains("\"amt_qty_tp\":\"1\""));
    let inv_days: InvestorDayHistory = ok_dto(&rig.reply(id_call.id, answer(&inv_body)), 2);
    assert_eq!(inv_days.unit, InvestorUnit::Amount);
    assert_eq!(inv_days.history.days.len(), 2);
    assert_eq!(inv_days.history.coverage, RangeCoverage::WholeRange);
    assert_eq!(inv_days.history.estimated_days, Some(vec![browser_contract::KstDate(KstDate::new(2026, 11, 9).unwrap())]));

    let out_ns = rig.query(3, MarketQuery::InvestorNetShares { symbol: "005930".into(), from: "2026-11-06".into(), to: "2026-11-09".into() });
    let ns_call = http_calls(&out_ns).pop().unwrap();
    assert_eq!(ns_call.api_id, "ka10059");
    assert!(ns_call.body.expose().contains("\"amt_qty_tp\":\"2\""));
    let net_shares: DayHistory<InvestorNetSharesDay> = ok_dto(&rig.reply(ns_call.id, answer(&inv_body)), 3);
    assert_eq!(net_shares.days.len(), 2);
    assert_eq!(net_shares.days[1].foreign, 300);
    assert_eq!(net_shares.estimated_days, None);

    rig.now_ms = kst_ms(2026, 11, 9, 16, 0, 0);
    let out_after = rig.query(4, MarketQuery::InvestorDays { symbol: "005930".into(), from: "2026-11-06".into(), to: "2026-11-09".into(), unit: InvestorUnit::Shares });
    let after_call = http_calls(&out_after).pop().unwrap();
    let after_days: InvestorDayHistory = ok_dto(&rig.reply(after_call.id, answer(&inv_body)), 4);
    assert_eq!(after_days.unit, InvestorUnit::Shares);
    assert_eq!(after_days.history.estimated_days, None);
}

#[test]
fn kiwoom_themes_and_members_dedupe_pages_and_reject_continues_without_key() {
    let base_ms = kst_ms(2026, 11, 9, 10, 30, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let out1 = rig.query(1, MarketQuery::KiwoomThemes { period_days: 5, venue: Venue::Combined });
    let c1 = http_calls(&out1).pop().unwrap();
    assert_eq!(c1.api_id, "ka90001");
    let tp1 = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "thema_grp": [
            { "thema_grp_cd": "101", "thema_nm": "반도체", "stk_num": "20", "flu_rt": "+3.50", "rising_stk_num": "15", "fall_stk_num": "5", "dt_prft_rt": "+6.10", "main_stk": "삼성전자, SK하이닉스" }
        ]
    })
    .to_string();
    let out2 = rig.reply(c1.id, answer_next(&tp1, "TH-P2"));
    let c2 = http_calls(&out2).pop().unwrap();
    assert_eq!(c2.continue_key.as_deref(), Some("TH-P2"));
    let tp2 = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "thema_grp": [
            { "thema_grp_cd": "101", "thema_nm": "반도체", "stk_num": "20", "flu_rt": "+3.50", "rising_stk_num": "15", "fall_stk_num": "5", "dt_prft_rt": "+6.10", "main_stk": "삼성전자" },
            { "thema_grp_cd": "102", "thema_nm": "2차전지", "stk_num": "12", "flu_rt": "-1.20", "rising_stk_num": "4", "fall_stk_num": "8", "dt_prft_rt": "-2.00", "main_stk": "LG에너지솔루션" }
        ]
    })
    .to_string();
    let list: KiwoomThemeList = ok_dto(&rig.reply(c2.id, answer(&tp2)), 1);
    assert_eq!(list.period_days, 5);
    assert_eq!(list.pages, 2);
    assert!(list.complete);
    assert_eq!(list.themes.len(), 2);
    assert_eq!(list.themes[0].code, "101");
    assert_eq!(list.themes[1].code, "102");

    let out_m1 = rig.query(2, MarketQuery::KiwoomThemeMembers { code: "101".into(), period_days: 5, venue: Venue::Combined });
    let cm1 = http_calls(&out_m1).pop().unwrap();
    assert_eq!(cm1.api_id, "ka90002");
    let mp1 = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "flu_rt": "+3.50", "dt_prft_rt": "+6.10",
        "thema_comp_stk": [
            { "stk_cd": "005930_AL", "stk_nm": "삼성전자", "cur_prc": "71,000", "flu_sig": "1", "flu_rt": "+29.90", "acc_trde_qty": "10,000", "dt_prft_rt_n": "+5.00" }
        ]
    })
    .to_string();
    let out_m2 = rig.reply(cm1.id, answer_next(&mp1, "TM-P2"));
    let cm2 = http_calls(&out_m2).pop().unwrap();
    let mp2 = serde_json::json!({
        "return_code": 0, "return_msg": "",
        "thema_comp_stk": [
            { "stk_cd": "005930_AL", "stk_nm": "삼성전자", "cur_prc": "71,000", "flu_sig": "1", "flu_rt": "+29.90", "acc_trde_qty": "10,000", "dt_prft_rt_n": "+5.00" },
            { "stk_cd": "000660_AL", "stk_nm": "SK하이닉스", "cur_prc": "200,000", "flu_sig": "2", "flu_rt": "+4.10", "acc_trde_qty": "5,000", "dt_prft_rt_n": "+8.20" }
        ]
    })
    .to_string();
    let members: KiwoomThemeMembers = ok_dto(&rig.reply(cm2.id, answer(&mp2)), 2);
    assert_eq!(members.code, "101");
    assert_eq!(members.pages, 2);
    assert!(members.complete);
    assert_eq!(members.change_rate, Some(3.5));
    assert_eq!(members.members.len(), 2);
    assert_eq!(members.members[0].symbol.0, "005930");
    assert_eq!(members.members[1].symbol.0, "000660");

    let out_bad = rig.query(3, MarketQuery::KiwoomThemes { period_days: 1, venue: Venue::Combined });
    let c_bad = http_calls(&out_bad).pop().unwrap();
    let res_bad = rig.reply(
        c_bad.id,
        HttpResult::Answered { status: 200, body: tp1, next_key: None, continues_without_key: true },
    );
    assert_eq!(market_results(&res_bad), vec![(3, MarketQueryOutcome::Err { reason: MarketQueryError::BrokerUnavailable })]);
}

#[test]
fn cancel_stops_paginating_query_immediately() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let out1 = rig.query(1, MarketQuery::Trades { symbol: "005930".into(), venue: Venue::Combined, limit: 100, pages: 10, min_amount: 0 });
    let call1 = http_calls(&out1).pop().unwrap();
    let page1 = r#"{"return_code":0,"return_msg":"","cntr_infr":[{"tm":"100000","cur_prc":"71000","cntr_trde_qty":"+1","cntr_str":"100.00","stex_tp":"KRX"}]}"#;
    let out2 = rig.reply(call1.id, answer_next(page1, "P2"));
    let call2 = http_calls(&out2).pop().unwrap();

    let cancelled = rig.cancel(1);
    assert_eq!(market_results(&cancelled), vec![(1, MarketQueryOutcome::Err { reason: MarketQueryError::Cancelled })]);

    let after_cancel = rig.reply(call2.id, answer_next(page1, "P3"));
    assert!(http_calls(&after_cancel).is_empty());
    assert!(market_results(&after_cancel).is_empty());
}

#[test]
fn wire_json_schema_matches_contract_and_preserves_http_result_default() {
    let cmd = Input::Command(Command::QueryMarket {
        request: 42,
        query: MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(1_700_000_000), limit: 500, regular_hours: false },
    });
    let cmd_json = serde_json::to_value(&cmd).unwrap();
    assert_eq!(
        cmd_json,
        serde_json::json!({
            "type": "command",
            "value": {
                "type": "query_market",
                "request": 42,
                "query": {
                    "type": "bars",
                    "symbol": "005930",
                    "venue": "combined",
                    "period": "1m",
                    "before": 1_700_000_000,
                    "limit": 500
                }
            }
        })
    );

    let cancel = Input::Command(Command::CancelMarketQuery { request: 42 });
    assert_eq!(
        serde_json::to_value(&cancel).unwrap(),
        serde_json::json!({ "type": "command", "value": { "type": "cancel_market_query", "request": 42 } })
    );

    let ok_ev = Output::Event(EngineEvent::MarketQueryResult { request: 42, outcome: MarketQueryOutcome::Ok { json: "{}".into() } });
    assert_eq!(
        serde_json::to_value(&ok_ev).unwrap(),
        serde_json::json!({
            "type": "event",
            "value": {
                "type": "market_query_result",
                "request": 42,
                "outcome": { "status": "ok", "json": "{}" }
            }
        })
    );

    let err_ev = Output::Event(EngineEvent::MarketQueryResult { request: 42, outcome: MarketQueryOutcome::Err { reason: MarketQueryError::BeyondDirectRange } });
    assert_eq!(
        serde_json::to_value(&err_ev).unwrap(),
        serde_json::json!({
            "type": "event",
            "value": {
                "type": "market_query_result",
                "request": 42,
                "outcome": { "status": "err", "reason": "beyond_direct_range" }
            }
        })
    );

    let legacy_http: HttpResult = serde_json::from_str(r#"{"type":"answered","status":200,"body":"{}"}"#).unwrap();
    assert_eq!(legacy_http, HttpResult::Answered { status: 200, body: "{}".into(), next_key: None, continues_without_key: false });

    let cont_missing: HttpResult = serde_json::from_str(r#"{"type":"answered","status":200,"body":"{}","continuesWithoutKey":true}"#).unwrap();
    assert_eq!(cont_missing, HttpResult::Answered { status: 200, body: "{}".into(), next_key: None, continues_without_key: true });
}

fn minute_bars_json(rows: &[(&str, &str)]) -> String {
    let entries: Vec<serde_json::Value> = rows
        .iter()
        .map(|(tm, close)| {
            serde_json::json!({
                "cntr_tm": tm,
                "open_pric": close,
                "high_pric": close,
                "low_pric": close,
                "cur_prc": close,
                "trde_qty": "100"
            })
        })
        .collect();
    serde_json::json!({ "return_code": 0, "return_msg": "", "stk_min_pole_chart_qry": entries }).to_string()
}

fn empty_order_book_json() -> String {
    let mut map = serde_json::Map::new();
    map.insert("return_code".into(), 0.into());
    map.insert("return_msg".into(), "".into());
    map.insert("bid_req_base_tm".into(), "".into());
    map.insert("tot_sel_req".into(), "".into());
    map.insert("tot_buy_req".into(), "".into());
    map.insert("ovt_sel_req".into(), "".into());
    map.insert("ovt_buy_req".into(), "".into());
    map.insert("exp_cntr_pric".into(), "".into());
    map.insert("exp_cntr_qty".into(), "".into());
    for rank in 1..=10usize {
        let (sp, sq, bp, bq) = if rank == 1 {
            ("sel_fpr_bid".to_owned(), "sel_fpr_req".to_owned(), "buy_fpr_bid".to_owned(), "buy_fpr_req".to_owned())
        } else {
            (format!("sel_{rank}th_pre_bid"), format!("sel_{rank}th_pre_req"), format!("buy_{rank}th_pre_bid"), format!("buy_{rank}th_pre_req"))
        };
        map.insert(sp, "".into());
        map.insert(sq, "".into());
        map.insert(bp, "".into());
        map.insert(bq, "".into());
    }
    serde_json::Value::Object(map).to_string()
}

#[test]
fn latest_minute_page_keeps_the_bar_that_just_closed_while_it_waits_for_late_trades() {
    let mut rig = Rig::at(kst_ms(2026, 11, 9, 10, 1, 1));
    rig.add_authed_key(1);
    let query = |before| MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before, limit: 10, regular_hours: false };
    let body = minute_bars_json(&[("20261109100100", "71200"), ("20261109100000", "71100"), ("20261109095900", "71000")]);

    let call = http_calls(&rig.query(1, query(None))).pop().unwrap();
    let during_grace: BarsPage = ok_dto(&rig.reply(call.id, answer(&body)), 1);
    assert_eq!(during_grace.bars.iter().map(|bar| bar.c).collect::<Vec<_>>(), vec![71000.0, 71100.0]);
    assert_eq!(during_grace.current.unwrap().c, 71200.0);

    rig.now_ms += 1_100;
    let call = http_calls(&rig.query(2, query(None))).pop().unwrap();
    let after_grace: BarsPage = ok_dto(&rig.reply(call.id, answer(&body)), 2);
    assert_eq!(after_grace.bars.iter().map(|bar| bar.c).collect::<Vec<_>>(), vec![71000.0, 71100.0]);
}

#[test]
fn concurrent_bars_on_same_series_serialize_reuse_cache_cancel_and_drain() {
    let base_ms = kst_ms(2026, 11, 9, 10, 1, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let out1 = rig.query(1, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 2, regular_hours: false });
    let call1 = http_calls(&out1).pop().unwrap();
    let p1 = minute_bars_json(&[("20261109095900", "71050"), ("20261109095800", "71000")]);
    let page1: BarsPage = ok_dto(&rig.reply(call1.id, answer_next(&p1, "MIN-C2")), 1);
    let before_0958 = page1.next_before.unwrap().0;
    let before_0957 = kst_ms(2026, 11, 9, 9, 57, 0) / 1000;

    let out2 = rig.query(2, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(before_0958), limit: 2, regular_hours: false });
    let call2 = http_calls(&out2).pop().unwrap();
    assert_eq!(call2.continue_key.as_deref(), Some("MIN-C2"));

    let out3 = rig.query(3, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(before_0958), limit: 2, regular_hours: false });
    let out4 = rig.query(4, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(before_0957), limit: 1, regular_hours: false });
    assert!(http_calls(&out3).is_empty());
    assert!(market_results(&out3).is_empty());
    assert!(http_calls(&out4).is_empty());
    assert!(market_results(&out4).is_empty());

    let p2 = minute_bars_json(&[("20261109095700", "70900"), ("20261109095600", "70800")]);
    let res234 = rig.reply(call2.id, answer(&p2));
    assert!(http_calls(&res234).is_empty());
    let results: std::collections::BTreeMap<u64, MarketQueryOutcome> = market_results(&res234).into_iter().collect();
    assert_eq!(results.len(), 3);
    let decode = |req: u64| -> BarsPage {
        let Some(MarketQueryOutcome::Ok { json }) = results.get(&req) else { panic!("missing ok for {req}: {results:?}") };
        serde_json::from_str(json).unwrap()
    };
    let page2 = decode(2);
    let page3 = decode(3);
    let page4 = decode(4);
    assert_eq!(page2.bars.iter().map(|b| b.c).collect::<Vec<_>>(), vec![70800.0, 70900.0]);
    assert_eq!(page3.bars.iter().map(|b| b.c).collect::<Vec<_>>(), vec![70800.0, 70900.0]);
    assert_eq!(page4.bars.iter().map(|b| b.c).collect::<Vec<_>>(), vec![70800.0]);
    assert_eq!(page2.next_before, None);
    assert_eq!(page3.next_before, None);

    rig.now_ms += 1_100;
    let out10 = rig.query(10, MarketQuery::Bars { symbol: "000660".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 2, regular_hours: false });
    let call10 = http_calls(&out10).pop().unwrap();
    let out11 = rig.query(11, MarketQuery::Bars { symbol: "000660".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(before_0958), limit: 2, regular_hours: false });
    assert!(http_calls(&out11).is_empty());
    let res10 = rig.reply(call10.id, answer_next(&p1, "HY-C2"));
    let page10: BarsPage = ok_dto(&res10, 10);
    assert_eq!(page10.bars.len(), 2);
    let call11 = http_calls(&res10).pop().unwrap();
    assert_eq!(call11.continue_key.as_deref(), Some("HY-C2"));
    let page11: BarsPage = ok_dto(&rig.reply(call11.id, answer(&p2)), 11);
    assert_eq!(page11.bars.iter().map(|b| b.c).collect::<Vec<_>>(), vec![70800.0, 70900.0]);

    rig.now_ms += 1_100;
    let out20 = rig.query(20, MarketQuery::Bars { symbol: "035420".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 2, regular_hours: false });
    let call20 = http_calls(&out20).pop().unwrap();
    let out21 = rig.query(21, MarketQuery::Bars { symbol: "035420".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 2, regular_hours: false });
    let out22 = rig.query(22, MarketQuery::Bars { symbol: "035420".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 2, regular_hours: false });
    assert!(http_calls(&out21).is_empty());
    assert!(http_calls(&out22).is_empty());

    let cancel21 = rig.cancel(21);
    assert_eq!(market_results(&cancel21), vec![(21, MarketQueryOutcome::Err { reason: MarketQueryError::Cancelled })]);
    assert!(http_calls(&cancel21).is_empty());

    let cancel20 = rig.cancel(20);
    assert_eq!(market_results(&cancel20), vec![(20, MarketQueryOutcome::Err { reason: MarketQueryError::Cancelled })]);
    let call22 = http_calls(&cancel20).pop().unwrap();
    assert_eq!(call22.api_id, "ka10080");

    let late20 = rig.reply(call20.id, answer(&p1));
    assert!(market_results(&late20).is_empty());
    assert!(http_calls(&late20).is_empty());

    let out23 = rig.query(23, MarketQuery::Bars { symbol: "035420".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 2, regular_hours: false });
    assert!(http_calls(&out23).is_empty());

    let ip_drop = rig.reply(call22.id, HttpResult::Answered { status: 200, body: IP_8050_BODY.to_owned(), next_key: None, continues_without_key: false });
    let dropped: std::collections::BTreeMap<u64, MarketQueryOutcome> = market_results(&ip_drop).into_iter().collect();
    assert_eq!(dropped.get(&22), Some(&MarketQueryOutcome::Err { reason: MarketQueryError::NotConnected }));
    assert_eq!(dropped.get(&23), Some(&MarketQueryOutcome::Err { reason: MarketQueryError::NotConnected }));
}

#[test]
fn bars_0745_rollover_mid_flight_restarts_cleanly_without_writing_stale_page() {
    let before_reset = kst_ms(2026, 11, 9, 7, 44, 0);
    let mut rig = Rig::at(before_reset);
    rig.add_authed_key(1);

    let out1 = rig.query(1, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 2, regular_hours: false });
    let call1 = http_calls(&out1).pop().unwrap();
    let p_latest = minute_bars_json(&[("20261106152000", "71200"), ("20261106151900", "71100")]);
    let page1: BarsPage = ok_dto(&rig.reply(call1.id, answer_next(&p_latest, "OLD-C2")), 1);
    let before_1519 = page1.next_before.unwrap().0;

    rig.now_ms = kst_ms(2026, 11, 9, 7, 44, 50);
    let out2 = rig.query(2, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(before_1519), limit: 2, regular_hours: false });
    let call2 = http_calls(&out2).pop().unwrap();
    assert_eq!(call2.continue_key.as_deref(), Some("OLD-C2"));

    rig.now_ms = kst_ms(2026, 11, 9, 7, 45, 10);
    let p_older = minute_bars_json(&[("20261106151800", "71000"), ("20261106151700", "70900")]);
    let after_rollover = rig.reply(call2.id, answer(&p_older));
    assert!(market_results(&after_rollover).is_empty());
    let call3 = http_calls(&after_rollover).pop().unwrap();
    assert_eq!(call3.continue_key, None);

    let after_fresh_top = rig.reply(call3.id, answer_next(&p_latest, "NEW-C2"));
    assert!(market_results(&after_fresh_top).is_empty());
    let call4 = http_calls(&after_fresh_top).pop().unwrap();
    assert_eq!(call4.continue_key.as_deref(), Some("NEW-C2"));

    let page2: BarsPage = ok_dto(&rig.reply(call4.id, answer(&p_older)), 2);
    assert_eq!(page2.bars.iter().map(|b| b.c).collect::<Vec<_>>(), vec![70900.0, 71000.0]);
    assert_eq!(page2.next_before, None);

    let before_1520 = kst_ms(2026, 11, 9, 7, 45, 10).min(kst_ms(2026, 11, 6, 15, 20, 0)) / 1000;
    let out3 = rig.query(3, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M1, before: Some(before_1520), limit: 3, regular_hours: false });
    assert!(http_calls(&out3).is_empty());
    let page3: BarsPage = ok_dto(&out3, 3);
    assert_eq!(page3.bars.iter().map(|b| b.c).collect::<Vec<_>>(), vec![70900.0, 71000.0, 71100.0]);
}

#[test]
fn a_blank_row_ends_the_bars_after_received_ones_and_means_unknown_symbol_on_the_first_page() {
    let mut rig = Rig::at(kst_ms(2026, 11, 9, 10, 1, 0));
    rig.add_authed_key(1);
    let blank = minute_bars_json(&[("", "")]);
    let bars = |symbol: &str| MarketQuery::Bars { symbol: symbol.into(), venue: Some(Venue::Combined), period: Period::M1, before: None, limit: 500, regular_hours: false };

    let first = http_calls(&rig.query(1, bars("005930"))).pop().unwrap();
    rig.reply(first.id, answer_next(&minute_bars_json(&[("20261106152000", "71200")]), "P2"));
    let older = http_calls(&rig.tick_at(rig.now_ms + 2_000)).pop().unwrap();
    assert_eq!(older.continue_key.as_deref(), Some("P2"));
    let page: BarsPage = ok_dto(&rig.reply(older.id, answer(&blank)), 1);
    assert_eq!((page.bars.len(), page.next_before), (1, None));

    rig.now_ms += 2_000;
    let first = http_calls(&rig.query(2, bars("005935"))).pop().unwrap();
    assert_eq!(market_results(&rig.reply(first.id, answer(&blank))), vec![(2, MarketQueryOutcome::Err { reason: MarketQueryError::UnknownSymbol })]);
}

#[test]
fn nxt_empty_responses_return_unknown_symbol_while_combined_returns_ok() {
    let base_ms = kst_ms(2026, 11, 9, 9, 30, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let empty_summary = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "atn_stk_infr": [{
            "stk_cd": "005935_NX",
            "cur_prc": "",
            "base_pric": "",
            "open_pric": "",
            "high_pric": "",
            "low_pric": "",
            "trde_qty": "",
            "trde_prica": "",
            "dt": "",
            "cntr_tm": ""
        }]
    })
    .to_string();
    let empty_book = empty_order_book_json();
    let empty_trades = r#"{"return_code":0,"return_msg":"","cntr_infr":[]}"#;

    let out_s_nxt = rig.query(1, MarketQuery::DaySummary { symbol: "005935".into(), venue: Venue::Nxt });
    let call_s_nxt = http_calls(&out_s_nxt).pop().unwrap();
    assert_eq!(market_results(&rig.reply(call_s_nxt.id, answer(&empty_summary))), vec![(1, MarketQueryOutcome::Err { reason: MarketQueryError::UnknownSymbol })]);

    let out_b_nxt = rig.query(2, MarketQuery::OrderBook { symbol: "005935".into(), venue: Venue::Nxt });
    let call_b_nxt = http_calls(&out_b_nxt).pop().unwrap();
    assert_eq!(market_results(&rig.reply(call_b_nxt.id, answer(&empty_book))), vec![(2, MarketQueryOutcome::Err { reason: MarketQueryError::UnknownSymbol })]);

    let out_t_nxt = rig.query(3, MarketQuery::Trades { symbol: "005935".into(), venue: Venue::Nxt, limit: 100, pages: 1, min_amount: 0 });
    let call_t_nxt = http_calls(&out_t_nxt).pop().unwrap();
    assert_eq!(market_results(&rig.reply(call_t_nxt.id, answer(empty_trades))), vec![(3, MarketQueryOutcome::Err { reason: MarketQueryError::UnknownSymbol })]);

    let out_s_comb = rig.query(4, MarketQuery::DaySummary { symbol: "005935".into(), venue: Venue::Combined });
    let call_s_comb = http_calls(&out_s_comb).pop().unwrap();
    let summary: SymbolDaySummary = ok_dto(&rig.reply(call_s_comb.id, answer(&empty_summary)), 4);
    assert_eq!(summary.price, None);

    let out_b_comb = rig.query(5, MarketQuery::OrderBook { symbol: "005935".into(), venue: Venue::Combined });
    let call_b_comb = http_calls(&out_b_comb).pop().unwrap();
    let book: OrderBook = ok_dto(&rig.reply(call_b_comb.id, answer(&empty_book)), 5);
    assert!(book.asks.is_empty());
    assert!(book.bids.is_empty());

    let out_t_comb = rig.query(6, MarketQuery::Trades { symbol: "005935".into(), venue: Venue::Combined, limit: 100, pages: 1, min_amount: 0 });
    let call_t_comb = http_calls(&out_t_comb).pop().unwrap();
    let tape: TradeTape = ok_dto(&rig.reply(call_t_comb.id, answer(empty_trades)), 6);
    assert!(tape.trades.is_empty());
}

#[test]
fn multi_key_429_does_not_delay_ready_key_wake_and_dispatches_immediately() {
    let base_ms = kst_ms(2026, 11, 9, 10, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    for i in 1..=3u64 {
        let out = rig.query(i, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
        assert_eq!(http_calls(&out).len(), 1);
    }

    rig.now_ms = base_ms + 200;
    rig.add_authed_key(2);
    let mut key2_calls = Vec::new();
    for i in 4..=6u64 {
        let out = rig.query(i, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
        key2_calls.extend(http_calls(&out));
    }
    assert_eq!(key2_calls.len(), 3);
    assert_eq!(key2_calls[0].token.as_ref().unwrap().expose(), "TOKEN-2");

    let q7 = rig.query(7, MarketQuery::OrderBook { symbol: "005930".into(), venue: Venue::Combined });
    assert!(http_calls(&q7).is_empty());
    assert_eq!(rig.engine.next_wake_ms(), Some(base_ms + 1_050));

    rig.now_ms = base_ms + 1_050;
    let rate_body = r#"{"return_code":5,"return_msg":"허용된 요청 개수를 초과하였습니다[1700:허용된 API 요청 개수를 초과하였습니다. 유량=3, API ID=ka10004]"}"#;
    let after_429 = rig.reply(
        key2_calls[0].id,
        HttpResult::Answered { status: 429, body: rate_body.to_owned(), next_key: None, continues_without_key: false },
    );
    let dispatched = http_calls(&after_429);
    assert_eq!(dispatched.len(), 2);
    assert!(dispatched.iter().all(|c| c.token.as_ref().unwrap().expose() == "TOKEN-1"));
    assert_ne!(rig.engine.next_wake_ms(), Some(base_ms + 1_250));
}

#[test]
fn krx_close_runs_concurrently_with_day_summary_via_ka11081_and_handles_missing_and_errors() {
    let close_ms = kst_ms(2026, 12, 15, 16, 10, 0);
    let mut rig = Rig::at(close_ms);
    rig.add_authed_key(1);

    let out_summary = rig.query(1, MarketQuery::DaySummary { symbol: "005930".into(), venue: Venue::Combined });
    let out_close = rig.query(2, MarketQuery::KrxClose { symbol: "005930".into() });
    let call_summary = http_calls(&out_summary).pop().unwrap();
    let call_close = http_calls(&out_close).pop().unwrap();
    assert_eq!(call_summary.api_id, "ka10095");
    assert_eq!(call_close.api_id, "ka11081");
    assert_eq!(call_close.path, "/api/dostk/chart");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(call_close.body.expose()).unwrap(),
        serde_json::json!({"stk_cd": "005930", "base_dt": "20261215", "upd_stkpc_tp": "1"})
    );

    let summary_body = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "atn_stk_infr": [{
            "stk_cd": "005930_AL",
            "cur_prc": "+172000",
            "base_pric": "170000",
            "open_pric": "+171000",
            "high_pric": "+172500",
            "low_pric": "+170500",
            "trde_qty": "100000",
            "trde_prica": "17150",
            "dt": "20261215",
            "cntr_tm": "161000"
        }]
    })
    .to_string();
    let close_body = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "result_list": [
            {"dt": "20261215", "cur_prc": "-171700"},
            {"dt": "20261214", "cur_prc": "+170000"}
        ]
    })
    .to_string();
    let summary: SymbolDaySummary = ok_dto(&rig.reply(call_summary.id, answer(&summary_body)), 1);
    let close: SymbolKrxClose = ok_dto(&rig.reply(call_close.id, answer(&close_body)), 2);
    assert_eq!(summary.price, Some(172_000.0));
    assert_eq!(close.symbol.0, "005930");
    assert_eq!(close.date, Some(browser_contract::KstDate(KstDate::new(2026, 12, 15).unwrap())));
    assert_eq!(close.price, Some(171_700.0));

    let out_prev = rig.query(3, MarketQuery::KrxClose { symbol: "005930".into() });
    let call_prev = http_calls(&out_prev).pop().unwrap();
    let prev_body = r#"{"return_code":0,"return_msg":"","result_list":[{"dt":"20261214","cur_prc":"+170000"}]}"#;
    let prev: SymbolKrxClose = ok_dto(&rig.reply(call_prev.id, answer(prev_body)), 3);
    assert_eq!(prev.date, Some(browser_contract::KstDate(KstDate::new(2026, 12, 14).unwrap())));
    assert_eq!(prev.price, Some(170_000.0));

    let out_empty = rig.query(4, MarketQuery::KrxClose { symbol: "005935".into() });
    let call_empty = http_calls(&out_empty).pop().unwrap();
    let empty: SymbolKrxClose = ok_dto(&rig.reply(call_empty.id, answer(r#"{"return_code":0,"return_msg":"","result_list":[]}"#)), 4);
    assert_eq!(empty.symbol.0, "005935");
    assert_eq!((empty.date, empty.price), (None, None));

    rig.now_ms += 1_100;
    let out_err = rig.query(5, MarketQuery::KrxClose { symbol: "005930".into() });
    let call_err = http_calls(&out_err).pop().unwrap();
    let failed = rig.reply(call_err.id, HttpResult::Failed { stage: FailStage::AwaitResponse, timed_out: true });
    assert_eq!(market_results(&failed), vec![(5, MarketQueryOutcome::Err { reason: MarketQueryError::BrokerUnavailable })]);

    let out_idx = rig.query(6, MarketQuery::KrxClose { symbol: "IDX:001".into() });
    assert!(http_calls(&out_idx).is_empty());
    assert_eq!(market_results(&out_idx), vec![(6, MarketQueryOutcome::Err { reason: MarketQueryError::InvalidRequest })]);
}

#[test]
fn regular_hours_bars_dispatch_regular_trs_for_combined_and_krx_and_normal_for_nxt() {
    let base_ms = kst_ms(2026, 11, 9, 16, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);
    let mut req_id = 1u64;

    let mut next_call = |rig: &mut Rig, venue: Venue, period: Period, regular_hours: bool| -> (u64, HttpCall) {
        let id = req_id;
        req_id += 1;
        rig.now_ms += 1_100;
        let out = rig.query(id, MarketQuery::Bars { symbol: "005930".into(), venue: Some(venue), period, before: None, limit: 10, regular_hours });
        (id, http_calls(&out).pop().unwrap())
    };

    for (venue, wire) in [(Venue::Combined, "005930_AL"), (Venue::Krx, "005930")] {
        for (period, expected_api, body) in [
            (Period::M1, "ka11080", serde_json::json!({"return_code": 0, "return_msg": "", "result_list": [{"cntr_tm": "20261109153000", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}]})),
            (Period::M15, "ka11080", serde_json::json!({"return_code": 0, "return_msg": "", "result_list": [{"cntr_tm": "20261109151500", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}]})),
            (Period::M60, "ka11080", serde_json::json!({"return_code": 0, "return_msg": "", "result_list": [{"cntr_tm": "20261109140000", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}]})),
            (Period::Day, "ka11081", serde_json::json!({"return_code": 0, "return_msg": "", "result_list": [{"dt": "20261106", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}]})),
            (Period::Week, "ka11082", serde_json::json!({"return_code": 0, "return_msg": "", "result_list": [{"dt": "20261102", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}]})),
            (Period::Month, "ka11083", serde_json::json!({"return_code": 0, "return_msg": "", "result_list": [{"dt": "20261001", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}]})),
            (Period::Year, "ka11094", serde_json::json!({"return_code": 0, "return_msg": "", "result_list": [{"dt": "20250102", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"}]})),
        ] {
            let (id, call) = next_call(&mut rig, venue, period, true);
            assert_eq!(call.api_id, expected_api, "{venue:?} {period:?}");
            let parsed_body: serde_json::Value = serde_json::from_str(call.body.expose()).unwrap();
            assert_eq!(parsed_body["stk_cd"], wire, "{venue:?} {period:?}");
            let page: BarsPage = ok_dto(&rig.reply(call.id, answer(&body.to_string())), id);
            assert_eq!(page.bars.len(), 1, "{venue:?} {period:?}");
        }

        let (id, call) = next_call(&mut rig, venue, Period::Quarter, true);
        assert_eq!(call.api_id, "ka11083");
        let q_body = serde_json::json!({
            "return_code": 0, "return_msg": "",
            "result_list": [
                {"dt": "20260901", "open_pric": "72000", "high_pric": "76000", "low_pric": "71000", "cur_prc": "75000", "trde_qty": "300"},
                {"dt": "20260803", "open_pric": "70000", "high_pric": "73000", "low_pric": "68000", "cur_prc": "72000", "trde_qty": "200"}
            ]
        });
        let page: BarsPage = ok_dto(&rig.reply(call.id, answer(&q_body.to_string())), id);
        assert_eq!(page.bars.len(), 1);
        assert_eq!((page.bars[0].o, page.bars[0].h, page.bars[0].l, page.bars[0].c, page.bars[0].v), (70000.0, 76000.0, 68000.0, 75000.0, 500));
    }

    for (venue, regular_hours, wire) in [
        (Venue::Combined, false, "005930_AL"),
        (Venue::Krx, false, "005930"),
        (Venue::Nxt, false, "005930_NX"),
        (Venue::Nxt, true, "005930_NX"),
    ] {
        for (period, expected_api, field, row) in [
            (Period::M1, "ka10080", "stk_min_pole_chart_qry", serde_json::json!({"cntr_tm": "20261109180000", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"})),
            (Period::Day, "ka10081", "stk_dt_pole_chart_qry", serde_json::json!({"dt": "20261106", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"})),
            (Period::Week, "ka10082", "stk_stk_pole_chart_qry", serde_json::json!({"dt": "20261102", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"})),
            (Period::Month, "ka10083", "stk_mth_pole_chart_qry", serde_json::json!({"dt": "20261001", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"})),
            (Period::Year, "ka10094", "stk_yr_pole_chart_qry", serde_json::json!({"dt": "20250102", "open_pric": "70000", "high_pric": "71000", "low_pric": "69000", "cur_prc": "70500", "trde_qty": "100"})),
        ] {
            let (id, call) = next_call(&mut rig, venue, period, regular_hours);
            assert_eq!(call.api_id, expected_api, "{venue:?} {regular_hours} {period:?}");
            let parsed_body: serde_json::Value = serde_json::from_str(call.body.expose()).unwrap();
            assert_eq!(parsed_body["stk_cd"], wire);
            let body = serde_json::json!({"return_code": 0, "return_msg": "", field: [row]});
            let _: BarsPage = ok_dto(&rig.reply(call.id, answer(&body.to_string())), id);
        }
    }
}

#[test]
fn regular_hours_and_normal_bars_do_not_mix_in_cache() {
    let base_ms = kst_ms(2026, 11, 9, 16, 0, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let reg_body = r#"{"return_code":0,"return_msg":"","result_list":[{"dt":"20261106","open_pric":"70000","high_pric":"71000","low_pric":"69000","cur_prc":"70500","trde_qty":"100"},{"dt":"20261105","open_pric":"69000","high_pric":"70000","low_pric":"68000","cur_prc":"69500","trde_qty":"100"}]}"#;
    let all_body = r#"{"return_code":0,"return_msg":"","stk_dt_pole_chart_qry":[{"dt":"20261106","open_pric":"70000","high_pric":"72000","low_pric":"69000","cur_prc":"71800","trde_qty":"250"},{"dt":"20261105","open_pric":"69000","high_pric":"70500","low_pric":"68000","cur_prc":"70200","trde_qty":"250"}]}"#;

    let out_reg = rig.query(1, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::Day, before: None, limit: 2, regular_hours: true });
    let call_reg = http_calls(&out_reg).pop().unwrap();
    assert_eq!(call_reg.api_id, "ka11081");
    let page_reg: BarsPage = ok_dto(&rig.reply(call_reg.id, answer(reg_body)), 1);
    assert_eq!(page_reg.bars[1].c, 70500.0);

    let out_all = rig.query(2, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::Day, before: None, limit: 2, regular_hours: false });
    let call_all = http_calls(&out_all).pop().unwrap();
    assert_eq!(call_all.api_id, "ka10081");
    let page_all: BarsPage = ok_dto(&rig.reply(call_all.id, answer(all_body)), 2);
    assert_eq!(page_all.bars[1].c, 71800.0);

    let before_nov6 = page_reg.bars[1].t.0;
    let cached_reg: BarsPage = ok_dto(&rig.query(3, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::Day, before: Some(before_nov6), limit: 1, regular_hours: true }), 3);
    assert_eq!(cached_reg.bars[0].c, 69500.0);
    let cached_all: BarsPage = ok_dto(&rig.query(4, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::Day, before: Some(before_nov6), limit: 1, regular_hours: false }), 4);
    assert_eq!(cached_all.bars[0].c, 70200.0);

    let out_all2 = rig.query(5, MarketQuery::Bars { symbol: "000660".into(), venue: Some(Venue::Krx), period: Period::Day, before: None, limit: 2, regular_hours: false });
    let call_all2 = http_calls(&out_all2).pop().unwrap();
    assert_eq!(call_all2.api_id, "ka10081");
    let page_all2: BarsPage = ok_dto(&rig.reply(call_all2.id, answer(all_body)), 5);
    assert_eq!(page_all2.bars[1].c, 71800.0);

    let out_reg2 = rig.query(6, MarketQuery::Bars { symbol: "000660".into(), venue: Some(Venue::Krx), period: Period::Day, before: None, limit: 2, regular_hours: true });
    let call_reg2 = http_calls(&out_reg2).pop().unwrap();
    assert_eq!(call_reg2.api_id, "ka11081");
    let page_reg2: BarsPage = ok_dto(&rig.reply(call_reg2.id, answer(reg_body)), 6);
    assert_eq!(page_reg2.bars[1].c, 70500.0);
}

fn program_page_json(rows: &[(&str, &str)]) -> String {
    let rows: Vec<serde_json::Value> = rows
        .iter()
        .map(|(tm, net)| serde_json::json!({ "tm": tm, "cur_prc": "+70000", "prm_sell_qty": "100", "prm_buy_qty": "300", "prm_netprps_qty": net, "prm_sell_amt": "7", "prm_buy_amt": "21", "prm_netprps_amt": "+14" }))
        .collect();
    serde_json::json!({ "return_code": 0, "return_msg": "", "stk_tm_prm_trde_trnsn": rows }).to_string()
}

fn sent_call(rig: &mut Rig, out: Vec<Output>) -> HttpCall {
    if let Some(call) = http_calls(&out).pop() {
        return call;
    }
    let at = rig.now_ms + 1_050;
    http_calls(&rig.tick_at(at)).pop().expect("요청이 나가야 한다")
}

#[test]
fn program_trades_hand_back_a_cursor_that_continues_on_the_same_key_for_the_same_day() {
    let t0 = kst_ms(2026, 11, 9, 14, 0, 0);
    let mut rig = Rig::at(t0);
    rig.add_authed_key(1);
    rig.add_authed_key(2);

    let out = rig.query(1, MarketQuery::ProgramTrades { symbol: "005930".into(), pages: None, cursor: None });
    let head_call = sent_call(&mut rig, out);
    let head_token = head_call.token.as_ref().unwrap().expose().to_owned();
    let head: ProgramTradeTimeline = ok_dto(&rig.reply(head_call.id, answer_next(&program_page_json(&[("140000", "+300"), ("135900", "+200")]), "PRG-2")), 1);
    assert_eq!(head.points.len(), 2);
    assert_eq!(head.truncated, Some(true));
    let cursor = head.next_cursor.expect("다음 묶음 커서");
    assert!(cursor.starts_with("20261109:") && cursor.ends_with(":PRG-2"), "{cursor}");

    let out = rig.query(2, MarketQuery::ProgramTrades { symbol: "005930".into(), pages: None, cursor: Some(cursor) });
    let older_call = sent_call(&mut rig, out);
    assert_eq!(older_call.api_id, "ka90008");
    assert_eq!(older_call.continue_key.as_deref(), Some("PRG-2"));
    assert_eq!(older_call.token.as_ref().unwrap().expose(), head_token);
    assert!(older_call.body.expose().contains("\"date\":\"20261109\""));
    let older: ProgramTradeTimeline = ok_dto(&rig.reply(older_call.id, answer(&program_page_json(&[("135800", "+100"), ("090000", "+10")]))), 2);
    assert_eq!(older.points.iter().map(|p| p.time.as_str()).collect::<Vec<_>>(), vec!["13:58:00", "09:00:00"]);
    assert_eq!((older.date, older.truncated, older.next_cursor), (None, None, None));
}

#[test]
fn a_program_cursor_reads_only_its_own_day_and_rejects_malformed_cursors() {
    let t0 = kst_ms(2026, 11, 9, 8, 0, 0);
    let mut rig = Rig::at(t0);
    rig.add_authed_key(1);

    let out = rig.query(1, MarketQuery::ProgramTrades { symbol: "005930".into(), pages: None, cursor: Some("20261106::FRI-2".into()) });
    let call = sent_call(&mut rig, out);
    assert_eq!(call.continue_key.as_deref(), Some("FRI-2"));
    assert!(call.body.expose().contains("\"date\":\"20261106\""));
    let res = rig.reply(call.id, answer(&program_page_json(&[])));
    assert!(http_calls(&res).is_empty(), "커서 요청은 앞 거래일로 넘어가지 않는다");
    let empty: ProgramTradeTimeline = ok_dto(&res, 1);
    assert!(empty.points.is_empty());
    assert_eq!((empty.date.as_deref(), empty.next_cursor), (Some("20261106"), None));

    for (idx, bad) in ["", "FRI-2", "20261106:FRI-2", "20261106:not.b64:FRI-2", "20261106::"].into_iter().enumerate() {
        let req = 10 + idx as u64;
        let res = rig.query(req, MarketQuery::ProgramTrades { symbol: "005930".into(), pages: None, cursor: Some(bad.into()) });
        assert!(http_calls(&res).is_empty(), "{bad:?}");
        assert_eq!(market_results(&res), vec![(req, MarketQueryOutcome::Err { reason: MarketQueryError::InvalidRequest })], "{bad:?}");
    }
}

#[test]
fn m120_and_m240_rollup_from_60m_holds_split_buckets_and_sends_tic_scope_60() {
    let base_ms = kst_ms(2026, 11, 9, 12, 30, 0);
    let mut rig = Rig::at(base_ms);
    rig.add_authed_key(1);

    let assert_tic_scope_60 = |call: &HttpCall| {
        let body: serde_json::Value = serde_json::from_str(call.body.expose()).unwrap();
        assert_eq!(body["tic_scope"], "60");
        assert_ne!(body["tic_scope"], "120");
        assert_ne!(body["tic_scope"], "240");
    };

    let stock_rows = |rows: &[(&str, u64, u64, u64, u64, u64)]| -> String {
        let entries: Vec<serde_json::Value> = rows
            .iter()
            .map(|(tm, o, h, l, c, v)| serde_json::json!({
                "cntr_tm": tm,
                "open_pric": o.to_string(),
                "high_pric": h.to_string(),
                "low_pric": l.to_string(),
                "cur_prc": c.to_string(),
                "trde_qty": v.to_string(),
            }))
            .collect();
        serde_json::json!({ "return_code": 0, "return_msg": "", "stk_min_pole_chart_qry": entries }).to_string()
    };

    let p1_rows = [
        ("20261109120000", 50_000, 56_000, 49_000, 54_000, 50),
        ("20261109110000", 42_000, 48_000, 41_000, 47_000, 40),
    ];
    let p2_rows = [
        ("20261109100000", 38_000, 45_000, 36_000, 42_000, 30),
        ("20261109090000", 34_000, 39_000, 32_000, 37_000, 20),
    ];
    let p3_rows = [
        ("20261109080000", 30_000, 35_000, 29_000, 33_000, 10),
        ("20261106150000", 26_000, 28_000, 24_000, 27_000, 8),
        ("20261106140000", 22_000, 27_000, 21_000, 25_000, 7),
    ];

    let out1 = rig.query(1, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M120, before: None, limit: 1, regular_hours: false });
    let c1 = sent_call(&mut rig, out1);
    assert_eq!(c1.api_id, "ka10080");
    assert_tic_scope_60(&c1);
    let out1_p2 = rig.reply(c1.id, answer_next(&stock_rows(&p1_rows), "M60-2"));
    assert!(market_results(&out1_p2).is_empty());
    let c2 = sent_call(&mut rig, out1_p2);
    assert_eq!(c2.api_id, "ka10080");
    assert_eq!(c2.continue_key.as_deref(), Some("M60-2"));
    assert_tic_scope_60(&c2);
    let page1_120: BarsPage = ok_dto(&rig.reply(c2.id, answer_next(&stock_rows(&p2_rows), "M60-3")), 1);
    assert_eq!(page1_120.period, Period::M120);
    assert_eq!(page1_120.current.unwrap().t.0, kst_ms(2026, 11, 9, 12, 0, 0) / 1000);
    assert_eq!(page1_120.bars.len(), 1);
    assert_eq!(page1_120.bars[0].t.0, kst_ms(2026, 11, 9, 10, 0, 0) / 1000);
    assert_eq!((page1_120.bars[0].o, page1_120.bars[0].h, page1_120.bars[0].l, page1_120.bars[0].c, page1_120.bars[0].v), (38_000.0, 48_000.0, 36_000.0, 47_000.0, 70));

    let out2 = rig.query(2, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M120, before: Some(page1_120.next_before.unwrap().0), limit: 10, regular_hours: false });
    let c3 = sent_call(&mut rig, out2);
    assert_eq!(c3.continue_key.as_deref(), Some("M60-3"));
    assert_tic_scope_60(&c3);
    let page2_120: BarsPage = ok_dto(&rig.reply(c3.id, answer(&stock_rows(&p3_rows))), 2);
    assert_eq!(page2_120.next_before, None);
    assert_eq!(page2_120.bars.iter().map(|b| b.t.0).collect::<Vec<_>>(), vec![kst_ms(2026, 11, 6, 14, 0, 0) / 1000, kst_ms(2026, 11, 9, 8, 0, 0) / 1000]);
    assert_eq!((page2_120.bars[0].o, page2_120.bars[0].h, page2_120.bars[0].l, page2_120.bars[0].c, page2_120.bars[0].v), (22_000.0, 28_000.0, 21_000.0, 27_000.0, 15));
    assert_eq!((page2_120.bars[1].o, page2_120.bars[1].h, page2_120.bars[1].l, page2_120.bars[1].c, page2_120.bars[1].v), (30_000.0, 39_000.0, 29_000.0, 37_000.0, 30));

    let out3 = rig.query(3, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Combined), period: Period::M240, before: None, limit: 10, regular_hours: false });
    let d1 = sent_call(&mut rig, out3);
    assert_eq!(d1.api_id, "ka10080");
    assert_tic_scope_60(&d1);
    let out3_p2 = rig.reply(d1.id, answer_next(&stock_rows(&p1_rows), "M240-2"));
    assert!(market_results(&out3_p2).is_empty());
    let d2 = sent_call(&mut rig, out3_p2);
    assert_eq!(d2.continue_key.as_deref(), Some("M240-2"));
    assert_tic_scope_60(&d2);
    let out3_p3 = rig.reply(d2.id, answer_next(&stock_rows(&p2_rows), "M240-3"));
    assert!(market_results(&out3_p3).is_empty());
    let d3 = sent_call(&mut rig, out3_p3);
    assert_eq!(d3.continue_key.as_deref(), Some("M240-3"));
    assert_tic_scope_60(&d3);
    let page_240: BarsPage = ok_dto(&rig.reply(d3.id, answer(&stock_rows(&p3_rows))), 3);
    assert_eq!(page_240.period, Period::M240);
    assert_eq!(page_240.current.unwrap().t.0, kst_ms(2026, 11, 9, 12, 0, 0) / 1000);
    assert_eq!(page_240.bars.iter().map(|b| b.t.0).collect::<Vec<_>>(), vec![kst_ms(2026, 11, 6, 12, 0, 0) / 1000, kst_ms(2026, 11, 9, 8, 0, 0) / 1000]);
    assert_eq!((page_240.bars[0].o, page_240.bars[0].h, page_240.bars[0].l, page_240.bars[0].c, page_240.bars[0].v), (22_000.0, 28_000.0, 21_000.0, 27_000.0, 15));
    assert_eq!((page_240.bars[1].o, page_240.bars[1].h, page_240.bars[1].l, page_240.bars[1].c, page_240.bars[1].v), (30_000.0, 48_000.0, 29_000.0, 47_000.0, 100));

    let out_reg = rig.query(4, MarketQuery::Bars { symbol: "005930".into(), venue: Some(Venue::Krx), period: Period::M120, before: None, limit: 10, regular_hours: true });
    let reg_call = sent_call(&mut rig, out_reg);
    assert_eq!(reg_call.api_id, "ka11080");
    assert_tic_scope_60(&reg_call);
    let reg_body = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "result_list": [
            { "cntr_tm": "20261109110000", "open_pric": "42000", "high_pric": "48000", "low_pric": "41000", "cur_prc": "47000", "trde_qty": "40" },
            { "cntr_tm": "20261109100000", "open_pric": "38000", "high_pric": "45000", "low_pric": "36000", "cur_prc": "42000", "trde_qty": "30" }
        ]
    })
    .to_string();
    let page_reg: BarsPage = ok_dto(&rig.reply(reg_call.id, answer(&reg_body)), 4);
    assert_eq!(page_reg.bars.len(), 1);
    assert_eq!((page_reg.bars[0].o, page_reg.bars[0].h, page_reg.bars[0].l, page_reg.bars[0].c, page_reg.bars[0].v), (38_000.0, 48_000.0, 36_000.0, 47_000.0, 70));

    let idx_p1 = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "inds_min_pole_qry": [
            { "cntr_tm": "20261109110000", "open_pric": "261000", "high_pric": "264000", "low_pric": "260500", "cur_prc": "263500", "trde_qty": "400" }
        ]
    })
    .to_string();
    let idx_p2 = serde_json::json!({
        "return_code": 0,
        "return_msg": "",
        "inds_min_pole_qry": [
            { "cntr_tm": "20261109100000", "open_pric": "260000", "high_pric": "262000", "low_pric": "259000", "cur_prc": "261000", "trde_qty": "300" },
            { "cntr_tm": "20261109090000", "open_pric": "258000", "high_pric": "260500", "low_pric": "257500", "cur_prc": "260000", "trde_qty": "200" }
        ]
    })
    .to_string();
    let out_idx = rig.query(5, MarketQuery::Bars { symbol: "IDX:001".into(), venue: None, period: Period::M240, before: None, limit: 10, regular_hours: false });
    let i1 = sent_call(&mut rig, out_idx);
    assert_eq!(i1.api_id, "ka20005");
    assert_tic_scope_60(&i1);
    let out_idx2 = rig.reply(i1.id, answer_next(&idx_p1, "IDX-2"));
    assert!(market_results(&out_idx2).is_empty());
    let i2 = sent_call(&mut rig, out_idx2);
    assert_eq!(i2.api_id, "ka20005");
    assert_eq!(i2.continue_key.as_deref(), Some("IDX-2"));
    assert_tic_scope_60(&i2);
    let page_idx: BarsPage = ok_dto(&rig.reply(i2.id, answer(&idx_p2)), 5);
    assert_eq!(page_idx.symbol.0, "IDX:001");
    assert_eq!(page_idx.period, Period::M240);
    assert_eq!(page_idx.bars.len(), 1);
    assert_eq!(page_idx.bars[0].t.0, kst_ms(2026, 11, 9, 8, 0, 0) / 1000);
    assert_eq!((page_idx.bars[0].o, page_idx.bars[0].h, page_idx.bars[0].l, page_idx.bars[0].c, page_idx.bars[0].v), (2580.0, 2640.0, 2575.0, 2635.0, 900));
}
