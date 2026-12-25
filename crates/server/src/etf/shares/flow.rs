use super::*;

pub(super) fn reference_price(record: &DayRecord) -> f64 {
    if record.nav.is_finite() && record.nav > 0.0 {
        record.nav
    } else {
        record.close_price as f64
    }
}

pub(super) fn premium_bps_of(close_price: u64, nav: f64) -> Option<i32> {
    if !nav.is_finite() || nav <= 0.0 || close_price == 0 {
        return None;
    }
    let ratio = (close_price as f64 - nav) / nav * 10_000.0;
    ratio.is_finite().then_some(ratio.round() as i32)
}

pub(super) fn is_split_event(prev: &DayRecord, curr: &DayRecord) -> bool {
    if prev.listed_shares == 0 || curr.listed_shares == 0 {
        return false;
    }
    let share_ratio = curr.listed_shares as f64 / prev.listed_shares as f64;
    if share_ratio > 0.55 && share_ratio < 1.8 {
        return false;
    }
    let prev_price = reference_price(prev);
    let curr_price = reference_price(curr);
    if prev_price <= 0.0 || curr_price <= 0.0 {
        return false;
    }
    let nav_ratio = curr_price / prev_price;
    let combined = share_ratio * nav_ratio;
    combined.is_finite() && (combined - 1.0).abs() <= 0.15
}

pub(super) fn compute_steps(days: &BTreeMap<KstDate, HashMap<StockCode, DayRecord>>, code: StockCode) -> Vec<DailyFlowStep> {
    let mut steps = Vec::new();
    let mut prev: Option<&DayRecord> = None;
    for (&date, day_map) in days {
        let Some(curr) = day_map.get(&code) else { continue };
        let (share_delta, net_flow_won, split_adjusted) = match prev {
            None => (0, 0, false),
            Some(before) if is_split_event(before, curr) => (0, 0, true),
            Some(before) => {
                let delta = curr.listed_shares as i128 - before.listed_shares as i128;
                let price = reference_price(curr);
                let flow = (delta as f64 * price).round();
                let flow_won = if flow.is_finite() { flow.clamp(i64::MIN as f64, i64::MAX as f64) as i64 } else { 0 };
                let delta_i64 = delta.clamp(i64::MIN as i128, i64::MAX as i128) as i64;
                (delta_i64, flow_won, false)
            }
        };
        steps.push(DailyFlowStep {
            date,
            listed_shares: curr.listed_shares,
            share_delta,
            net_flow_won,
            aum_won: curr.aum_won,
            market_cap_won: curr.market_cap_won,
            nav: curr.nav,
            close_price: curr.close_price,
            premium_bps: premium_bps_of(curr.close_price, curr.nav),
            trading_value_won: curr.trading_value_won,
            split_adjusted,
        });
        prev = Some(curr);
    }
    steps
}

pub(super) struct WindowSummary {
    pub(super) share_change: i64,
    pub(super) share_change_pct: Option<f64>,
    pub(super) net_flow_won: i64,
    pub(super) flow_to_aum_pct: Option<f64>,
}

pub(super) fn summarize_window(steps: &[DailyFlowStep], window: usize) -> WindowSummary {
    if steps.len() < 2 || window == 0 {
        return WindowSummary { share_change: 0, share_change_pct: None, net_flow_won: 0, flow_to_aum_pct: None };
    }
    let effective = window.min(steps.len() - 1);
    let base_idx = steps.len() - 1 - effective;
    let base = &steps[base_idx];
    let mut net_flow_won: i64 = 0;
    let mut share_change: i64 = 0;
    for step in &steps[base_idx + 1..] {
        net_flow_won = net_flow_won.saturating_add(step.net_flow_won);
        share_change = share_change.saturating_add(step.share_delta);
    }
    let share_change_pct = (base.listed_shares > 0).then_some(share_change as f64 / base.listed_shares as f64 * 100.0);
    let flow_to_aum_pct = (base.aum_won > 0).then_some(net_flow_won as f64 / base.aum_won as f64 * 100.0);
    WindowSummary { share_change, share_change_pct, net_flow_won, flow_to_aum_pct }
}

pub(super) fn window_net_flow(steps: &[DailyFlowStep], window: usize) -> Option<i64> {
    if steps.len() < 2 || window == 0 {
        return None;
    }
    let effective = window.min(steps.len() - 1);
    let start = steps.len() - effective;
    Some(steps[start..].iter().fold(0i64, |acc, step| acc.saturating_add(step.net_flow_won)))
}

pub(super) fn daily_flows(steps: &[DailyFlowStep], dates: &[KstDate]) -> Vec<i64> {
    let Some(first) = steps.first() else { return Vec::new() };
    let by_date: HashMap<KstDate, i64> = steps.iter().map(|step| (step.date, step.net_flow_won)).collect();
    dates.iter().filter(|day| **day >= first.date).map(|day| by_date.get(day).copied().unwrap_or(0)).collect()
}

pub(super) fn compute_streak(steps: &[DailyFlowStep]) -> i32 {
    let mut streak = 0i32;
    for step in steps.iter().skip(1).rev() {
        if step.net_flow_won == 0 {
            break;
        }
        if streak == 0 {
            streak = if step.net_flow_won > 0 { 1 } else { -1 };
        } else if (streak > 0 && step.net_flow_won > 0) || (streak < 0 && step.net_flow_won < 0) {
            streak += if streak > 0 { 1 } else { -1 };
        } else {
            break;
        }
    }
    streak
}

pub(super) fn summarize_market(rows: &[EtfFlowRankRow]) -> EtfFlowSummary {
    let mut summary = EtfFlowSummary { total_etf_count: rows.len() as u32, ..Default::default() };
    let mut top_in: Option<(&str, &str, i64)> = None;
    let mut top_out: Option<(&str, &str, i64)> = None;
    for row in rows {
        summary.total_aum_won = summary.total_aum_won.saturating_add(row.aum_won.min(i64::MAX as u64) as i64);
        summary.total_net_flow_won = summary.total_net_flow_won.saturating_add(row.net_flow_won);
        if row.net_flow_won > 0 {
            summary.inflow_etf_count += 1;
            summary.inflow_total_won = summary.inflow_total_won.saturating_add(row.net_flow_won);
            if top_in.is_none_or(|(_, _, v)| row.net_flow_won > v) {
                top_in = Some((&row.code, &row.name, row.net_flow_won));
            }
        } else if row.net_flow_won < 0 {
            summary.outflow_etf_count += 1;
            summary.outflow_total_won = summary.outflow_total_won.saturating_add(row.net_flow_won);
            if top_out.is_none_or(|(_, _, v)| row.net_flow_won < v) {
                top_out = Some((&row.code, &row.name, row.net_flow_won));
            }
        }
    }
    if let Some((code, name, won)) = top_in {
        summary.top_inflow_code = Some(code.into());
        summary.top_inflow_name = Some(name.into());
        summary.top_inflow_won = Some(won);
    }
    if let Some((code, name, won)) = top_out {
        summary.top_outflow_code = Some(code.into());
        summary.top_outflow_name = Some(name.into());
        summary.top_outflow_won = Some(won);
    }
    summary
}

pub(super) fn cmp_opt_f64_desc(a: Option<f64>, b: Option<f64>) -> std::cmp::Ordering {
    match (a, b) {
        (Some(x), Some(y)) => y.total_cmp(&x),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    }
}

pub(super) fn cmp_opt_f64_asc(a: Option<f64>, b: Option<f64>) -> std::cmp::Ordering {
    match (a, b) {
        (Some(x), Some(y)) => x.total_cmp(&y),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    }
}

pub(super) fn sort_flow_rows(rows: &mut [EtfFlowRankRow], direction: EtfFlowDirection, sort: EtfFlowSort) {
    rows.sort_by(|a, b| {
        let primary = match (sort, direction) {
            (EtfFlowSort::Amount, EtfFlowDirection::Outflow) => a.net_flow_won.cmp(&b.net_flow_won),
            (EtfFlowSort::Amount, EtfFlowDirection::Inflow) => b.net_flow_won.cmp(&a.net_flow_won),
            (EtfFlowSort::Amount, EtfFlowDirection::All) => b.net_flow_won.unsigned_abs().cmp(&a.net_flow_won.unsigned_abs()),
            (EtfFlowSort::FlowRatio, EtfFlowDirection::Outflow) => cmp_opt_f64_asc(a.flow_to_aum_pct, b.flow_to_aum_pct),
            (EtfFlowSort::FlowRatio, _) => cmp_opt_f64_desc(a.flow_to_aum_pct, b.flow_to_aum_pct),
            (EtfFlowSort::SharePct, EtfFlowDirection::Outflow) => cmp_opt_f64_asc(a.share_change_pct, b.share_change_pct),
            (EtfFlowSort::SharePct, _) => cmp_opt_f64_desc(a.share_change_pct, b.share_change_pct),
            (EtfFlowSort::Aum, _) => b.aum_won.cmp(&a.aum_won),
            (EtfFlowSort::Streak, EtfFlowDirection::Outflow) => a.streak_days.cmp(&b.streak_days),
            (EtfFlowSort::Streak, EtfFlowDirection::Inflow) => b.streak_days.cmp(&a.streak_days),
            (EtfFlowSort::Streak, EtfFlowDirection::All) => b.streak_days.unsigned_abs().cmp(&a.streak_days.unsigned_abs()),
        };
        primary.then_with(|| a.code.cmp(&b.code))
    });
}
