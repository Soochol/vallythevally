use std::collections::BTreeMap;

use script::Indicator;
use script::builtins::SeriesField;
use script::calendar::{ChartBase, day_number};
use script::exec::{self, ExecError};
use script::program::Period;
use script::graph::Ticker;
use script::screening::{Comparison, Judge, JudgeError, Operand, Output, OutputKind, Rule, Test};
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

pub fn chart_frames(codes: &[String], lengths: &[u32], flat: &[f64], forming: &[u8]) -> Result<Vec<ChartFrame>, String> {
    let expected = lengths.iter().map(|&len| len as usize * FRAME_COLUMNS).sum::<usize>();
    if codes.len() != lengths.len() || flat.len() != expected {
        return Err(ExecError::LengthMismatch { field: "frames", len: flat.len(), expected }.to_string());
    }
    if forming.len() != codes.len() {
        return Err(ExecError::LengthMismatch { field: "frame_forming", len: forming.len(), expected: codes.len() }.to_string());
    }
    let mut rest = flat;
    codes
        .iter()
        .zip(lengths)
        .zip(forming)
        .map(|((code, &len), &forming)| {
            let len = len as usize;
            let (held, after) = rest.split_at(len * FRAME_COLUMNS);
            rest = after;
            let column = |k: usize, i: usize| held[k * len + i];
            let bars: Vec<Bar> = (0..len).map(|i| Bar { t: column(0, i), open: column(1, i), high: column(2, i), low: column(3, i), close: column(4, i), volume: column(5, i), value: column(6, i), materials: Materials::default() }).collect();
            let forming = forming != 0;
            match Period::ALL.into_iter().chain(Period::MINUTES).find(|period| period.code() == code) {
                Some(_) if forming => Err(format!("진행 중인 봉은 다른 종목의 봉에만 둡니다: {code}")),
                Some(period) => Ok(ChartFrame::Period { period, bars }),
                None => Ok(ChartFrame::Symbol { ticker: Ticker::parse(code).ok_or_else(|| format!("모르는 봉 주기입니다: {code}"))?, bars, forming }),
            }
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
            let key = p.key();
            let value = keys.iter().position(|k| *k == key).and_then(|i| values.get(i)).filter(|v| !v.is_nan());
            value.map_or(p.default, |v| v.clamp(p.low, p.high))
        })
        .collect()
}

fn built(source: &str) -> Result<Indicator, String> {
    script::compile_indicator(source).map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n"))
}

fn compiled(source: &str, keys: &[String], values: &[f64]) -> Result<(Indicator, Vec<f64>), String> {
    let indicator = built(source)?;
    let params = chosen(&indicator, keys, values);
    Ok((indicator, params))
}

const UNREADABLE_RULE: &str = "조건을 읽지 못했습니다.";

fn word(held: &Value) -> Result<&str, String> {
    held.as_str().ok_or_else(|| UNREADABLE_RULE.to_string())
}

fn output_of(held: &Value) -> Result<Output, String> {
    let from = word(&held["from"])?;
    let from = OutputKind::ALL.into_iter().find(|kind| kind.wire() == from).ok_or(UNREADABLE_RULE)?;
    Ok(Output { from, name: word(&held["name"])?.to_string() })
}

fn rule_of(text: &str) -> Result<Rule, String> {
    let held: Value = serde_json::from_str(text).map_err(|_| UNREADABLE_RULE)?;
    let test = &held["test"];
    let test = match word(&test["kind"])? {
        "holds" => Test::Holds,
        "compare" => {
            let op = word(&test["op"])?;
            let op = Comparison::ALL.into_iter().find(|known| known.wire() == op).ok_or(UNREADABLE_RULE)?;
            let against = &test["against"];
            let against = match word(&against["kind"])? {
                "value" => Operand::Value(against["value"].as_f64().ok_or(UNREADABLE_RULE)?),
                "output" => Operand::Output(output_of(&against["output"])?),
                _ => return Err(UNREADABLE_RULE.to_string()),
            };
            Test::Compare { op, against }
        }
        _ => return Err(UNREADABLE_RULE.to_string()),
    };
    Ok(Rule { output: output_of(&held["output"])?, test })
}

pub fn judge(source: &str, rule: &str, keys: &[String], values: &[f64]) -> Result<Result<Judge, JudgeError>, String> {
    let params: BTreeMap<String, f64> = keys.iter().cloned().zip(values.iter().copied()).filter(|(_, value)| !value.is_nan()).collect();
    Ok(Judge::new(&built(source)?, &rule_of(rule)?, &params))
}

pub fn matches(source: &str, rule: &str, keys: &[String], values: &[f64], c: &Columns) -> Result<Vec<bool>, String> {
    let judge = judge(source, rule, keys, values)?.map_err(|e| e.to_string())?;
    let checked: Vec<Bar> = bars(c)?.collect();
    let value: Vec<f64> = checked.iter().map(|bar| if bar.value.is_nan() { bar.close * bar.volume } else { bar.value }).collect();
    let days: Vec<u32> = checked.iter().map(|bar| day_number(bar.t)).collect();
    let columns = exec::Bars::new(c.open, c.high, c.low, c.close, c.volume, &value).and_then(|columns| columns.with_days(&days)).map_err(|e| e.to_string())?;
    Ok(judge.column(columns))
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

    pub fn advance_symbol(&mut self, code: &str, bar: Bar, confirmed: bool) -> Result<(), String> {
        let ticker = Ticker::parse(code).ok_or_else(|| format!("모르는 종목 코드입니다: {code}"))?;
        self.run.advance_symbol(ticker, bar, confirmed).map_err(|e| e.to_string())
    }
}
