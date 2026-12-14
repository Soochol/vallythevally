//! 메모리 종목 목록과 검색(backend.md §6.6, D5, D12).

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use domain::ListingRow;
use tokio::sync::watch;

use crate::kiwoom::market_source::fetch_directory;
use crate::kiwoom::rest::{KiwoomError, KiwoomRest};
use crate::market_source::{GenerationTicket, MarketSource, Priority, SourceError, SourceGeneration, directory_of};
use crate::shared_data::SymbolsBody;

pub use crate::market_source::Directory;
pub(crate) use crate::market_source::{SearchFilter, normalize};

pub const READY_WAIT: Duration = Duration::from_secs(10);

pub fn directory_of_body(body: &SymbolsBody) -> Directory {
    let rows: Vec<ListingRow> = body.rows.iter().map(ListingRow::from).collect();
    directory_of(&rows)
}

pub async fn refresh_symbols(symbols: &SymbolDirectory, rest: &KiwoomRest, priority: Priority) -> Result<(), KiwoomError> {
    let started = symbols.generation().ticket();
    symbols.replace_if_current(started, fetch_directory(rest, priority).await?);
    Ok(())
}

/// 브라우저 요청이 기다리는 목록. 처음 받기 전에는 비어 있다.
pub struct SymbolDirectory {
    current: watch::Sender<Option<Arc<Directory>>>,
    generation: SourceGeneration,
    revision: AtomicU64,
    ready_wait: Duration,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotReady {
    Timeout,
    Source(SourceError),
}

impl Default for SymbolDirectory {
    fn default() -> Self {
        Self::with_ready_wait(READY_WAIT)
    }
}

impl SymbolDirectory {
    pub fn with_ready_wait(ready_wait: Duration) -> Self {
        SymbolDirectory { current: watch::channel(None).0, generation: SourceGeneration::default(), revision: AtomicU64::new(0), ready_wait }
    }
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
            dir = tokio::time::timeout(self.ready_wait, rx.wait_for(Option::is_some)) => match dir {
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
    use domain::{Market, StockCode, Symbol, SymbolInfo, SymbolKind};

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
