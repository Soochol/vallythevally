use super::dto::{MarketOverviewPart, MarketOverviewSector, MarketOverviewSectorFlow, MarketOverviewSectorsCard};
use crate::api::Market;
use crate::sector_taxonomy::warn_unknown_once;

pub use crate::sector_taxonomy::{
    SectorEntry, SectorRole, is_tracked_sector, kis_to_common_sector_code, sector_name, sector_role,
    tracked_kis_sector_code, tracked_sector_codes,
};

pub fn filter_sectors(market: Market, rows: Vec<MarketOverviewSector>) -> Vec<MarketOverviewSector> {
    rows.into_iter()
        .filter_map(|mut row| match sector_role(market, &row.code) {
            Some(SectorRole::Industry) => {
                row.part_of = None;
                Some(row)
            }
            Some(SectorRole::PartOf(parent)) => {
                row.part_of = Some(parent.to_owned());
                Some(row)
            }
            Some(SectorRole::Bundle) => None,
            None => {
                warn_unknown_once(market, &row.code);
                None
            }
        })
        .collect()
}

pub fn filter_sector_flows(market: Market, rows: Vec<MarketOverviewSectorFlow>) -> Vec<MarketOverviewSectorFlow> {
    rows.into_iter()
        .filter(|row| row.whole_market || is_tracked_sector(market, &row.code))
        .collect()
}

pub fn filter_sectors_card(mut card: MarketOverviewSectorsCard) -> MarketOverviewSectorsCard {
    let market = card.context.market;
    if let MarketOverviewPart::Ok { value } = &mut card.sectors {
        *value = filter_sectors(market, std::mem::take(value));
    }
    if let MarketOverviewPart::Ok { value } = &mut card.flows {
        *value = filter_sector_flows(market, std::mem::take(value));
    }
    card
}
