use script::Indicator;
use script::builtins::SeriesField;
use script::exec::ExecError;
use script::stream::{Bar, IndicatorRun, IndicatorTrace, Materials};
use serde_json::{Value, json};

pub struct Columns<'a> {
    pub t: &'a [f64],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    pub materials: &'a [(SeriesField, &'a [f64])],
}

pub struct Run {
    run: IndicatorRun,
    fields: Vec<SeriesField>,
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
    pub fn new(source: &str, keys: &[String], values: &[f64], columns: &Columns) -> Result<Trace, String> {
        let (indicator, params) = compiled(source, keys, values)?;
        IndicatorTrace::new(indicator, &params, bars(columns)?).map(Trace).map_err(|e| e.to_string())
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
    let columns = [("open", c.open.len()), ("high", c.high.len()), ("low", c.low.len()), ("close", c.close.len()), ("volume", c.volume.len())];
    for (name, len) in columns.into_iter().chain(c.materials.iter().map(|(field, column)| (field.name(), column.len()))) {
        if len != total {
            return Err(ExecError::LengthMismatch { field: name, len, expected: total }.to_string());
        }
    }
    Ok((0..total).map(move |i| Bar { t: c.t[i], open: c.open[i], high: c.high[i], low: c.low[i], close: c.close[i], volume: c.volume[i], materials: c.materials.iter().fold(Materials::default(), |held, (field, column)| held.with(*field, column[i])) }))
}

impl Run {
    pub fn new(source: &str, keys: &[String], values: &[f64], columns: &Columns) -> Result<Run, String> {
        let (indicator, params) = compiled(source, keys, values)?;
        let run = IndicatorRun::new(indicator, &params, bars(columns)?).map_err(|e| e.to_string())?;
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
