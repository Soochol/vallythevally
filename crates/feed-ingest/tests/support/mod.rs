use contract::SymbolCode;
use contract::feed::{FeedChannel, FeedVenue};
use contract::ingest::DemandKey;
use domain::{KstDate, KstTime, Price, Symbol, TimeOfDay, Venue, Volume};
use feed_ingest::broker::{BarWants, Normalizer};
use feed_ingest::expected::NxtListing;
use broker_io::market_source::stream::{self, BookSnapshot, ExpectedTrade, StreamEvent};

pub fn kst(h: u32, m: u32, sec: u32) -> KstTime {
    KstTime::from_kst_civil(KstDate::new(2026, 11, 30).unwrap(), TimeOfDay::hms(h, m, sec).unwrap())
}

pub fn ms(h: u32, m: u32, sec: u32) -> i64 {
    kst(h, m, sec).unix() * 1000
}

pub fn won_price(won: u64) -> Price {
    Price::from_centi(won * 100).unwrap()
}

pub fn plain_book(venue: Venue, (h, m, sec): (u32, u32, u32), expected: Option<(u64, u64)>) -> StreamEvent {
    let mut asks = [None; stream::BOOK_DEPTH];
    asks[0] = Some(stream::BookLevel { price: won_price(71_600), qty: Volume(10) });
    StreamEvent::Book {
        book: Box::new(BookSnapshot {
            symbol: Symbol::parse("005930").unwrap(),
            venue,
            hhmmss: TimeOfDay::hms(h, m, sec).unwrap(),
            asks,
            bids: [None; stream::BOOK_DEPTH],
            total_ask_qty: Volume(10),
            total_bid_qty: Volume(0),
            expected: expected.map(|(won, qty)| ExpectedTrade { price: won_price(won), qty: Volume(qty) }),
            extracted_range: None,
        }),
        received_at: kst(h, m, sec),
    }
}

pub fn wanting(keys: &[(&str, FeedVenue)]) -> (BarWants, Normalizer) {
    let wants = BarWants::default();
    wants.replace(&keys.iter().map(|(symbol, venue)| DemandKey { symbol: SymbolCode::parse(symbol).unwrap(), channel: FeedChannel::Bars, venue: *venue }).collect());
    (wants.clone(), Normalizer::new(wants, NxtListing::default()))
}
