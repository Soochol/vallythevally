const EXACT_DIGITS: usize = 8;
const PARAM_PLACES: usize = 4;

#[derive(Debug, Clone, Copy)]
pub(super) struct Span(pub(super) f64, pub(super) f64);

impl Span {
    fn holding(self, value: f64) -> Span {
        Span(self.0.min(value), self.1.max(value))
    }
}

pub(super) struct Setting<'a> {
    pub(super) name: &'a str,
    pub(super) value: f64,
    pub(super) span: Span,
}

pub(super) enum Writing {
    Strategy { name: String, statements: Vec<String> },
    Indicator { params: Vec<String>, terms: Vec<String> },
}

fn number(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 { format!("{}", value as i64) } else { format!("{value}") }
}

struct Digits {
    whole: i64,
    places: usize,
}

impl Digits {
    fn of(value: f64) -> Option<Digits> {
        let text = value.to_string();
        let (whole, fraction) = text.split_once('.').unwrap_or((&text, ""));
        let digits = format!("{whole}{fraction}");
        if digits.trim_start_matches('-').len() > EXACT_DIGITS {
            return None;
        }
        Some(Digits { whole: digits.parse().ok()?, places: fraction.len() })
    }
}

impl Writing {
    pub(super) fn indicator() -> Writing {
        Writing::Indicator { params: Vec::new(), terms: Vec::new() }
    }

    pub(super) fn strategy(name: &str) -> Writing {
        Writing::Strategy { name: name.to_owned(), statements: Vec::new() }
    }

    pub(super) fn is_strategy(&self) -> bool {
        matches!(self, Writing::Strategy { .. })
    }

    pub(super) fn statement(&mut self, suffix: &str, expr: String) -> String {
        match self {
            Writing::Strategy { name, statements } => {
                let line = format!("{name}_{suffix}");
                statements.push(format!("{line} = {expr}"));
                line
            }
            Writing::Indicator { .. } => self.term(suffix, expr),
        }
    }

    pub(super) fn number(&mut self, name: &str, value: f64, span: Span) -> String {
        match self {
            Writing::Strategy { .. } => number(value),
            Writing::Indicator { params, .. } => {
                let Span(low, high) = span.holding(value);
                params.push(format!("{name} = param({}, {}, {})", number(value), number(low), number(high)));
                name.to_owned()
            }
        }
    }

    pub(super) fn one_less(&mut self, name: &str, value: u16, span: Span) -> String {
        match self {
            Writing::Strategy { .. } => value.saturating_sub(1).to_string(),
            Writing::Indicator { .. } => format!("{} - 1", self.number(name, f64::from(value), span)),
        }
    }

    pub(super) fn term(&mut self, name: &str, expr: String) -> String {
        match self {
            Writing::Strategy { .. } => expr,
            Writing::Indicator { terms, .. } => {
                terms.push(format!("{name} = {expr}"));
                name.to_owned()
            }
        }
    }

    pub(super) fn grouped(&mut self, name: &str, expr: String) -> String {
        match self {
            Writing::Strategy { .. } => format!("({expr})"),
            Writing::Indicator { .. } => self.term(name, expr),
        }
    }

    pub(super) fn ratio(&mut self, left: &str, unit: u32, op: &str, setting: Setting<'_>, right: &str) -> Option<String> {
        let Setting { name, value, span } = setting;
        let digits = Digits::of(value)?;
        Some(match self {
            Writing::Strategy { .. } => {
                let factor = format!("{unit}{}", "0".repeat(digits.places));
                let scaled = if factor == "1" { left.to_owned() } else { format!("{left} * {factor}") };
                format!("{scaled} {op} {} * {right}", digits.whole)
            }
            Writing::Indicator { .. } => {
                let scale = format!("1{}", "0".repeat(digits.places.max(PARAM_PLACES)));
                let factor = if unit == 1 { scale.clone() } else { format!("{unit} * {scale}") };
                format!("{left} * {factor} {op} round({} * {scale}) * {right}", self.number(name, value, span))
            }
        })
    }

    pub(super) fn finish(self, output: &str, expr: &str) -> String {
        let mut lines = match self {
            Writing::Strategy { statements, .. } => statements,
            Writing::Indicator { mut params, terms } => {
                params.extend(terms);
                params
            }
        };
        lines.push(format!("{output} = {expr}"));
        lines.join("\n")
    }
}
