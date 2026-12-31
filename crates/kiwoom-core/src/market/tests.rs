use browser_contract::{Broker, DayHistory, FeedExpected, ForeignHoldingDay, Fundamentals, InvestorDay, InvestorNetSharesDay, KiwoomLimitMove, KstDate as ApiDate, OrderBook, OrderBookLevel, ProgramTradePoint, RangeCoverage, SymbolCode, SymbolDaySummary, SymbolKrxClose, TradePrint, UnixSeconds, Venue as ApiVenue};
use domain::{IndexCode, KstDate, KstTime, Period, StockCode, TimeOfDay, Venue, Volume};
use serde_json::json;

use super::bars::{
    ChartRows, DailyChart, DailyChartResponse, IndexDailyChart, IndexDailyChartResponse, IndexMinuteChart, IndexMinuteChartResponse, MinuteChart, MinuteChartResponse, RegularCloseRow,
    RegularDailyChart, RegularDailyChartResponse, RegularMinuteChart, RegularMinuteChartResponse, RegularMonthlyChart, RegularMonthlyChartResponse, RegularWeeklyChart,
    RegularWeeklyChartResponse, RegularYearlyChart, RegularYearlyChartResponse, parse_chart, parse_chart_observing, parse_regular_close,
};
use super::intraday::{ProgramTradesCursor, StockOrderBook, StockOrderBookResponse, StockProgramTrades, StockProgramTradesResponse, StockTrades, StockTradesResponse};
use super::investors::{InvestorUnit, StockForeignHoldings, StockForeignHoldingsResponse, StockInvestorDays, StockInvestorDaysResponse, into_net_shares_history, is_intraday_session};
use super::quotes::{DaySummaryRow, StockBasicInfo, StockBasicInfoResponse, StockQuotes, StockQuotesResponse, parse_day_summary, parse_fundamentals, parse_quotes};
use super::themes::{LimitMove, THEME_PERIOD_DAYS, ThemeGroups, ThemeGroupsResponse, ThemeMembers, ThemeMembersResponse};
use super::{DayPage, MarketRequest};

fn stock(code: &str) -> StockCode {
    StockCode::parse(code).unwrap()
}

fn day(y: i32, m: u8, d: u8) -> KstDate {
    KstDate::new(y, m, d).unwrap()
}

fn kst(d: KstDate, h: u32, m: u32, s: u32) -> KstTime {
    KstTime::from_kst_civil(d, TimeOfDay::hms(h, m, s).unwrap())
}

#[test]
fn chart_requests_and_parsers_handle_stock_index_minutes_and_clamping() {
    let today = day(2026, 11, 9);
    let code = stock("005930");
    assert_eq!(serde_json::to_value(DailyChart::new(code, Venue::Combined, today)).unwrap(), json!({"stk_cd": "005930_AL", "base_dt": "20261109", "upd_stkpc_tp": "1"}));
    assert_eq!(serde_json::to_value(MinuteChart::new(code, Venue::Nxt, Period::M5, today).unwrap()).unwrap(), json!({"stk_cd": "005930_NX", "tic_scope": "5", "upd_stkpc_tp": "1", "base_dt": "20261109"}));
    assert!(MinuteChart::new(code, Venue::Krx, Period::Day, today).is_none());
    assert_eq!(serde_json::to_value(IndexDailyChart::new(IndexCode::KOSPI, today)).unwrap(), json!({"inds_cd": "001", "base_dt": "20261109"}));
    assert_eq!(serde_json::to_value(IndexMinuteChart::new(IndexCode::KOSDAQ, Period::M1, today).unwrap()).unwrap(), json!({"inds_cd": "101", "tic_scope": "1", "base_dt": "20261109"}));

    let body: DailyChartResponse = serde_json::from_value(json!({"stk_dt_pole_chart_qry": [
        {"dt": "20261106", "open_pric": "+70000", "high_pric": "+72000", "low_pric": "-69000", "cur_prc": "+71000", "trde_qty": "1000", "trde_prica": "70"},
        {"dt": "20261105", "open_pric": "69000", "high_pric": "70000", "low_pric": "68000", "cur_prc": "69500", "trde_qty": "800", "trde_prica": "55"}
    ]})).unwrap();
    let ChartRows::Rows(bars) = parse_chart(body, Period::Day).unwrap() else { panic!() };
    assert_eq!(bars.len(), 2);
    assert_eq!(bars[0].bucket.start(), kst(day(2026, 11, 5), 0, 0, 0));
    assert_eq!(bars[1].ohlcv.close().centi(), 7_100_000);
    assert_eq!(bars[1].ohlcv.volume(), Volume(1000));

    let clamped_body: IndexDailyChartResponse = serde_json::from_value(json!({"inds_dt_pole_qry": [
        {"dt": "19961104", "open_pric": "76453", "high_pric": "76453", "low_pric": "75000", "cur_prc": "74742", "trde_qty": "10"}
    ]})).unwrap();
    let mut clamped = Vec::new();
    let ChartRows::Rows(index_bars) = parse_chart_observing(clamped_body, Period::Day, |c| clamped.push(c.dt.clone())).unwrap() else { panic!() };
    assert_eq!(clamped, vec!["19961104"]);
    assert_eq!(index_bars[0].ohlcv.low().centi(), 74_742);

    let unknown: MinuteChartResponse = serde_json::from_value(json!({"stk_min_pole_chart_qry": [{"dt": "", "cntr_tm": ""}]})).unwrap();
    assert_eq!(parse_chart(unknown, Period::M1).unwrap(), ChartRows::UnknownSymbol);

    let idx_min: IndexMinuteChartResponse = serde_json::from_value(json!({"inds_min_pole_qry": [
        {"cntr_tm": "20261106153000", "open_pric": "505029", "high_pric": "505969", "low_pric": "505029", "cur_prc": "505969", "trde_qty": "100"}
    ]})).unwrap();
    let ChartRows::Rows(min_bars) = parse_chart(idx_min, Period::M1).unwrap() else { panic!() };
    assert_eq!(min_bars[0].bucket.start(), kst(day(2026, 11, 6), 15, 30, 0));
}

#[test]
fn quotes_day_summary_and_fundamentals_parse_into_browser_contract_types() {
    let code = stock("005930");
    assert_eq!(serde_json::to_value(StockQuotes::new(&[code], Venue::Combined).unwrap()).unwrap(), json!({"stk_cd": "005930_AL"}));
    assert!(StockQuotes::new(&[], Venue::Krx).is_none());

    let response: StockQuotesResponse = serde_json::from_value(json!({"atn_stk_infr": [
        {"stk_cd": "005930_AL", "cur_prc": "-50000", "base_pric": "51000", "pred_pre_sig": "5", "trde_qty": "1234", "dt": "20261106", "cntr_tm": "153000", "open_pric": "51200", "high_pric": "51500", "low_pric": "49800", "trde_prica": "61"}
    ]})).unwrap();
    let summary = parse_day_summary(&response, code, Venue::Combined);
    assert_eq!(summary, DaySummaryRow {
        price_won: Some(50_000),
        base_won: Some(51_000),
        open_won: Some(51_200),
        high_won: Some(51_500),
        low_won: Some(49_800),
        volume: Some(1_234),
        trade_value_won: Some(61_000_000),
        at: Some(kst(day(2026, 11, 6), 15, 30, 0)),
    });
    assert_eq!(summary.into_symbol_day_summary(code, Venue::Combined), SymbolDaySummary {
        symbol: SymbolCode("005930".into()),
        venue: ApiVenue::Combined,
        price: Some(50_000.0),
        previous_close: Some(51_000.0),
        open: Some(51_200.0),
        high: Some(51_500.0),
        low: Some(49_800.0),
        volume: Some(1_234),
        trade_value_won: Some(61_000_000),
        t: Some(UnixSeconds(kst(day(2026, 11, 6), 15, 30, 0).unix())),
    });
    let quotes = parse_quotes(response);
    assert_eq!(quotes.len(), 1);
    assert_eq!((quotes[0].code, quotes[0].venue, quotes[0].price_centi, quotes[0].base_centi), (code, Venue::Combined, 5_000_000, 5_100_000));
    assert_eq!((quotes[0].open_centi, quotes[0].high_centi, quotes[0].low_centi), (Some(5_120_000), Some(5_150_000), Some(4_980_000)));

    let signed_and_absent: StockQuotesResponse = serde_json::from_value(json!({"atn_stk_infr": [
        {"stk_cd": "005930_AL", "cur_prc": "+71000", "base_pric": "70000", "pred_pre_sig": "2", "trde_qty": "100", "dt": "20261106", "cntr_tm": "100000", "open_pric": "+70500", "high_pric": "+71500", "low_pric": "-69800", "trde_prica": "7"},
        {"stk_cd": "000660_AL", "cur_prc": "180000", "base_pric": "180000", "pred_pre_sig": "3", "trde_qty": "0", "dt": "20261106", "cntr_tm": "083000", "open_pric": "", "high_pric": "0", "low_pric": "-0", "trde_prica": "0"}
    ]})).unwrap();
    let parsed_rows = parse_quotes(signed_and_absent);
    assert_eq!(parsed_rows.len(), 2);
    assert_eq!((parsed_rows[0].open_centi, parsed_rows[0].high_centi, parsed_rows[0].low_centi), (Some(7_050_000), Some(7_150_000), Some(6_980_000)));
    assert_eq!((parsed_rows[1].open_centi, parsed_rows[1].high_centi, parsed_rows[1].low_centi), (None, None, None));

    let req = StockBasicInfo::new(code);
    let found: StockBasicInfoResponse = serde_json::from_value(json!({
        "stk_cd": "005930_AL", "stk_nm": "삼성전자", "mac": "100", "flo_stk": "200",
        "per": "12.5", "pbr": "1.2", "roe": "10.0", "eps": "-100", "bps": "50000",
        "for_exh_rt": "45.5", "crd_rt": "0.32", "dstr_stk": "150", "dstr_rt": "75.0", "250hgst": "+80000", "250lwst": "-50000",
        "upl_pric": "+90000", "lst_pric": "-45000"
    })).unwrap();
    assert!(req.answers(&found));
    assert!(!StockBasicInfo::new(stock("000660")).answers(&found));
    assert_eq!(parse_fundamentals(code, found), Some(Fundamentals {
        symbol: SymbolCode("005930".into()),
        market_cap: Some(10_000_000_000),
        listed_shares: Some(200_000),
        floating_shares: Some(150_000),
        floating_rate: Some(75.0),
        per: Some(12.5),
        pbr: Some(1.2),
        roe: Some(10.0),
        eps: Some(-100),
        bps: Some(50_000),
        foreign_exhaustion_rate: Some(45.5),
        credit_rate: Some(0.32),
        high52w: Some(80_000),
        low52w: Some(50_000),
        upper_limit: Some(90_000),
        lower_limit: Some(45_000),
    }));
    assert_eq!(parse_fundamentals(code, StockBasicInfoResponse::UnknownSymbol), None);
}

#[test]
fn intraday_codecs_parse_order_book_trades_and_program_points() {
    let code = stock("005930");
    assert_eq!(serde_json::to_value(StockOrderBook::new(code, Venue::Combined)).unwrap(), json!({"stk_cd": "005930_AL"}));
    assert_eq!(serde_json::to_value(StockTrades::new(code, Venue::Krx)).unwrap(), json!({"stk_cd": "005930"}));
    assert_eq!(serde_json::to_value(StockProgramTrades::new(code, day(2026, 11, 9))).unwrap(), json!({"stk_cd": "005930_AL", "date": "20261109", "amt_qty_tp": "2"}));

    let mut book_json = serde_json::Map::new();
    book_json.insert("bid_req_base_tm".into(), json!("153000"));
    book_json.insert("tot_sel_req".into(), json!("500"));
    book_json.insert("tot_buy_req".into(), json!("600"));
    book_json.insert("ovt_sel_req".into(), json!("10"));
    book_json.insert("ovt_buy_req".into(), json!("20"));
    book_json.insert("exp_cntr_pric".into(), json!("+70100"));
    book_json.insert("exp_cntr_qty".into(), json!("30"));
    for rank in 1..=10 {
        let (sel_p, sel_q, buy_p, buy_q) = if rank == 1 {
            ("sel_fpr_bid".to_owned(), "sel_fpr_req".to_owned(), "buy_fpr_bid".to_owned(), "buy_fpr_req".to_owned())
        } else {
            (format!("sel_{rank}th_pre_bid"), format!("sel_{rank}th_pre_req"), format!("buy_{rank}th_pre_bid"), format!("buy_{rank}th_pre_req"))
        };
        book_json.insert(sel_p, json!(if rank == 1 { "+70100" } else { "0" }));
        book_json.insert(sel_q, json!(if rank == 1 { "100" } else { "0" }));
        book_json.insert(buy_p, json!(if rank == 1 { "-70000" } else { "0" }));
        book_json.insert(buy_q, json!(if rank == 1 { "200" } else { "0" }));
    }
    let book: StockOrderBookResponse = serde_json::from_value(serde_json::Value::Object(book_json)).unwrap();
    assert_eq!(book.into_order_book(code), OrderBook {
        symbol: SymbolCode("005930".into()),
        asks: vec![OrderBookLevel { price: 70_100, quantity: 100 }],
        bids: vec![OrderBookLevel { price: 70_000, quantity: 200 }],
        total_ask_quantity: 500,
        total_bid_quantity: 600,
        after_hours_ask_quantity: Some(10),
        after_hours_bid_quantity: Some(20),
        book_time: Some("15:30:00".into()),
        expected: Some(FeedExpected { price: 70_100.0, qty: 30 }),
    });

    let trades: StockTradesResponse = serde_json::from_value(json!({"cntr_infr": [
        {"tm": "153000", "cur_prc": "+70100", "cntr_trde_qty": "+10", "cntr_str": "112.34", "stex_tp": "KRX"},
        {"tm": "bad", "cur_prc": "70100", "cntr_trde_qty": "1", "cntr_str": "", "stex_tp": ""}
    ]})).unwrap();
    let parsed_trades = trades.trades();
    assert_eq!(parsed_trades.skipped, 1);
    assert_eq!(parsed_trades.rows, vec![TradePrint { time: "15:30:00".into(), price: 70_100, quantity: 10, exchange: Some(ApiVenue::Krx), strength: Some(112.34), unsided: false }]);
    let auction: StockTradesResponse = serde_json::from_value(json!({"cntr_infr": [{"tm": "153000", "cur_prc": "+70100", "cntr_trde_qty": "5000", "cntr_str": "112.34", "stex_tp": "KRX"}]})).unwrap();
    assert_eq!((auction.trades().rows[0].quantity, auction.trades().rows[0].unsided), (5_000, true));

    let programs: StockProgramTradesResponse = serde_json::from_value(json!({"stk_tm_prm_trde_trnsn": [
        {"tm": "153000", "cur_prc": "70100", "prm_sell_qty": "15", "prm_buy_qty": "20", "prm_netprps_qty": "+5", "prm_sell_amt": "-10", "prm_buy_amt": "+15", "prm_netprps_amt": "+5"},
        {"tm": "999999", "cur_prc": "70100", "prm_sell_qty": "0", "prm_buy_qty": "0", "prm_netprps_qty": "0", "prm_sell_amt": "0", "prm_buy_amt": "0", "prm_netprps_amt": "0"}
    ]})).unwrap();
    let parsed_programs = programs.points();
    assert_eq!(parsed_programs.skipped, 1);
    assert_eq!(parsed_programs.rows, vec![ProgramTradePoint { time: "15:30:00".into(), price: Some(70_100), buy_quantity: 20, sell_quantity: 15, net_quantity: 5, buy_amount: 15_000_000, sell_amount: 10_000_000, net_amount: 5_000_000 }]);
}

#[test]
fn investor_and_theme_codecs_convert_days_sessions_and_limits() {
    let code = stock("005930");
    assert_eq!(serde_json::to_value(StockForeignHoldings::new(code)).unwrap(), json!({"stk_cd": "005930"}));
    assert_eq!(serde_json::to_value(StockInvestorDays::new(code, Venue::Combined, day(2026, 11, 9), InvestorUnit::Shares)).unwrap(), json!({"dt": "20261109", "stk_cd": "005930_AL", "amt_qty_tp": "2", "trde_tp": "0", "unit_tp": "1"}));

    let asked = |anchor| -> Vec<(String, String)> {
        StockInvestorDays::attempts(code, anchor, day(2026, 11, 9), InvestorUnit::Shares)
            .iter()
            .map(|request| serde_json::to_value(request).unwrap())
            .map(|body| (body["stk_cd"].as_str().unwrap().to_owned(), body["dt"].as_str().unwrap().to_owned()))
            .collect()
    };
    let pair = |code: &str, day: &str| (code.to_owned(), day.to_owned());
    assert_eq!(asked(day(2026, 11, 9)), [pair("005930_AL", "20261109"), pair("005930", "20261109")]);
    assert_eq!(asked(day(2026, 11, 6)), [pair("005930_AL", "20261106"), pair("005930_AL", "20261109"), pair("005930", "20261106"), pair("005930", "20261109")]);

    let foreign: StockForeignHoldingsResponse = serde_json::from_value(json!({"stk_frgnr": [
        {"dt": "20261106", "poss_stkcnt": "+1000", "wght": "51.25"},
        {"dt": "bad", "poss_stkcnt": "1", "wght": "1.0"}
    ]})).unwrap();
    let fdays = foreign.days();
    assert_eq!(fdays.undated.len(), 1);
    assert_eq!(fdays.rows[0].1.as_ref().unwrap(), &ForeignHoldingDay { day: ApiDate(day(2026, 11, 6)), shares: 1_000, weight_pct: 51.25 });

    let inv: StockInvestorDaysResponse = serde_json::from_value(json!({"stk_invsr_orgn": [
        {"dt": "20261106", "cur_prc": "70000", "flu_rt": "+100", "acc_trde_qty": "500", "acc_trde_prica": "35",
         "ind_invsr": "-10", "frgnr_invsr": "+7", "orgn": "+3", "fnnc_invt": "1", "insrnc": "0", "invtrt": "2",
         "etc_fnnc": "0", "bank": "0", "penfnd_etc": "0", "samo_fund": "0", "natn": "0", "etc_corp": "0", "natfor": "0"}
    ]})).unwrap();
    let iday = inv.days().rows[0].1.clone().unwrap();
    let history = DayHistory {
        symbol: SymbolCode("005930".into()),
        from: ApiDate(day(2026, 11, 6)),
        to: ApiDate(day(2026, 11, 6)),
        coverage: RangeCoverage::WholeRange,
        days: vec![iday],
        source: Broker::Kiwoom,
        skipped_days: Vec::new(),
        undated_rows: Vec::new(),
        estimated_days: None,
    };
    let net = into_net_shares_history(history);
    assert_eq!(net.days, vec![InvestorNetSharesDay {
        day: ApiDate(day(2026, 11, 6)),
        individual: -10,
        foreign: 7,
        institution: 3,
        financial_investment: 1,
        insurance: 0,
        investment_trust: 2,
        other_financial: 0,
        bank: 0,
        pension_fund: 0,
        private_fund: 0,
        government: 0,
        other_corporation: 0,
    }]);
    let _unused: InvestorDay = iday;

    assert!(is_intraday_session(kst(day(2026, 11, 9), 8, 0, 0)));
    assert!(!is_intraday_session(kst(day(2026, 11, 9), 20, 0, 0)));
    assert!(!is_intraday_session(kst(day(2026, 11, 8), 10, 0, 0)));

    assert!(THEME_PERIOD_DAYS.contains(&1) && THEME_PERIOD_DAYS.contains(&99));
    assert!(ThemeGroups::by_change_rate(1, Venue::Combined).is_some());
    assert!(ThemeMembers::new("319", 5, Venue::Krx).is_some());
    let groups: ThemeGroupsResponse = serde_json::from_value(json!({"thema_grp": [
        {"thema_grp_cd": "319", "thema_nm": "조선", "stk_num": "12", "flu_rt": "+3.21", "rising_stk_num": "9", "fall_stk_num": "2", "dt_prft_rt": "-1.05", "main_stk": "한화오션, HD현대중공업"}
    ]})).unwrap();
    assert_eq!(groups.rows().rows[0].code, "319");
    let members: ThemeMembersResponse = serde_json::from_value(json!({"flu_rt": "+2.00", "dt_prft_rt": "+4.50", "thema_comp_stk": [
        {"stk_cd": "042660_AL", "stk_nm": "한화오션", "cur_prc": "+91,000", "flu_sig": "1", "flu_rt": "+29.99", "acc_trde_qty": "1,000", "dt_prft_rt_n": "+35.10"}
    ]})).unwrap();
    let member = &members.rows().rows[0];
    assert_eq!(member.limit.map(KiwoomLimitMove::from), Some(KiwoomLimitMove::Upper));
    assert_eq!(KiwoomLimitMove::from(LimitMove::Lower), KiwoomLimitMove::Lower);
    assert_eq!((members.theme_change_rate(), members.theme_period_return()), (Some(2.0), Some(4.5)));
}

#[test]
fn regular_daily_chart_requests_krx_code_and_parses_regular_close_without_sign() {
    let base = day(2026, 12, 15);
    let code = stock("005930");
    assert_eq!(RegularDailyChart::API_ID, crate::api_id::ApiId::Ka11081);
    assert_eq!(RegularDailyChart::API_ID.path(), "/api/dostk/chart");
    assert_eq!(RegularDailyChart::API_ID.as_str(), "ka11081");
    assert_eq!(
        serde_json::to_value(RegularDailyChart::new(code, Venue::Krx, base)).unwrap(),
        json!({"stk_cd": "005930", "base_dt": "20261215", "upd_stkpc_tp": "1"})
    );
    assert_eq!(
        serde_json::to_value(RegularDailyChart::new(code, Venue::Combined, base)).unwrap(),
        json!({"stk_cd": "005930_AL", "base_dt": "20261215", "upd_stkpc_tp": "1"})
    );

    let descending: RegularDailyChartResponse = serde_json::from_value(json!({"result_list": [
        {"dt": "20261216", "cur_prc": "+172000"},
        {"dt": "20261215", "cur_prc": "-171700"},
        {"dt": "20261215", "cur_prc": "-171500"},
        {"dt": "20261214", "cur_prc": "+170000"}
    ]})).unwrap();
    let parsed = parse_regular_close(&descending, base).unwrap();
    assert_eq!(parsed, RegularCloseRow { day: base, close_won: 171_700 });
    assert_eq!(
        parsed.into_symbol_krx_close(code),
        SymbolKrxClose { symbol: SymbolCode("005930".into()), date: Some(ApiDate(base)), price: Some(171_700.0) }
    );

    let ascending_plus: RegularDailyChartResponse = serde_json::from_value(json!({"result_list": [
        {"dt": "20261214", "cur_prc": "170000"},
        {"dt": "20261215", "cur_prc": "+171700"}
    ]})).unwrap();
    assert_eq!(parse_regular_close(&ascending_plus, base), Some(RegularCloseRow { day: base, close_won: 171_700 }));

    let with_noise: RegularDailyChartResponse = serde_json::from_value(json!({"result_list": [
        {"dt": "", "cur_prc": ""},
        {"dt": "20261215", "cur_prc": "0"},
        {"dt": "20261215", "cur_prc": ""},
        {"dt": "20261214", "cur_prc": "-170500"}
    ]})).unwrap();
    assert_eq!(parse_regular_close(&with_noise, base), Some(RegularCloseRow { day: day(2026, 12, 14), close_won: 170_500 }));

    let empty: RegularDailyChartResponse = serde_json::from_value(json!({"result_list": []})).unwrap();
    assert_eq!(parse_regular_close(&empty, base), None);
    let null_list: RegularDailyChartResponse = serde_json::from_value(json!({"result_list": null})).unwrap();
    assert_eq!(parse_regular_close(&null_list, base), None);
    let blank: RegularDailyChartResponse = serde_json::from_value(json!({"result_list": [{"dt": "", "cur_prc": ""}]})).unwrap();
    assert_eq!(parse_regular_close(&blank, base), None);
}

#[test]
fn regular_chart_requests_and_responses_parse_ohlcv_across_periods() {
    let base = day(2026, 12, 15);
    let code = stock("005930");
    assert_eq!(RegularMinuteChart::API_ID, crate::api_id::ApiId::Ka11080);
    assert_eq!(RegularMinuteChart::API_ID.path(), "/api/dostk/chart");
    assert_eq!(RegularMinuteChart::API_ID.as_str(), "ka11080");
    assert!(RegularMinuteChart::new(code, Venue::Combined, Period::Day, base).is_none());
    assert_eq!(
        serde_json::to_value(RegularMinuteChart::new(code, Venue::Combined, Period::M15, base).unwrap()).unwrap(),
        json!({"stk_cd": "005930_AL", "tic_scope": "15", "upd_stkpc_tp": "1", "base_dt": "20261215"})
    );
    assert_eq!(
        serde_json::to_value(RegularMinuteChart::new(code, Venue::Krx, Period::M1, base).unwrap()).unwrap(),
        json!({"stk_cd": "005930", "tic_scope": "1", "upd_stkpc_tp": "1", "base_dt": "20261215"})
    );

    let minute_body: RegularMinuteChartResponse = serde_json::from_value(json!({"result_list": [
        {"cntr_tm": "20261215153000", "open_pric": "+171000", "high_pric": "+172000", "low_pric": "-170000", "cur_prc": "-171700", "trde_qty": "1200"},
        {"cntr_tm": "20261215090000", "open_pric": "170000", "high_pric": "171500", "low_pric": "169500", "cur_prc": "171000", "trde_qty": "500"}
    ]})).unwrap();
    let ChartRows::Rows(minutes) = parse_chart(minute_body, Period::M1).unwrap() else {
        panic!("expected minute rows");
    };
    assert_eq!(minutes.len(), 2);
    assert_eq!(minutes[0].bucket.start(), KstTime::from_kst_civil(base, TimeOfDay::hms(9, 0, 0).unwrap()));
    assert_eq!(minutes[1].bucket.start(), KstTime::from_kst_civil(base, TimeOfDay::hms(15, 30, 0).unwrap()));
    assert_eq!(minutes[1].ohlcv.close().centi(), 17_170_000);
    assert_eq!(minutes[1].ohlcv.volume(), Volume(1200));

    let daily_body: RegularDailyChartResponse = serde_json::from_value(json!({"result_list": [
        {"dt": "20261215", "open_pric": "170000", "high_pric": "173000", "low_pric": "169000", "cur_prc": "-171700", "trde_qty": "999"}
    ]})).unwrap();
    let ChartRows::Rows(daily) = parse_chart(daily_body, Period::Day).unwrap() else {
        panic!("expected daily rows");
    };
    assert_eq!(daily.len(), 1);
    assert_eq!(daily[0].bucket.start().kst_date(), base);
    assert_eq!(daily[0].ohlcv.open().centi(), 17_000_000);
    assert_eq!(daily[0].ohlcv.high().centi(), 17_300_000);
    assert_eq!(daily[0].ohlcv.low().centi(), 16_900_000);
    assert_eq!(daily[0].ohlcv.close().centi(), 17_170_000);
    assert_eq!(daily[0].ohlcv.volume(), Volume(999));

    let null_daily: RegularDailyChartResponse = serde_json::from_value(json!({"result_list": null})).unwrap();
    assert_eq!(parse_chart(null_daily, Period::Day).unwrap(), ChartRows::Rows(vec![]));

    assert_eq!(RegularWeeklyChart::API_ID, crate::api_id::ApiId::Ka11082);
    assert_eq!(RegularWeeklyChart::API_ID.as_str(), "ka11082");
    assert_eq!(RegularWeeklyChart::API_ID.path(), "/api/dostk/chart");
    assert_eq!(serde_json::to_value(RegularWeeklyChart::new(code, Venue::Combined, base)).unwrap()["stk_cd"], "005930_AL");
    let weekly: RegularWeeklyChartResponse = serde_json::from_value(json!({"result_list": [
        {"dt": "20261214", "open_pric": "100", "high_pric": "120", "low_pric": "90", "cur_prc": "110", "trde_qty": "10"}
    ]})).unwrap();
    assert!(matches!(parse_chart(weekly, Period::Week).unwrap(), ChartRows::Rows(rows) if rows.len() == 1));

    assert_eq!(RegularMonthlyChart::API_ID, crate::api_id::ApiId::Ka11083);
    assert_eq!(RegularMonthlyChart::API_ID.as_str(), "ka11083");
    assert_eq!(RegularMonthlyChart::API_ID.path(), "/api/dostk/chart");
    assert_eq!(serde_json::to_value(RegularMonthlyChart::new(code, Venue::Krx, base)).unwrap()["stk_cd"], "005930");
    let monthly: RegularMonthlyChartResponse = serde_json::from_value(json!({"result_list": null})).unwrap();
    assert_eq!(parse_chart(monthly, Period::Month).unwrap(), ChartRows::Rows(vec![]));

    assert_eq!(RegularYearlyChart::API_ID, crate::api_id::ApiId::Ka11094);
    assert_eq!(RegularYearlyChart::API_ID.as_str(), "ka11094");
    assert_eq!(RegularYearlyChart::API_ID.path(), "/api/dostk/chart");
    assert_eq!(serde_json::to_value(RegularYearlyChart::new(code, Venue::Combined, base)).unwrap()["stk_cd"], "005930_AL");
    let yearly: RegularYearlyChartResponse = serde_json::from_value(json!({"result_list": [
        {"dt": "20260102", "open_pric": "100", "high_pric": "150", "low_pric": "80", "cur_prc": "140", "trde_qty": "20"}
    ]})).unwrap();
    assert!(matches!(parse_chart(yearly, Period::Year).unwrap(), ChartRows::Rows(rows) if rows.len() == 1));
}

#[test]
fn program_trades_cursor_round_trips_with_and_without_a_pinned_key_and_rejects_malformed_text() {
    let pinned = ProgramTradesCursor { date: day(2026, 11, 9), pin: Some("a-B_9".into()), next_key: "20261109130000:x".into() };
    assert_eq!(pinned.encode(), "20261109:a-B_9:20261109130000:x");
    assert_eq!(ProgramTradesCursor::parse(&pinned.encode()), Some(pinned));

    let unpinned = ProgramTradesCursor { date: day(2026, 11, 6), pin: None, next_key: "NEXT".into() };
    assert_eq!(unpinned.encode(), "20261106::NEXT");
    assert_eq!(ProgramTradesCursor::parse(&unpinned.encode()), Some(unpinned));

    let too_long = format!("20261109::{}", "k".repeat(257));
    for bad in ["", "20261109", "20261109:NEXT", "2026119::NEXT", "20261332::NEXT", "20261109::", "20261109:a.b:NEXT", "20261109::NE\nXT", too_long.as_str()] {
        assert_eq!(ProgramTradesCursor::parse(bad), None, "{bad:?}");
    }
}
