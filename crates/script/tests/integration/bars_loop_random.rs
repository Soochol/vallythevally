use std::collections::BTreeSet;

use script::Category;
use script::graph::Node;
use script::plan::Plan;
use script::stream::IndicatorRun;

use crate::shorthand::{chart, server};
use crate::support::bars::{Rng, Synthetic, assert_exact, chart_bar, drawn};
use crate::support::{render, with_buy};

const PROGRAMS: u64 = 1_500;
const BARS: usize = 70;
const SERIES: [&str; 5] = ["close", "open", "high", "low", "gappy"];
const COMPARISONS: [&str; 6] = [">", ">=", "<", "<=", "==", "!="];
const OPERATORS: [&str; 5] = ["+", "-", "*", "/", "//"];

#[derive(Debug, Clone)]
enum Number {
    Literal(f64),
    Series(usize, usize),
    Missing,
    State(usize),
    Temporary(usize),
    Counter,
    Binary(usize, Box<Number>, Box<Number>),
    Smallest(Box<Number>, Box<Number>),
    Largest(Box<Number>, Box<Number>),
    Absolute(Box<Number>),
    Choose(Box<Flag>, Box<Number>, Box<Number>),
    Called(Box<Number>, Box<Number>),
}

#[derive(Debug, Clone)]
enum Flag {
    Literal(bool),
    State(usize),
    Compare(usize, Box<Number>, Box<Number>),
    Defined(Box<Number>),
    And(Box<Flag>, Box<Flag>),
    Or(Box<Flag>, Box<Flag>),
    Not(Box<Flag>),
    Choose(Box<Flag>, Box<Flag>, Box<Flag>),
}

#[derive(Debug, Clone)]
enum Value {
    Number(Number),
    Flag(Flag),
}

#[derive(Debug, Clone)]
enum Stmt {
    Assign(Vec<(usize, Value)>),
    Update(usize, usize, Number),
    Temporary(usize, Number),
    If(Vec<(Flag, Vec<Stmt>)>, Option<Vec<Stmt>>),
    Repeat(usize, Vec<Stmt>),
}

struct Generator {
    rng: Rng,
    boolean: Vec<bool>,
    temporaries: usize,
}

impl Generator {
    fn below(&mut self, n: u64) -> usize {
        (self.rng.next() % n) as usize
    }

    fn state(&mut self, boolean: bool) -> Option<usize> {
        let held: Vec<usize> = (0..self.boolean.len()).filter(|&i| self.boolean[i] == boolean).collect();
        (!held.is_empty()).then(|| held[self.below(held.len() as u64)])
    }

    fn series(&mut self) -> Number {
        let lag = if self.below(4) == 0 { 1 + self.below(2) } else { 0 };
        Number::Series(self.below(SERIES.len() as u64), lag)
    }

    fn leaf(&mut self, temporaries: &[usize], counter: bool, carried: bool) -> Number {
        match self.below(8) {
            0 => Number::Literal([0.5, 1.0, 2.0, 3.0, 100.0][self.below(5)]),
            1 => Number::Missing,
            2 | 3 if carried => self.state(false).map_or_else(|| self.series(), Number::State),
            4 if !temporaries.is_empty() => Number::Temporary(temporaries[self.below(temporaries.len() as u64)]),
            5 if counter => Number::Counter,
            _ => self.series(),
        }
    }

    fn number(&mut self, depth: usize, temporaries: &[usize], counter: bool, carried: bool) -> Number {
        if depth == 0 || self.below(3) == 0 {
            return self.leaf(temporaries, counter, carried);
        }
        let kind = self.below(7);
        let a = Box::new(self.number(depth - 1, temporaries, counter, carried));
        let b = Box::new(self.number(depth - 1, temporaries, counter, carried));
        match kind {
            0 | 1 => {
                let op = self.below(OPERATORS.len() as u64);
                let b = if op >= 3 { Box::new(self.series()) } else { b };
                Number::Binary(op, a, b)
            }
            2 => Number::Smallest(a, b),
            3 => Number::Largest(a, b),
            4 => Number::Absolute(a),
            5 => Number::Called(a, b),
            _ => Number::Choose(Box::new(self.flag(depth - 1, temporaries, counter, carried)), a, b),
        }
    }

    fn flag(&mut self, depth: usize, temporaries: &[usize], counter: bool, carried: bool) -> Flag {
        let choice = self.below(8);
        if depth == 0 || choice < 2 {
            return match (self.below(3), carried) {
                (0, true) => self.state(true).map_or(Flag::Literal(true), Flag::State),
                (1, _) => Flag::Defined(Box::new(self.leaf(temporaries, counter, carried))),
                _ => {
                    let op = self.below(COMPARISONS.len() as u64);
                    Flag::Compare(op, Box::new(self.leaf(temporaries, counter, carried)), Box::new(self.leaf(temporaries, counter, carried)))
                }
            };
        }
        match choice {
            2 => Flag::And(Box::new(self.flag(depth - 1, temporaries, counter, carried)), Box::new(self.flag(depth - 1, temporaries, counter, carried))),
            3 => Flag::Or(Box::new(self.flag(depth - 1, temporaries, counter, carried)), Box::new(self.flag(depth - 1, temporaries, counter, carried))),
            4 => Flag::Not(Box::new(self.flag(depth - 1, temporaries, counter, carried))),
            5 => Flag::Choose(Box::new(self.flag(depth - 1, temporaries, counter, carried)), Box::new(self.flag(depth - 1, temporaries, counter, carried)), Box::new(self.flag(depth - 1, temporaries, counter, carried))),
            _ => {
                let op = self.below(COMPARISONS.len() as u64);
                Flag::Compare(op, Box::new(self.number(depth - 1, temporaries, counter, carried)), Box::new(self.number(depth - 1, temporaries, counter, carried)))
            }
        }
    }

    fn value(&mut self, state: usize, temporaries: &[usize], counter: bool) -> Value {
        if self.boolean[state] { Value::Flag(self.flag(2, temporaries, counter, true)) } else { Value::Number(self.number(2, temporaries, counter, true)) }
    }

    fn ratchet(&mut self, state: usize) -> Stmt {
        let next = self.number(1, &[], false, false);
        let mut test = Flag::Compare(self.below(4), Box::new(self.series()), Box::new(Number::State(state)));
        if self.below(2) == 0 {
            test = Flag::Or(Box::new(Flag::Not(Box::new(Flag::Defined(Box::new(Number::State(state)))))), Box::new(test));
        }
        if self.below(2) == 0 {
            test = Flag::Or(Box::new(test), Box::new(self.flag(1, &[], false, false)));
        }
        let assign = Stmt::If(vec![(test, vec![Stmt::Assign(vec![(state, Value::Number(next))])])], None);
        if self.below(2) == 0 { Stmt::If(vec![(self.flag(1, &[], false, false), vec![assign])], None) } else { assign }
    }

    fn switch(&mut self, state: usize) -> Stmt {
        let test = self.flag(1, &[], false, false);
        let next = Flag::Choose(Box::new(Flag::State(state)), Box::new(self.flag(1, &[], false, false)), Box::new(test));
        Stmt::Assign(vec![(state, Value::Flag(next))])
    }

    fn statement(&mut self, depth: usize, temporaries: &mut Vec<usize>, counter: bool, out: &mut Vec<Stmt>) {
        let states = self.boolean.len() as u64;
        match self.below(12) {
            0..=2 => {
                let state = self.below(states);
                let value = self.value(state, temporaries, counter);
                out.push(Stmt::Assign(vec![(state, value)]));
            }
            3 => {
                if let Some(state) = self.state(false) {
                    let by = self.number(1, temporaries, counter, true);
                    out.push(Stmt::Update(state, self.below(3), by));
                }
            }
            4 => {
                let first = self.below(states);
                let second = (first + 1) % states as usize;
                if first != second {
                    let values = vec![(first, self.value(first, temporaries, counter)), (second, self.value(second, temporaries, counter))];
                    out.push(Stmt::Assign(values));
                }
            }
            5 => {
                let value = self.number(2, temporaries, counter, true);
                self.temporaries += 1;
                out.push(Stmt::Temporary(self.temporaries, value));
                temporaries.push(self.temporaries);
            }
            6 | 7 if depth > 0 => {
                let arms = 1 + self.below(3) / 2;
                let branches = (0..arms).map(|_| (self.flag(2, temporaries, counter, true), self.body(depth - 1, temporaries, counter))).collect();
                let otherwise = (self.below(2) == 0).then(|| self.body(depth - 1, temporaries, counter));
                out.push(Stmt::If(branches, otherwise));
            }
            8 if depth > 0 && !counter => {
                let times = 1 + self.below(3);
                out.push(Stmt::Repeat(times, self.body(0, temporaries, true)));
            }
            9 => {
                if let Some(state) = self.state(false) {
                    out.push(self.ratchet(state));
                }
            }
            10 => {
                if let Some(state) = self.state(true) {
                    out.push(self.switch(state));
                }
            }
            _ => {
                let state = self.below(states);
                let value = self.value(state, temporaries, counter);
                let test = self.flag(1, temporaries, counter, true);
                out.push(Stmt::If(vec![(test, vec![Stmt::Assign(vec![(state, value)])])], None));
            }
        }
    }

    fn body(&mut self, depth: usize, temporaries: &[usize], counter: bool) -> Vec<Stmt> {
        let mut inner = temporaries.to_vec();
        let mut out = Vec::new();
        let count = 1 + self.below(if depth == 0 { 2 } else { 3 });
        while out.len() < count {
            self.statement(depth, &mut inner, counter, &mut out);
        }
        out
    }

    fn initial(&mut self, state: usize) -> Value {
        if self.boolean[state] {
            Value::Flag(match self.below(3) {
                0 => Flag::Literal(false),
                1 => Flag::Literal(true),
                _ => Flag::Compare(0, Box::new(Number::Series(0, 0)), Box::new(Number::Series(1, 0))),
            })
        } else {
            Value::Number(match self.below(4) {
                0 => Number::Literal(0.0),
                1 => Number::Series(0, 0),
                2 => Number::Missing,
                _ => Number::Series(4, 0),
            })
        }
    }
}

fn number_text(value: &Number) -> String {
    match value {
        Number::Literal(v) => format!("{v}"),
        Number::Series(series, 0) => SERIES[*series].to_string(),
        Number::Series(series, lag) => format!("{}[{lag}]", SERIES[*series]),
        Number::Missing => "na".into(),
        Number::State(state) => format!("s{state}"),
        Number::Temporary(at) => format!("t{at}"),
        Number::Counter => "i".into(),
        Number::Binary(op, a, b) => format!("({} {} {})", number_text(a), OPERATORS[*op], number_text(b)),
        Number::Smallest(a, b) => format!("min({}, {})", number_text(a), number_text(b)),
        Number::Largest(a, b) => format!("max({}, {})", number_text(a), number_text(b)),
        Number::Absolute(a) => format!("abs({})", number_text(a)),
        Number::Choose(test, a, b) => format!("({} if {} else {})", number_text(a), flag_text(test), number_text(b)),
        Number::Called(a, b) => format!("pick({}, {})", number_text(a), number_text(b)),
    }
}

fn flag_text(value: &Flag) -> String {
    match value {
        Flag::Literal(v) => if *v { "True" } else { "False" }.into(),
        Flag::State(state) => format!("s{state}"),
        Flag::Compare(op, a, b) => format!("({} {} {})", number_text(a), COMPARISONS[*op], number_text(b)),
        Flag::Defined(a) => format!("defined({})", number_text(a)),
        Flag::And(a, b) => format!("({} and {})", flag_text(a), flag_text(b)),
        Flag::Or(a, b) => format!("({} or {})", flag_text(a), flag_text(b)),
        Flag::Not(a) => format!("(not {})", flag_text(a)),
        Flag::Choose(test, a, b) => format!("({} if {} else {})", flag_text(a), flag_text(test), flag_text(b)),
    }
}

fn value_text(value: &Value) -> String {
    match value {
        Value::Number(v) => number_text(v),
        Value::Flag(v) => flag_text(v),
    }
}

fn write(stmts: &[Stmt], indent: usize, out: &mut String) {
    let pad = "    ".repeat(indent);
    for stmt in stmts {
        match stmt {
            Stmt::Assign(pairs) => {
                let names: Vec<String> = pairs.iter().map(|(state, _)| format!("s{state}")).collect();
                let values: Vec<String> = pairs.iter().map(|(_, value)| value_text(value)).collect();
                out.push_str(&format!("{pad}{} = {}\n", names.join(", "), values.join(", ")));
            }
            Stmt::Update(state, op, by) => out.push_str(&format!("{pad}s{state} {}= {}\n", OPERATORS[*op], number_text(by))),
            Stmt::Temporary(at, value) => out.push_str(&format!("{pad}t{at} = {}\n", number_text(value))),
            Stmt::If(branches, otherwise) => {
                for (at, (test, body)) in branches.iter().enumerate() {
                    out.push_str(&format!("{pad}{} {}:\n", if at == 0 { "if" } else { "elif" }, flag_text(test)));
                    write(body, indent + 1, out);
                }
                if let Some(body) = otherwise {
                    out.push_str(&format!("{pad}else:\n"));
                    write(body, indent + 1, out);
                }
            }
            Stmt::Repeat(times, body) => {
                out.push_str(&format!("{pad}for i in range({times}):\n"));
                write(body, indent + 1, out);
            }
        }
    }
}

struct Naive<'b> {
    bars: &'b Synthetic,
    t: usize,
    states: Vec<f64>,
    temporaries: std::collections::HashMap<usize, f64>,
    counter: f64,
}

fn finite(v: f64) -> f64 {
    if v.is_finite() { v } else { f64::NAN }
}

fn holds(value: f64) -> bool {
    value != 0.0
}

fn flagged(value: bool) -> f64 {
    f64::from(u8::from(value))
}

impl Naive<'_> {
    fn series(&self, series: usize, lag: usize) -> f64 {
        let Some(t) = self.t.checked_sub(lag) else { return f64::NAN };
        let bars = self.bars;
        match series {
            0 => bars.close[t],
            1 => bars.open[t],
            2 => bars.high[t],
            3 => bars.low[t],
            _ if bars.volume[t] > 400_000.0 => bars.close[t],
            _ => f64::NAN,
        }
    }

    fn number(&self, value: &Number) -> f64 {
        match value {
            Number::Literal(v) => *v,
            Number::Series(series, lag) => self.series(*series, *lag),
            Number::Missing => f64::NAN,
            Number::State(state) => self.states[*state],
            Number::Temporary(at) => self.temporaries[at],
            Number::Counter => self.counter,
            Number::Binary(op, a, b) => {
                let (a, b) = (self.number(a), self.number(b));
                finite(match *op {
                    0 => a + b,
                    1 => a - b,
                    2 => a * b,
                    3 => a / b,
                    _ => (a / b).floor(),
                })
            }
            Number::Smallest(a, b) => {
                let (a, b) = (self.number(a), self.number(b));
                if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }
            }
            Number::Largest(a, b) => {
                let (a, b) = (self.number(a), self.number(b));
                if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
            }
            Number::Absolute(a) => self.number(a).abs(),
            Number::Choose(test, a, b) => if self.flag(test) { self.number(a) } else { self.number(b) },
            Number::Called(a, b) => {
                let (a, b) = (self.number(a), self.number(b));
                if !a.is_nan() && a > b { a } else { b }
            }
        }
    }

    fn flag(&self, value: &Flag) -> bool {
        match value {
            Flag::Literal(v) => *v,
            Flag::State(state) => holds(self.states[*state]),
            Flag::Compare(op, a, b) => {
                let (a, b) = (self.number(a), self.number(b));
                !a.is_nan() && !b.is_nan() && match *op {
                    0 => a > b,
                    1 => a >= b,
                    2 => a < b,
                    3 => a <= b,
                    4 => a == b,
                    _ => a != b,
                }
            }
            Flag::Defined(a) => !self.number(a).is_nan(),
            Flag::And(a, b) => self.flag(a) && self.flag(b),
            Flag::Or(a, b) => self.flag(a) || self.flag(b),
            Flag::Not(a) => !self.flag(a),
            Flag::Choose(test, a, b) => if self.flag(test) { self.flag(a) } else { self.flag(b) },
        }
    }

    fn value(&self, value: &Value) -> f64 {
        match value {
            Value::Number(v) => self.number(v),
            Value::Flag(v) => flagged(self.flag(v)),
        }
    }

    fn run(&mut self, stmts: &[Stmt]) {
        for stmt in stmts {
            match stmt {
                Stmt::Assign(pairs) => {
                    let values: Vec<f64> = pairs.iter().map(|(_, value)| self.value(value)).collect();
                    for ((state, _), value) in pairs.iter().zip(values) {
                        self.states[*state] = value;
                    }
                }
                Stmt::Update(state, op, by) => {
                    let (a, b) = (self.states[*state], self.number(by));
                    self.states[*state] = finite(match *op {
                        0 => a + b,
                        1 => a - b,
                        _ => a * b,
                    });
                }
                Stmt::Temporary(at, value) => {
                    let value = self.number(value);
                    self.temporaries.insert(*at, value);
                }
                Stmt::If(branches, otherwise) => match branches.iter().find(|(test, _)| self.flag(test)) {
                    Some((_, body)) => self.run(body),
                    None => {
                        if let Some(body) = otherwise {
                            self.run(body);
                        }
                    }
                },
                Stmt::Repeat(times, body) => {
                    for i in 0..*times {
                        self.counter = i as f64;
                        self.run(body);
                    }
                }
            }
        }
    }
}

struct Program {
    source: String,
    boolean: Vec<bool>,
    initial: Vec<Value>,
    body: Vec<Stmt>,
}

fn program(seed: u64) -> Program {
    let mut generator = Generator { rng: Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1), boolean: Vec::new(), temporaries: 0 };
    let count = 1 + generator.below(4);
    generator.boolean = (0..count).map(|_| generator.below(3) == 0).collect();
    let initial: Vec<Value> = (0..count).map(|state| generator.initial(state)).collect();
    let mut body = Vec::new();
    let mut temporaries = Vec::new();
    let statements = 1 + generator.below(6);
    while body.len() < statements {
        generator.statement(2, &mut temporaries, false, &mut body);
    }
    let mut source = "def pick(a, b):\n    return a if defined(a) and a > b else b\ngappy = close if volume > 400000 else na\n".to_string();
    for (state, value) in initial.iter().enumerate() {
        source.push_str(&format!("s{state} = {}\n", value_text(value)));
    }
    source.push_str("for bar in bars:\n");
    write(&body, 1, &mut source);
    for (state, &boolean) in generator.boolean.iter().enumerate() {
        source.push_str(&if boolean { format!("plot(1 if s{state} else 0, \"s{state}\")\n") } else { format!("plot(s{state}, \"s{state}\")\n") });
    }
    Program { source, boolean: generator.boolean, initial, body }
}

fn assigned(stmts: &[Stmt], out: &mut BTreeSet<usize>) {
    for stmt in stmts {
        match stmt {
            Stmt::Assign(pairs) => out.extend(pairs.iter().map(|(state, _)| *state)),
            Stmt::Update(state, ..) => {
                out.insert(*state);
            }
            Stmt::Temporary(..) => {}
            Stmt::If(branches, otherwise) => {
                for (_, body) in branches {
                    assigned(body, out);
                }
                if let Some(body) = otherwise {
                    assigned(body, out);
                }
            }
            Stmt::Repeat(_, body) => assigned(body, out),
        }
    }
}

fn naive(program: &Program, bars: &Synthetic) -> Vec<Vec<f64>> {
    let mut run = Naive { bars, t: 0, states: vec![0.0; program.boolean.len()], temporaries: Default::default(), counter: 0.0 };
    run.states = program.initial.iter().map(|value| run.value(value)).collect();
    let mut carried = BTreeSet::new();
    assigned(&program.body, &mut carried);
    let mut lines = vec![Vec::new(); program.boolean.len()];
    for t in 0..bars.close.len() {
        run.t = t;
        for (state, value) in program.initial.iter().enumerate() {
            if !carried.contains(&state) {
                run.states[state] = run.value(value);
            }
        }
        run.run(&program.body);
        for (line, &value) in lines.iter_mut().zip(&run.states) {
            line.push(value);
        }
    }
    lines
}

fn shapes(source: &str, seen: &mut BTreeSet<&'static str>) {
    let indicator = drawn(source);
    for &id in Plan::rooted(&indicator.graph, indicator.outputs()).order() {
        if let node @ Node::Fold(..) = indicator.graph.node(id) {
            let written = format!("{node:?}");
            seen.extend(["Toggle", "Latch", "Machine"].into_iter().filter(|shape| written.contains(shape)));
        }
        if matches!(indicator.graph.node(id), Node::Slot(..)) {
            seen.insert("Slot");
        }
    }
}

#[test]
fn random_loops_are_the_bar_by_bar_interpreter_on_the_server_and_in_the_browser() {
    let mut seen = BTreeSet::new();
    let mut too_long = 0;
    for seed in 1..=PROGRAMS {
        let program = program(seed);
        if let Err(errors) = script::compile(&with_buy(&program.source)) {
            assert!(errors.iter().all(|e| e.category == Category::Limit), "seed {seed}\n{}\n{}", render(&errors), program.source);
            too_long += 1;
            continue;
        }
        let bars = Synthetic::new(BARS, seed);
        let name = format!("seed {seed}\n{}", program.source);
        let expected = naive(&program, &bars);
        let drawn_lines = chart(&program.source, &bars);
        let served = server(&with_buy(&program.source), &bars);
        for (state, expected) in expected.iter().enumerate() {
            assert_exact(&name, &drawn_lines[state], expected);
            assert_exact(&name, &served[state], expected);
        }
        let mut run = IndicatorRun::new(drawn(&program.source), &[], (0..BARS / 2).map(|i| chart_bar(&bars, i))).unwrap();
        for i in BARS / 2..BARS {
            run.preview(chart_bar(&bars.with_new_future(i, seed + 7), i)).unwrap();
            let row = run.push_confirmed(chart_bar(&bars, i)).unwrap();
            assert_exact(&name, &row, &expected.iter().map(|line| line[i]).collect::<Vec<_>>());
        }
        shapes(&program.source, &mut seen);
    }
    assert!(too_long * 10 < PROGRAMS, "한도를 넘는 프로그램이 너무 많습니다: {too_long}");
    assert_eq!(seen, BTreeSet::from(["Latch", "Machine", "Slot", "Toggle"]), "생성기가 모든 실행 모양을 지나야 합니다");
}
