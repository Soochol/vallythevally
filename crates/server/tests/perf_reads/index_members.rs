use std::path::Path;
use std::sync::Arc;

use futures::future::BoxFuture;
use server::kis::feed::KisFeedParts;
use server::kis::master::{MasterDownload, MasterError, MasterMarket};
use server::kis::transport::{HttpRequest, HttpResponse, Transport, TransportError};

use crate::common::support::kis_server::{KisPeer, archive, master_line};
use crate::market::{KOSPI_STOCKS, codes, name_of};
use crate::scene::{Kis, Launch};
use crate::table::Read;

const ROUTE: &str = "/api/index-members";
const KOSDAQ_STOCKS: usize = 1_800;
const KOSPI200_SECTOR: MemberColumn = MemberColumn { offset: 18, flag: b'1', members: 200 };
const KOSPI_KRX300: MemberColumn = MemberColumn { offset: 161, flag: b'Y', members: 220 };
const KOSDAQ150: MemberColumn = MemberColumn { offset: 35, flag: b'Y', members: 150 };
const KOSDAQ_KRX300: MemberColumn = MemberColumn { offset: 156, flag: b'Y', members: 80 };
const KOSPI_TAIL_BYTES: usize = 227;
const KOSDAQ_TAIL_BYTES: usize = 221;

struct MemberColumn {
    offset: usize,
    flag: u8,
    members: usize,
}

struct WholeMarketMaster {
    kospi: Vec<u8>,
    kosdaq: Vec<u8>,
}

impl WholeMarketMaster {
    fn new() -> Self {
        WholeMarketMaster {
            kospi: listing(MasterMarket::Kospi, 0..KOSPI_STOCKS, KOSPI_TAIL_BYTES, &[KOSPI200_SECTOR, KOSPI_KRX300]),
            kosdaq: listing(MasterMarket::Kosdaq, KOSPI_STOCKS..KOSPI_STOCKS + KOSDAQ_STOCKS, KOSDAQ_TAIL_BYTES, &[KOSDAQ150, KOSDAQ_KRX300]),
        }
    }
}

fn listing(market: MasterMarket, stocks: std::ops::Range<usize>, tail_bytes: usize, columns: &[MemberColumn]) -> Vec<u8> {
    let codes = codes();
    let lines: Vec<Vec<u8>> = stocks
        .enumerate()
        .map(|(rank, stock)| {
            let mut line = master_line(market, &codes[stock], &name_of(stock));
            let tail = line.len() - tail_bytes;
            for column in columns.iter().filter(|column| rank < column.members) {
                line[tail + column.offset] = column.flag;
            }
            line
        })
        .collect();
    archive(&lines)
}

impl MasterDownload for WholeMarketMaster {
    fn download(&self, market: MasterMarket) -> BoxFuture<'static, Result<Vec<u8>, MasterError>> {
        let file = match market {
            MasterMarket::Kospi => self.kospi.clone(),
            MasterMarket::Kosdaq => self.kosdaq.clone(),
        };
        Box::pin(async move { Ok(file) })
    }
}

struct NeverAsked;

impl Transport for NeverAsked {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
        panic!("한투 키 없이 {} 요청을 보냈습니다", request.path)
    }
}

pub fn build(_: &Path) {}

pub fn arm(_: &Path, read: &Read, launch: &mut Launch) {
    if read.route == ROUTE {
        let feed = KisFeedParts { connect: KisPeer::default().connect(), master: Arc::new(WholeMarketMaster::new()) };
        launch.kis = Some(Kis { transport: Arc::new(NeverAsked), feed });
    }
}
