use crate::builtins::SeriesField;
use crate::exec::{Bars, ExecError};
use crate::graph::{ExprId, Graph};
use crate::plan::reachable;
use crate::stream::{Bar, Materials, Replay};

struct Source<'a> {
    prices: [(&'static str, &'a [f64]); 5],
    value: &'a [f64],
    materials: Vec<(SeriesField, &'a [f64])>,
}

impl<'a> Source<'a> {
    fn new(bars: Bars<'a>, materials: &[SeriesField]) -> Result<Self, ExecError> {
        let price = |field: SeriesField| Ok::<_, ExecError>((field.name(), bars.field(field)?));
        Ok(Source {
            prices: [price(SeriesField::Open)?, price(SeriesField::High)?, price(SeriesField::Low)?, price(SeriesField::Close)?, price(SeriesField::Volume)?],
            value: bars.field(SeriesField::Value)?,
            materials: materials.iter().map(|&field| Ok((field, bars.field(field)?))).collect::<Result<_, ExecError>>()?,
        })
    }

    fn bar(&self, at: usize, cell: usize) -> Result<Bar, ExecError> {
        if let Some(&(field, _)) = self.prices.iter().find(|(_, column)| !column[at].is_finite()) {
            return Err(ExecError::BadBar { index: cell, field });
        }
        let [open, high, low, close, volume] = self.prices.map(|(_, column)| column[at]);
        let materials = self.materials.iter().fold(Materials::default(), |held, &(field, column)| held.with(field, column[at]));
        Ok(Bar { t: cell as f64, open, high, low, close, volume, value: self.value[at], materials })
    }
}

fn joined(so_far: Bar, day: Bar, materials: &[SeriesField]) -> Bar {
    let materials = materials.iter().fold(Materials::default(), |held, &field| {
        let (earlier, latest) = (so_far.materials.get(field), day.materials.get(field));
        let value = match () {
            _ if latest.is_nan() => earlier,
            _ if field.is_collected() && !earlier.is_nan() => earlier + latest,
            _ => latest,
        };
        held.with(field, value)
    });
    Bar { t: day.t, open: so_far.open, high: so_far.high.max(day.high), low: so_far.low.min(day.low), close: day.close, volume: so_far.volume + day.volume, value: so_far.value + day.value, materials }
}

pub(crate) fn columns(graph: &Graph, params: &[f64], roots: &[ExprId], days: Bars, finished: Bars, visible: &[Option<u32>]) -> Result<Vec<Vec<f64>>, ExecError> {
    let mut replay = Replay::new(graph, params, &reachable(graph, roots.iter().copied()))?;
    let materials: Vec<SeriesField> = replay.materials().collect();
    let (today, closed) = (Source::new(days, &materials)?, Source::new(finished, &materials)?);
    let mut rows: Vec<Vec<f64>> = roots.iter().map(|_| Vec::with_capacity(visible.len())).collect();
    let mut pushed = 0;
    let mut forming: Option<(usize, Bar)> = None;
    for (t, shown) in visible.iter().enumerate() {
        let cell = shown.map_or(0, |at| at as usize + 1);
        while pushed < cell {
            replay.push(&closed.bar(pushed, pushed)?)?;
            pushed += 1;
        }
        let day = today.bar(t, cell)?;
        let bar = match forming {
            Some((held, so_far)) if held == cell => joined(so_far, day, &materials),
            _ => day,
        };
        forming = Some((cell, bar));
        replay.preview(&bar, roots, &mut rows)?;
    }
    Ok(rows)
}
