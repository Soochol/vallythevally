use std::collections::BTreeMap;

use broker_core::account::kst_noon_ms;
use contract::gateway::{Fill, FillDay, GatewayOutcome, GatewayReply, UnservedPast};
use domain::{KstDate, KstTime};
use kis_core::account::{KisFillsPage, kis_fill_days};
use kiwoom_core::account::{KiwoomFillsPage, kiwoom_fills};
use kiwoom_core::error::{Category, Failure};
use kiwoom_core::order_events::{KiwoomDayFillsPage, KiwoomOrderRowsPage, fills_at_their_last_dated_time, kiwoom_order_events};
use kiwoom_core::realized::{KiwoomRealizedPage, kiwoom_realized_sales};
use toss_core::account::parse_closed_orders as toss_parse_closed_orders;

use super::reads::pages;

const KIWOOM_MARKET_CLOSED_REASON: u32 = 571489;
const KIWOOM_HISTORY_LIMIT_REASON: u32 = 500001;
const KIS_MAX_LOOKBACK_DAYS: i64 = 89;
const KIWOOM_REALIZED_MAX_SPAN_DAYS: i64 = 90;

pub(super) const MAX_HISTORY_PAGES: usize = 100;

#[derive(Debug, Clone, Copy)]
pub(super) struct DaySpan {
    pub(super) from: KstDate,
    pub(super) to: KstDate,
}

pub(super) fn kst_today(now_ms: i64) -> KstDate {
    KstTime::from_unix(now_ms.div_euclid(1000)).kst_date()
}

pub(super) fn kst_iso_date(date: KstDate) -> String {
    format!("{:04}-{:02}-{:02}", date.year(), date.month(), date.day())
}

impl DaySpan {
    pub(super) fn parse(from: &str, to: &str, now_ms: i64) -> Option<DaySpan> {
        let span = DaySpan { from: KstDate::parse_yyyymmdd(from)?, to: KstDate::parse_yyyymmdd(to)? };
        (span.from <= span.to && span.to <= kst_today(now_ms)).then_some(span)
    }

    pub(super) fn fits_kiwoom_realized(self) -> bool {
        self.to < self.from.add_days(KIWOOM_REALIZED_MAX_SPAN_DAYS)
    }

    pub(super) fn single_day(self) -> Option<KstDate> {
        (self.from == self.to).then_some(self.from)
    }
}

pub(super) fn kis_oldest_served(now_ms: i64) -> KstDate {
    kst_today(now_ms).add_days(-KIS_MAX_LOOKBACK_DAYS)
}

pub(super) fn fills_reply(days: Vec<FillDay>, unserved: Option<UnservedPast>) -> GatewayReply {
    GatewayReply::FillsRange { days, unserved }
}

pub(super) fn served_from(oldest: KstDate) -> UnservedPast {
    UnservedPast::ServedFrom { day: oldest.yyyymmdd() }
}

pub(super) fn kiwoom_day_without_rows(failure: &Failure, day: KstDate, now_ms: i64) -> Option<GatewayOutcome> {
    if failure.category() != Category::BusinessRejected {
        return None;
    }
    let unserved = match failure.vendor_reason()?.number() {
        KIWOOM_MARKET_CLOSED_REASON => None,
        KIWOOM_HISTORY_LIMIT_REASON if day < kst_today(now_ms) => Some(UnservedPast::RefusedDay { day: day.yyyymmdd() }),
        _ => return None,
    };
    Some(GatewayOutcome::Ok { reply: fills_reply(Vec::new(), unserved) })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FillsScope {
    Today,
    Range,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct DayFillsQuery {
    pub(super) request: u64,
    pub(super) day: KstDate,
    pub(super) scope: FillsScope,
}

impl DayFillsQuery {
    pub(super) fn fills(self, rows: &[String], dated: &[String]) -> Option<Vec<Fill>> {
        let day_ms = kst_noon_ms(self.day);
        let fills = kiwoom_fills(&pages::<KiwoomFillsPage>(rows)?, day_ms).ok()?;
        Some(fills_at_their_last_dated_time(fills, &pages::<KiwoomDayFillsPage>(dated).unwrap_or_default(), day_ms))
    }

    pub(super) fn reply(self, rows: &[String], dated: &[String]) -> Option<GatewayReply> {
        let items = self.fills(rows, dated)?;
        Some(match self.scope {
            FillsScope::Today => GatewayReply::Fills { items },
            FillsScope::Range if items.is_empty() => fills_reply(Vec::new(), None),
            FillsScope::Range => fills_reply(vec![FillDay { day: self.day.yyyymmdd(), items }], None),
        })
    }
}

pub(super) fn kiwoom_order_events_reply(rows: &[String], fills: &[String], day: KstDate) -> Option<GatewayReply> {
    let dated = pages::<KiwoomDayFillsPage>(fills).unwrap_or_default();
    let items = kiwoom_order_events(&pages::<KiwoomOrderRowsPage>(rows)?, &dated, kst_noon_ms(day)).ok()?;
    Some(GatewayReply::OrderEvents { day: day.yyyymmdd(), items })
}

pub(super) fn kiwoom_realized_reply(bodies: &[String], span: DaySpan) -> Option<GatewayReply> {
    let items = kiwoom_realized_sales(&pages::<KiwoomRealizedPage>(bodies)?, &span.from.yyyymmdd(), &span.to.yyyymmdd()).ok()?;
    Some(GatewayReply::RealizedSales { items })
}

pub(super) fn kis_history(bodies: &[String], requested: DaySpan, now_ms: i64) -> Option<GatewayReply> {
    let days = kis_fill_days(&pages::<KisFillsPage>(bodies)?, requested.single_day()).ok()?;
    let oldest = kis_oldest_served(now_ms);
    Some(fills_reply(days, (requested.from < oldest).then(|| served_from(oldest))))
}

pub(super) fn toss_history(bodies: &[String]) -> Option<GatewayReply> {
    let mut grouped: BTreeMap<String, Vec<Fill>> = BTreeMap::new();
    for body in bodies {
        let (fills, _) = toss_parse_closed_orders(body).ok()?;
        for fill in fills {
            let day = KstTime::from_unix(fill.filled_at_ms.div_euclid(1000)).kst_date().yyyymmdd();
            grouped.entry(day).or_default().push(fill);
        }
    }
    let days = grouped.into_iter().map(|(day, items)| FillDay { day, items }).collect();
    Some(fills_reply(days, None))
}
