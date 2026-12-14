use domain::SeriesKey;

pub use browser_contract::MarketFeature;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct MarketFeatures(u16);

impl MarketFeatures {
    pub const NONE: MarketFeatures = MarketFeatures(0);
    pub const ALL: MarketFeatures = MarketFeatures((1 << MarketFeature::ALL.len() as u16) - 1);

    const fn bit(feature: MarketFeature) -> u16 {
        1 << feature as u16
    }

    pub fn contains(self, feature: MarketFeature) -> bool {
        self.0 & Self::bit(feature) != 0
    }

    pub fn without(self, feature: MarketFeature) -> MarketFeatures {
        MarketFeatures(self.0 & !Self::bit(feature))
    }

    pub fn with(self, feature: MarketFeature) -> MarketFeatures {
        MarketFeatures(self.0 | Self::bit(feature))
    }

    pub fn iter(self) -> impl Iterator<Item = MarketFeature> {
        MarketFeature::ALL.into_iter().filter(move |f| self.contains(*f))
    }

    pub fn first_missing_for(self, key: SeriesKey) -> Option<MarketFeature> {
        MarketFeature::for_series(key).find(|f| !self.contains(*f))
    }
}
