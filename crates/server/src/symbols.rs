//! 메모리 종목 목록과 검색(backend.md §6.6, D5, D12).

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use domain::{IndexCode, Listing, ListingRow, Market, Symbol, SymbolInfo, SymbolKind, classify};
use tokio::sync::watch;

use crate::market_source::{GenerationTicket, MarketSource, Priority, ScreenerListing, SourceError, SourceGeneration};
use crate::shared_data::SymbolsBody;

pub use crate::kiwoom::market_source::{ListingPages, fetch_listing_rows};

pub const READY_WAIT: Duration = Duration::from_secs(10);
const MAX_RESULTS: usize = 20;
pub const MAX_LIST_PAGES: usize = 10;

#[derive(Debug, Default, Clone, Copy)]
pub struct SearchFilter {
    pub market: Option<Market>,
    pub kind: Option<SymbolKind>,
}

struct Entry {
    info: SymbolInfo,
    code: String,
    name: String,
    choseong: String,
    name_key: Vec<(u8, char)>,
}

/// 한 번 받은 목록. 통째로 바꾸기만 하고 고치지 않는다.
pub struct Directory {
    entries: Vec<Entry>,
    by_symbol: HashMap<Symbol, usize>,
    stock_count: usize,
    screener_listing: Vec<ScreenerListing>,
}

impl Directory {
    pub fn with_screener_listing(self, screener_listing: Vec<ScreenerListing>) -> Directory {
        Directory { screener_listing, ..self }
    }

    pub fn build(stocks: Vec<SymbolInfo>) -> Directory {
        let fixed = [
            SymbolInfo { symbol: Symbol::Index(IndexCode::KOSPI), name: "코스피".into(), kind: SymbolKind::Index, market: Market::Kospi, nxt_enabled: false },
            SymbolInfo { symbol: Symbol::Index(IndexCode::KOSDAQ), name: "코스닥".into(), kind: SymbolKind::Index, market: Market::Kosdaq, nxt_enabled: false },
            SymbolInfo { symbol: Symbol::Index(IndexCode::KOSPI200), name: "코스피200".into(), kind: SymbolKind::Index, market: Market::Kospi, nxt_enabled: false },
        ];
        let mut dir = Directory { entries: Vec::new(), by_symbol: HashMap::new(), stock_count: 0, screener_listing: Vec::new() };
        for info in fixed.into_iter().chain(stocks) {
            if dir.by_symbol.contains_key(&info.symbol) {
                continue;
            }
            if matches!(info.symbol, Symbol::Stock(_)) {
                dir.stock_count += 1;
            }
            let name = normalize(&info.name);
            dir.by_symbol.insert(info.symbol, dir.entries.len());
            dir.entries.push(Entry {
                code: info.symbol.as_wire(),
                choseong: name.chars().map(choseong_of).collect(),
                name_key: name.chars().map(|c| (char_class(c), c)).collect(),
                name,
                info,
            });
        }
        dir
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn stock_count(&self) -> usize {
        self.stock_count
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn get(&self, symbol: Symbol) -> Option<&SymbolInfo> {
        self.by_symbol.get(&symbol).map(|&i| &self.entries[i].info)
    }

    pub fn all(&self) -> impl Iterator<Item = &SymbolInfo> { self.entries.iter().map(|entry| &entry.info) }

    pub fn screener_listing(&self) -> &[ScreenerListing] {
        &self.screener_listing
    }

    pub fn search(&self, query: &str, filter: SearchFilter) -> Vec<SymbolInfo> {
        let q = normalize(query);
        if q.is_empty() {
            return Vec::new();
        }
        let initials = q.chars().all(is_initial_consonant);
        let mut hits: Vec<(u8, &Entry)> = self.entries.iter()
            .filter(|e| filter.market.is_none_or(|m| e.info.market == m) && filter.kind.is_none_or(|k| e.info.kind == k))
            .filter_map(|e| rank(e, &q, initials).map(|r| (r, e))).collect();
        hits.sort_by(|(ra, a), (rb, b)| (ra, a.info.kind, &a.name_key, &a.code).cmp(&(rb, b.info.kind, &b.name_key, &b.code)));
        hits.into_iter().take(MAX_RESULTS).map(|(_, e)| e.info.clone()).collect()
    }
}

pub fn directory_of(rows: &[ListingRow]) -> Directory {
    let mut stocks = Vec::new();
    let mut screener_listing = Vec::new();
    let mut unknown = Vec::new();
    for row in rows {
        match classify(row) {
            Listing::Include(info) => {
                screener_listing.extend(crate::kiwoom::wire::screener_listing(row, &info));
                stocks.push(info);
            }
            Listing::Unknown(why) => unknown.push(why),
        }
    }
    if !unknown.is_empty() {
        tracing::warn!(count = unknown.len(), first = %unknown[0], "종목 목록에 표에 없는 행이 있어 넣지 않았습니다");
    }
    Directory::build(stocks).with_screener_listing(screener_listing)
}

pub fn directory_of_body(body: &SymbolsBody) -> Directory {
    let rows: Vec<ListingRow> = body.rows.iter().map(ListingRow::from).collect();
    directory_of(&rows)
}

/// 코드 완전 일치 > 이름 완전 일치 > 코드 접두 > 이름 접두 > 초성 접두 > 이름 포함 > 초성 포함.
fn rank(e: &Entry, q: &str, initials: bool) -> Option<u8> {
    if e.code == q {
        Some(0)
    } else if e.name == q {
        Some(1)
    } else if e.code.starts_with(q) {
        Some(2)
    } else if e.name.starts_with(q) {
        Some(3)
    } else if initials && e.choseong.starts_with(q) {
        Some(4)
    } else if e.name.contains(q) {
        Some(5)
    } else if initials && e.choseong.contains(q) {
        Some(6)
    } else {
        None
    }
}

/// 앞뒤 공백 자르기, 안쪽 공백 지우기, 영문 대문자.
pub fn normalize(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).map(|c| c.to_ascii_uppercase()).collect()
}

/// 글자 종류 순서: 한글 음절 < 라틴 문자 < 숫자 < 그 밖.
fn char_class(c: char) -> u8 {
    match c {
        '가'..='힣' => 0,
        c if c.is_ascii_alphabetic() => 1,
        c if c.is_ascii_digit() => 2,
        _ => 3,
    }
}

fn is_initial_consonant(c: char) -> bool {
    ('ㄱ'..='ㅎ').contains(&c)
}

const INITIALS: [char; 19] = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

/// 한글 음절은 초성 자모로, 나머지 글자는 그대로.
fn choseong_of(c: char) -> char {
    match c {
        '가'..='힣' => INITIALS[((c as u32 - '가' as u32) / 588) as usize],
        c => c,
    }
}

/// 브라우저 요청이 기다리는 목록. 처음 받기 전에는 비어 있다.
pub struct SymbolDirectory {
    current: watch::Sender<Option<Arc<Directory>>>,
    generation: SourceGeneration,
    revision: AtomicU64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotReady {
    Timeout,
    Source(SourceError),
}

impl Default for SymbolDirectory {
    fn default() -> Self {
        SymbolDirectory { current: watch::channel(None).0, generation: SourceGeneration::default(), revision: AtomicU64::new(0) }
    }
}

impl SymbolDirectory {
    /// 처음 받기 전에는 None.
    pub fn updates(&self) -> watch::Receiver<Option<Arc<Directory>>> {
        self.current.subscribe()
    }

    pub fn generation(&self) -> SourceGeneration {
        self.generation.clone()
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::SeqCst)
    }

    pub fn replace(&self, dir: Directory) {
        self.current.send_replace(Some(Arc::new(dir)));
        self.revision.fetch_add(1, Ordering::SeqCst);
    }

    pub fn replace_if_current(&self, started: GenerationTicket, dir: Directory) -> bool {
        let replaced = self.current.send_if_modified(|current| {
            if !self.generation.is_current(started) {
                return false;
            }
            *current = Some(Arc::new(dir));
            true
        });
        if replaced {
            self.revision.fetch_add(1, Ordering::SeqCst);
        } else {
            tracing::info!("공급원이 바뀌는 중 늦게 도착한 종목 목록은 넣지 않았습니다");
        }
        replaced
    }

    /// 새 목록을 받아 통째로 바꾼다. 실패하면 이전 목록을 그대로 둔다.
    pub async fn refresh(&self, source: &dyn MarketSource, priority: Priority) -> Result<(), SourceError> {
        let started = self.generation.ticket();
        let dir = source.directory(priority).await?;
        self.replace_if_current(started, dir);
        Ok(())
    }

    /// 목록이 아직 없으면 최대 10초 기다린다.
    pub async fn ready(&self, source: &dyn MarketSource) -> Result<Arc<Directory>, NotReady> {
        if let Some(e) = source.outage() {
            return Err(NotReady::Source(e));
        }
        let mut rx = self.current.subscribe();
        if let Some(e) = source.list_outage().filter(|_| rx.borrow().is_none()) {
            return Err(NotReady::Source(e));
        }
        tokio::select! {
            biased;
            dir = tokio::time::timeout(READY_WAIT, rx.wait_for(Option::is_some)) => match dir {
                Ok(Ok(dir)) => Ok(dir.clone().expect("wait_for가 Some을 기다렸다")),
                _ => Err(NotReady::Timeout),
            },
            e = source.until_outage() => Err(NotReady::Source(e)),
            e = source.until_list_outage() => Err(NotReady::Source(e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kiwoom::rest::KiwoomRest;
    use domain::StockCode;

    fn stock(code: &str, name: &str, kind: SymbolKind) -> SymbolInfo {
        let market = if kind == SymbolKind::Etf { Market::Kospi } else { Market::Kosdaq };
        SymbolInfo { symbol: Symbol::Stock(StockCode::parse(code).unwrap()), name: name.into(), kind, market, nxt_enabled: false }
    }

    fn dir() -> Directory {
        use SymbolKind::*;
        Directory::build(vec![
            stock("006400", "삼성SDI", Common),
            stock("005930", "삼성전자", Common),
            stock("005935", "삼성전자우", Preferred),
            stock("028260", "삼성물산", Common),
            stock("102780", "KODEX 삼성그룹", Etf),
            stock("0193W0", "KODEX 삼성전자단일종목레버리지", Etf),
            stock("0030R0", "대신밸류리츠", Reit),
            stock("035420", "NAVER", Common),
            stock("000020", "동화약품", Common),
            stock("001360", "삼성제약", Common),
            stock("009150", "삼성전기", Common),
            stock("123450", "삼성1호", Common),
            stock("123460", "삼성-호", Common),
            stock("003550", "LG", Common),
            stock("034220", "LG디스플레이", Common),
        ])
    }

    fn codes(q: &str) -> Vec<String> {
        dir().search(q, SearchFilter::default()).iter().map(|i| i.symbol.as_wire()).collect()
    }

    #[test]
    fn search_ranking_table() {
        let cases: &[(&str, &[&str])] = &[
            ("", &[]),
            ("   ", &[]),
            ("005930", &["005930"]),
            ("00593", &["005930", "005935"]),
            ("삼성전자", &["005930", "005935", "0193W0"]),
            ("삼성", &["028260", "009150", "005930", "001360", "006400", "123450", "123460", "005935", "102780", "0193W0"]),
            ("ㅅㅅㅈㅈ", &["005930", "005935", "0193W0"]),
            ("ㄷㅎ", &["000020"]),
            ("naver", &["035420"]),
            (" Na ver ", &["035420"]),
            ("lg", &["003550", "034220"]),
            ("리츠", &["0030R0"]),
            ("코스", &["IDX:101", "IDX:001", "IDX:201"]),
            ("코스피200", &["IDX:201"]),
            ("IDX:001", &["IDX:001"]),
            ("IDX:201", &["IDX:201"]),
            ("없는종목", &[]),
        ];
        for (q, want) in cases {
            assert_eq!(codes(q), *want, "q={q:?}");
        }
    }

    #[test]
    fn built_directory_registers_kospi200_index() {
        let info = Directory::build(Vec::new()).get(Symbol::Index(IndexCode::KOSPI200)).unwrap().clone();
        assert_eq!(info.name, "코스피200");
        assert_eq!(info.kind, SymbolKind::Index);
        assert_eq!(info.market, Market::Kospi);
        assert!(!info.nxt_enabled);
    }

    #[test]
    fn name_order_puts_hangul_before_latin_before_digits() {
        let mut names = ["삼성SDI", "삼성전자", "삼성1호", "삼성-호", "삼성물산"].map(|n| {
            let n = normalize(n);
            (n.chars().map(|c| (char_class(c), c)).collect::<Vec<_>>(), n)
        });
        names.sort();
        assert_eq!(names.map(|(_, n)| n), ["삼성물산", "삼성전자", "삼성SDI", "삼성1호", "삼성-호"]);
    }

    #[test]
    fn exact_name_beats_prefix_and_kind_breaks_ties() {
        let d = Directory::build(vec![stock("111110", "가나", SymbolKind::Etf), stock("222220", "가나다", SymbolKind::Common)]);
        let r: Vec<_> = d.search("가나", SearchFilter::default()).into_iter().map(|i| i.name).collect();
        assert_eq!(r, ["가나", "가나다"]);
        let d = Directory::build(vec![stock("111110", "가다", SymbolKind::Etf), stock("222220", "가라", SymbolKind::Common)]);
        let r: Vec<_> = d.search("가", SearchFilter::default()).into_iter().map(|i| i.name).collect();
        assert_eq!(r, ["가라", "가다"], "같은 순위면 보통주가 ETF보다 앞");
    }

    #[test]
    fn at_most_twenty() {
        let many = (0..30).map(|i| stock(&format!("{:05}0", 10000 + i), &format!("테스트{i:02}"), SymbolKind::Common)).collect();
        assert_eq!(Directory::build(many).search("테스트", SearchFilter::default()).len(), 20);
    }

    #[test]
    fn filters_apply_before_ranking_and_the_twenty_result_limit() {
        let mut stocks = Vec::new();
        for (base, prefix, market, kind) in [
            (100000, "삼가", Market::Kospi, SymbolKind::Common),
            (200000, "삼나", Market::Kosdaq, SymbolKind::Common),
            (300000, "삼다", Market::Kospi, SymbolKind::Etf),
        ] {
            for i in (0..30).rev() {
                stocks.push(SymbolInfo { market, ..stock(&format!("{}", base + i * 10), &format!("{prefix}{i:02}"), kind) });
            }
        }
        stocks.push(stock("400000", "삼", SymbolKind::Etf));
        let dir = Directory::build(stocks);
        let codes = |query, filter| dir.search(query, filter).into_iter().map(|i| i.symbol.as_wire()).collect::<Vec<_>>();
        let expected = |base| (0..20).map(|i| format!("{}", base + i * 10)).collect::<Vec<_>>();
        let unfiltered: Vec<_> = ["400000".to_owned()].into_iter().chain(expected(100000).into_iter().take(19)).collect();
        assert_eq!(codes("삼", SearchFilter::default()), unfiltered);
        assert_eq!(codes("삼", SearchFilter { market: Some(Market::Kosdaq), kind: None }), expected(200000));
        assert_eq!(codes("ㅅ", SearchFilter { market: Some(Market::Kosdaq), kind: Some(SymbolKind::Common) }), expected(200000));
        let etfs: Vec<_> = ["400000".to_owned()].into_iter().chain(expected(300000).into_iter().take(19)).collect();
        assert_eq!(codes("삼", SearchFilter { market: None, kind: Some(SymbolKind::Etf) }), etfs);
        assert_eq!(codes("삼", SearchFilter { market: Some(Market::Kospi), kind: Some(SymbolKind::Etf) }), etfs);
        assert!(codes("삼", SearchFilter { market: Some(Market::Kosdaq), kind: Some(SymbolKind::Etf) }).is_empty());
        assert!(codes(" ", SearchFilter { market: None, kind: Some(SymbolKind::Etf) }).is_empty());
    }

    #[test]
    fn choseong_only_for_all_consonant_input() {
        assert_eq!(choseong_of('삼'), 'ㅅ');
        assert_eq!(choseong_of('까'), 'ㄲ');
        assert_eq!(choseong_of('힣'), 'ㅎ');
        assert_eq!(codes("ㅅㅅ전자"), Vec::<String>::new());
        assert_eq!(dir().get(Symbol::Index(IndexCode::KOSDAQ)).unwrap().name, "코스닥");
    }

    #[tokio::test(start_paused = true)]
    async fn refresh_loads_both_lists_and_keeps_the_old_one_on_failure() {
        use crate::kiwoom::rest::testing::{FakeTransport, ok, token};
        use crate::kiwoom::rest::testing::ApiId;
        use std::sync::atomic::{AtomicBool, Ordering};
        let fixture = |name: &str| -> serde_json::Value {
            let path = format!("{}/tests/fixtures/kiwoom/{name}.json", env!("CARGO_MANIFEST_DIR"));
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
        };
        let (exchange, kosdaq) = (fixture("ka10099_0"), fixture("ka10099_10"));
        let down = Arc::new(AtomicBool::new(false));
        let down2 = down.clone();
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, move |s| {
            if s.api_id == ApiId::Au10001 {
                return token(1);
            }
            if down2.load(Ordering::SeqCst) {
                return Err(crate::kiwoom::transport::TransportError::refused());
            }
            ok(if s.body.contains("\"10\"") { kosdaq.clone() } else { exchange.clone() }, None)
        }));
        let clock = crate::clock::Clock::fake(crate::clock::kst(domain::KstDate::new(2026, 11, 9).unwrap(), 7, 45, 0));
        let auth = crate::kiwoom::auth::KiwoomAuth::new(crate::config::Secret::new("k".into()), crate::config::Secret::new("s".into()), None);
        let rest = KiwoomRest::new(Arc::new(fake.clone()), auth, clock);
        let symbols = SymbolDirectory::default();
        symbols.refresh(&rest, Priority::Screen).await.unwrap();
        let d = symbols.ready(&rest).await.unwrap();
        assert_eq!(d.len(), 3 + 15 + 11 + 5, "ETN·인프라·뮤추얼펀드 다섯 행도 든다");
        assert_eq!(d.search("맥쿼리인프라", SearchFilter::default())[0].symbol.as_wire(), "088980");
        let etn = d.search("레버리지", SearchFilter { kind: Some(SymbolKind::Etn), ..SearchFilter::default() });
        assert!(!etn.is_empty() && etn.iter().all(|i| i.kind == SymbolKind::Etn), "{etn:?}");
        assert_eq!(d.search("03481K", SearchFilter::default())[0].kind, SymbolKind::Preferred);
        assert_eq!(d.search("삼성전자", SearchFilter::default())[0].symbol.as_wire(), "005930");
        let preferred = d.screener_listing().iter().find(|l| l.code.as_str() == "03481K").expect("스크리너 목록도 함께 받는다");
        assert_eq!((preferred.listed_on, preferred.excludable_as.clone()), (domain::KstDate::new(2021, 12, 2), vec![crate::api::ExcludeKind::Preferred]));
        assert_eq!(d.screener_listing().len(), 15 + 11 + 5, "검색 목록에 든 주식이 모두 스크리너 목록에 든다");
        down.store(true, Ordering::SeqCst);
        assert!(symbols.refresh(&rest, Priority::Background).await.is_err());
        assert_eq!(symbols.ready(&rest).await.unwrap().len(), 34, "실패하면 이전 목록을 쓴다");
    }

    #[tokio::test(start_paused = true)]
    async fn requests_wait_for_the_first_list_up_to_ten_seconds() {
        let fake = Arc::new(crate::kiwoom::rest::testing::FakeTransport::new(Duration::ZERO, |_| unreachable!("목록을 받으러 가지 않는다")));
        let clock = crate::clock::Clock::fake(crate::clock::kst(domain::KstDate::new(2026, 11, 9).unwrap(), 9, 0, 0));
        let auth = crate::kiwoom::auth::KiwoomAuth::new(crate::config::Secret::new("k".into()), crate::config::Secret::new("s".into()), None);
        let rest = KiwoomRest::new(Arc::new(fake), auth, clock);
        let symbols = Arc::new(SymbolDirectory::default());
        let early = {
            let (s, rest) = (symbols.clone(), rest.clone());
            tokio::spawn(async move { s.ready(&rest).await.map(|d| d.len()) })
        };
        tokio::time::sleep(Duration::from_secs(3)).await;
        symbols.replace(dir());
        assert_eq!(early.await.unwrap(), Ok(18));

        let empty = SymbolDirectory::default();
        let started = tokio::time::Instant::now();
        assert_eq!(empty.ready(&rest).await.err(), Some(NotReady::Timeout));
        assert_eq!(started.elapsed(), READY_WAIT);
    }
}
