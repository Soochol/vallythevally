use script::Indicator;
use script::exec::ExecError;
use script::stream::{Bar, IndicatorRun};

pub struct Columns<'a> {
    pub t: &'a [f64],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    pub program_net: &'a [f64],
}

pub struct Run(IndicatorRun);

fn chosen(indicator: &Indicator, keys: &[String], values: &[f64]) -> Vec<f64> {
    indicator
        .params
        .iter()
        .map(|p| {
            let key = p.name.clone().unwrap_or_else(|| format!("#{}", p.id.0));
            let value = keys.iter().position(|k| *k == key).and_then(|i| values.get(i)).filter(|v| !v.is_nan());
            value.map_or(p.default, |v| v.clamp(p.low, p.high))
        })
        .collect()
}

fn bars<'a>(c: &'a Columns) -> Result<impl Iterator<Item = Bar> + 'a, String> {
    let total = c.t.len();
    let program_known = !c.program_net.is_empty();
    for (name, len) in [("open", c.open.len()), ("high", c.high.len()), ("low", c.low.len()), ("close", c.close.len()), ("volume", c.volume.len()), ("program", if program_known { c.program_net.len() } else { total })] {
        if len != total {
            return Err(ExecError::LengthMismatch { field: name, len, expected: total }.to_string());
        }
    }
    Ok((0..total).map(move |i| Bar { t: c.t[i], open: c.open[i], high: c.high[i], low: c.low[i], close: c.close[i], volume: c.volume[i], program_net: if program_known { c.program_net[i] } else { f64::NAN } }))
}

impl Run {
    pub fn new(source: &str, keys: &[String], values: &[f64], columns: &Columns) -> Result<Run, String> {
        let indicator = script::compile_indicator(source).map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n"))?;
        let params = chosen(&indicator, keys, values);
        IndicatorRun::new(indicator, &params, bars(columns)?).map(Run).map_err(|e| e.to_string())
    }

    pub fn line(&self, index: usize) -> Result<&[f64], String> {
        self.0.line(index).ok_or_else(|| format!("선 번호가 범위 밖입니다: {index}"))
    }

    pub fn preview(&mut self, bar: Bar) -> Result<Vec<f64>, String> {
        self.0.preview(bar).map_err(|e| e.to_string())
    }

    pub fn push_confirmed(&mut self, bar: Bar) -> Result<Vec<f64>, String> {
        self.0.push_confirmed(bar).map_err(|e| e.to_string())
    }
}
