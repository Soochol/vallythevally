use std::fmt;

use crate::period::{Bucket, Period};
use crate::price::{Price, Volume, Won};
use crate::symbol::{Feed, Venue};
use crate::time::{KstTime, TimeOfDay};
use crate::trade::Trade;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OhlcvError {
    pub open: Price,
    pub high: Price,
    pub low: Price,
    pub close: Price,
}

impl fmt::Display for OhlcvError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "low ≤ open, close ≤ high가 아니다: o={} h={} l={} c={}",
            self.open.centi(),
            self.high.centi(),
            self.low.centi(),
            self.close.centi()
        )
    }
}

impl std::error::Error for OhlcvError {}

fn traded_by(t: &Trade) -> Won {
    Won((t.price.centi() / 100).saturating_mul(t.qty.0))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TradedGrowth {
    PriceTimesQty,
    VolumeRatio,
}

impl TradedGrowth {
    pub fn of(feed: Feed) -> Self {
        match feed {
            Feed::Stock(..) => TradedGrowth::PriceTimesQty,
            Feed::Index(_) => TradedGrowth::VolumeRatio,
        }
    }
}

/// 시가·고가·저가·종가·거래량. 불변식: low ≤ open, close ≤ high.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ohlcv {
    open: Price,
    high: Price,
    low: Price,
    close: Price,
    volume: Volume,
    traded: Option<Won>,
}

impl Ohlcv {
    /// 키움 응답처럼 바깥에서 온 값. 불변식을 검사한다.
    pub fn try_new(open: Price, high: Price, low: Price, close: Price, volume: Volume) -> Result<Self, OhlcvError> {
        if low <= open.min(close) && open.max(close) <= high {
            Ok(Ohlcv { open, high, low, close, volume, traded: None })
        } else {
            Err(OhlcvError { open, high, low, close })
        }
    }

    pub fn from_trade(t: &Trade) -> Self {
        Ohlcv { open: t.price, high: t.price, low: t.price, close: t.price, volume: t.qty, traded: None }
    }

    pub fn absorb(&mut self, t: &Trade, growth: TradedGrowth) {
        self.high = self.high.max(t.price);
        self.low = self.low.min(t.price);
        self.close = t.price;
        let volume = Volume(self.volume.0.saturating_add(t.qty.0));
        self.traded = match growth {
            TradedGrowth::PriceTimesQty => self.traded.map(|held| Won(held.0.saturating_add(traded_by(t).0))),
            TradedGrowth::VolumeRatio => self.traded_at(volume),
        };
        self.volume = volume;
    }

    fn traded_at(&self, volume: Volume) -> Option<Won> {
        let traded = self.traded?;
        if volume == self.volume {
            return Some(traded);
        }
        let held = u128::from(self.volume.0);
        let scaled = (u128::from(traded.0) * u128::from(volume.0) + held / 2).checked_div(held)?;
        Some(Won(u64::try_from(scaled).unwrap_or(u64::MAX)))
    }

    pub fn with_traded_of_first_trade(self, t: &Trade) -> Self {
        self.with_traded(Some(traded_by(t)))
    }

    pub fn with_traded_from(self, official: &Ohlcv, growth: TradedGrowth) -> Self {
        let volume = self.volume.max(official.volume);
        let traded = match growth {
            TradedGrowth::PriceTimesQty => official.traded,
            TradedGrowth::VolumeRatio => official.traded_at(volume),
        };
        match traded {
            Some(traded) => Ohlcv { volume, traded: Some(traded), ..self },
            None => self,
        }
    }

    pub fn with_traded(self, traded: Option<Won>) -> Self {
        Ohlcv { traded, ..self }
    }

    pub fn open(&self) -> Price {
        self.open
    }

    pub fn high(&self) -> Price {
        self.high
    }

    pub fn low(&self) -> Price {
        self.low
    }

    pub fn close(&self) -> Price {
        self.close
    }

    pub fn volume(&self) -> Volume {
        self.volume
    }

    pub fn traded(&self) -> Option<Won> {
        self.traded
    }
}

/// 봉 출처. 실시간으로 만든 봉은 같은 구간을 키움에서 받으면 교체된다(ADR 0003).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BarSource {
    Realtime,
    Kiwoom,
}

/// 확정 봉. 캐시에 들어갈 수 있는 유일한 봉 타입이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConfirmedBar {
    pub bucket: Bucket,
    pub ohlcv: Ohlcv,
    pub source: BarSource,
    /// 실시간으로 만든 봉 중 체결이 빠졌거나 겹쳤을 수 있는 것(#4). 키움 봉은 언제나 false.
    pub needs_verify: bool,
}

impl ConfirmedBar {
    pub fn from_kiwoom(bucket: Bucket, ohlcv: Ohlcv) -> Self {
        ConfirmedBar { bucket, ohlcv, source: BarSource::Kiwoom, needs_verify: false }
    }
}

pub const REGULAR_OPEN: TimeOfDay = match TimeOfDay::hms(9, 0, 0) {
    Some(t) => t,
    None => unreachable!(),
};

pub const REGULAR_TRADE_END: TimeOfDay = match TimeOfDay::hms(15, 31, 0) {
    Some(t) => t,
    None => unreachable!(),
};

pub const REGULAR_OPEN_MINUTE: u16 = 9 * 60;
pub const REGULAR_CLOSE_MINUTE: u16 = 15 * 60 + 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum BarSession {
    #[default]
    All,
    Regular,
}

impl BarSession {
    pub fn for_feed(feed: Feed, regular: bool) -> Self {
        if regular && matches!(feed, Feed::Stock(_, Venue::Combined | Venue::Krx)) {
            BarSession::Regular
        } else {
            BarSession::All
        }
    }

    pub fn is_regular(self) -> bool {
        matches!(self, BarSession::Regular)
    }

    pub fn accepts_trade(self, at: KstTime) -> bool {
        match self {
            BarSession::All => true,
            BarSession::Regular => {
                let tod = at.kst_time_of_day();
                tod >= REGULAR_OPEN && tod < REGULAR_TRADE_END
            }
        }
    }

    pub fn accepts_minute(self, minute: u16) -> bool {
        match self {
            BarSession::All => true,
            BarSession::Regular => (REGULAR_OPEN_MINUTE..=REGULAR_CLOSE_MINUTE).contains(&minute),
        }
    }
}

/// 캐시 키: (종목, 거래소, 봉 주기). 지수에는 거래소가 없다(ADR 0007).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SeriesKey {
    pub feed: Feed,
    pub period: Period,
    pub session: BarSession,
}

impl SeriesKey {
    pub fn new(feed: Feed, period: Period, session: BarSession) -> Self {
        SeriesKey { feed, period, session: BarSession::for_feed(feed, session.is_regular()) }
    }

    pub fn all(feed: Feed, period: Period) -> Self {
        SeriesKey { feed, period, session: BarSession::All }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: u64) -> Price {
        Price::from_centi(v).unwrap()
    }

    #[test]
    fn ohlcv_invariant() {
        assert!(Ohlcv::try_new(p(100), p(120), p(90), p(110), Volume(5)).is_ok());
        assert!(Ohlcv::try_new(p(100), p(100), p(100), p(100), Volume(0)).is_ok());
        assert!(Ohlcv::try_new(p(130), p(120), p(90), p(110), Volume(5)).is_err());
        assert!(Ohlcv::try_new(p(100), p(120), p(105), p(110), Volume(5)).is_err());
        assert!(Ohlcv::try_new(p(100), p(120), p(90), p(80), Volume(5)).is_err());
    }

    #[test]
    fn traded_value_grows_by_price_or_by_volume_ratio() {
        use crate::time::KstDate;
        let at = KstTime::from_kst_civil(KstDate::new(2026, 12, 17).unwrap(), REGULAR_OPEN);
        let bar = |volume, traded| Ohlcv::try_new(p(100_000), p(100_000), p(100_000), p(100_000), Volume(volume)).unwrap().with_traded(traded);
        let after = |mut held: Ohlcv, qty, growth| {
            held.absorb(&Trade { at, price: p(100_000), qty: Volume(qty) }, growth);
            (held.volume().0, held.traded().map(|won| won.0))
        };
        use TradedGrowth::{PriceTimesQty, VolumeRatio};
        assert_eq!(after(bar(100, Some(Won(5_000))), 10, PriceTimesQty), (110, Some(15_000)));
        assert_eq!(after(bar(100, Some(Won(5_000))), 10, VolumeRatio), (110, Some(5_500)));
        assert_eq!(after(bar(100, Some(Won(5_000))), 0, VolumeRatio), (100, Some(5_000)));
        assert_eq!(after(bar(3, Some(Won(10))), 1, VolumeRatio), (4, Some(13)));
        assert_eq!(after(bar(0, Some(Won(0))), 0, VolumeRatio), (0, Some(0)));
        assert_eq!(after(bar(0, Some(Won(0))), 10, VolumeRatio), (10, None));
        assert_eq!(after(bar(100, None), 10, VolumeRatio), (110, None));
    }

    #[test]
    fn a_bar_takes_the_official_traded_value_scaled_to_the_larger_volume() {
        let bar = |volume, traded| Ohlcv::try_new(p(100), p(100), p(100), p(100), Volume(volume)).unwrap().with_traded(traded);
        let official = bar(100, Some(Won(5_000)));
        assert_eq!(bar(110, None).with_traded_from(&official, TradedGrowth::VolumeRatio), bar(110, Some(Won(5_500))));
        assert_eq!(bar(110, None).with_traded_from(&official, TradedGrowth::PriceTimesQty), bar(110, Some(Won(5_000))));
        assert_eq!(bar(40, None).with_traded_from(&official, TradedGrowth::VolumeRatio), bar(100, Some(Won(5_000))));
        assert_eq!(bar(40, None).with_traded_from(&official, TradedGrowth::PriceTimesQty), bar(100, Some(Won(5_000))));
        assert_eq!(bar(40, None).with_traded_from(&bar(100, None), TradedGrowth::VolumeRatio), bar(40, None));
        assert_eq!(bar(40, None).with_traded_from(&bar(100, None), TradedGrowth::PriceTimesQty), bar(40, None));
    }

    #[test]
    fn bar_session_normalizes_by_feed_and_checks_boundaries() {
        use crate::symbol::{IndexCode, StockCode};
        use crate::time::KstDate;

        let code = StockCode::parse("005930").unwrap();
        let combined = Feed::Stock(code, Venue::Combined);
        let krx = Feed::Stock(code, Venue::Krx);
        let nxt = Feed::Stock(code, Venue::Nxt);
        let index = Feed::Index(IndexCode::KOSPI);

        assert_eq!(BarSession::for_feed(combined, true), BarSession::Regular);
        assert_eq!(BarSession::for_feed(krx, true), BarSession::Regular);
        assert_eq!(BarSession::for_feed(nxt, true), BarSession::All);
        assert_eq!(BarSession::for_feed(index, true), BarSession::All);
        for feed in [combined, krx, nxt, index] {
            assert_eq!(BarSession::for_feed(feed, false), BarSession::All);
        }
        assert_eq!(SeriesKey::new(nxt, Period::M1, BarSession::Regular).session, BarSession::All);
        assert_eq!(SeriesKey::new(combined, Period::M1, BarSession::Regular).session, BarSession::Regular);

        let day = KstDate::new(2026, 12, 17).unwrap();
        let at = |h, m, s| KstTime::from_kst_civil(day, TimeOfDay::hms(h, m, s).unwrap());
        for (h, m, s, expected) in [
            (8, 30, 0, false),
            (8, 59, 59, false),
            (9, 0, 0, true),
            (15, 30, 0, true),
            (15, 30, 59, true),
            (15, 31, 0, false),
            (15, 35, 0, false),
            (18, 0, 0, false),
        ] {
            assert_eq!(BarSession::Regular.accepts_trade(at(h, m, s)), expected, "{h:02}:{m:02}:{s:02}");
            assert!(BarSession::All.accepts_trade(at(h, m, s)));
        }

        assert!(!BarSession::Regular.accepts_minute(539));
        assert!(BarSession::Regular.accepts_minute(540));
        assert!(BarSession::Regular.accepts_minute(930));
        assert!(!BarSession::Regular.accepts_minute(931));
        for minute in [539, 540, 930, 931] {
            assert!(BarSession::All.accepts_minute(minute));
        }
    }
}
