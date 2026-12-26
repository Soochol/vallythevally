use script::Indicator;
use script::builtins::SeriesField;
use script::calendar::ChartBase;
use script::exec::ExecError;
use script::program::Period;
use script::stream::{Bar, ChartFrame, IndicatorRun, IndicatorTrace, Materials};
use serde_json::{Value, json};

const FRAME_COLUMNS: usize = 7;

pub struct Columns<'a> {
    pub t: &'a [f64],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    pub value: &'a [f64],
    pub materials: &'a [(SeriesField, &'a [f64])],
}

pub struct Run {
    run: IndicatorRun,
    fields: Vec<SeriesField>,
}

pub fn chart_base(code: &str) -> Result<ChartBase, String> {
    ChartBase::from_code(code).ok_or_else(|| format!("모르는 봉 주기입니다: {code}"))
}

pub fn chart_frames(periods: &[String], lengths: &[u32], flat: &[f64]) -> Result<Vec<ChartFrame>, String> {
    let expected = lengths.iter().map(|&len| len as usize * FRAME_COLUMNS).sum::<usize>();
    if periods.len() != lengths.len() || flat.len() != expected {
        return Err(ExecError::LengthMismatch { field: "frames", len: flat.len(), expected }.to_string());
    }
    let mut rest = flat;
    periods
        .iter()
        .zip(lengths)
        .map(|(code, &len)| {
            let period = Period::ALL.into_iter().find(|p| p.code() == code).ok_or_else(|| format!("모르는 봉 주기입니다: {code}"))?;
            let len = len as usize;
            let (held, after) = rest.split_at(len * FRAME_COLUMNS);
            rest = after;
            let column = |k: usize, i: usize| held[k * len + i];
            let bars = (0..len).map(|i| Bar { t: column(0, i), open: column(1, i), high: column(2, i), low: column(3, i), close: column(4, i), volume: column(5, i), value: column(6, i), materials: Materials::default() }).collect();
            Ok(ChartFrame { period, bars })
        })
        .collect()
}

pub fn material_fields(names: &[String]) -> Result<Vec<SeriesField>, String> {
    names.iter().map(|name| SeriesField::from_name(name).filter(|field| field.is_chart_material()).ok_or_else(|| format!("모르는 재료입니다: {name}"))).collect()
}

pub fn material_columns<'a>(fields: &[SeriesField], flat: &'a [f64], bars: usize) -> Result<Vec<(SeriesField, &'a [f64])>, String> {
    if flat.len() != fields.len() * bars {
        return Err(ExecError::LengthMismatch { field: "materials", len: flat.len(), expected: fields.len() * bars }.to_string());
    }
    Ok(fields.iter().enumerate().map(|(i, field)| (*field, &flat[i * bars..(i + 1) * bars])).collect())
}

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

fn compiled(source: &str, keys: &[String], values: &[f64]) -> Result<(Indicator, Vec<f64>), String> {
    let indicator = script::compile_indicator(source).map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n"))?;
    let params = chosen(&indicator, keys, values);
    Ok((indicator, params))
}

pub struct Trace(IndicatorTrace);

impl Trace {
    pub fn new(source: &str, keys: &[String], values: &[f64], columns: &Columns, base: ChartBase, frames: Vec<ChartFrame>) -> Result<Trace, String> {
        let (indicator, params) = compiled(source, keys, values)?;
        IndicatorTrace::with_frames(indicator, &params, base, frames, bars(columns)?).map(Trace).map_err(|e| e.to_string())
    }

    pub fn steps(&self) -> Value {
        self.0.steps().iter().map(|step| json!({"line": step.line, "name": step.name})).collect()
    }

    pub fn column(&self, index: usize) -> Result<&[f64], String> {
        self.0.column(index).ok_or_else(|| format!("줄 번호가 범위 밖입니다: {index}"))
    }
}

fn bars<'a>(c: &'a Columns) -> Result<impl Iterator<Item = Bar> + 'a, String> {
    let total = c.t.len();
    let columns = [("open", c.open.len()), ("high", c.high.len()), ("low", c.low.len()), ("close", c.close.len()), ("volume", c.volume.len()), ("value", c.value.len())];
    for (name, len) in columns.into_iter().chain(c.materials.iter().map(|(field, column)| (field.name(), column.len()))) {
        if len != total {
            return Err(ExecError::LengthMismatch { field: name, len, expected: total }.to_string());
        }
    }
    Ok((0..total).map(move |i| Bar { t: c.t[i], open: c.open[i], high: c.high[i], low: c.low[i], close: c.close[i], volume: c.volume[i], value: c.value[i], materials: c.materials.iter().fold(Materials::default(), |held, (field, column)| held.with(*field, column[i])) }))
}

impl Run {
    pub fn new(source: &str, keys: &[String], values: &[f64], columns: &Columns, base: ChartBase, frames: Vec<ChartFrame>) -> Result<Run, String> {
        let (indicator, params) = compiled(source, keys, values)?;
        let run = IndicatorRun::with_frames(indicator, &params, base, frames, bars(columns)?).map_err(|e| e.to_string())?;
        Ok(Run { run, fields: columns.materials.iter().map(|(field, _)| *field).collect() })
    }

    pub fn materials(&self, values: &[f64]) -> Result<Materials, String> {
        if values.len() != self.fields.len() {
            return Err(ExecError::LengthMismatch { field: "materials", len: values.len(), expected: self.fields.len() }.to_string());
        }
        Ok(self.fields.iter().zip(values).fold(Materials::default(), |held, (field, value)| held.with(*field, *value)))
    }

    pub fn line(&self, index: usize) -> Result<&[f64], String> {
        self.run.line(index).ok_or_else(|| format!("선 번호가 범위 밖입니다: {index}"))
    }

    pub fn preview(&mut self, bar: Bar) -> Result<Vec<f64>, String> {
        self.run.preview(bar).map_err(|e| e.to_string())
    }

    pub fn push_confirmed(&mut self, bar: Bar) -> Result<Vec<f64>, String> {
        self.run.push_confirmed(bar).map_err(|e| e.to_string())
    }
}
