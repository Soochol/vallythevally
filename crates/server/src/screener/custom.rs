use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::sync::Arc;
use std::time::{Duration, Instant};

use script::Indicator;
use script::calendar::day_number;
use script::exec::Bars;
use script::screening::{Comparison, Judge, Operand, Output, OutputKind, OverlongAt, Rule, Test};

use super::memory::fold::ActiveBar;
use super::line::{Cell, natural_value};
use super::memory::PeriodBars;
use super::minute::fold::MinuteBarsView;
use super::period::{minute_retention, period_name};
use super::rules::RunnableScreen;
use crate::api::{ApiErrorCode, BarField, IndicatorCompare, IndicatorOperand, IndicatorOutput, IndicatorOutputKind, IndicatorTest, ScreenPeriod};
use crate::backtest_input::parallel;
use crate::backtest_run::{Columns, columns};
use crate::compute_gate::Stop;
use crate::http::ApiFailure;

pub const CUSTOM_TIME_LIMIT: Duration = Duration::from_secs(5);

pub type CustomPace = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
pub struct CustomTuning {
    pub limit: Duration,
    pub pace: Option<CustomPace>,
}

impl Default for CustomTuning {
    fn default() -> Self {
        CustomTuning { limit: CUSTOM_TIME_LIMIT, pace: None }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IndicatorSources {
    SignedOut,
    Account(BTreeMap<String, String>),
}

pub(super) struct CustomSpec {
    period: ScreenPeriod,
    recent_bars: u64,
    indicator_id: String,
    rule: Rule,
    params: BTreeMap<String, f64>,
}

pub(super) struct CustomDraft {
    pub(super) label: String,
    pub(super) at: usize,
    pub(super) spec: CustomSpec,
}

pub(super) struct CustomLine {
    pub(super) at: usize,
    pub(super) period: ScreenPeriod,
    pub(super) recent_bars: u64,
    pub(super) indicator_id: String,
    pub(super) name: String,
    pub(super) judge: Judge,
}

pub(super) enum Customs {
    Drafts(Vec<CustomDraft>),
    Bound { lines: Vec<CustomLine>, code: Option<String> },
}

impl Customs {
    pub(super) fn of(drafts: Vec<CustomDraft>) -> Customs {
        if drafts.is_empty() { Customs::Bound { lines: Vec::new(), code: None } } else { Customs::Drafts(drafts) }
    }

    pub(super) fn periods(&self) -> impl Iterator<Item = ScreenPeriod> + '_ {
        let (drafts, lines): (&[CustomDraft], &[CustomLine]) = match self {
            Customs::Drafts(drafts) => (drafts, &[]),
            Customs::Bound { lines, .. } => (&[], lines),
        };
        drafts.iter().map(|draft| draft.spec.period).chain(lines.iter().map(|line| line.period))
    }

    pub(super) fn periods_where<'a>(&'a self, keep: impl Fn(usize) -> bool + 'a) -> impl Iterator<Item = ScreenPeriod> + 'a {
        let (drafts, lines): (&[CustomDraft], &[CustomLine]) = match self {
            Customs::Drafts(drafts) => (drafts, &[]),
            Customs::Bound { lines, .. } => (&[], lines),
        };
        let placed = drafts.iter().map(|draft| (draft.at, draft.spec.period)).chain(lines.iter().map(|line| (line.at, line.period)));
        placed.filter(move |&(at, _)| keep(at)).map(|(_, period)| period)
    }

    pub(super) fn indicator_ids(&self) -> BTreeSet<String> {
        match self {
            Customs::Drafts(drafts) => drafts.iter().map(|draft| draft.spec.indicator_id.clone()).collect(),
            Customs::Bound { lines, .. } => lines.iter().map(|line| line.indicator_id.clone()).collect(),
        }
    }
}

fn filled(value: &str, missing: &str) -> Result<(), String> {
    if value.trim().is_empty() { Err(missing.to_owned()) } else { Ok(()) }
}

fn output_of(output: &IndicatorOutput, missing: &str) -> Result<Output, String> {
    filled(&output.name, missing)?;
    let from = match output.from {
        IndicatorOutputKind::Variable => OutputKind::Variable,
        IndicatorOutputKind::Mark => OutputKind::Mark,
        IndicatorOutputKind::Plot => OutputKind::Plot,
    };
    Ok(Output { from, name: output.name.clone() })
}

fn comparison_of(op: IndicatorCompare) -> Comparison {
    match op {
        IndicatorCompare::CrossUp => Comparison::CrossUp,
        IndicatorCompare::CrossDown => Comparison::CrossDown,
        IndicatorCompare::Above => Comparison::Above,
        IndicatorCompare::Below => Comparison::Below,
    }
}

pub(super) fn spec(
    period: ScreenPeriod,
    recent_bars: u64,
    indicator_id: &str,
    output: &IndicatorOutput,
    test: &IndicatorTest,
    params: &BTreeMap<String, f64>,
) -> Result<CustomSpec, String> {
    filled(indicator_id, "내 지표를 골라야 합니다")?;
    let output = output_of(output, "지표에서 볼 변수를 골라야 합니다")?;
    let test = match test {
        IndicatorTest::Holds => Test::Holds,
        IndicatorTest::Compare { op, against } => {
            let against = match against {
                IndicatorOperand::Value { value } if value.is_finite() => Operand::Value(*value),
                IndicatorOperand::Value { .. } => return Err("견줄 값은 유한한 수여야 합니다".to_owned()),
                IndicatorOperand::Output { output } => Operand::Output(output_of(output, "견줄 변수를 골라야 합니다")?),
            };
            Test::Compare { op: comparison_of(*op), against }
        }
    };
    for (key, value) in params {
        filled(key, "숫자 설정의 이름이 비어 있습니다")?;
        if !value.is_finite() {
            return Err(format!("숫자 설정 `{key}`의 값은 유한한 수여야 합니다"));
        }
    }
    Ok(CustomSpec { period, recent_bars, indicator_id: indicator_id.to_owned(), rule: Rule { output, test }, params: params.clone() })
}

fn overlong_reason(judge: &Judge, spec: &CustomSpec) -> Option<String> {
    let retained = minute_retention(spec.period)?.bars;
    let overlong = judge.overlong(spec.recent_bars, retained)?;
    let name = period_name(spec.period);
    if overlong.max == 0 {
        return Some(format!("{name}은 봉을 {retained}개까지만 보관해 이 지표로는 찾을 수 없습니다. 더 큰 분봉 주기를 고르세요"));
    }
    let subject = match overlong.at {
        OverlongAt::Recent => "최근 봉 수를".to_owned(),
        OverlongAt::Param { key } => format!("`{key}`의 값을"),
        OverlongAt::Code { span } => format!("지표 코드 {}번째 줄의 봉 수를", span.start.line),
    };
    Some(format!("{name} 조건은 {subject} {}보다 크게 할 수 없습니다", overlong.max))
}

fn bound_line(draft: &CustomDraft, indicator: &Indicator) -> Result<CustomLine, ApiFailure> {
    let spec = &draft.spec;
    let refuse = |why: String| ApiFailure::bad_request(format!("{}: {why}", draft.label));
    let judge = Judge::new(indicator, &spec.rule, &spec.params).map_err(|error| refuse(error.to_string()))?;
    if let Some(why) = overlong_reason(&judge, spec) {
        return Err(refuse(why));
    }
    Ok(CustomLine {
        at: draft.at,
        period: spec.period,
        recent_bars: spec.recent_bars,
        indicator_id: spec.indicator_id.clone(),
        name: spec.rule.output.name.clone(),
        judge,
    })
}

impl RunnableScreen {
    pub(crate) fn custom_indicator_ids(&self) -> BTreeSet<String> {
        self.customs.indicator_ids()
    }

    pub(super) fn custom_code(&self) -> Option<&str> {
        match &self.customs {
            Customs::Bound { code, .. } => code.as_deref(),
            Customs::Drafts(_) => None,
        }
    }

    pub(crate) fn bind(mut self, sources: &IndicatorSources) -> Result<RunnableScreen, ApiFailure> {
        let Customs::Drafts(drafts) = &self.customs else { return Ok(self) };
        let mut compiled: HashMap<&str, Indicator> = HashMap::new();
        let mut used: BTreeMap<&str, &str> = BTreeMap::new();
        let mut lines = Vec::with_capacity(drafts.len());
        for draft in drafts {
            let id = draft.spec.indicator_id.as_str();
            let IndicatorSources::Account(owned) = sources else {
                return Err(ApiFailure::new(ApiErrorCode::SignedOut, format!("{}: 내 지표 조건은 로그인해야 찾을 수 있습니다", draft.label)));
            };
            let Some(source) = owned.get(id) else {
                return Err(ApiFailure::bad_request(format!("{}: 내 지표를 찾을 수 없습니다. 지운 지표라면 되살리거나 이 조건을 빼세요", draft.label)));
            };
            if !compiled.contains_key(id) {
                let indicator = script::compile_indicator(source).map_err(|diagnostics| {
                    let first = diagnostics.first().map(ToString::to_string).unwrap_or_default();
                    ApiFailure::bad_request(format!("{}: 지표 코드에 오류가 있습니다. {first}", draft.label))
                })?;
                compiled.insert(id, indicator);
            }
            used.insert(id, source);
            lines.push(bound_line(draft, &compiled[id])?);
        }
        let code = serde_json::to_string(&used).expect("글자 표는 직렬화된다");
        self.customs = Customs::Bound { lines, code: Some(code) };
        Ok(self)
    }
}

pub(super) struct StockSeries {
    cells: Vec<Cell>,
    days: Vec<u32>,
    columns: Columns,
}

impl StockSeries {
    pub(super) fn calendar(bars: &PeriodBars, closed: Range<usize>, cell_days: &[u32], active: Option<(Cell, ActiveBar)>) -> StockSeries {
        let mut cells: Vec<Cell> = bars.cells(closed.clone()).iter().map(|&cell| Cell::from(cell)).collect();
        let mut columns = columns(bars, closed);
        if let Some((cell, bar)) = active {
            let natural = |field: BarField| natural_value(field, bar.field(field), false);
            cells.push(cell);
            columns.open.push(natural(BarField::Open));
            columns.high.push(natural(BarField::High));
            columns.low.push(natural(BarField::Low));
            columns.close.push(natural(BarField::Close));
            columns.volume.push(natural(BarField::Volume));
            columns.value.push(natural(BarField::TradedValue));
        }
        let days = cells.iter().map(|&cell| usize::try_from(cell).ok().and_then(|i| cell_days.get(i).copied()).expect("달력 칸의 날짜")).collect();
        StockSeries { cells, days, columns }
    }

    pub(super) fn minute(view: &MinuteBarsView<'_>) -> StockSeries {
        let cells: Vec<Cell> = (0..view.len()).map(|i| view.cell_at(i)).collect();
        let days = cells.iter().map(|&unix| day_number(unix as f64)).collect();
        let take = |field: BarField| (0..view.len()).map(|i| natural_value(field, view.field_at(i, field), true)).collect::<Vec<f64>>();
        let columns = Columns {
            open: take(BarField::Open),
            high: take(BarField::High),
            low: take(BarField::Low),
            close: take(BarField::Close),
            volume: take(BarField::Volume),
            value: take(BarField::TradedValue),
        };
        StockSeries { cells, days, columns }
    }

    pub(super) fn bars(&self) -> Bars<'_> {
        let Columns { open, high, low, close, volume, value } = &self.columns;
        Bars::new(open, high, low, close, volume, value).and_then(|bars| bars.with_days(&self.days)).expect("길이가 같은 봉 열")
    }

    fn last_match(&self, line: &CustomLine) -> Option<Cell> {
        line.judge.last_match(self.bars(), line.recent_bars).map(|at| self.cells[at])
    }

    #[cfg(test)]
    pub(super) fn cells(&self) -> &[Cell] {
        &self.cells
    }
}

pub(super) struct CustomClock {
    deadline: Instant,
    tuning: CustomTuning,
}

impl CustomClock {
    pub(super) fn start(tuning: &CustomTuning) -> CustomClock {
        CustomClock { deadline: Instant::now() + tuning.limit, tuning: tuning.clone() }
    }

    pub(super) fn last_matches(
        &self,
        line: &CustomLine,
        positions: &[usize],
        series_of: impl Fn(usize) -> StockSeries + Sync,
    ) -> Result<Vec<Option<Cell>>, ApiFailure> {
        let should_stop = || (Instant::now() >= self.deadline).then_some(Stop::TimeLimit);
        let judged = parallel(positions, &should_stop, |position| {
            if let Some(pace) = &self.tuning.pace {
                pace(&line.indicator_id);
            }
            series_of(position).last_match(line)
        });
        judged.map_err(|stop| match stop {
            Stop::TimeLimit => ApiFailure::bad_request(format!(
                "내 지표 계산이 시간 한도 {}초를 넘어 이 조건식 찾기를 멈췄습니다. 대상 시장을 좁히거나 지표 코드를 줄이세요",
                self.tuning.limit.as_secs_f64()
            )),
            Stop::Cancelled => ApiFailure::new(ApiErrorCode::Internal, "내 지표 계산을 끝내지 못했습니다"),
        })
    }
}
