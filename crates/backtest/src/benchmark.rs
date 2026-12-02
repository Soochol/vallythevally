use crate::input::Date;
use crate::metrics::years;

#[derive(Debug, Clone)]
pub struct BenchmarkMetrics {
    pub total_return: f64,
    pub cagr: Option<f64>,
    pub excess_return: f64,
    pub alpha: Option<f64>,
    pub beta: Option<f64>,
    pub correlation: Option<f64>,
    pub tracking_error: Option<f64>,
    pub information_ratio: Option<f64>,
    pub up_capture: Option<f64>,
    pub down_capture: Option<f64>,
    pub covered_from: usize,
}

#[derive(Debug, Clone)]
pub struct BenchmarkReport {
    pub equity: Vec<f64>,
    pub metrics: BenchmarkMetrics,
}

const ROUNDING_NOISE: f64 = 1e-10;

struct Spread {
    beta: Option<f64>,
    correlation: Option<f64>,
    tracking: Option<f64>,
    active_mean: f64,
    alpha_per_bar: Option<f64>,
}

fn spread(pairs: &[(f64, f64)]) -> Spread {
    let n = pairs.len() as f64;
    if pairs.len() < 2 {
        return Spread { beta: None, correlation: None, tracking: None, active_mean: 0.0, alpha_per_bar: None };
    }
    let (mean_r, mean_b) = pairs.iter().fold((0.0, 0.0), |(r, b), &(x, y)| (r + x, b + y));
    let (mean_r, mean_b) = (mean_r / n, mean_b / n);
    let active_mean = mean_r - mean_b;
    let (mut rr, mut bb, mut rb, mut aa) = (0.0, 0.0, 0.0, 0.0);
    for &(r, b) in pairs {
        let (dr, db) = (r - mean_r, b - mean_b);
        let da = (r - b) - active_mean;
        rr += dr * dr;
        bb += db * db;
        rb += dr * db;
        aa += da * da;
    }
    let beta = (bb > 0.0).then(|| rb / bb);
    let deviation = (aa / (n - 1.0)).sqrt();
    Spread {
        beta,
        correlation: (bb > 0.0 && rr > 0.0).then(|| rb / (rr * bb).sqrt()),
        tracking: Some(if deviation <= ROUNDING_NOISE { 0.0 } else { deviation }),
        active_mean,
        alpha_per_bar: beta.map(|beta| mean_r - beta * mean_b),
    }
}

#[derive(Default)]
struct Capture {
    strategy: f64,
    index: f64,
}

impl Capture {
    fn ratio(&self) -> Option<f64> {
        (self.index != 0.0).then(|| self.strategy / self.index)
    }
}

pub fn benchmark(dates: &[Date], equity: &[f64], index: &[f64], capital: f64, periods_per_year: f64) -> Option<BenchmarkReport> {
    let covered_from = index.iter().position(|v| v.is_finite() && *v > 0.0)?;
    let base = index[covered_from];
    let mut level = base;
    let curve: Vec<f64> = index
        .iter()
        .map(|&v| {
            if v.is_finite() && v > 0.0 {
                level = v;
            }
            capital * level / base
        })
        .collect();
    let mut pairs = Vec::with_capacity(equity.len());
    let (mut up, mut down) = (Capture::default(), Capture::default());
    for i in (covered_from + 1)..equity.len().min(index.len()) {
        let (now, before) = (index[i], index[i - 1]);
        if !(now.is_finite() && before.is_finite() && now > 0.0 && before > 0.0 && equity[i].is_finite() && equity[i - 1].is_finite() && equity[i - 1] > 0.0) {
            continue;
        }
        let (r, b) = (equity[i] / equity[i - 1] - 1.0, now / before - 1.0);
        pairs.push((r, b));
        let side = if b > 0.0 { &mut up } else if b < 0.0 { &mut down } else { continue };
        side.strategy += r;
        side.index += b;
    }
    let total_return = curve.last().map_or(0.0, |end| end / capital - 1.0);
    let strategy_total = equity.last().map_or(0.0, |end| end / capital - 1.0);
    let Spread { beta, correlation, tracking, active_mean, alpha_per_bar } = spread(&pairs);
    let span = years(dates.get(covered_from..).unwrap_or_default());
    Some(BenchmarkReport {
        metrics: BenchmarkMetrics {
            total_return,
            cagr: span.filter(|_| total_return > -1.0).map(|years| (1.0 + total_return).powf(1.0 / years) - 1.0),
            excess_return: strategy_total - total_return,
            alpha: alpha_per_bar.map(|a| a * periods_per_year),
            beta,
            correlation,
            tracking_error: tracking.map(|t| t * periods_per_year.sqrt()),
            information_ratio: tracking.filter(|t| *t > 0.0).map(|t| active_mean / t * periods_per_year.sqrt()),
            up_capture: up.ratio(),
            down_capture: down.ratio(),
            covered_from,
        },
        equity: curve,
    })
}
