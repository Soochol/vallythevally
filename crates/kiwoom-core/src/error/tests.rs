use serde_json::json;

use crate::api_id::ApiId;

use super::judge::KNOWN_VENDOR_REASONS;
use super::*;
use Basis::*;
use Category::*;
use CodeKey::{Rest, WsClose, WsControl};
use Rule::{Candidate, Known};

fn fixture(name: &str) -> String {
    let path = format!("{}/tests/fixtures/kiwoom/{name}.json", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

fn category(api_id: ApiId, status: u16, body: &str) -> Option<Category> {
    judge(api_id, status, body).err().map(|f| f.category())
}

const EXPECTED_REST: &[(u16, Category)] = &[
    (1501, InvalidRequest),
    (1504, InvalidRequest),
    (1505, InvalidRequest),
    (1511, InvalidRequest),
    (1512, InvalidRequest),
    (1513, InvalidRequest),
    (1514, InvalidRequest),
    (1515, InvalidRequest),
    (1516, InvalidRequest),
    (1517, InvalidRequest),
    (1518, InvalidRequest),
    (1687, InvalidRequest),
    (1700, RateLimit),
    (1701, RateLimit),
    (1702, RateLimit),
    (1901, SymbolMismatch),
    (1902, SymbolMismatch),
    (1903, SymbolMismatch),
    (1904, BusinessRejected),
    (1999, Transient),
    (8001, AuthBlocked),
    (8002, AuthBlocked),
    (8003, AuthIndeterminate),
    (8005, TokenInvalid),
    (8006, AuthIndeterminate),
    (8009, AuthIndeterminate),
    (8010, AuthBlocked),
    (8011, InvalidRequest),
    (8012, InvalidRequest),
    (8015, AuthIndeterminate),
    (8016, InvalidRequest),
    (8020, InvalidRequest),
    (8030, AuthBlocked),
    (8031, AuthBlocked),
    (8040, AuthBlocked),
    (8050, AuthBlocked),
    (8103, AuthBlocked),
    (8104, Unsupported),
    (8200, Unsupported),
    (1631, Transient),
    (1634, BatchLimit),
    (2000, BusinessRejected),
];

const EXPECTED_WS: &[(u32, Category)] = &[
    (1, ControlRejected),
    (8005, TokenInvalid),
    (8031, AuthBlocked),
    (8050, AuthBlocked),
    (8103, AuthBlocked),
    (100013, ControlRejected),
    (105110, RateLimit),
    (105112, ControlRejected),
    (105115, RealtimeCapacity),
    (105118, RealtimeCapacity),
    (305003, SubscriptionMismatch),
    (900004, InvalidRequest),
    (8010, Unknown),
    (8030, Unknown),
    (8104, Unknown),
    (1702, Unknown),
    (1902, Unknown),
    (1903, Unknown),
];

#[test]
fn every_listed_code_has_one_rule_and_the_expected_category() {
    for (i, (k, _)) in CODE_TABLE.iter().enumerate() {
        assert!(!CODE_TABLE[i + 1..].iter().any(|(o, _)| o == k), "{k:?}가 두 번 있습니다");
    }
    let rest_rows = CODE_TABLE.iter().filter(|(k, _)| matches!(k, Rest(_))).count();
    let official = CODE_TABLE.iter().filter(|(k, r)| matches!(k, Rest(_)) && matches!(r, Known(_, Official))).count();
    assert_eq!((rest_rows, official), (EXPECTED_REST.len(), 39), "공식 39개와 실측 1631·1634·2000");
    for &(code, want) in EXPECTED_REST {
        assert_eq!(classify(Rest(code)), want, "[{code}]");
    }
    let ws_rows = CODE_TABLE.iter().filter(|(k, _)| matches!(k, WsControl(_))).count();
    assert_eq!(ws_rows, EXPECTED_WS.len(), "WS 12개와 추정 후보 6개");
    for &(code, want) in EXPECTED_WS {
        assert_eq!(classify(WsControl(code)), want, "WS {code}");
    }
    let candidates = CODE_TABLE.iter().filter(|(_, r)| matches!(r, Candidate { .. })).count();
    assert_eq!(candidates, 6);
}

#[test]
fn an_nxt_unorderable_symbol_is_a_business_rejection_that_stops_nothing_and_shows_a_neutral_text() {
    let body = r#"{"return_code": 20, "return_msg": "NXT 주문 불가 종목입니다. 종목코드=005930[1904:NXT 주문 불가 종목입니다. 종목코드=005930]"}"#;
    let failure = judge(crate::api_id::TradingApiId::Kt10000, 200, body).unwrap_err();
    assert_eq!((failure.category(), failure.detail()), (BusinessRejected, Some(Rest(1904))));
    assert_eq!(policy(Phase::of(failure.api_id()), failure.category()), Policy { retry: Retry::Never, stop: Stop::Nothing });
    assert_eq!(failure.to_string(), "이 종목은 선택한 시장에서 주문할 수 없습니다");
    assert!(!failure.to_string().contains("NXT") && !failure.to_string().contains("키움"));
    assert_eq!(failure.neutral_text(), Some(UNORDERABLE_SYMBOL_TEXT));
    let paging = judge(ApiId::Ka10081, 200, r#"{"return_code": 2, "return_msg": "next-key 값 형식이 올바르지 않습니다[1518:API ID=ka10081]"}"#).unwrap_err();
    assert_eq!((paging.category(), policy(Phase::Market, paging.category()).stop), (InvalidRequest, Stop::Nothing));
}

#[test]
fn close_codes_and_unlisted_codes() {
    for (code, want) in [(1000, Transient), (1006, Transient), (1009, Protocol), (1008, Unknown), (1011, Transient), (1004, Unknown), (4000, Unknown)] {
        assert_eq!(classify(WsClose(code)), want, "close {code}");
    }
    for key in [Rest(8004), Rest(8100), Rest(9999), Rest(0), WsControl(u32::MAX), WsControl(105111)] {
        assert_eq!(classify(key), Unknown, "{key:?}: 8000대라는 이유로 인증 차단이 되지 않는다");
    }
}

#[test]
fn the_same_detail_is_the_same_category_on_any_http_status() {
    for &(code, want) in EXPECTED_REST {
        let body = format!(r#"{{"return_code": 3, "return_msg": "실패[{code}:사유]"}}"#);
        for status in [200, 401, 403, 429, 500, 503] {
            assert_eq!(category(ApiId::Ka10081, status, &body), Some(want), "[{code}] HTTP {status}");
        }
    }
    let unknown = r#"{"return_code": 1, "return_msg": "실패[8100:처음 보는 코드]"}"#;
    for status in [200, 429, 500] {
        assert_eq!(category(ApiId::Ka10081, status, unknown), Some(Unknown), "모르는 상세는 429·5xx여도 재시도 권한을 얻지 않는다");
    }
}

#[test]
fn observed_responses() {
    let observed = [
        ("ka10081_err_1511", 200, InvalidRequest, 1511),
        ("err_1700", 429, RateLimit, 1700),
        ("err_8005", 200, TokenInvalid, 8005),
        ("err_1634", 200, BatchLimit, 1634),
    ];
    for (name, status, want, code) in observed {
        let f = judge(ApiId::Ka10081, status, &fixture(name)).unwrap_err();
        assert_eq!((f.category(), f.detail(), f.http_status()), (want, Some(Rest(code)), Some(status)), "{name}");
    }
    for name in ["ka10081_005930", "ka10081_unknown_999999", "ka20006_unknown_999", "ka10099_0", "au10001_ok"] {
        assert_eq!(judge(ApiId::Ka10081, 200, &fixture(name)).map(|_| ()), Ok(()), "{name}");
    }
}

#[test]
fn token_invalid_while_issuing_is_indeterminate() {
    let f = judge(ApiId::Au10001, 200, &fixture("err_8005")).unwrap_err();
    assert_eq!(f.category(), AuthIndeterminate, "발급의 8005를 다시 발급으로 고치지 않는다");
    assert_eq!(f.policy().retry, Retry::Never);
}

#[test]
fn a_broken_or_missing_envelope_is_never_success() {
    for body in [
        "[]",
        "null",
        "{}",
        r#"{"list": []}"#,
        r#"{"return_code": null}"#,
        r#"{"return_code": "oops"}"#,
        r#"{"return_code": -0.5}"#,
        r#"{"return_code": 0.0}"#,
        r#"{"return_code": true}"#,
    ] {
        assert_eq!(category(ApiId::Ka10099, 200, body), Some(Protocol), "{body:?}");
    }
    assert_eq!(judge(ApiId::Ka10099, 200, r#"{"return_code": "0", "list": []}"#).map(|_| ()), Ok(()));
    assert_eq!(judge(ApiId::Ka10099, 200, r#"{"return_code": "0000", "list": []}"#).map(|_| ()), Ok(()));
    assert_eq!(category(ApiId::Ka10099, 200, r#"{"return_code": 0, "return_msg": "실패[8050:x]"}"#), Some(AuthBlocked), "상위 0이어도 실패 상세가 이긴다");
    assert_eq!(category(ApiId::Ka10099, 403, "[]"), Some(Unknown));
}

#[test]
fn a_maintenance_page_an_empty_body_or_a_gateway_status_is_upstream_down() {
    let html = "<!DOCTYPE html><html><body>시스템 점검 중입니다</body></html>";
    for status in [200, 204, 403, 500, 502, 503, 504] {
        for body in [html, "  <html>proxy</html>\n", "", "  \n", "Service Unavailable"] {
            let f = judge(ApiId::Ka10081, status, body).unwrap_err();
            assert_eq!(f.category(), UpstreamDown, "HTTP {status} {body:?}");
            assert!(matches!(f.note(), Note::NotJson { bytes, .. } if *bytes == body.len()), "{:?}", f.note());
        }
    }
    for status in [502, 503, 504] {
        assert_eq!(category(ApiId::Ka10081, status, r#"{"return_code": 1, "return_msg": "점검"}"#), Some(UpstreamDown), "HTTP {status}");
        assert_eq!(category(ApiId::Ka10081, status, "[]"), Some(UpstreamDown), "HTTP {status}");
    }
    assert!(matches!(judge(ApiId::Ka10081, 200, html).unwrap_err().note(), Note::NotJson { kind: BodyKind::Html, .. }));
    assert!(matches!(judge(ApiId::Ka10081, 200, " ").unwrap_err().note(), Note::NotJson { kind: BodyKind::Empty, .. }));
    assert_eq!(category(ApiId::Ka10081, 429, html), Some(RateLimit), "429는 본문과 상관없이 한도 초과다");
    assert_eq!(category(ApiId::Ka10081, 503, r#"{"return_code": 5, "return_msg": "[8050:x]"}"#), Some(AuthBlocked), "상세 코드가 이긴다");
    assert_eq!(category(ApiId::Ka10081, 503, r#"{"return_code": 5, "return_msg": "[1700:x]"}"#), Some(RateLimit), "상세 코드가 이긴다");
}

#[test]
fn a_truncated_json_body_is_transient_and_a_broken_envelope_object_is_protocol() {
    let f = judge(ApiId::Ka10081, 200, r#"{"return_code": 0, "list": [{"cur_prc"#).unwrap_err();
    assert_eq!((f.category(), f.note()), (Transient, &Note::Truncated));
    assert_eq!(f.policy(), Policy { retry: Retry::Backoff, stop: Stop::Gate });
    for body in ["{}", r#"{"return_code": "oops"}"#] {
        let f = judge(ApiId::Ka10081, 200, body).unwrap_err();
        assert_eq!((f.category(), f.policy().stop), (Protocol, Stop::LongPathGate), "{body}");
    }
}

#[test]
fn upstream_down_closes_the_outage_gate_on_market_and_waits_the_issue_interval_on_issue() {
    assert_eq!(policy(Phase::Market, UpstreamDown), Policy { retry: Retry::Never, stop: Stop::OutageOnRepeat });
    assert_eq!(policy(Phase::Issue, UpstreamDown), Policy { retry: Retry::Never, stop: Stop::IssueInterval });
    assert_eq!(policy(Phase::Issue, Protocol).stop, Stop::PathOnRepeat);
    let f = judge(ApiId::Au10001, 200, "<html>점검</html>").unwrap_err();
    assert_eq!((f.category(), f.surface()), (UpstreamDown, Surface::Unavailable));
    let text = f.to_string();
    assert!(text.contains("점검") && text.contains("HTML 문서") && !text.contains("<html>"), "{text}");
}

#[test]
fn the_failure_never_echoes_a_maintenance_page() {
    let secret = "FAKE-SECRET-err-4444";
    let f = judge(ApiId::Ka10081, 200, &format!("<html>{secret}</html>")).unwrap_err();
    assert!(!format!("{f} {f:?}").contains(secret), "{f:?}");
}

#[test]
fn a_return_message_that_is_not_a_string_is_never_success() {
    for msg in [json!(["[8050:blocked]"]), json!({"detail": "[8050:blocked]"}), json!(42), json!(false)] {
        let body = json!({"return_code": 0, "return_msg": msg, "list": []}).to_string();
        assert_eq!(category(ApiId::Ka10099, 200, &body), Some(Protocol), "{msg}");
        assert_eq!(category(ApiId::Ka10099, 429, &body), Some(Protocol), "{msg}: 429여도 형식 오류가 이긴다");
    }
    for msg in [json!(null), json!("정상")] {
        let body = json!({"return_code": 0, "return_msg": msg, "list": []}).to_string();
        assert_eq!(judge(ApiId::Ka10099, 200, &body).map(|_| ()), Ok(()), "{msg}");
    }
    assert_eq!(judge(ApiId::Ka10099, 200, r#"{"return_code": 0, "list": []}"#).map(|_| ()), Ok(()), "메시지가 없어도 된다");
}

#[test]
fn http_fallback_without_a_detail() {
    assert_eq!(category(ApiId::Ka10081, 429, "{}"), Some(RateLimit));
    assert_eq!(category(ApiId::Ka10081, 500, r#"{"return_code": 1, "return_msg": "오류"}"#), Some(Transient));
    assert_eq!(category(ApiId::Ka10081, 501, "[]"), Some(Transient));
    assert_eq!(category(ApiId::Ka10081, 403, "{}"), Some(Unknown), "401·403만으로 토큰을 다시 받지 않는다");
    assert_eq!(category(ApiId::Ka10081, 200, r#"{"return_code": 1, "return_msg": "알 수 없음"}"#), Some(Unknown));
}

#[test]
fn detail_parser() {
    assert_eq!(rest_details("입력 값 오류입니다[1511:필수]"), [1511]);
    assert_eq!(rest_details("허용된 요청 개수를 초과하였습니다[1634]"), [1634]);
    assert_eq!(rest_details("a[x] b[8005:y]"), [8005]);
    assert!(rest_details("[17000]").is_empty());
    assert!(rest_details("[170]").is_empty());
    assert!(rest_details("[1700").is_empty());
    assert!(rest_details("[1700x]").is_empty());
    assert!(rest_details("정상적으로 처리되었습니다").is_empty());
    assert!(rest_details("[１７００]").is_empty());
    assert_eq!(rest_details("[8005:a] [8005:b]"), [8005]);
    assert_eq!(rest_details("[1700:a] [8005:b]"), [1700, 8005]);
}

#[test]
fn conflicting_details_prefer_auth_blocked_then_fail_as_protocol() {
    assert_eq!(category(ApiId::Ka10081, 200, r#"{"return_code": 5, "return_msg": "[1700:a][8050:b]"}"#), Some(AuthBlocked));
    assert_eq!(category(ApiId::Ka10081, 200, r#"{"return_code": 5, "return_msg": "[1700:a][8005:b]"}"#), Some(Protocol));
}

fn business_rejection(msg: &str) -> Failure {
    let body = json!({"return_code": 20, "return_msg": msg}).to_string();
    judge(ApiId::Ka10081, 200, &body).unwrap_err()
}

#[test]
fn a_business_rejection_keeps_the_inner_reason_number_and_stops_nothing() {
    let cases = [
        ("[2000](571455:합성 매도 사유)", Some(571455)),
        ("[2000](571489:합성 휴장 사유)", Some(571489)),
        ("[2000](599999:표에 없는 합성 사유)", Some(599999)),
        ("[2000](503721)", Some(503721)),
        ("[2000]", None),
        ("[2000:합성 사유]", None),
        ("[2000](57148:합성)", None),
        ("[2000](5714890:합성)", None),
        ("[2000] (571489:합성)", None),
        ("[2000](５７１４８９:합성)", None),
        ("[2000](57148a:합성)", None),
        ("[2000](571489", None),
    ];
    for (msg, want) in cases {
        let f = business_rejection(msg);
        assert_eq!((f.category(), f.detail(), f.vendor_reason().map(VendorReason::number)), (BusinessRejected, Some(Rest(2000)), want), "{msg}");
        assert_eq!((f.policy(), f.surface()), (p_never_nothing(), Surface::Unavailable), "{msg}");
    }
    let sell = business_rejection("[2000](571455:합성)");
    assert_eq!((sell.http_status(), sell.return_code()), (Some(200), Some(20)));
    assert!(sell.to_string().contains("상세 [2000](571455)"), "{sell}");
}

fn p_never_nothing() -> Policy {
    Policy { retry: Retry::Never, stop: Stop::Nothing }
}

#[test]
fn a_business_rejection_while_issuing_stops_the_path() {
    let body = r#"{"return_code": 20, "return_msg": "[2000](571489:합성)"}"#;
    let f = judge(ApiId::Au10001, 200, body).unwrap_err();
    assert_eq!((f.category(), f.policy().stop, f.surface()), (BusinessRejected, Stop::Path, Surface::AuthFailed));
    assert_eq!(policy(Phase::Market, BusinessRejected), p_never_nothing());
}

#[test]
fn a_business_rejection_says_what_we_know_and_never_echoes_the_message() {
    let secret = "FAKE-SECRET-err-3333";
    let f = business_rejection(&format!("[2000](571455:{secret})"));
    let text = f.to_string();
    assert!(!format!("{f} {f:?}").contains(secret), "{f:?}");
    assert!(text.contains("571455") && text.contains("매도할 잔고"), "{text}");
    for stop_words in ["다시 켤", "운영자", "멈"] {
        assert!(!text.contains(stop_words), "{stop_words}: {text}");
    }
    let unlisted = business_rejection(&format!("[2000](599999:{secret})")).to_string();
    assert!(unlisted.starts_with("키움이 이 조회를 거절했습니다(") && unlisted.contains("599999") && !unlisted.contains(secret), "{unlisted}");
    for (number, _) in KNOWN_VENDOR_REASONS {
        assert!(VendorReason(*number).known_text().is_some());
    }
}

#[test]
fn only_a_market_answer_from_an_upstream_that_is_down_waits_for_a_second_one_before_it_stops_anything() {
    let page = judge(ApiId::Ka10004, 502, "<html><body>502 Bad Gateway</body></html>").unwrap_err();
    assert!(page.policy().stop.waits_for_second_answer());
    for phase in [Phase::Issue, Phase::Market] {
        for c in [RateLimit, Transient, TokenInvalid, AuthBlocked, AuthIndeterminate, InvalidRequest, BusinessRejected, Unknown, Protocol, Unsupported] {
            assert!(!policy(phase, c).stop.waits_for_second_answer(), "{phase:?} {c:?}");
        }
    }
    assert!(CONFIRM_DELAY < CONFIRM_WINDOW);
}

#[test]
fn retry_and_stop_by_category() {
    for phase in [Phase::Issue, Phase::Market] {
        for c in [AuthBlocked, Unknown, Protocol, AuthIndeterminate, InvalidRequest] {
            assert_eq!(policy(phase, c).retry, Retry::Never, "{phase:?} {c:?}");
        }
        assert_eq!(policy(phase, AuthBlocked).stop, Stop::Everything);
    }
    assert_eq!(policy(Phase::Market, Unknown).stop, Stop::PathGate);
    assert_eq!(policy(Phase::Market, Unsupported).stop, Stop::Path);
    assert_eq!(policy(Phase::Market, Protocol).stop, Stop::LongPathGate);
    assert_eq!(policy(Phase::Market, SymbolMismatch).stop, Stop::Nothing, "다른 종목은 계속 받는다");
    assert_eq!(policy(Phase::Market, RateLimit).stop, Stop::Gate);
    assert_eq!(policy(Phase::Market, Transient).stop, Stop::Gate);
    assert_eq!(policy(Phase::Market, AuthIndeterminate).stop, Stop::AuthGate);
    assert_eq!(policy(Phase::Issue, Unknown).stop, Stop::Path);
    assert_eq!(policy(Phase::Issue, AuthIndeterminate).stop, Stop::PathOnRepeat);
    assert_eq!(policy(Phase::Issue, Transient).stop, Stop::IssueInterval);
    assert_eq!(policy(Phase::Market, TokenInvalid).retry, Retry::RefreshTokenOnce);
    assert_eq!(policy(Phase::Issue, Transient).retry, Retry::Never, "발급은 일반 재시도를 쓰지 않는다");
}

#[test]
fn observed_1631_is_transient_on_market_and_issue_interval_on_issue() {
    let body = r#"{"return_code": 7, "return_msg": "일시 오류[1631]"}"#;
    let market = judge(ApiId::Ka10032, 200, body).unwrap_err();
    assert_eq!((market.category(), market.detail(), market.return_code()), (Transient, Some(Rest(1631)), Some(7)));
    assert_eq!(market.policy(), Policy { retry: Retry::Backoff, stop: Stop::Gate });
    let issue = judge(ApiId::Au10001, 200, body).unwrap_err();
    assert_eq!(issue.category(), Transient);
    assert_eq!(issue.policy(), Policy { retry: Retry::Never, stop: Stop::IssueInterval });
}

#[test]
fn market_failures_keep_no_message() {
    let secret = "FAKE-SECRET-err-2222";
    for body in [
        format!(r#"{{"return_code": 1, "return_msg": "실패[8999:{secret}]"}}"#),
        format!(r#"{{"return_code": 2, "return_msg": "입력 값 오류입니다[1511:{secret}]"}}"#),
        format!(r#"{{"return_code": 9, "return_msg": "{secret}"}}"#),
    ] {
        let f = judge(ApiId::Ka10081, 200, &body).unwrap_err();
        assert!(!format!("{f} {f:?}").contains(secret), "{f:?}");
    }
}

#[test]
fn a_timeout_names_the_seconds_and_the_stage() {
    use crate::transport::{Stage, TransportError};
    let text = Failure::transport(ApiId::Ka10081, TransportError { stage: Stage::AwaitResponse, timed_out: true }).to_string();
    assert_eq!(text, "키움 응답이 15초 안에 오지 않았습니다(ka10081, 응답 대기 단계)");
    let refused = Failure::transport(ApiId::Ka10081, TransportError { stage: Stage::Connect, timed_out: false }).to_string();
    assert!(refused.contains("연결 단계") && !refused.contains("초 안에 오지 않았습니다"), "{refused}");
}

#[test]
fn issue_failures_keep_no_message() {
    let body = r#"{"return_code": 3, "return_msg": "실패[8002:FAKE-APPKEY-err-1111]"}"#;
    let f = judge(ApiId::Au10001, 200, body).unwrap_err();
    assert!(!format!("{f} {f:?}").contains("FAKE-APPKEY"), "{f:?}");
}

#[test]
fn ws_control_8050_is_official_auth_blocked() {
    assert_eq!(rule(WsControl(8050)), Some(Known(AuthBlocked, Official)));
    assert_eq!(classify(WsControl(8050)), AuthBlocked);
    for msg in ["인증에 실패했습니다[8050:지정단말기 인증 실패]", "인증에 실패했습니다 (CODE=8050)"] {
        let reply = json!({"return_code": 3, "return_msg": msg});
        let rejection = judge_ws_ack(reply.as_object().unwrap()).unwrap_err();
        assert_eq!(rejection, WsRejection { category: AuthBlocked, return_code: Some(3), detail: Some(8050) }, "{msg}");
    }
}

#[test]
fn business_message_prefers_known_text_and_strips_wrapper_only_on_business_rejections() {
    let known = business_rejection("[2000](571455:내부 원문)");
    assert_eq!(known.business_message(), Some("매도할 잔고가 부족합니다(보유하지 않은 종목)"));

    let custom = business_rejection("[2000](599999:신용매수 불가 종목입니다)");
    assert_eq!(custom.business_message(), Some("신용매수 불가 종목입니다"));

    let bracketed = business_rejection("[2000:신용한도 초과]");
    assert_eq!(bracketed.business_message(), Some("신용한도 초과"));

    let long = business_rejection(&format!("[2000](599999:{})", "가".repeat(200)));
    assert_eq!(long.business_message().map(|s| s.chars().count()), Some(160));

    let empty = business_rejection("[2000]");
    assert_eq!(empty.business_message(), None);

    let auth = judge(ApiId::Au10001, 200, r#"{"return_code": 3, "return_msg": "실패[8002:FAKE-APPKEY]"}"#).unwrap_err();
    assert_eq!(auth.business_message(), None);
}
