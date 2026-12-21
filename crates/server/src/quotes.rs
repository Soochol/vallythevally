//! 현재가(backend.md §4.6 "현재가의 등락", §8.2).
//!
//! ka10095는 지수 코드를 받지 않는다. 그래서 지수 현재가는 지수 일봉의 최신 페이지에서 만든다.

use std::collections::HashMap;

use domain::{Feed, IndexCode, KstDate, KstTime, Period, Price, SeriesKey, StockCode, Symbol, Venue};

use crate::api;
use crate::bars::{BarError, BarService};
use crate::http::{ApiFailure, Lookup};
use crate::market::venue_volume::DayVolumes;
use crate::market_source::{MarketFeature, MarketSource, Priority, SourceError};
use crate::symbols::Directory;

pub use broker_io::market::quote_venue::{OpenExchanges, call_auction_window, exchange_trades_at, expected_exchange, expected_moves_row, krx_closed_at, open_exchanges, same_call_auction_window};

const INDEX_BARS: usize = 2;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DayTotals {
    pub traded_million_won: Option<u64>,
    pub open_centi: Option<u64>,
    pub high_centi: Option<u64>,
    pub low_centi: Option<u64>,
}

impl DayTotals {
    pub fn from_prices(
        traded_million_won: Option<u64>,
        open: Option<Price>,
        high: Option<Price>,
        low: Option<Price>,
    ) -> Self {
        DayTotals {
            traded_million_won,
            open_centi: open.map(Price::centi),
            high_centi: high.map(Price::centi),
            low_centi: low.map(Price::centi),
        }
    }

    fn apply(self, quote: api::Quote) -> api::Quote {
        let centi = |value: Option<u64>| value.map(|c| c as f64 / 100.0);
        api::Quote {
            traded_million_won: self.traded_million_won,
            open: centi(self.open_centi),
            high: centi(self.high_centi),
            low: centi(self.low_centi),
            ..quote
        }
    }
}

pub fn effective_venue(requested: Venue, nxt_enabled: bool) -> Venue {
    match requested {
        Venue::Nxt if !nxt_enabled => Venue::Combined,
        venue => venue,
    }
}

pub fn effective_book_venue(requested: Venue, nxt_enabled: Option<bool>) -> Venue {
    match (requested, nxt_enabled) {
        (Venue::Nxt, Some(true)) | (Venue::Krx, Some(true) | None) => requested,
        _ => Venue::Combined,
    }
}

/// `symbols`는 중복이 없어야 한다. 값을 얻은 종목만 요청 순서대로 돌려준다.
pub async fn quotes(source: &dyn MarketSource, bars: &BarService, directory: Option<&Directory>, symbols: &[Symbol], requested: Venue) -> Result<Vec<api::Quote>, BarError> {
    let stocks: Vec<(StockCode, Venue)> = symbols
        .iter()
        .filter_map(|s| if let Symbol::Stock(c) = s { Some(*c) } else { None })
        .map(|code| {
            let nxt_enabled = directory.and_then(|d| d.get(Symbol::Stock(code))).is_some_and(|info| info.nxt_enabled);
            (code, effective_venue(requested, nxt_enabled))
        })
        .collect();
    let indexes = symbols.iter().filter_map(|s| if let Symbol::Index(c) = s { Some(*c) } else { None });
    let stock_quotes = async {
        if stocks.is_empty() {
            return Ok(Vec::new());
        }
        crate::bars::require_feature(source, MarketFeature::Quotes)?;
        let asked: HashMap<StockCode, Venue> = stocks.iter().copied().collect();
        let rows = source.quotes(stocks.clone(), Priority::Screen).await?;
        Ok::<_, BarError>(
            rows.into_iter()
                .filter(|q| asked.get(&q.code) == Some(&q.venue))
                .map(|q| {
                    let symbol = Symbol::Stock(q.code);
                    let totals = DayTotals {
                        traded_million_won: q.traded_million_won,
                        open_centi: q.open_centi,
                        high_centi: q.high_centi,
                        low_centi: q.low_centi,
                    };
                    (symbol, totals.apply(quote(symbol, Some(q.venue), q.price_centi, q.base_centi, q.volume.0, q.at.unix(), api::QuoteSource::Polled)))
                })
                .collect::<Vec<_>>(),
        )
    };
    let index_quotes = futures::future::try_join_all(indexes.map(|c| index_quote(bars, c)));
    let (stock_quotes, index_quotes) = futures::try_join!(stock_quotes, index_quotes)?;
    let mut by_symbol: HashMap<Symbol, api::Quote> = stock_quotes.into_iter().chain(index_quotes.into_iter().flatten()).collect();
    Ok(symbols.iter().filter_map(|s| by_symbol.remove(s)).collect())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartialQuotes {
    WhenSourceAbsent,
    WhenAnyFound,
    SnapshotOnly,
}

pub struct QuoteBook<'a> {
    pub shared: &'a crate::shared_data::SharedData,
    pub bars: &'a BarService,
    pub cache: &'a crate::heatmap_board::QuoteCache,
    pub partial: PartialQuotes,
}

pub async fn quotes_preferring_shared(reads: &crate::http::SourceReads<'_>, book: &QuoteBook<'_>, directory: Option<&Directory>, symbols: &[Symbol], requested: Venue) -> Result<Vec<api::Quote>, ApiFailure> {
    let now = reads.clock.now();
    let mut found = if book.shared.any_snapshot_ready() {
        crate::heatmap_board::shared::current_stock_quotes(book.shared, symbols, requested, directory, now, book.shared.snapshot_stale_limit())
    } else {
        HashMap::new()
    };
    let unfound: Vec<Symbol> = symbols.iter().filter(|s| !found.contains_key(s)).copied().collect();
    let started = book.cache.ticket();
    let (cached, asked) = book.cache.fresh(&unfound, requested, now);
    found.extend(cached);
    if !asked.is_empty() {
        if book.partial == PartialQuotes::SnapshotOnly {
            return Ok(symbols.iter().filter_map(|s| found.remove(s)).collect());
        }
        match quotes(reads.source, book.bars, directory, &asked, requested).await {
            Ok(fetched) => {
                book.cache.keep(started, requested, now, &fetched);
                found.extend(fetched.into_iter().filter_map(|quote| Symbol::parse(&quote.symbol.0).ok().map(|symbol| (symbol, quote))));
            }
            Err(e) => {
                let failure = Lookup::Quotes.failure(e, now);
                let keep_found = match book.partial {
                    PartialQuotes::WhenSourceAbsent => failure.kiwoom_absent(),
                    PartialQuotes::WhenAnyFound | PartialQuotes::SnapshotOnly => true,
                };
                if found.is_empty() || !keep_found {
                    return Err(failure);
                }
            }
        }
    }
    Ok(symbols.iter().filter_map(|s| found.remove(s)).collect())
}

async fn index_quote(bars: &BarService, code: IndexCode) -> Result<Option<(Symbol, api::Quote)>, BarError> {
    let key = SeriesKey::all(Feed::Index(code), Period::Day);
    let page = match bars.page(key, None, INDEX_BARS).await {
        Err(BarError::UnknownSymbol) => return Ok(None),
        r => r?,
    };
    let mut recent: Vec<_> = page.bars.iter().map(|b| (b.bucket, b.ohlcv)).collect();
    recent.extend(page.current.map(|c| (c.bucket, c.ohlcv)));
    let [.., (_, prev), (bucket, last)] = recent[..] else {
        return Ok(None);
    };
    let symbol = Symbol::Index(code);
    let totals = DayTotals {
        traded_million_won: None,
        open_centi: Some(last.open().centi()),
        high_centi: Some(last.high().centi()),
        low_centi: Some(last.low().centi()),
    };
    Ok(Some((symbol, totals.apply(quote(symbol, None, last.close().centi(), prev.close().centi(), last.volume().0, bucket.start().unix(), api::QuoteSource::Polled)))))
}

pub async fn day_summary(source: &dyn MarketSource, code: StockCode, requested: Venue, nxt_enabled: bool) -> Result<api::SymbolDaySummary, BarError> {
    crate::bars::require_feature(source, MarketFeature::Quotes)?;
    let venue = effective_venue(requested, nxt_enabled);
    let row = source.day_summary(code, venue, Priority::Screen).await?;
    let won = |won: Option<u64>| won.map(|w| w as f64);
    Ok(api::SymbolDaySummary {
        symbol: api::SymbolCode(Symbol::Stock(code).as_wire()),
        venue: venue.into(),
        price: won(row.price_won),
        previous_close: won(row.base_won),
        open: won(row.open_won),
        high: won(row.high_won),
        low: won(row.low_won),
        volume: row.volume,
        trade_value_won: row.trade_value_won,
        t: row.at.map(|at| api::UnixSeconds(at.unix())),
    })
}

pub async fn krx_close(source: &dyn MarketSource, code: StockCode, today: KstDate) -> Result<api::SymbolKrxClose, BarError> {
    crate::bars::require_feature(source, MarketFeature::Quotes)?;
    Ok(match source.regular_close(code, today, Priority::Screen).await? {
        Some(row) => row.into_symbol_krx_close(code),
        None => api::SymbolKrxClose::empty(code),
    })
}

pub fn base_centi(price: Price, change_centi: i64) -> Option<u64> {
    u64::try_from(price.centi() as i64 - change_centi).ok().filter(|b| *b > 0)
}

pub fn realtime(symbol: Symbol, venue: Venue, price: Price, base_centi: u64, volume: u64, totals: DayTotals, at: KstTime) -> api::Quote {
    let venue = matches!(symbol, Symbol::Stock(_)).then_some(venue);
    totals.apply(quote(symbol, venue, price.centi(), base_centi, volume, at.unix(), api::QuoteSource::Realtime))
}

pub fn expected(symbol: Symbol, venue: Venue, price: Price, base_centi: u64, volume: u64, at: KstTime) -> api::Quote {
    let venue = matches!(symbol, Symbol::Stock(_)).then_some(venue);
    quote(symbol, venue, price.centi(), base_centi, volume, at.unix(), api::QuoteSource::Expected)
}

pub async fn day_volumes(source: &dyn MarketSource, codes: &[StockCode]) -> Result<HashMap<StockCode, DayVolumes>, SourceError> {
    let rows: Vec<(StockCode, Venue)> = codes.iter().flat_map(|c| [Venue::Combined, Venue::Krx, Venue::Nxt].map(|v| (*c, v))).collect();
    let mut seen: HashMap<StockCode, [Option<u64>; 3]> = HashMap::new();
    for q in source.quotes(rows, Priority::Screen).await? {
        let slot = match q.venue {
            Venue::Combined => 0,
            Venue::Krx => 1,
            Venue::Nxt => 2,
        };
        seen.entry(q.code).or_default()[slot] = Some(q.volume.0);
    }
    Ok(seen
        .into_iter()
        .filter_map(|(code, [combined, krx, nxt])| {
            let combined = combined?;
            let (krx, nxt) = match (krx, nxt) {
                (Some(krx), Some(nxt)) if krx.checked_add(nxt) == Some(combined) => (krx, nxt),
                (Some(krx), None) if krx == combined => (krx, 0),
                (None, Some(nxt)) if nxt == combined => (0, nxt),
                _ => return None,
            };
            Some((code, DayVolumes { combined, krx, nxt }))
        })
        .collect())
}

pub const DAY_VOLUME_CHUNK: usize = 33;

fn quote(symbol: Symbol, venue: Option<Venue>, price_centi: u64, base_centi: u64, volume: u64, t: i64, source: api::QuoteSource) -> api::Quote {
    let change_centi = price_centi as i64 - base_centi as i64;
    api::Quote {
        symbol: api::SymbolCode(symbol.as_wire()),
        price: price_centi as f64 / 100.0,
        change: change_centi as f64 / 100.0,
        change_rate: if base_centi == 0 { 0.0 } else { change_centi as f64 / base_centi as f64 * 100.0 },
        volume,
        t: api::UnixSeconds(t),
        source,
        venue: venue.map(Into::into),
        traded_million_won: None,
        open: None,
        high: None,
        low: None,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use domain::KstDate;
    use serde_json::json;

    use super::*;
    use crate::clock::{Clock, kst};
    use crate::config::Secret;
    use crate::kiwoom::api::ApiId;
    use crate::kiwoom::auth::KiwoomAuth;
    use crate::kiwoom::rest::KiwoomRest;
    use crate::kiwoom::rest::testing::{FakeTransport, ok, token};
    use crate::symbols::SymbolDirectory;

    #[test]
    fn a_realtime_quote_uses_the_same_change_rule_as_rest() {
        let symbol = Symbol::parse("005930").unwrap();
        let at = kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 1);
        let price = Price::from_centi(19_340_000).unwrap();
        let base = base_centi(price, -810_000).unwrap();
        let q = realtime(symbol, Venue::Combined, price, base, 56_147_847, DayTotals::default(), at);
        assert_eq!(q, quote(symbol, Some(Venue::Combined), 19_340_000, 20_150_000, 56_147_847, at.unix(), api::QuoteSource::Realtime));
        assert_eq!((q.price, q.change, q.volume, q.source, q.venue), (193_400.0, -8_100.0, 56_147_847, api::QuoteSource::Realtime, Some(api::Venue::Combined)));
        assert_eq!((q.open, q.high, q.low), (None, None, None));
        assert!((q.change_rate - -4.0198).abs() < 1e-3, "{}", q.change_rate);
        assert_eq!(base_centi(price, 19_340_000), None, "기준가 0");

        let totals = DayTotals::from_prices(
            Some(10_800),
            Price::from_centi(19_500_000),
            Price::from_centi(19_650_000),
            Price::from_centi(19_280_000),
        );
        let with_ohlc = realtime(symbol, Venue::Combined, price, base, 56_147_847, totals, at);
        assert_eq!((with_ohlc.traded_million_won, with_ohlc.open, with_ohlc.high, with_ohlc.low), (Some(10_800), Some(195_000.0), Some(196_500.0), Some(192_800.0)));
    }

    #[tokio::test(start_paused = true)]
    async fn rest_ka10095_quotes_carry_open_high_low_and_omit_missing_or_zero() {
        let now = kst(KstDate::new(2026, 11, 9).unwrap(), 10, 0, 0);
        let fake = Arc::new(FakeTransport::new(Duration::ZERO, |req| {
            if req.api_id == ApiId::Au10001 {
                return token(1);
            }
            assert_eq!(req.api_id, ApiId::Ka10095);
            ok(
                json!({
                    "atn_stk_infr": [
                        {
                            "stk_cd": "005930_AL",
                            "cur_prc": "+71000",
                            "base_pric": "70000",
                            "pred_pre_sig": "2",
                            "trde_qty": "12345",
                            "trde_prica": "876",
                            "dt": "20261109",
                            "cntr_tm": "100000",
                            "open_pric": "+70500",
                            "high_pric": "+71500",
                            "low_pric": "-69800"
                        },
                        {
                            "stk_cd": "000660_AL",
                            "cur_prc": "180000",
                            "base_pric": "180000",
                            "pred_pre_sig": "3",
                            "trde_qty": "0",
                            "trde_prica": "0",
                            "dt": "20261109",
                            "cntr_tm": "083000",
                            "open_pric": "",
                            "high_pric": "0",
                            "low_pric": "0"
                        }
                    ],
                    "return_code": 0
                }),
                None,
            )
        }));
        let clock = Clock::fake(now);
        let rest = KiwoomRest::new(Arc::new(fake), KiwoomAuth::new(Secret::new("k".into()), Secret::new("s".into()), None), clock.clone());
        let symbols = Arc::new(SymbolDirectory::default());
        let bars = BarService::new(rest.clone(), symbols, clock);
        let wanted = [Symbol::parse("005930").unwrap(), Symbol::parse("000660").unwrap()];

        let got = quotes(&rest, &bars, None, &wanted, Venue::Combined).await.unwrap();
        assert_eq!(got.len(), 2);
        assert_eq!((got[0].open, got[0].high, got[0].low), (Some(70_500.0), Some(71_500.0), Some(69_800.0)));
        assert_eq!((got[1].open, got[1].high, got[1].low), (None, None, None));
    }

    #[test]
    fn only_nxt_requests_fall_back_to_combined_for_symbols_not_on_nxt() {
        assert_eq!(effective_venue(Venue::Nxt, false), Venue::Combined);
        assert_eq!(effective_venue(Venue::Nxt, true), Venue::Nxt);
        assert_eq!(effective_venue(Venue::Krx, false), Venue::Krx);
        assert_eq!(effective_venue(Venue::Combined, false), Venue::Combined);
    }
}
