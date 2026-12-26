use contract::ingest::MarketData;

pub const MARKET_WIRE_VERSION: u8 = 4;

const TAG_TRADES: u8 = 0;
const TAG_BOOK: u8 = 1;
const TAG_PROGRAM: u8 = 2;
const TAG_BROKERS: u8 = 3;
const TAG_QUOTE: u8 = 4;
const TAG_INDEX: u8 = 5;
const TAG_AFTER_HOURS: u8 = 6;
const TAG_EXPECTED: u8 = 7;

pub struct EncodedBatch {
    pub bytes: Option<Vec<u8>>,
    pub skipped: u32,
}

pub struct BatchEncoder {
    bytes: Vec<u8>,
    items: u16,
    skipped: u32,
}

impl Default for BatchEncoder {
    fn default() -> Self {
        Self::new()
    }
}

impl BatchEncoder {
    pub fn new() -> BatchEncoder {
        BatchEncoder { bytes: vec![MARKET_WIRE_VERSION, 0, 0], items: 0, skipped: 0 }
    }

    pub fn push(&mut self, item: &MarketData) {
        if self.items == u16::MAX {
            self.skipped = self.skipped.saturating_add(1);
            return;
        }
        let start = self.bytes.len();
        if self.write_item(item).is_ok() {
            self.items += 1;
        } else {
            self.bytes.truncate(start);
            self.skipped = self.skipped.saturating_add(1);
        }
    }

    pub fn finish(mut self) -> EncodedBatch {
        if self.items == 0 {
            return EncodedBatch { bytes: None, skipped: self.skipped };
        }
        if let Some(slot) = self.bytes.get_mut(1..3) {
            slot.copy_from_slice(&self.items.to_le_bytes());
        }
        EncodedBatch { bytes: Some(self.bytes), skipped: self.skipped }
    }

    fn write_item(&mut self, item: &MarketData) -> Result<(), ()> {
        match item {
            MarketData::Trades { symbol, venue, prints } => {
                self.bytes.push(TAG_TRADES);
                push_short_string(&mut self.bytes, symbol.as_str())?;
                self.bytes.push(venue.wire());
                push_u16(&mut self.bytes, prints.len())?;
                for print in prints {
                    let flags = u8::from(print.strength_centi.is_some()) | (u8::from(print.same_time_ratio_centi.is_some()) << 1);
                    self.bytes.extend_from_slice(&(print.at_ms as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&print.price.to_le_bytes());
                    self.bytes.extend_from_slice(&print.quantity.to_le_bytes());
                    self.bytes.push(print.side.wire());
                    self.bytes.push(print.venue.wire());
                    self.bytes.push(flags);
                    self.bytes.extend_from_slice(&print.strength_centi.unwrap_or(0).to_le_bytes());
                    self.bytes.extend_from_slice(&print.same_time_ratio_centi.unwrap_or(0).to_le_bytes());
                }
                Ok(())
            }
            MarketData::Book { symbol, venue, state } => {
                self.bytes.push(TAG_BOOK);
                push_short_string(&mut self.bytes, symbol.as_str())?;
                self.bytes.push(venue.wire());
                self.bytes.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
                self.bytes.extend_from_slice(&(state.total_ask_quantity as f64).to_le_bytes());
                self.bytes.extend_from_slice(&(state.total_bid_quantity as f64).to_le_bytes());
                push_u8(&mut self.bytes, state.asks.len())?;
                push_u8(&mut self.bytes, state.bids.len())?;
                let max_ask = state.extracted_range.and_then(|range| range.max_ask);
                let min_bid = state.extracted_range.and_then(|range| range.min_bid);
                let flags = u8::from(state.expected.is_some())
                    | (u8::from(max_ask.is_some()) << 1)
                    | (u8::from(min_bid.is_some()) << 2);
                self.bytes.push(flags);
                for level in state.asks.iter().chain(&state.bids) {
                    self.bytes.extend_from_slice(&level.price.to_le_bytes());
                    self.bytes.extend_from_slice(&(level.quantity as f64).to_le_bytes());
                }
                if let Some(fill) = state.expected {
                    self.bytes.extend_from_slice(&fill.price.to_le_bytes());
                    self.bytes.extend_from_slice(&(fill.quantity as f64).to_le_bytes());
                }
                if let Some(price) = max_ask {
                    self.bytes.extend_from_slice(&price.to_le_bytes());
                }
                if let Some(price) = min_bid {
                    self.bytes.extend_from_slice(&price.to_le_bytes());
                }
                Ok(())
            }
            MarketData::Program { symbol, rows } => {
                self.bytes.push(TAG_PROGRAM);
                push_short_string(&mut self.bytes, symbol.as_str())?;
                push_u16(&mut self.bytes, rows.len())?;
                for row in rows {
                    self.bytes.extend_from_slice(&(row.at_ms as f64).to_le_bytes());
                    self.bytes.push(u8::from(row.price.is_some()));
                    self.bytes.extend_from_slice(&row.price.unwrap_or(0).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.sell_qty as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.sell_amount_mw as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.buy_qty as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.buy_amount_mw as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.net_qty as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.net_qty_change as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.net_amount_mw as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.net_amount_change_mw as f64).to_le_bytes());
                }
                Ok(())
            }
            MarketData::Brokers { symbol, state } => {
                self.bytes.push(TAG_BROKERS);
                push_short_string(&mut self.bytes, symbol.as_str())?;
                self.bytes.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
                push_u8(&mut self.bytes, state.sells.len())?;
                push_u8(&mut self.bytes, state.buys.len())?;
                let flags = u8::from(state.foreign_net.is_some()) | (u8::from(state.foreign_change.is_some()) << 1);
                self.bytes.push(flags);
                if let Some(foreign_net) = state.foreign_net {
                    self.bytes.extend_from_slice(&(foreign_net as f64).to_le_bytes());
                }
                if let Some(foreign_change) = state.foreign_change {
                    self.bytes.extend_from_slice(&(foreign_change as f64).to_le_bytes());
                }
                for row in state.sells.iter().chain(&state.buys) {
                    push_short_string(&mut self.bytes, &row.code)?;
                    push_short_string(&mut self.bytes, &row.name)?;
                    self.bytes.extend_from_slice(&(row.cumulative_qty as f64).to_le_bytes());
                    self.bytes.extend_from_slice(&(row.change_qty as f64).to_le_bytes());
                }
                Ok(())
            }
            MarketData::Quote { symbol, venue, state } => {
                self.bytes.push(TAG_QUOTE);
                push_short_string(&mut self.bytes, symbol.as_str())?;
                self.bytes.push(venue.wire());
                self.bytes.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
                self.bytes.extend_from_slice(&state.price.to_le_bytes());
                self.bytes.extend_from_slice(&state.previous_close.to_le_bytes());
                self.bytes.extend_from_slice(&state.open.to_le_bytes());
                self.bytes.extend_from_slice(&state.high.to_le_bytes());
                self.bytes.extend_from_slice(&state.low.to_le_bytes());
                self.bytes.extend_from_slice(&(state.volume as f64).to_le_bytes());
                self.bytes.extend_from_slice(&(state.traded_won as f64).to_le_bytes());
                Ok(())
            }
            MarketData::Index { symbol, state } => {
                self.bytes.push(TAG_INDEX);
                push_short_string(&mut self.bytes, symbol.as_str())?;
                self.bytes.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
                self.bytes.extend_from_slice(&state.level_centi.to_le_bytes());
                self.bytes.push(u8::from(state.change_centi.is_some()));
                self.bytes.extend_from_slice(&state.change_centi.unwrap_or(0).to_le_bytes());
                self.bytes.extend_from_slice(&(state.cumulative_volume as f64).to_le_bytes());
                Ok(())
            }
            MarketData::AfterHours { symbol, state } => {
                self.bytes.push(TAG_AFTER_HOURS);
                push_short_string(&mut self.bytes, symbol.as_str())?;
                self.bytes.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
                self.bytes.extend_from_slice(&(state.total_ask as f64).to_le_bytes());
                self.bytes.extend_from_slice(&(state.total_bid as f64).to_le_bytes());
                Ok(())
            }
            MarketData::Expected { symbol, state } => {
                self.bytes.push(TAG_EXPECTED);
                push_short_string(&mut self.bytes, symbol.as_str())?;
                self.bytes.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
                self.bytes.extend_from_slice(&state.price.to_le_bytes());
                self.bytes.extend_from_slice(&state.previous_close.to_le_bytes());
                Ok(())
            }
            MarketData::Bars { .. } | MarketData::Vi { .. } | MarketData::Whales { .. } => Err(()),
        }
    }
}

fn push_short_string(out: &mut Vec<u8>, text: &str) -> Result<(), ()> {
    let bytes = text.as_bytes();
    let len = u8::try_from(bytes.len()).map_err(|_| ())?;
    out.push(len);
    out.extend_from_slice(bytes);
    Ok(())
}

fn push_u16(out: &mut Vec<u8>, value: usize) -> Result<(), ()> {
    let n = u16::try_from(value).map_err(|_| ())?;
    out.extend_from_slice(&n.to_le_bytes());
    Ok(())
}

fn push_u8(out: &mut Vec<u8>, value: usize) -> Result<(), ()> {
    let n = u8::try_from(value).map_err(|_| ())?;
    out.push(n);
    Ok(())
}

#[cfg(test)]
mod tests {
    use contract::SymbolCode;
    use contract::feed::{AfterHoursState, BookLevel, BookRange, BookState, ExpectedFill, ExpectedState, FeedVenue, IndexState, PrintVenue, QuoteState, TradePrint, TradeSide};

    use super::*;

    #[test]
    fn mixed_wire_and_unsupported_items_skip_only_unsupported_ones() {
        let mut enc = BatchEncoder::new();
        enc.push(&MarketData::Vi { reset: true, rows: Vec::new() });
        enc.push(&MarketData::Trades {
            symbol: SymbolCode::parse("005930").unwrap(),
            venue: FeedVenue::Combined,
            prints: vec![TradePrint { at_ms: 10, price: 70_000, quantity: 2, side: TradeSide::Buy, venue: PrintVenue::Krx, strength_centi: Some(11_234), same_time_ratio_centi: Some(9_395) }],
        });
        let batch = enc.finish();
        assert_eq!(batch.skipped, 1);
        let bytes = batch.bytes.expect("거래 항목은 인코딩된다");
        assert_eq!(bytes.first().copied(), Some(MARKET_WIRE_VERSION));
        assert_eq!(bytes.get(1..3), Some([1u8, 0].as_slice()));
    }

    #[test]
    fn only_unsupported_items_produce_no_bytes() {
        let mut enc = BatchEncoder::new();
        enc.push(&MarketData::Vi { reset: true, rows: Vec::new() });
        let batch = enc.finish();
        assert_eq!(batch.skipped, 1);
        assert!(batch.bytes.is_none());
    }

    #[test]
    fn over_limit_item_reverts_cleanly_without_corrupting_prior_items() {
        let sym = SymbolCode::parse("005930").unwrap();
        let mut enc = BatchEncoder::new();
        enc.push(&MarketData::Book {
            symbol: sym.clone(),
            venue: FeedVenue::Combined,
            state: BookState { at_ms: 1, asks: vec![], bids: vec![], total_ask_quantity: 0, total_bid_quantity: 0, expected: None, extracted_range: None },
        });
        let too_many_asks = (0..256).map(|i| BookLevel { price: 70_000 + i, quantity: 1 }).collect();
        enc.push(&MarketData::Book {
            symbol: sym,
            venue: FeedVenue::Krx,
            state: BookState { at_ms: 2, asks: too_many_asks, bids: vec![], total_ask_quantity: 0, total_bid_quantity: 0, expected: None, extracted_range: None },
        });
        let batch = enc.finish();
        assert_eq!(batch.skipped, 1);
        let bytes = batch.bytes.unwrap();
        assert_eq!(bytes.get(1..3), Some([1u8, 0].as_slice()));
    }

    #[test]
    fn quote_item_encodes_with_tag_venue_and_fixed_fields() {
        let mut enc = BatchEncoder::new();
        let state = QuoteState {
            at_ms: 1_762_650_000_123,
            price: 71_200,
            previous_close: 70_000,
            open: 70_500,
            high: 71_500,
            low: 70_100,
            volume: 12_345_678,
            traded_won: 876_543_210_000,
        };
        enc.push(&MarketData::Quote {
            symbol: SymbolCode::parse("005930").unwrap(),
            venue: FeedVenue::Combined,
            state,
        });
        let batch = enc.finish();
        assert_eq!(batch.skipped, 0);
        let bytes = batch.bytes.expect("현재가 항목은 인코딩된다");
        let mut expected = vec![MARKET_WIRE_VERSION, 1, 0, TAG_QUOTE, 6];
        expected.extend_from_slice(b"005930");
        expected.push(FeedVenue::Combined.wire());
        expected.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
        expected.extend_from_slice(&state.price.to_le_bytes());
        expected.extend_from_slice(&state.previous_close.to_le_bytes());
        expected.extend_from_slice(&state.open.to_le_bytes());
        expected.extend_from_slice(&state.high.to_le_bytes());
        expected.extend_from_slice(&state.low.to_le_bytes());
        expected.extend_from_slice(&(state.volume as f64).to_le_bytes());
        expected.extend_from_slice(&(state.traded_won as f64).to_le_bytes());
        assert_eq!(bytes, expected);
    }

    #[test]
    fn after_hours_item_encodes_with_tag_and_three_numbers() {
        let mut enc = BatchEncoder::new();
        let state = AfterHoursState { at_ms: 1_762_650_000_000, total_ask: 13_770, total_bid: 0 };
        enc.push(&MarketData::AfterHours { symbol: SymbolCode::parse("005930").unwrap(), state });
        let batch = enc.finish();
        assert_eq!(batch.skipped, 0);
        let bytes = batch.bytes.expect("시간외 잔량 항목은 인코딩된다");
        let mut expected = vec![MARKET_WIRE_VERSION, 1, 0, TAG_AFTER_HOURS, 6];
        expected.extend_from_slice(b"005930");
        expected.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
        expected.extend_from_slice(&(state.total_ask as f64).to_le_bytes());
        expected.extend_from_slice(&(state.total_bid as f64).to_le_bytes());
        assert_eq!(bytes, expected);
    }

    #[test]
    fn expected_item_encodes_with_tag_time_price_and_previous_close() {
        let mut enc = BatchEncoder::new();
        let state = ExpectedState { at_ms: 1_762_650_000_000, price: 35_700, previous_close: 35_200 };
        enc.push(&MarketData::Expected { symbol: SymbolCode::parse("069500").unwrap(), state });
        let batch = enc.finish();
        assert_eq!(batch.skipped, 0);
        let bytes = batch.bytes.expect("예상체결 항목은 인코딩된다");
        let mut expected = vec![MARKET_WIRE_VERSION, 1, 0, TAG_EXPECTED, 6];
        expected.extend_from_slice(b"069500");
        expected.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
        expected.extend_from_slice(&state.price.to_le_bytes());
        expected.extend_from_slice(&state.previous_close.to_le_bytes());
        assert_eq!(bytes, expected);
    }

    #[test]
    fn index_item_encodes_with_tag_and_fixed_fields() {
        let mut enc = BatchEncoder::new();
        let kospi = IndexState {
            at_ms: 1_762_650_000_123,
            level_centi: 254_321,
            change_centi: Some(-1_234),
            cumulative_volume: 456_789_012,
        };
        let kosdaq = IndexState {
            at_ms: 1_762_650_001_456,
            level_centi: 85_010,
            change_centi: None,
            cumulative_volume: 0,
        };
        enc.push(&MarketData::Index { symbol: SymbolCode::parse("IDX:001").unwrap(), state: kospi });
        enc.push(&MarketData::Index { symbol: SymbolCode::parse("IDX:101").unwrap(), state: kosdaq });
        let batch = enc.finish();
        assert_eq!(batch.skipped, 0);
        let bytes = batch.bytes.expect("지수 항목은 인코딩된다");
        let mut expected = vec![MARKET_WIRE_VERSION, 2, 0];
        for (code, state) in [(b"IDX:001", kospi), (b"IDX:101", kosdaq)] {
            expected.push(TAG_INDEX);
            expected.push(code.len() as u8);
            expected.extend_from_slice(code);
            expected.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
            expected.extend_from_slice(&state.level_centi.to_le_bytes());
            expected.push(u8::from(state.change_centi.is_some()));
            expected.extend_from_slice(&state.change_centi.unwrap_or(0).to_le_bytes());
            expected.extend_from_slice(&(state.cumulative_volume as f64).to_le_bytes());
        }
        assert_eq!(bytes, expected);
    }

    #[test]
    fn book_item_packs_expected_and_extracted_range_flags_and_tail_fields() {
        let mut enc = BatchEncoder::new();
        let state = BookState {
            at_ms: 1_762_650_001_000,
            asks: vec![BookLevel { price: 71_100, quantity: 50 }],
            bids: vec![BookLevel { price: 71_000, quantity: 80 }],
            total_ask_quantity: 50,
            total_bid_quantity: 80,
            expected: Some(ExpectedFill { price: 71_050, quantity: 12 }),
            extracted_range: Some(BookRange { max_ask: Some(72_000), min_bid: Some(70_100) }),
        };
        enc.push(&MarketData::Book { symbol: SymbolCode::parse("005930").unwrap(), venue: FeedVenue::Krx, state: state.clone() });
        let batch = enc.finish();
        assert_eq!(batch.skipped, 0);
        let bytes = batch.bytes.expect("호가 항목은 인코딩된다");
        let mut expected = vec![MARKET_WIRE_VERSION, 1, 0, TAG_BOOK, 6];
        expected.extend_from_slice(b"005930");
        expected.push(FeedVenue::Krx.wire());
        expected.extend_from_slice(&(state.at_ms as f64).to_le_bytes());
        expected.extend_from_slice(&(state.total_ask_quantity as f64).to_le_bytes());
        expected.extend_from_slice(&(state.total_bid_quantity as f64).to_le_bytes());
        expected.push(1);
        expected.push(1);
        expected.push(0b111);
        expected.extend_from_slice(&71_100u32.to_le_bytes());
        expected.extend_from_slice(&(50.0f64).to_le_bytes());
        expected.extend_from_slice(&71_000u32.to_le_bytes());
        expected.extend_from_slice(&(80.0f64).to_le_bytes());
        expected.extend_from_slice(&71_050u32.to_le_bytes());
        expected.extend_from_slice(&(12.0f64).to_le_bytes());
        expected.extend_from_slice(&72_000u32.to_le_bytes());
        expected.extend_from_slice(&70_100u32.to_le_bytes());
        assert_eq!(bytes, expected);
    }
}
