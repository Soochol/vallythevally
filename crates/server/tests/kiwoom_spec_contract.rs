use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use domain::{IndexCode, KstDate, KstTime, Period, StockCode, TimeOfDay, Venue};
use futures::future::BoxFuture;
use serde::de::value::StrDeserializer;
use serde::de::{self, DeserializeOwned, DeserializeSeed, Deserializer, IntoDeserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Value, json};
use server::clock::Clock;
use server::config::Secret;
use server::history::{InvestorSide as HistoryInvestorSide, InvestorUnit as HistoryInvestorUnit};
use server::investor_days::InvestorUnit as DayUnit;
use server::kiwoom::api::{
    AfterCloseInvestorTrade, AllIndices, ApiId, BalanceOrder, CreditRatioRanking, DailyChart, DailyStockPrice, ExpectedExecutionRanking, ExpectedOrder, ForeignStreakRanking, IndexDailyChart,
    IndexMinuteChart, IndexMonthlyChart, IndexWeeklyChart, IndexYearlyChart, InstitutionForeignStreak, InvestorGroup, InvestorNetRanking, InvestorUnit, LimitMoves, ListedMarket, ManagedIssues,
    MarketRequest, MinimumTradeValue, MinuteChart, MonthlyChart, MostViewedRanking, NetSide, OrderBookBalanceRanking, PriceChangeRanking, PriceDirection, ProgramNetRanking, ProgramSide,
    ProgramTrendByDay, ProgramTrendByMinute, RankMarket, SectorCodeList, SectorInvestorNet, StockBasicInfo, StockForeignHoldings, StockInvestorChart, StockInvestorDays, StockList, StockOrderBook,
    StockProgramDaily, StockProgramStatus, StockProgramTrades, StockQuotes, StockTrades, StreakSide, SurgeBaseline, SurgeOrder, ThemeGroups, ThemeMembers, TradeValueRanking, TradingSession,
    TradingVolumeRanking, ViTriggeredStocks, ViewWindow, VolumeOrder, VolumeSurgeRanking, WeeklyChart, YearlyChart,
};
use server::kiwoom::auth::KiwoomAuth;
use server::kiwoom::error::{Basis, CODE_TABLE, CodeKey, Rule};
use server::kiwoom::rest::KiwoomRest;
use server::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use server::kiwoom::wire;
use server::trading::TradingApiId;

const SPEC_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../third_party/kiwoom-rest-api/kiwoom_api_spec.json");
const EXPECTED_METHOD: &str = "POST";
const ENVELOPE_FIELDS: [&str; 2] = ["return_code", "return_msg"];

struct SpecField {
    kind: String,
    required: bool,
}

struct SpecTr {
    url: String,
    method: String,
    request: BTreeMap<String, SpecField>,
    response: BTreeMap<String, SpecField>,
}

struct Spec {
    trs: BTreeMap<String, SpecTr>,
    error_codes: BTreeSet<u16>,
}

impl SpecTr {
    fn request_names(&self) -> BTreeSet<&str> {
        self.request.keys().map(String::as_str).filter(|path| !path.contains('.')).collect()
    }
}

fn spec_fields(elements: &Value) -> BTreeMap<String, SpecField> {
    let mut fields = BTreeMap::new();
    let mut parents: Vec<String> = Vec::new();
    for element in elements.as_array().into_iter().flatten() {
        let depth = element["depth"].as_u64().unwrap_or(0) as usize;
        parents.truncate(depth);
        let name = element["element"].as_str().expect("명세 필드에 element가 있다").to_owned();
        let path = parents.iter().chain([&name]).cloned().collect::<Vec<_>>().join(".");
        fields.insert(path, SpecField { kind: element["type"].as_str().unwrap_or("").to_owned(), required: element["required"] == "Y" });
        parents.push(name);
    }
    fields
}

fn spec() -> &'static Spec {
    static SPEC: OnceLock<Spec> = OnceLock::new();
    SPEC.get_or_init(|| {
        let root: Value = serde_json::from_str(&std::fs::read_to_string(SPEC_PATH).expect("third_party/kiwoom-rest-api/kiwoom_api_spec.json을 읽는다")).unwrap();
        let trs = root["apis"]
            .as_object()
            .unwrap()
            .values()
            .map(|api| {
                let id = api["meta"]["API ID"].as_str().unwrap().to_owned();
                let tr = SpecTr {
                    url: api["meta"]["URL"].as_str().unwrap_or("").to_owned(),
                    method: api["meta"]["Method"].as_str().unwrap_or("").to_owned(),
                    request: spec_fields(&api["request"]["body"]),
                    response: spec_fields(&api["response"]["body"]),
                };
                (id, tr)
            })
            .collect();
        let error_codes = root["error_codes"].as_array().unwrap().iter().map(|row| row["오류코드"].as_str().unwrap().parse().unwrap()).collect();
        Spec { trs, error_codes }
    })
}

#[derive(Debug)]
struct ProbeError(String);

impl fmt::Display for ProbeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ProbeError {}

impl de::Error for ProbeError {
    fn custom<T: fmt::Display>(message: T) -> Self {
        ProbeError(message.to_string())
    }
}

struct Declared {
    path: Vec<&'static str>,
    fields: &'static [&'static str],
}

#[derive(Default)]
struct Walk {
    declared: RefCell<Vec<Declared>>,
}

struct Probe<'w> {
    walk: &'w Walk,
    path: Vec<&'static str>,
}

struct Elements<'w> {
    walk: &'w Walk,
    path: Vec<&'static str>,
    left: usize,
}

struct FieldMap<'w> {
    walk: &'w Walk,
    path: Vec<&'static str>,
    fields: &'static [&'static str],
    index: usize,
}

struct NoEntries;

fn declared_fields<R: DeserializeOwned>() -> Vec<Declared> {
    let walk = Walk::default();
    let _ = R::deserialize(Probe { walk: &walk, path: Vec::new() });
    walk.declared.into_inner()
}

macro_rules! answer {
    ($visit:ident($value:expr): $($method:ident)*) => {
        $(fn $method<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, ProbeError> {
            visitor.$visit($value)
        })*
    };
}

impl<'de, 'w> Deserializer<'de> for Probe<'w> {
    type Error = ProbeError;

    answer!(visit_str("0"): deserialize_any deserialize_str deserialize_string deserialize_identifier);
    answer!(visit_u64(0): deserialize_u8 deserialize_u16 deserialize_u32 deserialize_u64);
    answer!(visit_i64(0): deserialize_i8 deserialize_i16 deserialize_i32 deserialize_i64);
    answer!(visit_f64(0.0): deserialize_f32 deserialize_f64);
    answer!(visit_bool(false): deserialize_bool);
    answer!(visit_char('0'): deserialize_char);
    answer!(visit_bytes(b"0"): deserialize_bytes deserialize_byte_buf);

    fn deserialize_unit<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_unit()
    }

    fn deserialize_ignored_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_unit()
    }

    fn deserialize_unit_struct<V: Visitor<'de>>(self, _: &'static str, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_unit()
    }

    fn deserialize_newtype_struct<V: Visitor<'de>>(self, _: &'static str, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_newtype_struct(self)
    }

    fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_some(self)
    }

    fn deserialize_seq<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_seq(Elements { walk: self.walk, path: self.path, left: 1 })
    }

    fn deserialize_tuple<V: Visitor<'de>>(self, len: usize, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_seq(Elements { walk: self.walk, path: self.path, left: len })
    }

    fn deserialize_tuple_struct<V: Visitor<'de>>(self, _: &'static str, len: usize, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_seq(Elements { walk: self.walk, path: self.path, left: len })
    }

    fn deserialize_map<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, ProbeError> {
        visitor.visit_map(NoEntries)
    }

    fn deserialize_struct<V: Visitor<'de>>(self, _: &'static str, fields: &'static [&'static str], visitor: V) -> Result<V::Value, ProbeError> {
        self.walk.declared.borrow_mut().push(Declared { path: self.path.clone(), fields });
        visitor.visit_map(FieldMap { walk: self.walk, path: self.path, fields, index: 0 })
    }

    fn deserialize_enum<V: Visitor<'de>>(self, name: &'static str, _: &'static [&'static str], _: V) -> Result<V::Value, ProbeError> {
        Err(ProbeError(format!("열거형 {name}은 필드를 알려 주지 않는다")))
    }
}

impl<'de, 'w> SeqAccess<'de> for Elements<'w> {
    type Error = ProbeError;

    fn next_element_seed<T: DeserializeSeed<'de>>(&mut self, seed: T) -> Result<Option<T::Value>, ProbeError> {
        if self.left == 0 {
            return Ok(None);
        }
        self.left -= 1;
        seed.deserialize(Probe { walk: self.walk, path: self.path.clone() }).map(Some)
    }
}

impl<'de, 'w> MapAccess<'de> for FieldMap<'w> {
    type Error = ProbeError;

    fn next_key_seed<K: DeserializeSeed<'de>>(&mut self, seed: K) -> Result<Option<K::Value>, ProbeError> {
        let Some(name) = self.fields.get(self.index) else {
            return Ok(None);
        };
        let key: StrDeserializer<'_, ProbeError> = (*name).into_deserializer();
        seed.deserialize(key).map(Some)
    }

    fn next_value_seed<V: DeserializeSeed<'de>>(&mut self, seed: V) -> Result<V::Value, ProbeError> {
        let name = self.fields[self.index];
        self.index += 1;
        let mut path = self.path.clone();
        path.push(name);
        seed.deserialize(Probe { walk: self.walk, path })
    }
}

impl<'de> MapAccess<'de> for NoEntries {
    type Error = ProbeError;

    fn next_key_seed<K: DeserializeSeed<'de>>(&mut self, _: K) -> Result<Option<K::Value>, ProbeError> {
        Ok(None)
    }

    fn next_value_seed<V: DeserializeSeed<'de>>(&mut self, _: V) -> Result<V::Value, ProbeError> {
        Err(ProbeError("항목이 없다".into()))
    }
}

enum ResponseSource {
    Declared(fn() -> Vec<Declared>),
    Fixture { file: &'static str, read: fn(&Value) -> BTreeSet<String> },
}

struct Sample {
    api: ApiId,
    body: Value,
    response: ResponseSource,
}

fn sample<R: MarketRequest>(request: R) -> Sample {
    Sample { api: R::API_ID, body: serde_json::to_value(request).unwrap(), response: ResponseSource::Declared(declared_fields::<R::Response>) }
}

fn fixture_sample<R: MarketRequest>(request: R, file: &'static str) -> Sample
where
    R::Response: fmt::Debug,
{
    Sample { api: R::API_ID, body: serde_json::to_value(request).unwrap(), response: ResponseSource::Fixture { file, read: read_fields::<R::Response> } }
}

fn fixture_keys_sample<R: MarketRequest>(request: R, file: &'static str) -> Sample {
    Sample { api: R::API_ID, body: serde_json::to_value(request).unwrap(), response: ResponseSource::Fixture { file, read: fixture_keys } }
}

fn json_paths(value: &Value, prefix: &str, out: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            for (name, child) in map.iter().filter(|(name, _)| !(name.starts_with('_') || prefix.is_empty() && ENVELOPE_FIELDS.contains(&name.as_str()))) {
                let path = if prefix.is_empty() { name.clone() } else { format!("{prefix}.{name}") };
                out.insert(path.clone());
                json_paths(child, &path, out);
            }
        }
        Value::Array(items) => items.iter().for_each(|item| json_paths(item, prefix, out)),
        _ => {}
    }
}

fn remove_path(value: &mut Value, path: &[&str]) {
    match (value, path) {
        (Value::Array(items), _) => items.iter_mut().for_each(|item| remove_path(item, path)),
        (Value::Object(map), [last]) => {
            map.remove(*last);
        }
        (Value::Object(map), [first, rest @ ..]) => {
            if let Some(child) = map.get_mut(*first) {
                remove_path(child, rest);
            }
        }
        _ => {}
    }
}

fn read_fields<R: DeserializeOwned + fmt::Debug>(fixture: &Value) -> BTreeSet<String> {
    let parse = |value: &Value| format!("{:?}", serde_json::from_value::<R>(value.clone()));
    let baseline = parse(fixture);
    assert!(!baseline.starts_with("Err"), "표본 fixture를 해석기가 읽지 못한다: {baseline}");
    fixture_keys(fixture)
        .into_iter()
        .filter(|path| {
            let mut without = fixture.clone();
            remove_path(&mut without, &path.split('.').collect::<Vec<_>>());
            parse(&without) != baseline
        })
        .collect()
}

fn fixture_keys(fixture: &Value) -> BTreeSet<String> {
    let mut paths = BTreeSet::new();
    json_paths(fixture, "", &mut paths);
    paths
}

fn fixture_body(file: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/kiwoom").join(file);
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))).unwrap()
}

fn response_paths(sample: &Sample) -> Option<BTreeSet<String>> {
    match &sample.response {
        ResponseSource::Declared(declared) => {
            let declared = declared();
            declared.iter().any(|entry| entry.path.is_empty()).then(|| {
                declared.iter().flat_map(|entry| entry.fields.iter().map(|field| entry.path.iter().copied().chain([*field]).collect::<Vec<_>>().join("."))).collect()
            })
        }
        ResponseSource::Fixture { file, read } => Some(read(&fixture_body(file))),
    }
}

struct CaptureTransport {
    sent: Mutex<Vec<(&'static str, String)>>,
}

impl Transport for CaptureTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        self.sent.lock().unwrap().push((request.api_id.as_str(), request.body.expose().clone()));
        let body = json!({"token": "FAKE-TOKEN", "expires_dt": "20991231235959", "return_code": 0, "return_msg": "정상적으로 처리되었습니다"}).to_string();
        Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body }) })
    }
}

fn token_sample() -> Sample {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let transport = Arc::new(CaptureTransport { sent: Mutex::new(Vec::new()) });
    runtime.block_on(async {
        let clock = Clock::fake(KstTime::from_kst_civil(KstDate::new(2026, 11, 9).unwrap(), TimeOfDay::MIDNIGHT));
        let auth = KiwoomAuth::new(Secret::new("FAKE-APPKEY".into()), Secret::new("FAKE-SECRET".into()), None);
        let rest = KiwoomRest::new(transport.clone(), auth, clock);
        tokio::time::timeout(std::time::Duration::from_secs(10), rest.issue_token()).await.expect("토큰 발급이 끝난다").expect("합성 응답으로 토큰을 받는다");
    });
    let sent = transport.sent.lock().unwrap();
    let (_, body) = sent.iter().find(|(api, _)| *api == ApiId::Au10001.as_str()).expect("토큰 발급 요청이 나간다");
    Sample { api: ApiId::Au10001, body: serde_json::from_str(body).unwrap(), response: ResponseSource::Declared(declared_fields::<wire::TokenResponse>) }
}

fn market_samples() -> Vec<Sample> {
    let code = StockCode::parse("005930").unwrap();
    let today = KstDate::new(2026, 11, 9).unwrap();
    let kospi = IndexCode::KOSPI;
    vec![
        sample(DailyChart::new(code, Venue::Combined, today)),
        sample(WeeklyChart::new(code, Venue::Krx, today)),
        sample(MonthlyChart::new(code, Venue::Nxt, today)),
        sample(YearlyChart::new(code, Venue::Combined, today)),
        sample(IndexDailyChart::new(kospi, today)),
        sample(IndexWeeklyChart::new(kospi, today)),
        sample(IndexMonthlyChart::new(kospi, today)),
        sample(IndexYearlyChart::new(kospi, today)),
        sample(MinuteChart::new(code, Venue::Combined, Period::M1, today).unwrap()),
        sample(IndexMinuteChart::new(kospi, Period::M1, today).unwrap()),
        sample(StockList::EXCHANGE),
        sample(StockList::KOSDAQ),
        sample(SectorCodeList::KOSPI),
        fixture_sample(StockQuotes::new(&[code], Venue::Combined).unwrap(), "ka10095_synthetic.json"),
        sample(StockBasicInfo::new(code)),
        sample(StockForeignHoldings::new(code)),
        sample(StockInvestorDays::new(code, today, DayUnit::Amount)),
        sample(StockInvestorDays::new(code, today, DayUnit::Shares)),
        fixture_sample(StockOrderBook::new(code, Venue::Combined), "ka10004_005930_AL.json"),
        sample(StockTrades::new(code, Venue::Combined)),
        sample(StockProgramTrades::new(code, today)),
        sample(StockProgramDaily::new(code, today)),
        sample(TradeValueRanking::new(RankMarket::All, Venue::Combined, ManagedIssues::Include)),
        sample(TradingVolumeRanking::new(VolumeOrder::Volume, RankMarket::All, Venue::Combined, TradingSession::All, ManagedIssues::Exclude)),
        sample(VolumeSurgeRanking::new(RankMarket::Kospi, Venue::Krx, SurgeBaseline::PreviousDay, SurgeOrder::Volume, ManagedIssues::Include)),
        sample(VolumeSurgeRanking::new(RankMarket::Kospi, Venue::Krx, SurgeBaseline::OneMinute, SurgeOrder::Rate, ManagedIssues::Include)),
        sample(PriceChangeRanking::new(PriceDirection::Rising, RankMarket::All, Venue::Combined, LimitMoves::Include, MinimumTradeValue::Any, ManagedIssues::Include)),
        sample(ExpectedExecutionRanking::new(ExpectedOrder::Rising, RankMarket::All, Venue::Combined, ManagedIssues::Include)),
        sample(InvestorNetRanking::new(InvestorGroup::Foreigner, NetSide::Buying, InvestorUnit::Amount, RankMarket::All)),
        sample(ForeignStreakRanking::new(StreakSide::Buying, RankMarket::All, Venue::Combined)),
        sample(ProgramNetRanking::new(ProgramSide::NetBuying, ListedMarket::Kospi, Venue::Combined)),
        sample(OrderBookBalanceRanking::new(BalanceOrder::NetBuyBalance, ListedMarket::Kospi, Venue::Combined, ManagedIssues::Include)),
        sample(CreditRatioRanking::new(RankMarket::All, Venue::Combined, ManagedIssues::Include)),
        sample(MostViewedRanking::new(ViewWindow::Today)),
        sample(AllIndices::new(ListedMarket::Kospi)),
        sample(SectorInvestorNet::new(ListedMarket::Kospi, today)),
        sample(ProgramTrendByMinute::new(ListedMarket::Kospi, today)),
        sample(ProgramTrendByDay::new(ListedMarket::Kosdaq, today)),
        fixture_keys_sample(ThemeGroups::by_change_rate(5, Venue::Combined).unwrap(), "ka90001_synthetic.json"),
        fixture_keys_sample(ThemeMembers::new("123", 5, Venue::Combined).unwrap(), "ka90002_synthetic.json"),
        sample(InstitutionForeignStreak::new(StreakSide::Buying, ListedMarket::Kospi)),
        sample(ViTriggeredStocks::KRX_TODAY),
        sample(StockInvestorChart::new(code, Venue::Combined, today, HistoryInvestorSide::Buy, HistoryInvestorUnit::Amount)),
        sample(AfterCloseInvestorTrade::new(ListedMarket::Kospi, Venue::Combined, HistoryInvestorSide::Buy, HistoryInvestorUnit::Amount)),
        sample(DailyStockPrice::new(code, today)),
        sample(StockProgramStatus::new(today, ListedMarket::Kospi, Venue::Combined)),
    ]
}

fn samples() -> &'static [Sample] {
    static SAMPLES: OnceLock<Vec<Sample>> = OnceLock::new();
    SAMPLES.get_or_init(|| {
        let mut samples = market_samples();
        samples.push(token_sample());
        samples
    })
}

const MARKET_TRS_WITHOUT_REQUEST_TYPE: [ApiId; 1] = [ApiId::Ka10100];

const TRADING_TRS: [TradingApiId; 9] = [
    TradingApiId::Ka00001,
    TradingApiId::Kt00018,
    TradingApiId::Ka10075,
    TradingApiId::Kt00011,
    TradingApiId::Kt00007,
    TradingApiId::Kt10000,
    TradingApiId::Kt10001,
    TradingApiId::Kt10002,
    TradingApiId::Kt10003,
];

fn our_trs() -> BTreeMap<&'static str, &'static str> {
    let market = samples().iter().map(|sample| sample.api).chain(MARKET_TRS_WITHOUT_REQUEST_TYPE).map(|api| (api.as_str(), api.path()));
    let trading = TRADING_TRS.iter().map(|api| (api.as_str(), api.path()));
    market.chain(trading).collect()
}

fn enum_variants(relative_path: &str, name: &str) -> BTreeSet<String> {
    let source = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(relative_path)).expect("열거형이 있는 소스를 읽는다");
    let declaration = format!("pub enum {name} {{");
    let body = &source[source.find(&declaration).unwrap_or_else(|| panic!("{relative_path}에 {declaration}가 없다")) + declaration.len()..];
    let body = &body[..body.find("\n}").unwrap()];
    body.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with("//") && !line.starts_with('#')).map(|line| line.trim_end_matches(',').to_owned()).collect()
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    UndocumentedRequestField,
    RequiredRequestFieldOmitted,
    UndocumentedResponseField,
    ResponseNotReadable,
}

struct Known {
    tr: &'static str,
    kind: Kind,
    field: &'static str,
    reason: &'static str,
}

const SHARED_CHART_ROW: &str = "일·주·월·연봉과 분봉이 같은 ChartRow를 쓴다. 시각 필드는 RowTime이 고르고 trde_prica는 일봉 해석만 읽으며 모든 필드가 serde(default)라 없어도 안전하다";

const KNOWN: &[Known] = &[
    Known {
        tr: "ka20003",
        kind: Kind::UndocumentedRequestField,
        field: "mrkt_tp",
        reason: "코스닥을 가르려고 보낸다(docs/market-overview-api.md). 명세 request에는 inds_cd뿐이다. 명세 불일치로 보고하고 오케스트레이터가 정한다",
    },
    Known {
        tr: "ka10054",
        kind: Kind::UndocumentedResponseField,
        field: "motn_stk.motn_tp",
        reason: "행 해석 구조체가 읽지만 명세 응답에 없다. serde(default)라 없어도 안전하다. 명세 불일치로 보고한다",
    },
    Known {
        tr: "ka10054",
        kind: Kind::UndocumentedResponseField,
        field: "motn_stk.mrkt_nm",
        reason: "행 해석 구조체가 읽지만 명세 응답에 없다. serde(default)라 없어도 안전하다. 명세 불일치로 보고한다",
    },
    Known { tr: "ka10080", kind: Kind::UndocumentedResponseField, field: "stk_min_pole_chart_qry.dt", reason: SHARED_CHART_ROW },
    Known { tr: "ka10080", kind: Kind::UndocumentedResponseField, field: "stk_min_pole_chart_qry.trde_prica", reason: SHARED_CHART_ROW },
    Known { tr: "ka10081", kind: Kind::UndocumentedResponseField, field: "stk_dt_pole_chart_qry.cntr_tm", reason: SHARED_CHART_ROW },
    Known { tr: "ka10082", kind: Kind::UndocumentedResponseField, field: "stk_stk_pole_chart_qry.cntr_tm", reason: SHARED_CHART_ROW },
    Known { tr: "ka10083", kind: Kind::UndocumentedResponseField, field: "stk_mth_pole_chart_qry.cntr_tm", reason: SHARED_CHART_ROW },
    Known { tr: "ka10094", kind: Kind::UndocumentedResponseField, field: "stk_yr_pole_chart_qry.cntr_tm", reason: SHARED_CHART_ROW },
    Known { tr: "ka20005", kind: Kind::UndocumentedResponseField, field: "inds_min_pole_qry.dt", reason: SHARED_CHART_ROW },
    Known { tr: "ka20005", kind: Kind::UndocumentedResponseField, field: "inds_min_pole_qry.trde_prica", reason: SHARED_CHART_ROW },
    Known { tr: "ka20006", kind: Kind::UndocumentedResponseField, field: "inds_dt_pole_qry.cntr_tm", reason: SHARED_CHART_ROW },
    Known { tr: "ka20007", kind: Kind::UndocumentedResponseField, field: "inds_stk_pole_qry.cntr_tm", reason: SHARED_CHART_ROW },
    Known { tr: "ka20008", kind: Kind::UndocumentedResponseField, field: "inds_mth_pole_qry.cntr_tm", reason: SHARED_CHART_ROW },
    Known { tr: "ka20019", kind: Kind::UndocumentedResponseField, field: "inds_yr_pole_qry.cntr_tm", reason: SHARED_CHART_ROW },
];

const OFFICIAL_RULES_ABSENT_FROM_SPEC: &[(u16, &str)] = &[
    (1518, "연속조회 키 형식 오류. 공식 오류코드 목록(error_codes)에 없고 return_msg의 [1518:...] 꼴로만 온다. 직결 엔진 시험(direct-engine scenarios)이 이 응답을 다룬다"),
    (1904, "NXT 주문 불가 종목. 공식 오류코드 목록(error_codes)에 없고 return_msg의 [1904:...] 꼴로만 온다. 직결 엔진이 중립 문구로 바꿔 화면에 보인다(docs/vault.md)"),
];

fn key(tr: &str, kind: Kind, field: &str) -> String {
    format!("{tr} {kind:?} {field}")
}

fn assert_all_known(kind: Kind, found: BTreeSet<String>) {
    let known: BTreeSet<String> = KNOWN.iter().filter(|known| known.kind == kind).map(|known| key(known.tr, known.kind, known.field)).collect();
    let unexplained: Vec<_> = found.difference(&known).collect();
    let stale: Vec<_> = known.difference(&found).collect();
    assert!(unexplained.is_empty(), "공식 명세와 어긋난다(고치거나 이유와 함께 KNOWN에 둔다):\n{}", unexplained.iter().map(|k| k.as_str()).collect::<Vec<_>>().join("\n"));
    assert!(stale.is_empty(), "더는 어긋나지 않는 항목이 KNOWN에 있다(지운다):\n{}", stale.iter().map(|k| format!("{k} ({})", KNOWN.iter().find(|known| key(known.tr, known.kind, known.field) == **k).map_or("", |known| known.reason))).collect::<Vec<_>>().join("\n"));
}

#[test]
fn every_error_code_in_the_official_spec_is_an_official_rest_rule() {
    let missing: Vec<u16> = spec()
        .error_codes
        .iter()
        .copied()
        .filter(|code| !CODE_TABLE.iter().any(|(key, rule)| *key == CodeKey::Rest(*code) && matches!(rule, Rule::Known(_, Basis::Official))))
        .collect();
    assert!(missing.is_empty(), "공식 오류코드가 CODE_TABLE에 Official 근거로 없다: {missing:?}");
}

#[test]
fn every_official_rest_rule_in_the_code_table_is_in_the_spec() {
    let invented: Vec<u16> = CODE_TABLE
        .iter()
        .filter_map(|(key, rule)| match (key, rule) {
            (CodeKey::Rest(code), Rule::Known(_, Basis::Official)) => Some(*code),
            _ => None,
        })
        .filter(|code| !spec().error_codes.contains(code))
        .collect();
    let explained: Vec<u16> = OFFICIAL_RULES_ABSENT_FROM_SPEC.iter().map(|(code, _)| *code).collect();
    let unexplained: Vec<u16> = invented.iter().copied().filter(|code| !explained.contains(code)).collect();
    let stale: Vec<u16> = explained.iter().copied().filter(|code| !invented.contains(code)).collect();
    assert!(unexplained.is_empty(), "Official이라 적었지만 공식 오류코드 목록에 없다(고치거나 이유와 함께 OFFICIAL_RULES_ABSENT_FROM_SPEC에 둔다): {unexplained:?}");
    assert!(stale.is_empty(), "OFFICIAL_RULES_ABSENT_FROM_SPEC에 있지만 이제 명세에 있거나 표에 없다(지운다): {stale:?}");
}

#[test]
fn every_tr_variant_is_covered_by_this_contract() {
    let market_declared = enum_variants("../kiwoom-core/src/api_id.rs", "ApiId");
    let market_covered: BTreeSet<String> = samples().iter().map(|sample| sample.api).chain(MARKET_TRS_WITHOUT_REQUEST_TYPE).map(|api| format!("{api:?}")).collect();
    assert_eq!(market_declared, market_covered, "ApiId 변종과 이 시험이 다루는 TR이 다르다. 새 TR은 샘플 요청을 market_samples에 더한다");
    let trading_declared = enum_variants("../kiwoom-core/src/api_id.rs", "TradingApiId");
    let trading_covered: BTreeSet<String> = TRADING_TRS.iter().map(|api| format!("{api:?}")).collect();
    assert_eq!(trading_declared, trading_covered, "TradingApiId 변종과 TRADING_TRS가 다르다");
}

#[test]
fn every_tr_we_call_is_in_the_spec_with_the_same_url_and_method() {
    let mut problems = Vec::new();
    for (id, path) in our_trs() {
        match spec().trs.get(id) {
            None => problems.push(format!("{id}: 명세에 없다")),
            Some(tr) => {
                if tr.url != path {
                    problems.push(format!("{id}: URL이 다르다. 우리 {path}, 명세 {}", tr.url));
                }
                if tr.method != EXPECTED_METHOD {
                    problems.push(format!("{id}: Method가 다르다. 우리 {EXPECTED_METHOD}, 명세 {}", tr.method));
                }
            }
        }
    }
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

fn undocumented_request_fields<'a>(tr: &SpecTr, body: &'a serde_json::Map<String, Value>) -> Vec<&'a str> {
    let documented = tr.request_names();
    body.keys().map(String::as_str).filter(|name| !documented.contains(name)).collect()
}

fn omitted_required_fields<'a>(tr: &'a SpecTr, body: &serde_json::Map<String, Value>) -> Vec<&'a str> {
    tr.request_names().into_iter().filter(|name| tr.request[*name].required && !body.contains_key(*name)).collect()
}

fn undocumented_response_paths<'a>(tr: &SpecTr, paths: &'a BTreeSet<String>) -> Vec<&'a str> {
    paths.iter().map(String::as_str).filter(|path| !tr.response.contains_key(*path)).collect()
}

#[test]
fn request_field_names_are_documented_in_the_spec() {
    let mut found = BTreeSet::new();
    for sample in samples() {
        let tr = &spec().trs[sample.api.as_str()];
        for name in undocumented_request_fields(tr, sample.body.as_object().unwrap()) {
            found.insert(key(sample.api.as_str(), Kind::UndocumentedRequestField, name));
        }
    }
    assert_all_known(Kind::UndocumentedRequestField, found);
}

#[test]
fn required_request_fields_are_never_omitted() {
    let mut found = BTreeSet::new();
    for sample in samples() {
        let tr = &spec().trs[sample.api.as_str()];
        for name in omitted_required_fields(tr, sample.body.as_object().unwrap()) {
            found.insert(key(sample.api.as_str(), Kind::RequiredRequestFieldOmitted, name));
        }
    }
    assert_all_known(Kind::RequiredRequestFieldOmitted, found);
}

#[test]
fn response_field_names_we_read_are_documented_in_the_spec() {
    let mut found = BTreeSet::new();
    for sample in samples() {
        let tr = &spec().trs[sample.api.as_str()];
        let Some(paths) = response_paths(sample) else {
            continue;
        };
        for path in undocumented_response_paths(tr, &paths) {
            found.insert(key(sample.api.as_str(), Kind::UndocumentedResponseField, path));
        }
    }
    assert_all_known(Kind::UndocumentedResponseField, found);
}

#[test]
fn response_types_expose_their_fields_and_list_rows() {
    let mut found = BTreeSet::new();
    for sample in samples() {
        let ResponseSource::Declared(declared) = &sample.response else {
            continue;
        };
        let tr = &spec().trs[sample.api.as_str()];
        let declared = declared();
        if !declared.iter().any(|entry| entry.path.is_empty()) {
            found.insert(key(sample.api.as_str(), Kind::ResponseNotReadable, "(최상위)"));
        }
        for entry in &declared {
            for field in entry.fields {
                let path: Vec<&str> = entry.path.iter().copied().chain([*field]).collect();
                let is_list = tr.response.get(&path.join(".")).is_some_and(|spec_field| spec_field.kind == "LIST");
                if is_list && !declared.iter().any(|row| row.path == path) {
                    found.insert(key(sample.api.as_str(), Kind::ResponseNotReadable, &path.join(".")));
                }
            }
        }
    }
    assert_all_known(Kind::ResponseNotReadable, found);
}

#[test]
fn the_checks_catch_misspelled_and_missing_fields() {
    let daily = &spec().trs["ka10081"];
    let body = json!({"stk_cd": "005930", "base_dt": "20261109", "upd_stkpc_tp": "1", "stk_code": "005930"});
    assert_eq!(undocumented_request_fields(daily, body.as_object().unwrap()), ["stk_code"]);
    assert_eq!(omitted_required_fields(daily, json!({"stk_cd": "005930"}).as_object().unwrap()), ["base_dt", "upd_stkpc_tp"]);
    let read: BTreeSet<String> = ["stk_dt_pole_chart_qry", "stk_dt_pole_chart_qry.cur_prc", "stk_dt_pole_chart_qry.cur_pric", "cur_prc"].map(String::from).into();
    assert_eq!(undocumented_response_paths(daily, &read), ["cur_prc", "stk_dt_pole_chart_qry.cur_pric"]);
}

#[test]
fn the_declared_fields_of_a_response_type_follow_its_lists() {
    let declared = declared_fields::<wire::DailyChartResponse>();
    let root = declared.iter().find(|entry| entry.path.is_empty()).unwrap();
    assert_eq!(root.fields, ["stk_dt_pole_chart_qry"]);
    let rows = declared.iter().find(|entry| entry.path == ["stk_dt_pole_chart_qry"]).unwrap();
    assert!(rows.fields.contains(&"cur_prc") && rows.fields.contains(&"open_pric"));
}

#[test]
fn the_fixture_readers_see_the_fields_the_parsers_use() {
    let book = read_fields::<wire::StockOrderBookResponse>(&fixture_body("ka10004_005930_AL.json"));
    for name in ["bid_req_base_tm", "sel_fpr_bid", "sel_fpr_req", "buy_10th_pre_bid", "tot_sel_req", "tot_buy_req"] {
        assert!(book.contains(name), "{name}\n{book:?}");
    }
    let quotes = read_fields::<wire::StockQuotesResponse>(&fixture_body("ka10095_synthetic.json"));
    for name in ["atn_stk_infr", "atn_stk_infr.stk_cd", "atn_stk_infr.cur_prc", "atn_stk_infr.base_pric"] {
        assert!(quotes.contains(name), "{name}\n{quotes:?}");
    }
}
