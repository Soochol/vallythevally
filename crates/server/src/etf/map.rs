use std::collections::HashMap;
use std::sync::Arc;

use domain::{KstDate, StockCode};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use ts_rs::TS;

use super::EtfHost;
use super::catalog::{Catalog, Fund};

const NEIGHBORS: usize = 12;
const MIN_NEIGHBOR_BPS: u32 = 1_500;
const MIN_RADIUS: f64 = 0.19;
const RADIUS_RANGE: f64 = 0.5;
const PULL_STEPS: usize = 900;
const SEPARATE_STEPS: usize = 500;
const PULL_FROM_OVERLAP: f64 = 0.12;
const GAP: f64 = 0.04;
const GOLDEN_ANGLE: f64 = 2.399_963_229_728_653;
const SPREAD_X: f64 = 0.55;
const SPREAD_Y: f64 = 0.25;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfMapNeighbor {
    pub code: String,
    pub overlap_bps: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfMapFund {
    pub code: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub radius: f64,
    #[ts(type = "number | null")]
    pub market_cap_won: Option<u64>,
    pub neighbors: Vec<EtfMapNeighbor>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EtfMap {
    pub width: f64,
    pub height: f64,
    pub funds: Vec<EtfMapFund>,
}

type MapStamp = (u64, Option<KstDate>);

#[derive(Default)]
pub(super) struct MapCache {
    entry: Mutex<Option<(MapStamp, Arc<EtfMap>)>>,
}

#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

fn overlap_bps(a: &Fund, b: &HashMap<StockCode, u32>) -> u32 {
    a.holdings.iter().filter_map(|holding| b.get(&holding.code).map(|weight| holding.weight_bps.min(*weight))).sum()
}

fn overlaps_of(funds: &[Fund]) -> Vec<Vec<u32>> {
    let weights: Vec<HashMap<StockCode, u32>> = funds.iter().map(|fund| fund.holdings.iter().map(|holding| (holding.code, holding.weight_bps)).collect()).collect();
    funds.iter().enumerate().map(|(i, fund)| weights.iter().enumerate().map(|(j, other)| if i == j { 0 } else { overlap_bps(fund, other) }).collect()).collect()
}

fn separation(a: Point, b: Point) -> (f64, f64, f64) {
    let (dx, dy) = (a.x - b.x, a.y - b.y);
    (dx, dy, dx.hypot(dy) + 1e-6)
}

fn pulled_together(points: &mut [Point], radii: &[f64], overlaps: &[Vec<u32>]) {
    for step in 0..PULL_STEPS {
        let progress = step as f64 / PULL_STEPS as f64;
        let reach = 0.06 * (1.0 - progress) + 0.004;
        let mut forces: Vec<Point> = points.iter().map(|point| Point { x: -0.05 * point.x, y: -0.10 * point.y }).collect();
        for i in 0..points.len() {
            for j in 0..i {
                let (dx, dy, distance) = separation(points[i], points[j]);
                let shared = (f64::from(overlaps[i][j]) / 10_000.0 - PULL_FROM_OVERLAP).max(0.0);
                let room = (radii[i] + radii[j]) * 1.05 + 0.05;
                let crowding = (room - distance).max(0.0) * (3.0 + 28.0 * progress);
                let push = (0.012 / distance - shared.powf(1.3) * distance * 1.1 + crowding) / distance;
                forces[i].x += push * dx;
                forces[i].y += push * dy;
                forces[j].x -= push * dx;
                forces[j].y -= push * dy;
            }
        }
        for (point, force) in points.iter_mut().zip(forces) {
            let size = force.x.hypot(force.y);
            let scale = reach.min(size * 0.3) / (size + 1e-9);
            point.x += force.x * scale;
            point.y += force.y * scale;
        }
    }
}

fn pushed_apart(points: &mut [Point], radii: &[f64]) {
    for _ in 0..SEPARATE_STEPS {
        let mut touching = false;
        for i in 0..points.len() {
            for j in 0..i {
                let (dx, dy, distance) = separation(points[i], points[j]);
                let room = radii[i] + radii[j] + GAP;
                if distance >= room {
                    continue;
                }
                touching = true;
                let shift = (room - distance) * 0.5 / distance;
                points[i].x += dx * shift * 1.25;
                points[j].x -= dx * shift * 1.25;
                points[i].y += dy * shift * 0.8;
                points[j].y -= dy * shift * 0.8;
            }
        }
        if !touching {
            return;
        }
    }
}

fn layout(catalog: &Catalog, caps: &HashMap<StockCode, u64>) -> EtfMap {
    let funds = catalog.funds();
    let largest = funds.iter().filter_map(|fund| caps.get(&fund.code)).max().copied().unwrap_or(0).max(1) as f64;
    let radii: Vec<f64> = funds.iter().map(|fund| MIN_RADIUS + RADIUS_RANGE * (caps.get(&fund.code).copied().unwrap_or(0) as f64 / largest).sqrt()).collect();
    let overlaps = overlaps_of(funds);
    let mut points: Vec<Point> = (0..funds.len())
        .map(|i| {
            let (distance, angle) = ((i as f64 + 0.5).sqrt(), i as f64 * GOLDEN_ANGLE);
            Point { x: distance * angle.cos() * SPREAD_X, y: distance * angle.sin() * SPREAD_Y }
        })
        .collect();
    pulled_together(&mut points, &radii, &overlaps);
    pushed_apart(&mut points, &radii);
    let edge = |of: fn(&Point) -> f64, side: f64| points.iter().zip(&radii).map(|(point, radius)| side * of(point) + radius).fold(f64::NEG_INFINITY, f64::max);
    if funds.is_empty() {
        return EtfMap::default();
    }
    let (left, right) = (-edge(|point| point.x, -1.0), edge(|point| point.x, 1.0));
    let (top, bottom) = (-edge(|point| point.y, -1.0), edge(|point| point.y, 1.0));
    let funds = funds
        .iter()
        .enumerate()
        .map(|(i, fund)| {
            let mut neighbors: Vec<EtfMapNeighbor> = overlaps[i].iter().enumerate().filter(|(_, bps)| **bps >= MIN_NEIGHBOR_BPS).map(|(j, bps)| EtfMapNeighbor { code: funds[j].code.as_str().into(), overlap_bps: *bps }).collect();
            neighbors.sort_by(|a, b| b.overlap_bps.cmp(&a.overlap_bps).then_with(|| a.code.cmp(&b.code)));
            neighbors.truncate(NEIGHBORS);
            EtfMapFund {
                code: fund.code.as_str().into(),
                name: fund.name.clone(),
                x: points[i].x - left,
                y: points[i].y - top,
                radius: radii[i],
                market_cap_won: caps.get(&fund.code).copied(),
                neighbors,
            }
        })
        .collect();
    EtfMap { width: right - left, height: bottom - top, funds }
}

impl MapCache {
    pub(super) async fn get<H: EtfHost>(&self, st: &H) -> Arc<EtfMap> {
        let mut entry = self.entry.lock().await;
        let stamp = (st.etf().revision(), st.etf().shares().latest_day());
        if let Some((known, map)) = entry.as_ref()
            && *known == stamp
        {
            return map.clone();
        }
        let (catalog, caps) = (st.etf().catalog(), st.etf().shares().market_caps());
        match tokio::task::spawn_blocking(move || Arc::new(layout(&catalog, &caps))).await {
            Ok(map) => {
                *entry = Some((stamp, map.clone()));
                map
            }
            Err(error) => {
                tracing::warn!(%error, "ETF 지도 자리를 셈하지 못했습니다");
                Arc::default()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOLDINGS: &str = r#"{"schemaVersion":1,"holdingsAsOf":"2026-11-18","stocks":{"000001":"가","000002":"나","000003":"다"},"funds":[
        {"code":"100001","name":"가 하나","issuer":"시험","style":"active","benchmark":"","holdings":[{"code":"000001","weightBps":9000},{"code":"000002","weightBps":1000}]},
        {"code":"100002","name":"다 하나","issuer":"시험","style":"active","benchmark":"","holdings":[{"code":"000003","weightBps":10000}]},
        {"code":"100003","name":"가 둘","issuer":"시험","style":"active","benchmark":"","holdings":[{"code":"000001","weightBps":10000}]}
    ]}"#;

    #[test]
    fn overlapping_funds_sit_closer_without_covering_each_other() {
        let catalog = Catalog::load(HOLDINGS).catalog;
        let caps = HashMap::from([(StockCode::parse("100002").unwrap(), 400u64)]);
        let map = layout(&catalog, &caps);
        let distance = |a: usize, b: usize| (map.funds[a].x - map.funds[b].x).hypot(map.funds[a].y - map.funds[b].y);
        assert!(distance(0, 2) < distance(0, 1));
        for (a, b) in [(0, 1), (0, 2), (1, 2)] {
            assert!(distance(a, b) + 1e-3 >= map.funds[a].radius + map.funds[b].radius);
        }
        assert_eq!(map.funds[0].neighbors, [EtfMapNeighbor { code: "100003".into(), overlap_bps: 9_000 }]);
        assert!(map.funds[1].radius > map.funds[0].radius);
        assert_eq!(layout(&catalog, &caps), map);
    }
}
