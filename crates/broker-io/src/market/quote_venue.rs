use domain::{KstTime, SESSION_CLOSE, SESSION_OPEN, TimeOfDay, Venue};

use crate::market::expected_history::{
    CallAuctionKind, KRX_CLOSING_END, KRX_CLOSING_START, KRX_OPENING_END, KRX_OPENING_START, NXT_AFTER_END, NXT_AFTER_START,
};
use crate::market_source::stream::Exchange;

const NXT_PRE_OPEN: u32 = 8 * 3600;
const KRX_OPEN: u32 = 8 * 3600 + 50 * 60;
const BOTH_OPEN: u32 = 9 * 3600 + 30;
const KRX_CLOSE_TAIL_END: u32 = 15 * 3600 + 31 * 60;

pub fn call_auction_window(at: TimeOfDay, venue: Venue, nxt_enabled: bool) -> Option<CallAuctionKind> {
    let secs = at.secs();
    if (venue == Venue::Krx || (venue == Venue::Combined && !nxt_enabled))
        && (KRX_OPENING_START.secs()..KRX_OPENING_END.secs()).contains(&secs)
    {
        return Some(CallAuctionKind::Opening);
    }
    if venue == Venue::Combined && (KRX_OPEN..KRX_OPENING_END.secs()).contains(&secs) {
        return Some(CallAuctionKind::Opening);
    }
    if (KRX_CLOSING_START.secs()..KRX_CLOSING_END.secs()).contains(&secs) && matches!(venue, Venue::Krx | Venue::Combined) {
        return Some(CallAuctionKind::Closing);
    }
    if (NXT_AFTER_START.secs()..NXT_AFTER_END.secs()).contains(&secs) && nxt_enabled && matches!(venue, Venue::Nxt | Venue::Combined) {
        return Some(CallAuctionKind::NxtAfter);
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenExchanges {
    KrxOnly,
    NxtOnly,
    Both,
}

pub fn open_exchanges(at: TimeOfDay) -> OpenExchanges {
    match at.secs() {
        NXT_PRE_OPEN..KRX_OPEN => OpenExchanges::NxtOnly,
        KRX_OPEN..BOTH_OPEN => OpenExchanges::KrxOnly,
        s if (KRX_CLOSING_START.secs()..KRX_CLOSING_END.secs()).contains(&s) => OpenExchanges::KrxOnly,
        s if (NXT_AFTER_START.secs()..NXT_AFTER_END.secs()).contains(&s) => OpenExchanges::NxtOnly,
        _ => OpenExchanges::Both,
    }
}

const KRX_TRADING_CLOSE: u32 = 18 * 3600;

pub fn exchange_trades_at(venue: Venue, at: TimeOfDay) -> bool {
    let secs = at.secs();
    match venue {
        Venue::Krx => (KRX_OPENING_START.secs()..KRX_TRADING_CLOSE).contains(&secs),
        Venue::Nxt | Venue::Combined => (SESSION_OPEN.secs()..SESSION_CLOSE.secs()).contains(&secs),
    }
}

fn in_krx_close_tail(at: TimeOfDay) -> bool {
    (NXT_AFTER_START.secs()..KRX_CLOSE_TAIL_END).contains(&at.secs())
}

fn in_nxt_after_auction(at: TimeOfDay) -> bool {
    (NXT_AFTER_START.secs()..NXT_AFTER_END.secs()).contains(&at.secs())
}

fn filled_at_or_after_krx_close(last_krx_fill: Option<KstTime>) -> bool {
    last_krx_fill.is_some_and(|krx| krx.kst_time_of_day().secs() >= NXT_AFTER_START.secs())
}

pub fn expected_exchange(nxt_enabled: bool, at: TimeOfDay, last_krx_fill: Option<KstTime>, last_nxt_fill: Option<KstTime>) -> Exchange {
    if !nxt_enabled {
        return Exchange::Krx;
    }
    if in_krx_close_tail(at) && !filled_at_or_after_krx_close(last_krx_fill) {
        return Exchange::Krx;
    }
    match open_exchanges(at) {
        OpenExchanges::KrxOnly => Exchange::Krx,
        OpenExchanges::NxtOnly => Exchange::Nxt,
        OpenExchanges::Both => match (last_krx_fill, last_nxt_fill) {
            (Some(krx), Some(nxt)) if nxt < krx => Exchange::Nxt,
            _ => Exchange::Krx,
        },
    }
}

pub fn expected_moves_row(row: Venue, from: Exchange, nxt_enabled: bool, at: TimeOfDay) -> bool {
    match row {
        Venue::Krx => from == Exchange::Krx && !(nxt_enabled && in_nxt_after_auction(at)),
        Venue::Nxt => from == Exchange::Nxt,
        Venue::Combined => !nxt_enabled || open_exchanges(at) != OpenExchanges::Both,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn krx_trades_from_0830_to_1800_and_nxt_or_combined_from_0800_to_2000() {
        let tod = |h, m, s| TimeOfDay::hms(h, m, s).unwrap();
        for (venue, before_open, opens, closes) in [
            (Venue::Krx, tod(8, 29, 59), tod(8, 30, 0), tod(18, 0, 0)),
            (Venue::Nxt, tod(7, 59, 59), tod(8, 0, 0), tod(20, 0, 0)),
            (Venue::Combined, tod(7, 59, 59), tod(8, 0, 0), tod(20, 0, 0)),
        ] {
            assert!(!exchange_trades_at(venue, before_open), "{venue:?} 열기 직전");
            assert!(exchange_trades_at(venue, opens), "{venue:?} 여는 시각");
            assert!(exchange_trades_at(venue, tod(12, 0, 0)));
            assert!(!exchange_trades_at(venue, closes), "{venue:?} 닫는 시각");
        }
    }

    #[test]
    fn call_auction_window_includes_0830_for_krx_and_1530_to_1540_for_nxt_and_combined_only_when_nxt_enabled() {
        let tod = |h, m, s| TimeOfDay::hms(h, m, s).unwrap();
        assert_eq!(call_auction_window(tod(8, 29, 59), Venue::Krx, true), None);
        assert_eq!(call_auction_window(tod(8, 30, 0), Venue::Krx, true), Some(CallAuctionKind::Opening));
        assert_eq!(call_auction_window(tod(8, 45, 0), Venue::Krx, true), Some(CallAuctionKind::Opening));
        assert_eq!(call_auction_window(tod(8, 45, 0), Venue::Combined, true), None);
        assert_eq!(call_auction_window(tod(8, 45, 0), Venue::Combined, false), Some(CallAuctionKind::Opening));
        assert_eq!(call_auction_window(tod(8, 55, 0), Venue::Krx, true), Some(CallAuctionKind::Opening));
        assert_eq!(call_auction_window(tod(8, 55, 0), Venue::Combined, true), Some(CallAuctionKind::Opening));
        assert_eq!(call_auction_window(tod(8, 55, 0), Venue::Nxt, true), None);
        assert_eq!(call_auction_window(tod(15, 25, 0), Venue::Krx, true), Some(CallAuctionKind::Closing));
        assert_eq!(call_auction_window(tod(15, 25, 0), Venue::Combined, true), Some(CallAuctionKind::Closing));
        assert_eq!(call_auction_window(tod(15, 25, 0), Venue::Nxt, true), None);
        assert_eq!(call_auction_window(tod(15, 30, 0), Venue::Nxt, true), Some(CallAuctionKind::NxtAfter));
        assert_eq!(call_auction_window(tod(15, 35, 0), Venue::Combined, true), Some(CallAuctionKind::NxtAfter));
        assert_eq!(call_auction_window(tod(15, 35, 0), Venue::Krx, true), None);
        assert_eq!(call_auction_window(tod(15, 35, 0), Venue::Combined, false), None);
        assert_eq!(call_auction_window(tod(15, 35, 0), Venue::Nxt, false), None);
        assert_eq!(call_auction_window(tod(15, 40, 0), Venue::Nxt, true), None);
    }
}
