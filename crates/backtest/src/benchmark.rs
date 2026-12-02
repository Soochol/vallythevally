#[derive(Debug, Clone, PartialEq)]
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

#[derive(Debug, Clone, PartialEq)]
pub struct BenchmarkReport {
    pub equity: Vec<f64>,
    pub metrics: BenchmarkMetrics,
}

#[derive(Default)]
struct Moments {
    n: f64,
    r: f64,
    b: f64,
    rr: f64,
    bb: f64,
    rb: f64,
}

impl Moments {
    fn add(&mut self, r: f64, b: f64) {
        self.n += 1.0;
        self.r += r;
        self.b += b;
        self.rr += r * r;
        self.bb += b * b;
        self.rb += r * b;
    }

    fn variance(&self, sum: f64, squares: f64) -> f64 {
        (squares - sum * sum / self.n) / (self.n - 1.0)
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

pub fn benchmark(equity: &[f64], index: &[f64], capital: f64, years: Option<f64>, periods_per_year: f64) -> Option<BenchmarkReport> {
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
    let mut moments = Moments::default();
    let (mut up, mut down) = (Capture::default(), Capture::default());
    for i in (covered_from + 1)..equity.len().min(index.len()) {
        let (now, before) = (index[i], index[i - 1]);
        if !(now.is_finite() && before.is_finite() && now > 0.0 && before > 0.0 && equity[i - 1] > 0.0) {
            continue;
        }
        let (r, b) = (equity[i] / equity[i - 1] - 1.0, now / before - 1.0);
        moments.add(r, b);
        let side = if b > 0.0 { &mut up } else if b < 0.0 { &mut down } else { continue };
        side.strategy += r;
        side.index += b;
    }
    let total_return = curve.last().map_or(0.0, |end| end / capital - 1.0);
    let strategy_total = equity.last().map_or(0.0, |end| end / capital - 1.0);
    let enough = moments.n >= 2.0;
    let index_variance = if enough { moments.variance(moments.b, moments.bb) } else { 0.0 };
    let strategy_variance = if enough { moments.variance(moments.r, moments.rr) } else { 0.0 };
    let covariance = if enough { (moments.rb - moments.r * moments.b / moments.n) / (moments.n - 1.0) } else { 0.0 };
    let beta = (enough && index_variance > 0.0).then(|| covariance / index_variance);
    let correlation = (enough && index_variance > 0.0 && strategy_variance > 0.0).then(|| covariance / (index_variance * strategy_variance).sqrt());
    let active_variance = if enough { strategy_variance + index_variance - 2.0 * covariance } else { 0.0 };
    let active_mean = if moments.n > 0.0 { (moments.r - moments.b) / moments.n } else { 0.0 };
    let tracking = (enough && active_variance > 0.0).then(|| active_variance.sqrt());
    Some(BenchmarkReport {
        metrics: BenchmarkMetrics {
            total_return,
            cagr: years.filter(|_| total_return > -1.0).map(|years| (1.0 + total_return).powf(1.0 / years) - 1.0),
            excess_return: strategy_total - total_return,
            alpha: beta.map(|beta| (moments.r - beta * moments.b) / moments.n * periods_per_year),
            beta,
            correlation,
            tracking_error: tracking.map(|t| t * periods_per_year.sqrt()),
            information_ratio: tracking.map(|t| active_mean / t * periods_per_year.sqrt()),
            up_capture: up.ratio(),
            down_capture: down.ratio(),
            covered_from,
        },
        equity: curve,
    })
}
