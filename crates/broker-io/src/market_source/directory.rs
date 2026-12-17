use std::collections::HashMap;

use domain::{IndexCode, Listing, ListingRow, Market, Symbol, SymbolInfo, SymbolKind, classify};

use super::ScreenerListing;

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

pub struct Directory {
    entries: Vec<Entry>,
    by_symbol: HashMap<Symbol, usize>,
    stock_count: usize,
    screener_listing: Vec<ScreenerListing>,
    margin_rates: HashMap<Symbol, u8>,
}

impl Directory {
    pub fn with_screener_listing(self, screener_listing: Vec<ScreenerListing>) -> Directory {
        Directory { screener_listing, ..self }
    }

    pub fn with_margin_rates(self, margin_rates: HashMap<Symbol, u8>) -> Directory {
        Directory { margin_rates, ..self }
    }

    pub fn build(stocks: Vec<SymbolInfo>) -> Directory {
        let fixed = [
            SymbolInfo { symbol: Symbol::Index(IndexCode::KOSPI), name: "코스피".into(), kind: SymbolKind::Index, market: Market::Kospi, nxt_enabled: false },
            SymbolInfo { symbol: Symbol::Index(IndexCode::KOSDAQ), name: "코스닥".into(), kind: SymbolKind::Index, market: Market::Kosdaq, nxt_enabled: false },
            SymbolInfo { symbol: Symbol::Index(IndexCode::KOSPI200), name: "코스피200".into(), kind: SymbolKind::Index, market: Market::Kospi, nxt_enabled: false },
        ];
        let mut dir = Directory { entries: Vec::new(), by_symbol: HashMap::new(), stock_count: 0, screener_listing: Vec::new(), margin_rates: HashMap::new() };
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

    pub fn margin_rate(&self, symbol: Symbol) -> Option<u8> {
        self.margin_rates.get(&symbol).copied()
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
    let mut margin_rates = HashMap::new();
    let mut unknown = Vec::new();
    for row in rows {
        match classify(row) {
            Listing::Include(info) => {
                screener_listing.extend(crate::kiwoom::wire::screener_listing(row, &info));
                margin_rates.extend(row.margin_rate().map(|rate| (info.symbol, rate)));
                stocks.push(info);
            }
            Listing::Unknown(why) => unknown.push(why),
        }
    }
    if !unknown.is_empty() {
        tracing::warn!(count = unknown.len(), first = %unknown[0], "종목 목록에 표에 없는 행이 있어 넣지 않았습니다");
    }
    Directory::build(stocks).with_screener_listing(screener_listing).with_margin_rates(margin_rates)
}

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

pub fn normalize(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).map(|c| c.to_ascii_uppercase()).collect()
}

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

fn choseong_of(c: char) -> char {
    match c {
        '가'..='힣' => INITIALS[((c as u32 - '가' as u32) / 588) as usize],
        c => c,
    }
}

#[cfg(test)]
mod tests {
    use domain::StockCode;

    use super::*;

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
}
