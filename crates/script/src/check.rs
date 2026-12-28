use std::collections::{BTreeMap, HashMap, HashSet};

use crate::ast::{Arg, BinaryOp, Branch, CompareOp, Def, Expr, ExprKind, Ident, LogicOp, Module, Stmt, StmtKind, UnaryOp};
use crate::builtins::{self, ArgKind, DrawFunction, Returns, SeriesField, Signature, StrategyFunction};
use crate::catalog::Mode;
use crate::diagnostic::{Blocked, Category, Diagnostics, Pos, Span};
use crate::fold::{self, Carried, Lowering};
use crate::graph::{Bounds, ExprId, Feed, Frame, Graph, GraphFull, Node, ParamId, Ticker, Ty, number_text};
use crate::indicator::{Alert, Fill, Indicator, Mark, MarkAt, Number, Paint, PaintKind, Plot, Step, Variable};
use josa::{particle, toward};
use crate::limits;
use crate::program::{Action, ActionAt, Benchmark, Every, FillAt, Holdout, Param, Period, Program, Sizing};

const OUTSIDE_SERIES_IN_TF: &str = "`tf` 안의 식은 그 주기의 봉으로 계산합니다. 바깥에서 만든 계열 변수는 쓸 수 없으니 `tf(\"1W\", sma(close, 20))`처럼 안에서 계열을 직접 쓰세요.";
const OUTSIDE_SERIES_IN_SYMBOL: &str = "`symbol` 안의 식은 그 종목의 봉으로 계산합니다. 바깥에서 만든 계열 변수는 쓸 수 없으니 `symbol(\"005930\", sma(close, 20))`처럼 안에서 계열을 직접 쓰세요.";
const CURRENT: &str = "current";
const NOT_A_RANGE: &str = "`for`는 `range(상수)`만 돕니다. 리스트나 계열을 도는 문법은 전략 코드에서 쓰지 않습니다. 봉을 하나씩 따라 계산할 때는 `for bar in bars:`를 씁니다.";
const MINUTE_TF_IN_STRATEGY: &str = "분봉 `tf`는 차트 지표에서만 씁니다. 백테스트에서는 `tf`에 \"1W\"·\"1M\"·\"1Q\"·\"1Y\"를 쓰세요.";

#[derive(Debug)]
struct Fail;

type Check<T> = Result<T, Fail>;
type ExpansionKey = (usize, bool, Vec<Value>, u64, Option<Feed>);

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Value {
    Expr(ExprId),
    Text(String),
    Sizing(Sizing),
    Function(usize),
    Unassigned,
    BarCounter,
    NoStart,
    Partial,
    Poison,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Branching {
    Param,
    Bar,
}

struct Merge<'m> {
    span: Span,
    test: ExprId,
    branching: Branching,
    base: &'m HashMap<String, Value>,
    branches: &'m [Branch],
    otherwise: Option<&'m [Stmt]>,
}

struct SharedStep {
    base: ExprId,
    op: BinaryOp,
    then: Option<(BinaryOp, ExprId)>,
    otherwise: Option<(BinaryOp, ExprId)>,
}

impl Merge<'_> {
    fn only_a_loop_variable(&self, name: &str) -> bool {
        let bodies = || self.branches.iter().map(|branch| branch.body.as_slice()).chain(self.otherwise);
        bodies().any(|body| targeted(body, name, true)) && !bodies().any(|body| targeted(body, name, false))
    }
}

fn targeted(stmts: &[Stmt], name: &str, by_loop: bool) -> bool {
    stmts.iter().any(|stmt| {
        let here = matches!(stmt.kind, StmtKind::For { .. }) == by_loop && stmt.targets().iter().any(|target| target.name == name);
        here || match &stmt.kind {
            StmtKind::For { body, .. } => targeted(body, name, by_loop),
            StmtKind::If { branches, otherwise } => branches.iter().any(|branch| targeted(&branch.body, name, by_loop)) || otherwise.as_deref().is_some_and(|body| targeted(body, name, by_loop)),
            _ => false,
        }
    })
}

struct DefInfo<'m> {
    def: &'m Def,
    defaults: Vec<Option<Value>>,
    assigned: HashSet<String>,
    usable: bool,
}

struct Locals {
    values: HashMap<String, Value>,
    assigned: HashSet<String>,
}

enum Env<'f> {
    Global,
    Local(&'f mut Locals),
}

impl Env<'_> {
    fn locals(&self) -> Option<&Locals> {
        match self {
            Env::Global => None,
            Env::Local(frame) => Some(frame),
        }
    }
}

struct Evaluated {
    name: Option<Ident>,
    value: Check<Value>,
    span: Span,
}

#[derive(Debug, Clone, Copy)]
struct Range {
    low: f64,
    high: f64,
    low_open: bool,
}

impl Range {
    fn closed(low: f64, high: f64) -> Range {
        Range { low, high, low_open: false }
    }

    fn open_low(low: f64, high: f64) -> Range {
        Range { low, high, low_open: true }
    }
}

struct Checker<'m> {
    source: &'m str,
    graph: Graph,
    params: Vec<Param>,
    actions: Vec<ActionAt>,
    globals: HashMap<String, Value>,
    defs: Vec<DefInfo<'m>>,
    recursive: HashSet<String>,
    diagnostics: Diagnostics,
    expand_depth: usize,
    seen: HashSet<StrategyFunction>,
    other_action: bool,
    mode: Mode,
    required_written: bool,
    plots: Vec<Plot>,
    marks: Vec<Mark>,
    fills: Vec<Fill>,
    paints: Vec<Paint>,
    numbers: Vec<Number>,
    alerts: Vec<Alert>,
    steps: BTreeMap<(u32, usize), Step>,
    assigned_lines: HashMap<String, u32>,
    assign_target: Option<(String, Span)>,
    expanded_nodes: u64,
    strategy_span: Option<Span>,
    period_span: Option<Span>,
    globals_version: u64,
    expansions: HashMap<ExpansionKey, Value>,
    in_bars: bool,
    block_depth: usize,
    unrolled: usize,
    conditional: Option<Branching>,
    frame: Option<Feed>,
    tf_calls: Vec<TfCall>,
    symbols: Vec<Ticker>,
    buy_at_close: Option<Span>,
    time_stop_at_close: Option<CloseStop>,
}

struct TfCall {
    feed: Feed,
    writes_current: bool,
    at: Span,
}

struct CloseStop {
    at: Span,
    bars: ExprId,
    bars_span: Span,
}

fn walk<'m>(mode: Mode, source: &'m str, module: &'m Module, diagnostics: Diagnostics) -> Checker<'m> {
    let mut checker = Checker {
        source,
        graph: Graph::default(),
        params: Vec::new(),
        actions: Vec::new(),
        globals: HashMap::new(),
        defs: Vec::new(),
        recursive: HashSet::new(),
        diagnostics,
        expand_depth: 0,
        seen: HashSet::new(),
        other_action: false,
        mode,
        required_written: false,
        plots: Vec::new(),
        marks: Vec::new(),
        fills: Vec::new(),
        paints: Vec::new(),
        numbers: Vec::new(),
        alerts: Vec::new(),
        steps: BTreeMap::new(),
        assigned_lines: HashMap::new(),
        assign_target: None,
        expanded_nodes: 0,
        strategy_span: None,
        period_span: None,
        globals_version: 0,
        expansions: HashMap::new(),
        in_bars: false,
        block_depth: 0,
        unrolled: 0,
        conditional: None,
        frame: None,
        tf_calls: Vec::new(),
        symbols: Vec::new(),
        buy_at_close: None,
        time_stop_at_close: None,
    };
    checker.find_recursion(module);
    for stmt in &module.body {
        if checker.diagnostics.full() {
            break;
        }
        checker.top_statement(stmt);
    }
    checker
}

pub(crate) fn check(source: &str, module: &Module, diagnostics: Diagnostics) -> Result<Program, Diagnostics> {
    let mut checker = walk(Mode::Strategy, source, module, diagnostics);
    checker.check_minute_strategy();
    checker.check_fill_times();
    checker.check_tf_periods();
    checker.check_required_call();
    if checker.diagnostics.is_empty() { Ok(Program { graph: checker.graph, params: checker.params, actions: checker.actions, strategy_span: checker.strategy_span, period_span: checker.period_span }) } else { Err(checker.diagnostics) }
}

pub(crate) fn check_indicator(source: &str, module: &Module, mut diagnostics: Diagnostics) -> Result<Indicator, Diagnostics> {
    if module.body.is_empty() {
        let origin = Span::new(Pos::origin(), Pos::origin());
        diagnostics.report(origin, Category::Invalid, "지표 코드가 비어 있습니다. `signal = close > sma(close, 20)`처럼 한 줄 이상 적으세요.");
    }
    let checker = walk(Mode::Indicator, source, module, diagnostics);
    if !checker.diagnostics.is_empty() {
        return Err(checker.diagnostics);
    }
    let variables = checker.variables();
    Ok(Indicator { graph: checker.graph, params: checker.params, plots: checker.plots, marks: checker.marks, fills: checker.fills, paints: checker.paints, numbers: checker.numbers, alerts: checker.alerts, steps: checker.steps.into_values().collect(), variables, source: source.into() })
}

fn is_strategy_call(expr: &Expr) -> bool {
    matches!(&expr.kind, ExprKind::Call { callee, .. } if matches!(&callee.kind, ExprKind::Name(name) if StrategyFunction::from_name(name).is_some()))
}

pub(crate) fn topic(word: &str) -> String {
    format!("`{word}`{}", particle(word, "은", "는"))
}

fn topic_phrase(phrase: &str) -> String {
    let quoted = phrase.strip_suffix('`').and_then(|rest| rest.rsplit_once('`'));
    match quoted {
        Some((before, word)) => format!("{before}{}", topic(word)),
        None => format!("{phrase}{}", particle(phrase, "은", "는")),
    }
}

pub(crate) fn object(word: &str) -> String {
    format!("`{word}`{}", particle(word, "을", "를"))
}

fn object_word(word: &str) -> String {
    format!("{word}{}", particle(word, "을", "를"))
}

pub(crate) fn subject(word: &str) -> String {
    format!("`{word}`{}", particle(word, "이", "가"))
}

fn naming(word: &str) -> String {
    format!("`{word}`{}", particle(word, "이라는", "라는"))
}

fn before_parentheses(text: &str) -> &str {
    text.strip_suffix(')').and_then(|rest| rest.rsplit_once('(')).map_or(text, |(before, _)| before.trim_end())
}

fn grouped(value: u64) -> String {
    let digits = value.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

fn edit_distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut previous = row[0];
        row[0] = i;
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let next = (row[j] + 1).min(row[j - 1] + 1).min(previous + cost);
            previous = row[j];
            row[j] = next;
        }
    }
    row[b.len()]
}

fn reserved(name: &str) -> bool {
    language_name(name) && !builtins::can_be_renamed(name)
}

fn language_name(name: &str) -> bool {
    SeriesField::from_name(name).is_some()
        || builtins::signature(name).is_some()
        || builtins::bundle(name).is_some()
        || builtins::price_average(name).is_some()
        || StrategyFunction::from_name(name).is_some()
        || DrawFunction::from_name(name).is_some()
        || name == builtins::PARAM
        || name == builtins::SIZE_EQUAL
        || name == builtins::TF
        || name == builtins::SYMBOL
        || name == builtins::SIZE_RISK
        || name == builtins::SIZE_VOLATILITY
        || name == builtins::NA
        || builtins::BLOCKED_CALLS.contains(&name)
}

fn paint_function(kind: PaintKind) -> DrawFunction {
    match kind {
        PaintKind::Background => DrawFunction::Background,
        PaintKind::BarColor => DrawFunction::BarColor,
    }
}

fn unwrapped(mut expr: &Expr) -> &Expr {
    while let ExprKind::Paren(inner) = &expr.kind {
        expr = inner;
    }
    expr
}

fn plotted_name(args: &[Arg]) -> Option<(Value, Span)> {
    let x = args.iter().find(|arg| arg.name.as_ref().is_none_or(|name| name.name == "x"))?;
    match &unwrapped(&x.value).kind {
        ExprKind::Name(name) => Some((Value::Text(name.clone()), x.value.span)),
        _ => None,
    }
}

fn valid_date(text: &str) -> bool {
    let parts: Vec<&str> = text.split('-').collect();
    if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 || !parts.iter().all(|p| p.chars().all(|c| c.is_ascii_digit())) {
        return false;
    }
    let (Ok(year), Ok(month), Ok(day)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>(), parts[2].parse::<u32>()) else { return false };
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1900..=2999).contains(&year) && (1..=days).contains(&day)
}

fn carried_into(feed: Feed) -> String {
    let function = match feed {
        Feed::Period(_) | Feed::Forming(_) => builtins::TF,
        Feed::Symbol(_) => builtins::SYMBOL,
    };
    format!("`{function}`에는 `for … in bars:` 안에서 이어 계산하는 값을 넣을 수 없습니다. `{function}` 안에서 함수를 부르거나 묶음 뒤에서 쓰세요.")
}

pub(crate) fn over_bars(iter: &Expr) -> bool {
    matches!(&unwrapped(iter).kind, ExprKind::Name(name) if name == builtins::BARS)
}

fn first_targets<'s>(stmts: &'s [Stmt], out: &mut Vec<&'s Ident>) {
    for stmt in stmts {
        for target in stmt.targets() {
            if !out.iter().any(|held| held.name == target.name) {
                out.push(target);
            }
        }
        match &stmt.kind {
            StmtKind::For { body, .. } => first_targets(body, out),
            StmtKind::If { branches, otherwise } => {
                for branch in branches {
                    first_targets(&branch.body, out);
                }
                if let Some(body) = otherwise {
                    first_targets(body, out);
                }
            }
            StmtKind::Assign { .. } | StmtKind::Update { .. } | StmtKind::Unpack { .. } | StmtKind::Expr(_) | StmtKind::Def(_) | StmtKind::Return(_) => {}
        }
    }
}

fn collect_calls(expr: &Expr, out: &mut Vec<(String, Span)>) {
    match &expr.kind {
        ExprKind::Number { .. } | ExprKind::Str { .. } | ExprKind::Bool(_) | ExprKind::Name(_) => {}
        ExprKind::Paren(inner) | ExprKind::Unary { operand: inner, .. } | ExprKind::Attribute { value: inner, .. } => collect_calls(inner, out),
        ExprKind::Subscript { value, index } => {
            collect_calls(value, out);
            collect_calls(index, out);
        }
        ExprKind::Binary { left, right, .. } | ExprKind::Logic { left, right, .. } => {
            collect_calls(left, out);
            collect_calls(right, out);
        }
        ExprKind::Compare { left, rest } => {
            collect_calls(left, out);
            for (_, e) in rest {
                collect_calls(e, out);
            }
        }
        ExprKind::Conditional { then, test, otherwise } => {
            collect_calls(then, out);
            collect_calls(test, out);
            collect_calls(otherwise, out);
        }
        ExprKind::Call { callee, args } => {
            if let ExprKind::Name(name) = &callee.kind {
                out.push((name.clone(), callee.span));
            } else {
                collect_calls(callee, out);
            }
            for arg in args {
                collect_calls(&arg.value, out);
            }
        }
    }
}

fn collect_stmt_calls(stmts: &[Stmt], out: &mut Vec<(String, Span)>) {
    for stmt in stmts {
        match &stmt.kind {
            StmtKind::Assign { value, .. } | StmtKind::Update { value, .. } | StmtKind::Expr(value) | StmtKind::Return(value) => collect_calls(value, out),
            StmtKind::Unpack { values, .. } => values.iter().for_each(|value| collect_calls(value, out)),
            StmtKind::Def(def) => collect_stmt_calls(&def.body, out),
            StmtKind::For { iter, body, .. } => {
                collect_calls(iter, out);
                collect_stmt_calls(body, out);
            }
            StmtKind::If { branches, otherwise } => {
                for branch in branches {
                    collect_calls(&branch.test, out);
                    collect_stmt_calls(&branch.body, out);
                }
                if let Some(body) = otherwise {
                    collect_stmt_calls(body, out);
                }
            }
        }
    }
}

fn assigned_names(def: &Def) -> HashSet<String> {
    let mut names = HashSet::new();
    assigned_in(&def.body, &mut names);
    names
}

fn assigned_in(stmts: &[Stmt], out: &mut HashSet<String>) {
    for stmt in stmts {
        out.extend(stmt.targets().iter().map(|target| target.name.clone()));
        match &stmt.kind {
            StmtKind::For { body, .. } => assigned_in(body, out),
            StmtKind::If { branches, otherwise } => {
                for branch in branches {
                    assigned_in(&branch.body, out);
                }
                if let Some(body) = otherwise {
                    assigned_in(body, out);
                }
            }
            StmtKind::Assign { .. } | StmtKind::Update { .. } | StmtKind::Unpack { .. } | StmtKind::Expr(_) | StmtKind::Def(_) | StmtKind::Return(_) => {}
        }
    }
}

impl<'m> Checker<'m> {
    fn report(&mut self, span: Span, category: Category, message: impl Into<String>) {
        self.diagnostics.report(span, category, message);
    }

    fn fail<T>(&mut self, span: Span, category: Category, message: impl Into<String>) -> Check<T> {
        self.report(span, category, message);
        Err(Fail)
    }

    fn snippet(&self, span: Span) -> String {
        let Some(line) = self.source.split('\n').nth(span.start.line.saturating_sub(1) as usize) else { return String::new() };
        let line: Vec<char> = line.chars().collect();
        let start = span.start.col.saturating_sub(1) as usize;
        let end = if span.end.line == span.start.line { (span.end.col.saturating_sub(1) as usize).min(line.len()) } else { line.len() };
        let text: String = line.get(start..end.max(start)).unwrap_or_default().iter().collect();
        let text = text.trim().to_string();
        if text.chars().count() > 30 { format!("{}…", text.chars().take(30).collect::<String>()) } else { text }
    }

    fn add(&mut self, node: Node, ty: Ty, span: Span) -> Check<ExprId> {
        if self.graph.frame_of(&node, ty).is_none() {
            let message = match self.frame {
                Some(feed) if Graph::each_child(&node).any(|child| self.graph.holds(child)) => carried_into(feed),
                _ => self.outside_series().to_string(),
            };
            return self.fail(span, Category::Invalid, message);
        }
        match self.graph.add(node, ty) {
            Ok(id) => Ok(id),
            Err(full) => self.graph_full(full, span),
        }
    }

    fn outside_series(&self) -> &'static str {
        match self.frame {
            Some(Feed::Symbol(_)) => OUTSIDE_SERIES_IN_SYMBOL,
            Some(Feed::Period(_) | Feed::Forming(_)) | None => OUTSIDE_SERIES_IN_TF,
        }
    }

    fn number(&mut self, value: f64, span: Span) -> Check<ExprId> {
        match self.graph.number(value) {
            Ok(id) => Ok(id),
            Err(full) => self.graph_full(full, span),
        }
    }

    fn graph_full<T>(&mut self, full: GraphFull, span: Span) -> Check<T> {
        match full {
            GraphFull::Series => self.fail(span, Category::Limit, format!("한도를 넘었습니다: 서로 다른 계열 식 수 {} / {}", limits::SERIES_EXPRS + 1, limits::SERIES_EXPRS)),
            GraphFull::Nodes => self.fail(span, Category::Limit, format!("한도를 넘었습니다: 식 마디 수 {} / {}", grouped(limits::GRAPH_NODES as u64 + 1), grouped(limits::GRAPH_NODES as u64))),
        }
    }

    fn find_recursion(&mut self, module: &Module) {
        let mut edges: HashMap<String, Vec<(String, Span)>> = HashMap::new();
        let mut names: Vec<String> = Vec::new();
        for stmt in &module.body {
            if let StmtKind::Def(def) = &stmt.kind {
                let mut calls = Vec::new();
                collect_stmt_calls(&def.body, &mut calls);
                let shadowed: HashSet<String> = def.params.iter().map(|p| p.name.name.clone()).chain(assigned_names(def)).collect();
                calls.retain(|(name, _)| !shadowed.contains(name));
                if !names.contains(&def.name.name) {
                    names.push(def.name.name.clone());
                }
                edges.entry(def.name.name.clone()).or_default().extend(calls);
            }
        }
        let defined: HashSet<String> = names.iter().cloned().collect();
        let mut finished: HashSet<String> = HashSet::new();
        let mut reported: HashSet<Vec<String>> = HashSet::new();
        for root in &names {
            let mut stack: Vec<(String, usize)> = vec![(root.clone(), 0)];
            let mut on_path: Vec<String> = vec![root.clone()];
            while let Some((node, next)) = stack.last().cloned() {
                let outgoing = edges.get(&node).map(Vec::as_slice).unwrap_or_default();
                if next >= outgoing.len() || finished.contains(&node) {
                    finished.insert(node);
                    stack.pop();
                    on_path.pop();
                    continue;
                }
                if let Some(top) = stack.last_mut() {
                    top.1 += 1;
                }
                let (target, span) = outgoing[next].clone();
                if !defined.contains(&target) {
                    continue;
                }
                if let Some(at) = on_path.iter().position(|n| *n == target) {
                    let cycle: Vec<String> = on_path[at..].to_vec();
                    let mut key = cycle.clone();
                    key.sort();
                    self.recursive.extend(cycle.iter().cloned());
                    if reported.insert(key) {
                        let head = &cycle[0];
                        let path = format!("`{}`", cycle.iter().chain(std::iter::once(head)).cloned().collect::<Vec<_>>().join(" → "));
                        let message = if cycle.len() == 1 {
                            format!("재귀 호출은 쓸 수 없습니다. {} 자기 자신을 부릅니다({path}).", subject(head))
                        } else {
                            let via = cycle[1..].iter().map(|n| format!("`{n}`")).collect::<Vec<_>>().join(", ");
                            format!("재귀 호출은 쓸 수 없습니다. {} {via}{} 거쳐 자기 자신을 부릅니다({path}).", subject(head), particle(&cycle[cycle.len() - 1], "을", "를"))
                        };
                        self.report(span, Category::Blocked(Blocked::Recursion), message);
                    }
                    continue;
                }
                if finished.contains(&target) {
                    continue;
                }
                on_path.push(target.clone());
                stack.push((target, 0));
            }
        }
    }

    fn check_target(&mut self, target: &Ident) -> Check<()> {
        let name = &target.name;
        if name.starts_with("__") {
            return self.fail(target.span, Category::Blocked(Blocked::Escape), "`__`로 시작하는 이름은 쓸 수 없습니다.");
        }
        if reserved(name) {
            return self.fail(target.span, Category::Invalid, format!("{} 내장 이름이라 새 값을 줄 수 없습니다. 다른 이름을 쓰세요.", topic(name)));
        }
        Ok(())
    }

    fn check_targets(&mut self, stmt: &Stmt) -> bool {
        let mut usable = true;
        for target in stmt.targets() {
            usable &= self.check_target(target).is_ok();
        }
        usable
    }

    fn variables(&self) -> Vec<Variable> {
        let mut variables: Vec<Variable> = self
            .assigned_lines
            .iter()
            .filter_map(|(name, &line)| match self.globals.get(name) {
                Some(&Value::Expr(value)) => Some(Variable { name: name.clone(), value, line }),
                _ => None,
            })
            .collect();
        variables.sort_by(|a, b| (a.line, &a.name).cmp(&(b.line, &b.name)));
        variables
    }

    fn check_required_call(&mut self) {
        if !self.required_written {
            let origin = Span::new(Pos::origin(), Pos::origin());
            self.diagnostics.report(origin, Category::Invalid, "`buy(when=…)`가 없습니다. 언제 살지 정해야 백테스트를 돌릴 수 있습니다.");
        }
    }

    fn usable(&mut self, name: &str, span: Span) -> Check<()> {
        match self.mode.unavailable(name) {
            Some(reason) => self.fail(span, Category::Invalid, format!("`{name}`: {reason}")),
            None => Ok(()),
        }
    }

    fn reject_unavailable_call(&mut self, expr: &Expr) -> bool {
        let ExprKind::Call { callee, .. } = &expr.kind else { return false };
        let ExprKind::Name(name) = &callee.kind else { return false };
        !self.globals.contains_key(name) && self.usable(name, callee.span).is_err()
    }

    fn draw_call<'e>(&self, expr: &'e Expr) -> Option<(DrawFunction, &'e [Arg])> {
        let ExprKind::Call { callee, args } = &expr.kind else { return None };
        let ExprKind::Name(name) = &callee.kind else { return None };
        if self.globals.contains_key(name) {
            return None;
        }
        DrawFunction::from_name(name).map(|function| (function, args.as_slice()))
    }

    fn top_statement(&mut self, stmt: &'m Stmt) {
        self.statement(stmt, &mut Env::Global, false);
    }

    fn env_values(&self, env: &Env) -> HashMap<String, Value> {
        match env {
            Env::Global => self.globals.clone(),
            Env::Local(frame) => frame.values.clone(),
        }
    }

    fn env_set(&mut self, env: &mut Env, name: String, value: Value) {
        match env {
            Env::Global => {
                self.globals.insert(name, value);
                self.globals_version += 1;
            }
            Env::Local(frame) => {
                frame.values.insert(name, value);
            }
        }
    }

    fn env_restore(&mut self, env: &mut Env, values: HashMap<String, Value>) {
        match env {
            Env::Global => {
                self.globals = values;
                self.globals_version += 1;
            }
            Env::Local(frame) => frame.values = values,
        }
    }

    fn assign(&mut self, target: &Ident, result: Check<Value>, env: &mut Env) {
        let global = matches!(env, Env::Global);
        let bound = result.unwrap_or(Value::Poison);
        if let Value::Expr(id) = bound
            && global
        {
            self.steps_at(target.span, &[(Some(&target.name), id)]);
        }
        if global {
            self.assigned_lines.insert(target.name.clone(), target.span.start.line);
        }
        self.env_set(env, target.name.clone(), bound);
    }

    fn unpack(&mut self, targets: &[Ident], values: &[Expr], env: &mut Env) {
        let global = matches!(env, Env::Global);
        let usable: Vec<bool> = targets.iter().map(|target| !global || self.check_target(target).is_ok()).collect();
        let results: Vec<Check<Value>> = if values.len() == targets.len() {
            targets
                .iter()
                .zip(values)
                .map(|(target, value)| {
                    if global {
                        self.assign_target = Some((target.name.clone(), value.span));
                    }
                    let result = self.eval(value, env.locals());
                    self.assign_target = None;
                    result
                })
                .collect()
        } else {
            match self.split(targets, values, env.locals()) {
                Ok(parts) => parts.into_iter().map(Ok).collect(),
                Err(Fail) => targets.iter().map(|_| Err(Fail)).collect(),
            }
        };
        for ((target, result), usable) in targets.iter().zip(results).zip(&usable) {
            if *usable {
                self.assign(target, result, env);
            }
        }
        if global {
            let steps: Vec<(Option<&str>, ExprId)> = targets
                .iter()
                .enumerate()
                .filter(|&(at, target)| usable[at] && !targets[at + 1..].iter().any(|later| later.name == target.name))
                .filter_map(|(_, target)| match self.globals.get(&target.name) {
                    Some(&Value::Expr(id)) => Some((Some(target.name.as_str()), id)),
                    _ => None,
                })
                .collect();
            if !steps.is_empty() {
                self.steps_at(targets[0].span, &steps);
            }
        }
    }

    fn split(&mut self, targets: &[Ident], values: &[Expr], locals: Option<&Locals>) -> Check<Vec<Value>> {
        let count = targets.len();
        let at = targets[0].span.to(values[values.len() - 1].span);
        let [value] = values else {
            for value in values {
                let _ = self.eval(value, locals);
            }
            return self.fail(at, Category::Invalid, format!("이름은 {count}개인데 값은 {}개입니다. `a, b = 5, 20`처럼 수를 맞추세요.", values.len()));
        };
        let call = unwrapped(value);
        if let ExprKind::Call { callee, args } = &call.kind
            && let ExprKind::Name(name) = &callee.kind
            && self.lookup(name, callee.span, locals)?.is_none()
            && let Some(bundle) = builtins::bundle(name)
        {
            self.usable(name, callee.span)?;
            let evaluated = self.evaluate_args(args, locals);
            let signature = builtins::signature(bundle.outputs[0].name()).expect("묶음의 함수는 서명표에 있다");
            let (ids, ty) = self.builtin_ids(signature, bundle.name, evaluated, call.span)?;
            if bundle.outputs.len() != count {
                return self.fail(at, Category::Invalid, format!("{} 값 {}개를 돌려주는데 이름은 {count}개입니다. `{}`처럼 받으세요.", topic(name), bundle.outputs.len(), bundle.example));
            }
            return bundle.outputs.iter().map(|&output| self.builtin_node(output, ty, ids.clone(), call.span)).collect();
        }
        self.eval(value, locals)?;
        self.fail(at, Category::Invalid, "값 하나는 여러 이름에 나눠 담을 수 없습니다. `a, b = 5, 20`처럼 값을 나란히 쓰거나 `선, 신호, 막대 = macd(close)`처럼 여러 값을 돌려주는 함수를 받으세요.")
    }

    fn update(&mut self, target: &Ident, op: BinaryOp, value: &Expr, locals: Option<&Locals>) -> Check<Value> {
        let (name, symbol) = (&target.name, format!("{}=", op.symbol()));
        let right = self.eval_expr(value, locals);
        let Some(current) = self.lookup(name, target.span, locals)? else {
            return self.fail(target.span, Category::Invalid, format!("{} 값이 없어 `{symbol}`를 쓸 수 없습니다. 먼저 `{name} = 0`처럼 대입하세요.", topic(name)));
        };
        let left = self.as_expr(current, target.span)?;
        let right = right?;
        let left_ty = self.graph.ty(left);
        if !left_ty.is_numeric() {
            let kind = left_ty.korean();
            return self.fail(target.span, Category::Invalid, format!("{} {kind}{} `{symbol}`를 쓸 수 없습니다. `{name} = 1 if {name} else 0`처럼 숫자로 바꾼 뒤 쓰세요.", topic(name), particle(kind, "이라", "라")));
        }
        let right_ty = self.graph.ty(right);
        if !right_ty.is_numeric() {
            let text = self.snippet(value.span);
            return self.fail(value.span, Category::Invalid, format!("`{symbol}`의 오른쪽은 숫자여야 하는데 {}(`{text}`)입니다. `{name} {symbol} 1 if {text} else 0`처럼 숫자로 바꿔 쓰세요.", right_ty.korean()));
        }
        if op == BinaryOp::Div && self.graph.constant_bounds(right).is_some_and(|b| b.contains(&0.0)) {
            return self.fail(value.span, Category::Invalid, format!("0으로 나눌 수 없습니다. `{name} /= 2`처럼 0이 아닌 값을 쓰세요."));
        }
        let ty = Ty::numeric_of(left_ty.is_series() || right_ty.is_series());
        self.add(Node::Arith(op, left, right), ty, target.span.to(value.span)).map(Value::Expr)
    }

    fn statement(&mut self, stmt: &'m Stmt, env: &mut Env, nested: bool) {
        match &stmt.kind {
            StmtKind::Assign { target, value } => {
                let global = matches!(env, Env::Global);
                let target_ok = !global || self.check_target(target).is_ok();
                if global {
                    self.assign_target = Some((target.name.clone(), value.span));
                }
                let result = self.eval(value, env.locals());
                self.assign_target = None;
                if target_ok {
                    self.assign(target, result, env);
                }
            }
            StmtKind::Unpack { targets, values } => self.unpack(targets, values, env),
            StmtKind::Update { target, op, value } => {
                if matches!(env, Env::Global) && self.check_target(target).is_err() {
                    return;
                }
                let result = self.update(target, *op, value, env.locals());
                self.assign(target, result, env);
            }
            StmtKind::Expr(expr) if matches!(env, Env::Global) => {
                if self.reject_unavailable_call(expr) {
                    return;
                }
                if self.in_bars && (is_strategy_call(expr) || self.draw_call(expr).is_some()) {
                    self.report(expr.span, Category::Invalid, "`for … in bars:` 묶음 안에서는 주문·설정·그리기 함수를 부를 수 없습니다. 값은 묶음 안에서 계산하고 호출은 묶음 뒤에서 하세요.");
                    return;
                }
                if let Some(branching) = self.conditional
                    && (is_strategy_call(expr) || self.draw_call(expr).is_some())
                {
                    let message = match branching {
                        Branching::Param => self.mode.call_in_param_branch(),
                        Branching::Bar => self.mode.call_in_bar_branch(),
                    };
                    self.report(expr.span, Category::Invalid, message);
                    return;
                }
                self.expression_statement(expr);
            }
            StmtKind::Def(def) if !nested => self.def_statement(def),
            StmtKind::Def(_) => self.report(stmt.span, Category::OutsideSubset, "`for`·`if` 안에서 함수를 만드는 문법은 전략 코드에서 쓰지 않습니다. 함수는 맨 바깥에서 만드세요."),
            StmtKind::Return(_) if matches!(env, Env::Global) => self.report(stmt.span, Category::Syntax, "함수 밖에서 `return`을 쓸 수 없습니다."),
            StmtKind::For { var, iter, body } => self.for_statement(var, iter, body, env),
            StmtKind::If { branches, otherwise } => self.if_statement(stmt.span, branches, otherwise.as_deref(), env),
            StmtKind::Expr(_) | StmtKind::Return(_) => {}
        }
    }

    fn steps_at(&mut self, span: Span, values: &[(Option<&str>, ExprId)]) {
        let line = span.start.line;
        self.steps.retain(|(at, _), _| *at != line);
        self.steps.extend(values.iter().enumerate().map(|(order, &(name, value))| ((line, order), Step { line, name: name.map(str::to_string), value })));
    }

    fn range_values(&mut self, iter: &Expr, locals: Option<&Locals>) -> Check<Vec<f64>> {
        let ExprKind::Call { callee, args } = &iter.kind else {
            return self.fail(iter.span, Category::OutsideSubset, NOT_A_RANGE);
        };
        if !matches!(&callee.kind, ExprKind::Name(name) if name == "range") {
            return self.fail(iter.span, Category::OutsideSubset, NOT_A_RANGE);
        }
        if args.is_empty() || args.len() > 3 || args.iter().any(|a| a.name.is_some()) {
            return self.fail(iter.span, Category::Invalid, "`range`는 위치 인수 1~3개(`range(끝)`, `range(시작, 끝)`, `range(시작, 끝, 간격)`)를 받습니다.");
        }
        let mut numbers = Vec::with_capacity(args.len());
        for arg in args {
            let id = self.eval_expr(&arg.value, locals)?;
            if self.graph.ty(id) != Ty::Number || self.graph.depends_on_param(id) {
                return self.fail(arg.value.span, Category::Invalid, "`range`의 인수는 `param`이 아닌 상수여야 합니다. 반복 횟수는 컴파일 때 정해집니다.");
            }
            match self.graph.constant(id) {
                Some(v) if v.fract() == 0.0 && v.is_finite() => numbers.push(v),
                _ => return self.fail(arg.value.span, Category::Invalid, "`range`의 인수는 정수여야 합니다."),
            }
        }
        let (start, stop, step) = match numbers.as_slice() {
            [stop] => (0.0, *stop, 1.0),
            [start, stop] => (*start, *stop, 1.0),
            [start, stop, step] => (*start, *stop, *step),
            _ => unreachable!("인수 수를 위에서 막았다"),
        };
        if step == 0.0 {
            return self.fail(iter.span, Category::Invalid, "`range`의 간격은 0일 수 없습니다.");
        }
        let count = if step > 0.0 { ((stop - start) / step).ceil().max(0.0) } else { ((start - stop) / -step).ceil().max(0.0) };
        if self.unrolled as f64 + count > limits::FOR_UNROLLED as f64 {
            return self.fail(iter.span, Category::Limit, format!("한도를 넘었습니다: `for` 펼친 횟수 합 {} / {}", grouped((self.unrolled as f64 + count) as u64), limits::FOR_UNROLLED));
        }
        self.unrolled += count as usize;
        Ok((0..count as usize).map(|k| start + step * k as f64).collect())
    }

    fn for_statement(&mut self, var: &Ident, iter: &Expr, body: &'m [Stmt], env: &mut Env) {
        if self.check_target(var).is_err() {
            return;
        }
        if over_bars(iter) {
            return self.bar_loop(var, iter.span, body, env);
        }
        let Ok(values) = self.range_values(iter, env.locals()) else { return };
        for value in values {
            let Ok(id) = self.number(value, var.span) else { return };
            self.env_set(env, var.name.clone(), Value::Expr(id));
            let before = self.diagnostics.len();
            self.block(body, env);
            if self.diagnostics.len() > before {
                return;
            }
        }
    }

    fn block(&mut self, stmts: &'m [Stmt], env: &mut Env) {
        self.block_depth += 1;
        for stmt in stmts {
            self.statement(stmt, env, true);
        }
        self.block_depth -= 1;
    }

    fn bound<'e>(&'e self, env: &'e Env, name: &str) -> Option<&'e Value> {
        match env {
            Env::Global => self.globals.get(name),
            Env::Local(frame) => frame.values.get(name),
        }
    }

    fn bar_loop(&mut self, var: &Ident, iter: Span, body: &'m [Stmt], env: &mut Env) {
        let head = var.span.to(iter);
        if self.in_bars {
            return self.report(head, Category::Invalid, "`for … in bars:` 안에서는 `for … in bars:`를 다시 쓸 수 없습니다. 함수로 불러도 같습니다.");
        }
        if self.block_depth > 0 {
            return self.report(head, Category::Invalid, "`for … in bars:`는 `if`나 `for` 안에 쓸 수 없습니다. 맨 바깥이나 함수 본문 바로 아래에 쓰세요.");
        }
        let mut targets = Vec::new();
        first_targets(body, &mut targets);
        if let Some(target) = targets.iter().find(|target| target.name == var.name) {
            return self.report(target.span, Category::Invalid, format!("{} 봉을 하나씩 도는 이름이라 값을 줄 수 없습니다. 다른 이름을 쓰세요.", topic(&var.name)));
        }
        targets.retain(|target| !reserved(&target.name) && !target.name.starts_with("__"));
        let states = self.carry(&targets, env);
        let counter = self.bound(env, &var.name).cloned();
        self.env_set(env, var.name.clone(), Value::BarCounter);
        let before = self.diagnostics.len();
        self.in_bars = true;
        for stmt in body {
            self.statement(stmt, env, true);
        }
        self.in_bars = false;
        if let Some(value) = counter {
            self.env_set(env, var.name.clone(), value);
        }
        let lowered = if self.diagnostics.len() > before { Err(Fail) } else { self.lower(&targets, &states, head, env) };
        if lowered.is_err() {
            for target in &targets {
                self.env_set(env, target.name.clone(), Value::Poison);
            }
            let graph = &self.graph;
            self.steps.retain(|_, step| !graph.holds(step.value));
        }
    }

    fn carry(&mut self, targets: &[&Ident], env: &mut Env) -> Vec<(String, Carried)> {
        let mut states = Vec::new();
        for target in targets {
            let value = match self.bound(env, &target.name).cloned() {
                Some(Value::Expr(init)) => self.hold(target, init).map_or(Value::Poison, |held| {
                    states.push((target.name.clone(), Carried { held, init, end: held }));
                    Value::Expr(held)
                }),
                Some(Value::Poison) => Value::Poison,
                _ => Value::NoStart,
            };
            self.env_set(env, target.name.clone(), value);
        }
        states
    }

    fn hold(&mut self, target: &Ident, init: ExprId) -> Check<ExprId> {
        if self.frame.is_some() && self.graph.frame(init) == Frame::Base {
            return self.fail(target.span, Category::Invalid, self.outside_series());
        }
        let ty = if self.graph.ty(init).is_boolean() { Ty::Condition } else { Ty::Series };
        match self.graph.held(&target.name, ty, self.frame) {
            Ok(held) => Ok(held),
            Err(full) => self.graph_full(full, target.span),
        }
    }

    fn lower(&mut self, targets: &[&Ident], states: &[(String, Carried)], span: Span, env: &mut Env) -> Check<()> {
        let mut carried = Vec::with_capacity(states.len());
        for (name, state) in states {
            let at = targets.iter().find(|target| target.name == *name).map_or(span, |target| target.span);
            let Some(Value::Expr(end)) = self.bound(env, name).cloned() else {
                return self.fail(at, Category::Invalid, format!("{} 묶음 앞과 같은 종류의 값을 담아야 합니다. 숫자나 참거짓을 대입하세요.", topic(name)));
            };
            let (first, last) = (self.graph.ty(state.held), self.graph.ty(end));
            if first.is_boolean() != last.is_boolean() {
                let (first, last) = if first.is_boolean() { ("참거짓", "숫자") } else { ("숫자", "참거짓") };
                return self.fail(at, Category::Invalid, format!("{} 묶음 앞에서는 {first}인데 묶음 안에서 {last}{} 바뀝니다. 같은 종류의 값을 대입하세요.", topic(name), toward(last)));
            }
            carried.push(Carried { end, ..*state });
        }
        let values: Vec<(String, Option<Value>)> = targets.iter().map(|target| (target.name.clone(), self.bound(env, &target.name).cloned())).collect();
        let steps: Vec<((u32, usize), ExprId)> = self.steps.iter().filter(|(_, step)| self.graph.holds(step.value)).map(|(&at, step)| (at, step.value)).collect();
        let lowered = Lowering::new(&mut self.graph, self.frame, carried).and_then(|mut lowering| {
            let mut bound = Vec::with_capacity(values.len());
            for (name, value) in values {
                let value = match (states.iter().position(|(state, _)| *state == name), value) {
                    (Some(at), _) => Value::Expr(lowering.column(at)),
                    (None, Some(Value::Expr(id))) => Value::Expr(lowering.value(id)?),
                    (None, Some(Value::NoStart) | None) => Value::Partial,
                    (None, Some(other)) => other,
                };
                bound.push((name, value));
            }
            let steps = steps.into_iter().map(|(at, id)| lowering.value(id).map(|id| (at, id))).collect::<Result<Vec<_>, _>>()?;
            Ok((bound, steps))
        });
        let (bound, steps) = match lowered {
            Ok(lowered) => lowered,
            Err(full) => return self.graph_full(full, span),
        };
        for (name, value) in bound {
            self.env_set(env, name, value);
        }
        for (at, value) in steps {
            if let Some(step) = self.steps.get_mut(&at) {
                step.value = value;
            }
        }
        Ok(())
    }

    fn if_statement(&mut self, span: Span, branches: &'m [Branch], otherwise: Option<&'m [Stmt]>, env: &mut Env) {
        let mut tests = Vec::with_capacity(branches.len());
        let mut branching = Branching::Param;
        for branch in branches {
            let Ok(id) = self.eval_expr(&branch.test, env.locals()) else { return };
            let ty = self.graph.ty(id);
            if !ty.is_boolean() {
                let text = self.snippet(branch.test.span);
                self.report(branch.test.span, Category::Invalid, format!("`if` 문장의 조건은 참거짓이어야 하는데 {}(`{text}`)입니다. `close > open`처럼 견줘서 쓰세요.", ty.korean()));
                return;
            }
            if ty.is_series() {
                branching = Branching::Bar;
            }
            tests.push(id);
        }
        if branching == Branching::Param && !tests.iter().any(|&id| self.graph.depends_on_param(id)) {
            let chosen = tests.iter().position(|&id| self.graph.constant(id).is_some_and(|v| v != 0.0));
            let body: &'m [Stmt] = match chosen {
                Some(at) => &branches[at].body,
                None => otherwise.unwrap_or(&[]),
            };
            self.block(body, env);
            return;
        }
        let outside = self.conditional;
        self.conditional = outside.max(Some(branching));
        let base = self.env_values(env);
        let mut outcomes = Vec::with_capacity(branches.len());
        for branch in branches {
            self.env_restore(env, base.clone());
            self.block(&branch.body, env);
            outcomes.push(self.env_values(env));
        }
        self.env_restore(env, base.clone());
        self.block(otherwise.unwrap_or(&[]), env);
        let mut merged = self.env_values(env);
        for (test, outcome) in tests.iter().zip(outcomes).rev() {
            let merge = Merge { span, test: *test, branching, base: &base, branches, otherwise };
            merged = self.merge_branch(merge, outcome, merged);
        }
        self.env_restore(env, merged);
        self.conditional = outside;
    }

    fn merge_branch(&mut self, merge: Merge, then: HashMap<String, Value>, otherwise: HashMap<String, Value>) -> HashMap<String, Value> {
        let mut names: Vec<&String> = then.keys().chain(otherwise.keys()).collect();
        names.sort();
        names.dedup();
        let mut merged = HashMap::with_capacity(names.len());
        for name in names {
            let value = match (then.get(name), otherwise.get(name)) {
                (Some(a), Some(b)) if a == b => a.clone(),
                (Some(Value::NoStart), _) | (_, Some(Value::NoStart)) => Value::NoStart,
                (Some(Value::Partial), _) | (_, Some(Value::Partial)) => Value::Partial,
                (Some(Value::Unassigned), _) | (_, Some(Value::Unassigned)) => Value::Unassigned,
                (Some(Value::Poison), _) | (_, Some(Value::Poison)) => Value::Poison,
                (Some(Value::Expr(a)), Some(Value::Expr(b))) => self.merge_values(&merge, name, *a, *b),
                (Some(_), Some(_)) => {
                    self.report(merge.span, Category::Invalid, format!("{} `if`의 갈래마다 다른 종류의 값이라 합칠 수 없습니다. 모든 갈래에서 같은 종류의 값을 `{name} = …`로 대입하세요.", topic(name)));
                    Value::Poison
                }
                _ if merge.only_a_loop_variable(name) => Value::Unassigned,
                _ => {
                    let cause = match merge.branching {
                        Branching::Param => "`param`에 따라 갈리는",
                        Branching::Bar => "봉마다 갈리는",
                    };
                    self.report(merge.span, Category::Invalid, format!("{} {cause} `if`의 일부 갈래에서만 대입됩니다. 모든 갈래에서 대입하거나 `if` 앞에서 먼저 대입하세요.", topic(name)));
                    Value::Poison
                }
            };
            merged.insert(name.clone(), value);
        }
        merged
    }

    fn merge_values(&mut self, merge: &Merge, name: &str, then: ExprId, otherwise: ExprId) -> Value {
        let (tt, ot) = (self.graph.ty(then), self.graph.ty(otherwise));
        if tt.is_numeric() != ot.is_numeric() {
            self.report(merge.span, Category::Invalid, format!("{} `if`의 갈래마다 {}{} {}{} 달라 합칠 수 없습니다. 참거짓은 `{name} = 1 if 조건 else 0`처럼 숫자로 바꿔 형을 맞추세요.", topic(name), tt.korean(), particle(tt.korean(), "과", "와"), ot.korean(), toward(ot.korean())));
            return Value::Poison;
        }
        let base = match merge.base.get(name) {
            Some(&Value::Expr(base)) if merge.branching == Branching::Bar => Some(base),
            _ => None,
        };
        let merged = match base.and_then(|base| self.shared_step(base, then, otherwise)) {
            Some(step) => self.step_once(merge, step),
            None => self.select(merge.test, then, otherwise, merge.span),
        };
        merged.map_or(Value::Poison, Value::Expr)
    }

    fn shared_step(&self, base: ExprId, then: ExprId, otherwise: ExprId) -> Option<SharedStep> {
        let taken = |id: ExprId| match *self.graph.node(id) {
            _ if id == base => Some(None),
            Node::Arith(op @ (BinaryOp::Add | BinaryOp::Sub | BinaryOp::Mul | BinaryOp::Div), held, by) if held == base => Some(Some((op, by))),
            _ => None,
        };
        let (then, otherwise) = (taken(then)?, taken(otherwise)?);
        let op = match (then.map(|(op, _)| op), otherwise.map(|(op, _)| op)) {
            (Some(op), None) | (None, Some(op)) => op,
            (Some(a), Some(b)) if a == b => a,
            (Some(BinaryOp::Add | BinaryOp::Sub), Some(BinaryOp::Add | BinaryOp::Sub)) => BinaryOp::Add,
            _ => return None,
        };
        Some(SharedStep { base, op, then, otherwise })
    }

    fn step_once(&mut self, merge: &Merge, step: SharedStep) -> Check<ExprId> {
        let then = self.amount(step.op, step.then, merge.span)?;
        let otherwise = self.amount(step.op, step.otherwise, merge.span)?;
        let by = self.select(merge.test, then, otherwise, merge.span)?;
        self.add(Node::Arith(step.op, step.base, by), Ty::Series, merge.span)
    }

    fn amount(&mut self, op: BinaryOp, taken: Option<(BinaryOp, ExprId)>, span: Span) -> Check<ExprId> {
        match (taken, op) {
            (Some((own, by)), _) if own == op => Ok(by),
            (Some((_, by)), _) => self.negated(by, span),
            (None, BinaryOp::Add) => {
                let zero = self.number(0.0, span)?;
                self.negated(zero, span)
            }
            (None, BinaryOp::Sub) => self.number(0.0, span),
            (None, _) => self.number(1.0, span),
        }
    }

    fn negated(&mut self, id: ExprId, span: Span) -> Check<ExprId> {
        self.add(Node::Neg(id), self.graph.ty(id), span)
    }

    fn select(&mut self, test: ExprId, then: ExprId, otherwise: ExprId, span: Span) -> Check<ExprId> {
        let (ct, tt, ot) = (self.graph.ty(test), self.graph.ty(then), self.graph.ty(otherwise));
        let series = ct.is_series() || tt.is_series() || ot.is_series();
        let ty = if tt.is_numeric() && ot.is_numeric() {
            Ty::numeric_of(series)
        } else if tt.is_boolean() && ot.is_boolean() {
            Ty::boolean_of(series)
        } else {
            return self.fail(span, Category::Invalid, format!("조건식의 두 값은 형이 같아야 하는데 {}{} {}입니다.", tt.korean(), particle(tt.korean(), "과", "와"), ot.korean()));
        };
        self.add(Node::Select { test, then, otherwise }, ty, span)
    }

    fn expression_statement(&mut self, expr: &Expr) {
        if let Some((function, args)) = self.draw_call(expr) {
            let _ = match function {
                DrawFunction::Mark => self.indicator_mark(args, expr.span),
                DrawFunction::Fill => self.indicator_fill(args, expr.span),
                DrawFunction::Background => self.indicator_paint(PaintKind::Background, args, expr.span),
                DrawFunction::BarColor => self.indicator_paint(PaintKind::BarColor, args, expr.span),
                DrawFunction::Number => self.indicator_number(args, expr.span),
                DrawFunction::Alert => self.indicator_alert(args, expr.span),
            };
            return;
        }
        if let ExprKind::Call { callee, args } = &expr.kind
            && let ExprKind::Name(name) = &callee.kind
            && let Some(function) = StrategyFunction::from_name(name)
        {
            if function == StrategyFunction::Buy {
                self.required_written = true;
            }
            let _ = match (self.mode, function) {
                (Mode::Indicator, StrategyFunction::Plot) => self.indicator_plot(args, expr.span),
                _ => self.strategy_call(function, args, expr.span),
            };
            return;
        }
        if matches!(expr.kind, ExprKind::Str { .. }) {
            self.report(expr.span, Category::OutsideSubset, "문자열 설명(docstring)은 전략 코드에서 쓰지 않습니다. `#` 주석을 쓰세요.");
            return;
        }
        if self.eval(expr, None).is_ok() {
            self.report(expr.span, Category::Invalid, self.mode.unused_result());
        }
    }

    fn def_statement(&mut self, def: &'m Def) {
        let name = &def.name;
        let mut usable = true;
        if name.name.starts_with("__") || reserved(&name.name) {
            usable = false;
            let _ = self.check_target(name);
        }
        for param in &def.params {
            if param.name.name.starts_with("__") {
                usable = false;
                self.report(param.name.span, Category::Blocked(Blocked::Escape), "`__`로 시작하는 이름은 쓸 수 없습니다.");
            } else if reserved(&param.name.name) {
                usable = false;
                self.report(param.name.span, Category::Invalid, format!("{} 내장 이름이라 매개변수 이름으로 쓸 수 없습니다.", topic(&param.name.name)));
            }
        }
        let last = def.body.len().saturating_sub(1);
        let mut has_return = false;
        for (i, stmt) in def.body.iter().enumerate() {
            match &stmt.kind {
                StmtKind::Return(_) if i == last => has_return = true,
                StmtKind::Return(_) => {
                    usable = false;
                    self.report(def.body[i + 1].span, Category::Invalid, "`return` 뒤의 문장은 실행되지 않습니다. `return`은 함수 끝에 하나만 씁니다.");
                }
                StmtKind::Assign { .. } | StmtKind::Update { .. } | StmtKind::Unpack { .. } => usable &= self.check_targets(stmt),
                StmtKind::Expr(expr) => {
                    usable = false;
                    self.refuse_in_def(expr);
                }
                StmtKind::Def(_) => {
                    usable = false;
                    self.report(stmt.span, Category::OutsideSubset, "함수 안에 함수를 만드는 문법은 전략 코드에서 쓰지 않습니다.");
                }
                StmtKind::For { iter, body, .. } if over_bars(iter) => {
                    usable &= self.check_targets(stmt);
                    usable &= self.nested_def_block(body);
                }
                StmtKind::For { .. } | StmtKind::If { .. } => {
                    if !self.nested_def_block(std::slice::from_ref(stmt)) {
                        usable = false;
                    }
                }
            }
        }
        if !has_return && usable {
            usable = false;
            self.report(name.span, Category::Invalid, format!("{}에 `return`이 없습니다. 함수는 값을 `return`으로 돌려줘야 합니다.", format_args!("`{}`", name.name)));
        }
        let mut defaults = Vec::new();
        for param in &def.params {
            match &param.default {
                Some(expr) => match self.eval(expr, None) {
                    Ok(v) => defaults.push(Some(v)),
                    Err(Fail) => {
                        usable = false;
                        defaults.push(None);
                    }
                },
                None => defaults.push(None),
            }
        }
        if self.recursive.contains(&name.name) {
            usable = false;
        }
        let index = self.defs.len();
        self.defs.push(DefInfo { def, defaults, assigned: assigned_names(def), usable });
        if !name.name.starts_with("__") && !reserved(&name.name) {
            self.globals.insert(name.name.clone(), Value::Function(index));
            self.globals_version += 1;
        }
    }

    fn refuse_in_def(&mut self, expr: &Expr) {
        if self.reject_unavailable_call(expr) {
            return;
        }
        match &expr.kind {
            ExprKind::Call { callee, .. } if is_strategy_call(expr) || self.draw_call(expr).is_some() => {
                let callee_name = match &callee.kind {
                    ExprKind::Name(n) => n.clone(),
                    _ => String::new(),
                };
                self.report(expr.span, Category::Invalid, format!("함수 안에서는 {} 부를 수 없습니다. 바깥에서 부르세요.", object(&callee_name)));
            }
            ExprKind::Str { .. } => self.report(expr.span, Category::OutsideSubset, "문자열 설명(docstring)은 전략 코드에서 쓰지 않습니다. `#` 주석을 쓰세요."),
            _ => self.report(expr.span, Category::Invalid, "결과를 쓰지 않는 식입니다. 변수에 대입하거나 `return`으로 돌려주세요."),
        }
    }

    fn nested_def_block(&mut self, stmts: &[Stmt]) -> bool {
        let mut usable = true;
        for stmt in stmts {
            match &stmt.kind {
                StmtKind::Assign { .. } | StmtKind::Update { .. } | StmtKind::Unpack { .. } => usable &= self.check_targets(stmt),
                StmtKind::For { iter, body, .. } => {
                    if over_bars(iter) {
                        usable = false;
                        self.report(iter.span, Category::Invalid, "`for … in bars:`는 `if`나 `for` 안에 쓸 수 없습니다. 맨 바깥이나 함수 본문 바로 아래에 쓰세요.");
                    }
                    usable &= self.check_targets(stmt);
                    usable &= self.nested_def_block(body);
                }
                StmtKind::If { branches, otherwise } => {
                    for branch in branches {
                        usable &= self.nested_def_block(&branch.body);
                    }
                    if let Some(body) = otherwise {
                        usable &= self.nested_def_block(body);
                    }
                }
                StmtKind::Return(_) => {
                    usable = false;
                    self.report(stmt.span, Category::Invalid, "`return`은 함수 끝에 하나만 씁니다. `for`·`if` 안에서는 값을 변수에 대입하세요.");
                }
                StmtKind::Expr(expr) => {
                    usable = false;
                    self.refuse_in_def(expr);
                }
                StmtKind::Def(_) => {
                    usable = false;
                    self.report(stmt.span, Category::OutsideSubset, "함수 안에 함수를 만드는 문법은 전략 코드에서 쓰지 않습니다.");
                }
            }
        }
        usable
    }

    fn lookup(&mut self, name: &str, span: Span, locals: Option<&Locals>) -> Check<Option<Value>> {
        let mut found = None;
        if let Some(locals) = locals {
            found = locals.values.get(name);
            if found.is_none() && locals.assigned.contains(name) {
                return self.fail(span, Category::Invalid, format!("{} 대입하기 전에 썼습니다.", object(name)));
            }
        }
        match found.or_else(|| self.globals.get(name)).cloned() {
            Some(Value::BarCounter) => self.fail(span, Category::Invalid, format!("{} 봉을 하나씩 도는 이름이라 값이 없습니다. `close`처럼 계열을 바로 쓰세요.", topic(name))),
            Some(Value::NoStart) => self.fail(span, Category::Invalid, format!("{} 처음 값이 없습니다. 묶음 앞에서 `{name} = na`나 `{name} = False`처럼 먼저 대입하세요.", topic(name))),
            Some(Value::Partial) => self.fail(span, Category::Invalid, format!("{} `for … in bars:` 묶음의 일부 갈래에서만 대입돼 값이 없는 봉이 있습니다. 묶음 앞에서 `{name} = 0`이나 `{name} = False`처럼 먼저 대입하세요.", topic(name))),
            Some(Value::Unassigned) => self.fail(span, Category::Invalid, format!("{} `if`의 일부 갈래에서만 도는 `for`의 변수라 값이 없을 수 있습니다. `if` 앞에서 `{name} = 0`처럼 먼저 대입하세요.", topic(name))),
            value => Ok(value),
        }
    }

    fn unknown_name(&mut self, name: &str, span: Span, locals: Option<&Locals>) -> Check<Value> {
        let mut candidates: Vec<String> = SeriesField::ALL.iter().map(|f| f.name().to_string()).collect();
        candidates.extend(builtins::Builtin::all().map(|b| b.name().to_string()));
        candidates.extend(builtins::PRICE_AVERAGES.iter().map(|a| a.name.to_string()));
        candidates.extend(builtins::bundle_only_names().map(str::to_string));
        candidates.extend(StrategyFunction::ALL.iter().map(|f| f.name().to_string()));
        candidates.extend(DrawFunction::ALL.iter().map(|f| f.name().to_string()));
        candidates.extend([builtins::PARAM.to_string(), builtins::SIZE_EQUAL.to_string(), builtins::SYMBOL.to_string(), "True".to_string(), "False".to_string()]);
        candidates.retain(|c| self.mode.unavailable(c).is_none());
        candidates.extend(self.globals.keys().cloned());
        if let Some(locals) = locals {
            candidates.extend(locals.values.keys().cloned());
        }
        let best = candidates
            .iter()
            .filter(|c| c.as_str() != name)
            .map(|c| (edit_distance(name, c), c))
            .filter(|(d, c)| *d <= 2 && *d < c.chars().count() && *d < name.chars().count())
            .min_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
        let message = match best {
            Some((_, guess)) => format!("{} 이름이 없습니다. {} 뜻했나요?", naming(name), object(guess)),
            None => format!("{} 이름이 없습니다.", naming(name)),
        };
        self.fail(span, Category::Invalid, message)
    }

    fn whole_bundle(&mut self, bundle: &builtins::Bundle, span: Span) -> Check<Value> {
        let outputs = bundle.outputs.iter().map(|b| format!("`{}`", b.name())).collect::<Vec<_>>().join("·");
        self.fail(span, Category::Invalid, format!("{} 값 {}개를 돌려줍니다. `{}`처럼 받거나 {outputs}를 따로 부르세요.", topic(bundle.name), bundle.outputs.len(), bundle.example))
    }

    fn series_node(&mut self, field: SeriesField, span: Span) -> Check<ExprId> {
        let node = match self.frame {
            Some(feed) => Node::SeriesIn(field, feed),
            None => Node::Series(field),
        };
        self.add(node, Ty::Series, span)
    }

    fn price_average(&mut self, average: &builtins::PriceAverage, span: Span) -> Check<Value> {
        let mut total = self.series_node(average.fields[0], span)?;
        for &field in &average.fields[1..] {
            let next = self.series_node(field, span)?;
            total = self.add(Node::Arith(BinaryOp::Add, total, next), Ty::Series, span)?;
        }
        let count = self.number(average.fields.len() as f64, span)?;
        self.add(Node::Arith(BinaryOp::Div, total, count), Ty::Series, span).map(Value::Expr)
    }

    fn resolve_name(&mut self, name: &str, span: Span, locals: Option<&Locals>) -> Check<Value> {
        if name.starts_with("__") {
            return self.fail(span, Category::Blocked(Blocked::Escape), "`__`로 시작하는 이름은 쓸 수 없습니다.");
        }
        if let Some(value) = self.lookup(name, span, locals)? {
            return Ok(value);
        }
        self.usable(name, span)?;
        if name == builtins::NA {
            let missing = self.number(f64::NAN, span)?;
            return self.add(Node::Each(missing, self.frame), Ty::Series, span).map(Value::Expr);
        }
        if let Some(field) = SeriesField::from_name(name) {
            if let Some(feed) = self.frame
                && self.mode == Mode::Indicator
                && !matches!(field, SeriesField::Open | SeriesField::High | SeriesField::Low | SeriesField::Close | SeriesField::Volume | SeriesField::Value)
            {
                let function = match feed {
                    Feed::Period(_) | Feed::Forming(_) => builtins::TF,
                    Feed::Symbol(_) => builtins::SYMBOL,
                };
                return self.fail(span, Category::Invalid, format!("`{function}` 안에서는 시가·고가·저가·종가·거래량·거래대금만 읽습니다. {} `{function}` 밖에서 쓰세요.", topic(name)));
            }
            return self.series_node(field, span).map(Value::Expr);
        }
        if let Some(average) = builtins::price_average(name) {
            return self.price_average(average, span);
        }
        if builtins::BLOCKED_CALLS.contains(&name) {
            return self.fail(span, Category::Blocked(Blocked::Escape), format!("{} 쓸 수 없습니다. 전략 코드는 파일·네트워크에 닿거나 다른 코드를 실행할 수 없습니다.", topic(name)));
        }
        if let Some(bundle) = builtins::bundle(name) {
            return self.whole_bundle(bundle, span);
        }
        if language_name(name) {
            return self.fail(span, Category::Invalid, format!("{} 함수입니다. `{name}(…)`처럼 부르세요.", topic(name)));
        }
        self.unknown_name(name, span, locals)
    }

    fn eval(&mut self, expr: &Expr, locals: Option<&Locals>) -> Check<Value> {
        let span = expr.span;
        match &expr.kind {
            ExprKind::Number { value, .. } => self.number(*value, span).map(Value::Expr),
            ExprKind::Bool(b) => self.add(Node::Bool(*b), Ty::Bool, span).map(Value::Expr),
            ExprKind::Str { value, .. } => Ok(Value::Text(value.clone())),
            ExprKind::Name(name) => self.resolve_name(name, span, locals),
            ExprKind::Paren(inner) => self.eval(inner, locals),
            ExprKind::Unary { op, operand } => {
                let value = self.eval(operand, locals)?;
                let id = self.as_expr(value, operand.span)?;
                match op {
                    UnaryOp::Not => {
                        let ty = self.expect_boolean(id, operand.span, "`not`의 대상")?;
                        self.add(Node::Not(id), ty, span).map(Value::Expr)
                    }
                    UnaryOp::Neg => {
                        let ty = self.expect_numeric(id, operand.span, "`-`의 대상")?;
                        self.add(Node::Neg(id), ty, span).map(Value::Expr)
                    }
                    UnaryOp::Pos => {
                        self.expect_numeric(id, operand.span, "`+`의 대상")?;
                        Ok(Value::Expr(id))
                    }
                }
            }
            ExprKind::Binary { op, left, right } => {
                let (l, r) = (self.eval_expr(left, locals), self.eval_expr(right, locals));
                let (l, r) = (l?, r?);
                let symbol = op.symbol();
                let (lt, rt) = (self.expect_numeric(l, left.span, &format!("`{symbol}`의 왼쪽")), self.expect_numeric(r, right.span, &format!("`{symbol}`의 오른쪽")));
                let (lt, rt) = (lt?, rt?);
                if matches!(op, BinaryOp::Div | BinaryOp::FloorDiv | BinaryOp::Mod) && self.graph.constant_bounds(r).is_some_and(|b| b.contains(&0.0)) {
                    return self.fail(right.span, Category::Invalid, "0으로 나눌 수 없습니다.");
                }
                let ty = Ty::numeric_of(lt.is_series() || rt.is_series());
                self.add(Node::Arith(*op, l, r), ty, span).map(Value::Expr)
            }
            ExprKind::Logic { op, left, right } => {
                let (l, r) = (self.eval_expr(left, locals), self.eval_expr(right, locals));
                let (l, r) = (l?, r?);
                let word = op.symbol();
                let (lt, rt) = (self.expect_boolean(l, left.span, &format!("`{word}`의 왼쪽")), self.expect_boolean(r, right.span, &format!("`{word}`의 오른쪽")));
                let (lt, rt) = (lt?, rt?);
                let ty = Ty::boolean_of(lt.is_series() || rt.is_series());
                let node = match op {
                    LogicOp::And => Node::And(l, r),
                    LogicOp::Or => Node::Or(l, r),
                };
                self.add(node, ty, span).map(Value::Expr)
            }
            ExprKind::Compare { left, rest } => {
                let first = self.eval_expr(left, locals);
                let others: Vec<Check<ExprId>> = rest.iter().map(|(_, e)| self.eval_expr(e, locals)).collect();
                let mut previous = (first?, left.span);
                let mut combined: Option<ExprId> = None;
                let mut failed = false;
                for ((op, operand), value) in rest.iter().zip(others) {
                    let Ok(value) = value else {
                        failed = true;
                        continue;
                    };
                    match self.compare(*op, previous, (value, operand.span), span) {
                        Ok(id) => {
                            combined = Some(match combined {
                                None => id,
                                Some(acc) => {
                                    let ty = Ty::boolean_of(self.graph.ty(acc).is_series() || self.graph.ty(id).is_series());
                                    self.add(Node::And(acc, id), ty, span)?
                                }
                            });
                        }
                        Err(Fail) => failed = true,
                    }
                    previous = (value, operand.span);
                }
                match combined {
                    Some(id) if !failed => Ok(Value::Expr(id)),
                    _ => Err(Fail),
                }
            }
            ExprKind::Conditional { then, test, otherwise } => {
                let (t, c, o) = (self.eval_expr(then, locals), self.eval_expr(test, locals), self.eval_expr(otherwise, locals));
                let (t, c, o) = (t?, c?, o?);
                self.expect_boolean(c, test.span, "조건식의 조건")?;
                self.select(c, t, o, span).map(Value::Expr)
            }
            ExprKind::Attribute { name, .. } => {
                if name.name == "shift" {
                    self.fail(span, Category::Invalid, "`.shift`는 `x.shift(1)`처럼 불러야 합니다.")
                } else {
                    self.fail(name.span, Category::Blocked(Blocked::Escape), format!("속성 접근 {} 쓸 수 없습니다. `.shift(n)`만 받습니다.", topic(&format!(".{}", name.name))))
                }
            }
            ExprKind::Call { callee, args } => self.call(callee, args, span, locals),
            ExprKind::Subscript { value, index } => self.subscript(value, index, span, locals),
        }
    }

    fn subscript(&mut self, value: &Expr, index: &Expr, span: Span, locals: Option<&Locals>) -> Check<Value> {
        let (held, lag) = (self.eval(value, locals), self.eval(index, locals));
        let written = if value.span.start.line == value.span.end.line { self.snippet(value.span) } else { "x".to_string() };
        let held = held.and_then(|held| self.as_expr(held, value.span));
        let lag = lag.and_then(|lag| match lag {
            Value::Text(_) => self.fail(index.span, Category::Invalid, format!("`{written}[…]`의 봉 수는 숫자여야 하는데 문자열입니다. `{written}[1]`처럼 씁니다.")),
            other => self.as_expr(other, index.span),
        });
        let held = held.and_then(|id| {
            let ty = self.graph.ty(id);
            if ty.is_numeric() {
                return Ok(id);
            }
            self.fail(value.span, Category::Invalid, format!("`[ ]` 앞은 숫자여야 하는데 {}(`{written}`)입니다. 조건의 지난 값은 `(1 if {written} else 0)[1] > 0`처럼 씁니다.", ty.korean()))
        });
        let lag = lag.and_then(|id| {
            let ty = self.graph.ty(id);
            if ty != Ty::Number {
                let text = self.snippet(index.span);
                return self.fail(index.span, Category::Invalid, format!("`{written}[…]`의 봉 수는 숫자여야 하는데 {}(`{text}`)입니다. `{written}[1]`처럼 씁니다.", ty.korean()));
            }
            self.lag(id, index.span, Some(&written)).map(|()| id)
        });
        let ids = vec![held?, lag?];
        self.builtin_node(builtins::Builtin::Shift, Ty::Series, ids, span)
    }

    fn compare(&mut self, op: CompareOp, (a, a_span): (ExprId, Span), (b, b_span): (ExprId, Span), span: Span) -> Check<ExprId> {
        let (at, bt) = (self.graph.ty(a), self.graph.ty(b));
        let symbol = op.symbol();
        let both_bool = at.is_boolean() && bt.is_boolean() && matches!(op, CompareOp::Eq | CompareOp::Ne);
        if !both_bool {
            let (x, y) = (self.expect_numeric(a, a_span, &format!("`{symbol}`의 왼쪽")), self.expect_numeric(b, b_span, &format!("`{symbol}`의 오른쪽")));
            x?;
            y?;
        }
        let ty = Ty::boolean_of(at.is_series() || bt.is_series());
        self.add(Node::Compare(op, a, b), ty, span)
    }

    fn eval_expr(&mut self, expr: &Expr, locals: Option<&Locals>) -> Check<ExprId> {
        let value = self.eval(expr, locals)?;
        self.as_expr(value, expr.span)
    }

    fn as_expr(&mut self, value: Value, span: Span) -> Check<ExprId> {
        match value {
            Value::Expr(id) => Ok(id),
            Value::Poison | Value::Unassigned | Value::BarCounter | Value::NoStart | Value::Partial => Err(Fail),
            Value::Text(_) => self.fail(span, Category::OutsideSubset, "문자열 연산은 전략 코드에서 쓰지 않습니다. 문자열은 `label=` 같은 정해진 인수에만 씁니다."),
            Value::Sizing(_) => self.fail(span, Category::Invalid, "`size_equal()`·`size_risk()`·`size_volatility()`는 `buy`의 `size=` 인수에만 씁니다."),
            Value::Function(index) => {
                let name = self.defs[index].def.name.name.clone();
                self.fail(span, Category::Invalid, format!("함수 {} 값으로 쓸 수 없습니다. `{name}(…)`처럼 부르세요.", topic(&name)))
            }
        }
    }

    fn expect_numeric(&mut self, id: ExprId, span: Span, what: &str) -> Check<Ty> {
        let ty = self.graph.ty(id);
        if ty.is_numeric() {
            return Ok(ty);
        }
        let text = self.snippet(span);
        self.fail(span, Category::Invalid, format!("{} 숫자여야 하는데 {}(`{text}`)입니다.", topic_phrase(what), ty.korean()))
    }

    fn expect_boolean(&mut self, id: ExprId, span: Span, what: &str) -> Check<Ty> {
        let ty = self.graph.ty(id);
        if ty.is_boolean() {
            return Ok(ty);
        }
        let text = self.snippet(span);
        self.fail(span, Category::Invalid, format!("{} 참거짓이어야 하는데 {}(`{text}`)입니다.", topic_phrase(what), ty.korean()))
    }

    fn evaluate_args(&mut self, args: &[Arg], locals: Option<&Locals>) -> Vec<Evaluated> {
        args.iter().map(|arg| Evaluated { name: arg.name.clone(), value: self.eval(&arg.value, locals), span: arg.value.span }).collect()
    }

    fn bind(&mut self, function: &str, names: &[&'static str], positional: usize, evaluated: Vec<Evaluated>, span: Span) -> Check<Vec<Option<(Value, Span)>>> {
        let mut slots: Vec<Option<(Value, Span)>> = vec![None; names.len()];
        let mut failed = false;
        let given_positional = evaluated.iter().filter(|e| e.name.is_none()).count();
        if given_positional > positional {
            failed = true;
            if positional == 0 {
                let first = names.first().copied().unwrap_or("x");
                self.report(span, Category::Invalid, format!("{} 이름 있는 인수로만 받습니다: `{function}({first}=…)`", topic(function)));
            } else {
                self.report(span, Category::Invalid, format!("{} 위치 인수 {positional}개를 받는데 {given_positional}개가 왔습니다.", topic(function)));
            }
        }
        for (i, item) in evaluated.into_iter().enumerate() {
            let value = match item.value {
                Ok(v) => v,
                Err(Fail) => {
                    failed = true;
                    continue;
                }
            };
            let slot = match &item.name {
                None if i < positional.min(names.len()) => i,
                None => continue,
                Some(name) => match names.iter().position(|n| *n == name.name) {
                    Some(at) => at,
                    None => {
                        failed = true;
                        let accepted = names.iter().map(|n| format!("`{n}`")).collect::<Vec<_>>().join(", ");
                        let accepted = if accepted.is_empty() { "없음".to_string() } else { accepted };
                        self.report(name.span, Category::Invalid, format!("`{function}`에는 {} 인수가 없습니다. 받는 인수: {accepted}", naming(&name.name)));
                        continue;
                    }
                },
            };
            if slots[slot].is_some() {
                failed = true;
                let at = item.name.as_ref().map_or(item.span, |n| n.span);
                self.report(at, Category::Invalid, format!("`{}` 인수를 두 번 줬습니다.", names[slot]));
                continue;
            }
            slots[slot] = Some((value, item.span));
        }
        if failed { Err(Fail) } else { Ok(slots) }
    }

    fn call(&mut self, callee: &Expr, args: &[Arg], span: Span, locals: Option<&Locals>) -> Check<Value> {
        match &callee.kind {
            ExprKind::Attribute { value, name } => {
                if name.name != "shift" {
                    return self.fail(name.span, Category::Blocked(Blocked::Escape), format!("속성 접근 {} 쓸 수 없습니다. `.shift(n)`만 받습니다.", topic(&format!(".{}", name.name))));
                }
                let receiver = self.eval(value, locals);
                let evaluated = self.evaluate_args(args, locals);
                let receiver = receiver?;
                let mut all = vec![Evaluated { name: None, value: Ok(receiver), span: value.span }];
                all.extend(evaluated);
                let given = all.iter().filter(|e| e.name.is_none()).count();
                if given > 2 {
                    return self.fail(span, Category::Invalid, format!("`.shift`는 인수 1개를 받는데 {}개가 왔습니다.", given - 1));
                }
                self.builtin_call(builtins::shift_signature(), all, span)
            }
            ExprKind::Name(name) => {
                if name.starts_with("__") {
                    return self.fail(callee.span, Category::Blocked(Blocked::Escape), "`__`로 시작하는 이름은 쓸 수 없습니다.");
                }
                if let Some(value) = self.lookup(name, callee.span, locals)? {
                    return match value {
                        Value::Function(index) => self.call_def(index, args, span, locals),
                        Value::Poison => {
                            let _ = self.evaluate_args(args, locals);
                            Err(Fail)
                        }
                        _ => self.fail(callee.span, Category::Invalid, format!("{} 함수가 아니라 부를 수 없습니다. 지난 값은 `{name}[1]`로 씁니다.", topic(name))),
                    };
                }
                self.usable(name, callee.span)?;
                if name == "open" {
                    return self.fail(callee.span, Category::Blocked(Blocked::Escape), "`open()`은 쓸 수 없습니다. 전략 코드는 파일·네트워크에 닿거나 다른 코드를 실행할 수 없습니다. 시가는 괄호 없이 `open`으로, 지난 시가는 `open[1]`로 씁니다.");
                }
                if builtins::BLOCKED_CALLS.contains(&name.as_str()) {
                    return self.fail(callee.span, Category::Blocked(Blocked::Escape), format!("{} 쓸 수 없습니다. 전략 코드는 파일·네트워크에 닿거나 다른 코드를 실행할 수 없습니다.", topic(name)));
                }
                if name == builtins::NA {
                    return self.fail(callee.span, Category::Invalid, "`na`는 값이 없다는 뜻의 값이라 부를 수 없습니다. 괄호 없이 씁니다.");
                }
                if name == builtins::PARAM {
                    return self.param_call(args, span, locals);
                }
                if name == builtins::TF {
                    return self.tf_call(args, span, locals);
                }
                if name == builtins::SYMBOL {
                    return self.symbol_call(args, span, locals);
                }
                if name == builtins::SIZE_EQUAL {
                    let evaluated = self.evaluate_args(args, locals);
                    self.bind(name, &[], 0, evaluated, span)?;
                    return Ok(Value::Sizing(Sizing::Equal));
                }
                if name == builtins::SIZE_RISK {
                    let evaluated = self.evaluate_args(args, locals);
                    let slots = self.bind(name, &["risk_pct", "per_share_risk"], 2, evaluated, span)?;
                    let mut slots = slots.into_iter();
                    let pct = self.required_value(name, slots.next().flatten(), "risk_pct", span)?;
                    let per_share = self.required_value(name, slots.next().flatten(), "per_share_risk", span)?;
                    let pct = self.as_expr(pct.0, pct.1).and_then(|id| self.number_in(id, pct.1, "`size_risk`의 `risk_pct`", Range::open_low(0.0, 100.0)).map(|_| id))?;
                    let per_share = self.as_expr(per_share.0, per_share.1).and_then(|id| self.expect_numeric(id, per_share.1, "`size_risk`의 `per_share_risk`").map(|_| id))?;
                    return Ok(Value::Sizing(Sizing::Risk { pct, per_share }));
                }
                if name == builtins::SIZE_VOLATILITY {
                    let evaluated = self.evaluate_args(args, locals);
                    let slots = self.bind(name, &["target"], 1, evaluated, span)?;
                    let target = match slots.into_iter().next().flatten() {
                        None => self.number(15.0, span)?,
                        Some((value, arg_span)) => self.as_expr(value, arg_span).and_then(|id| self.number_in(id, arg_span, "`size_volatility`의 `target`", Range::open_low(0.0, 1000.0)).map(|_| id))?,
                    };
                    let close = self.add(Node::Series(SeriesField::Close), Ty::Series, span)?;
                    let one = self.number(1.0, span)?;
                    let returns = self.add(Node::Call(builtins::Builtin::PctChange, vec![close, one]), Ty::Series, span)?;
                    let bars = self.number(builtins::VOLATILITY_BARS, span)?;
                    let volatility = self.add(Node::Call(builtins::Builtin::Stdev, vec![returns, bars]), Ty::Series, span)?;
                    return Ok(Value::Sizing(Sizing::Volatility { target, volatility }));
                }
                if let Some(signature) = builtins::signature(name) {
                    let evaluated = self.evaluate_args(args, locals);
                    return self.builtin_call(signature, evaluated, span);
                }
                if let Some(bundle) = builtins::bundle(name) {
                    let _ = self.evaluate_args(args, locals);
                    return self.whole_bundle(bundle, callee.span);
                }
                if StrategyFunction::from_name(name).is_some() || DrawFunction::from_name(name).is_some() {
                    return self.fail(callee.span, Category::Invalid, format!("{} 값을 돌려주지 않으므로 식 안에 쓸 수 없습니다. 한 줄에 따로 쓰세요.", topic(name)));
                }
                if SeriesField::from_name(name).is_some() || builtins::price_average(name).is_some() {
                    return self.fail(callee.span, Category::Invalid, format!("{} 계열이라 부를 수 없습니다. 괄호 없이 씁니다. 지난 값은 `{name}[1]`로 씁니다.", topic(name)));
                }
                if name == "range" {
                    return self.fail(callee.span, Category::Invalid, "`range`는 `for … in range(상수)`에서만 씁니다.");
                }
                self.unknown_name(name, callee.span, locals)
            }
            _ => {
                let _ = self.eval(callee, locals);
                self.fail(callee.span, Category::Invalid, "부를 수 없는 식입니다.")
            }
        }
    }

    fn tf_call(&mut self, args: &[Arg], span: Span, locals: Option<&Locals>) -> Check<Value> {
        match self.frame {
            Some(Feed::Period(_) | Feed::Forming(_)) => return self.fail(span, Category::Invalid, "`tf` 안에 `tf`를 다시 쓸 수 없습니다."),
            Some(Feed::Symbol(_)) => return self.fail(span, Category::Invalid, "`symbol` 안에는 `tf`를 쓸 수 없습니다."),
            None => {}
        }
        let (named, rest): (Vec<&Arg>, Vec<&Arg>) = args.iter().partition(|arg| arg.name.as_ref().is_some_and(|name| name.name == CURRENT));
        if let [_, again, ..] = named[..] {
            return self.fail(again.value.span, Category::Invalid, "`current` 인수를 두 번 줬습니다.");
        }
        if self.mode == Mode::Strategy && named.is_empty() && rest.len() == 3 && rest.iter().all(|arg| arg.name.is_none()) {
            return self.fail(rest[2].value.span, Category::Invalid, "`current`는 `current=True`처럼 이름을 적어 씁니다.");
        }
        let (period_arg, x_arg) = self.feed_args("tf", ["period", "x"], "`tf`는 `tf(\"1W\", 식)`처럼 봉 주기와 식을 받습니다.", &rest, span)?;
        let code = match self.eval(&period_arg.value, locals)? {
            Value::Text(code) => code,
            _ => return self.fail(period_arg.value.span, Category::Invalid, "`tf`의 봉 주기는 `\"1W\"` 같은 문자열이어야 합니다."),
        };
        let period = self.tf_period(&code, period_arg.value.span)?;
        let feed = match named.first() {
            Some(current) if self.current_flag(current, period)? => Feed::Forming(period),
            _ => Feed::Period(period),
        };
        let value = self.read_from(feed, x_arg, span, locals)?;
        if matches!(value, Value::Expr(id) if matches!(self.graph.node(id), Node::Read(..))) {
            self.tf_calls.push(TfCall { feed, writes_current: !named.is_empty(), at: span });
        }
        Ok(value)
    }

    fn current_flag(&mut self, arg: &Arg, period: Period) -> Check<bool> {
        let ExprKind::Bool(current) = unwrapped(&arg.value).kind else {
            return self.fail(arg.value.span, Category::Invalid, "`current`에는 `True`나 `False`를 그대로 씁니다.");
        };
        if self.mode == Mode::Indicator {
            return self.fail(arg.value.span, Category::Invalid, "`current`는 백테스트에서만 씁니다. 지표의 `tf`는 끝난 긴 봉만 봅니다.");
        }
        if !matches!(period, Period::Week | Period::Month) {
            return self.fail(arg.value.span, Category::Invalid, format!("`current`는 `tf`의 봉 주기가 \"1W\"·\"1M\"일 때만 씁니다: \"{}\"", period.code()));
        }
        Ok(current)
    }

    fn tf_period(&mut self, code: &str, span: Span) -> Check<Period> {
        let found = Period::ALL.into_iter().chain(Period::MINUTES).find(|p| p.code() == code);
        match (self.mode, found) {
            (_, Some(period)) if !period.is_minute() => Ok(period),
            (Mode::Indicator, Some(period)) if period != Period::Minute1 => Ok(period),
            (Mode::Strategy, Some(_)) => self.fail(span, Category::Invalid, MINUTE_TF_IN_STRATEGY),
            (Mode::Indicator, _) => self.fail(span, Category::Invalid, format!("`tf`의 봉 주기는 \"1D\"·\"1W\"·\"1M\"·\"1Q\"·\"1Y\"나 분봉 \"3m\"·\"5m\"·\"10m\"·\"15m\"·\"30m\"·\"60m\" 가운데 하나입니다: \"{code}\"")),
            (Mode::Strategy, None) => self.fail(span, Category::Invalid, format!("`tf`의 봉 주기는 \"1W\"·\"1M\"·\"1Q\"·\"1Y\" 가운데 하나입니다: \"{code}\"")),
        }
    }

    fn symbol_call(&mut self, args: &[Arg], span: Span, locals: Option<&Locals>) -> Check<Value> {
        match self.frame {
            Some(Feed::Period(_) | Feed::Forming(_)) => return self.fail(span, Category::Invalid, "`tf` 안에는 `symbol`을 쓸 수 없습니다."),
            Some(Feed::Symbol(_)) => return self.fail(span, Category::Invalid, "`symbol` 안에 `symbol`을 다시 쓸 수 없습니다."),
            None => {}
        }
        let (code_arg, x_arg) = self.feed_args("symbol", ["code", "x"], "`symbol`은 `symbol(\"005930\", close)`처럼 종목 코드와 식을 받습니다.", &args.iter().collect::<Vec<_>>(), span)?;
        let code = match self.eval(&code_arg.value, locals)? {
            Value::Text(code) => code,
            Value::Poison => return Err(Fail),
            _ => return self.fail(code_arg.value.span, Category::Invalid, "`symbol`의 종목 코드는 `\"005930\"` 같은 문자열이어야 합니다."),
        };
        let Some(ticker) = Ticker::parse(&code) else {
            return self.fail(code_arg.value.span, Category::Invalid, format!("`symbol`의 종목 코드는 숫자와 영문 대문자 6자입니다: \"{code}\". `symbol(\"005930\", close)`처럼 씁니다."));
        };
        if !self.symbols.contains(&ticker) {
            if self.symbols.len() >= limits::SYMBOLS {
                return self.fail(span, Category::Limit, format!("한도를 넘었습니다: `symbol`의 서로 다른 종목 수 {} / {}", self.symbols.len() + 1, limits::SYMBOLS));
            }
            self.symbols.push(ticker);
        }
        self.read_from(Feed::Symbol(ticker), x_arg, span, locals)
    }

    fn feed_args<'a>(&mut self, function: &str, names: [&str; 2], usage: &str, args: &[&'a Arg], span: Span) -> Check<(&'a Arg, &'a Arg)> {
        let mut slots: [Option<&Arg>; 2] = [None, None];
        let mut position = 0;
        for &arg in args {
            let at = match &arg.name {
                None => {
                    position += 1;
                    position - 1
                }
                Some(name) => match names.iter().position(|n| *n == name.name) {
                    Some(at) => at,
                    None => return self.fail(name.span, Category::Invalid, format!("`{function}`에는 {} 인수가 없습니다. 받는 인수: `{}`, `{}`", naming(&name.name), names[0], names[1])),
                },
            };
            if at >= 2 {
                return self.fail(span, Category::Invalid, format!("`{function}`{} 인수 2개를 받는데 {}개가 왔습니다.", particle(function, "은", "는"), args.len()));
            }
            if slots[at].replace(arg).is_some() {
                return self.fail(arg.value.span, Category::Invalid, format!("`{}` 인수를 두 번 줬습니다.", names[at]));
            }
        }
        match slots {
            [Some(first), Some(x)] => Ok((first, x)),
            _ => self.fail(span, Category::Invalid, usage),
        }
    }

    fn read_from(&mut self, feed: Feed, x: &Arg, span: Span, locals: Option<&Locals>) -> Check<Value> {
        self.frame = Some(feed);
        let inner = self.eval_expr(&x.value, locals).and_then(|inner| match self.graph.frame(inner) {
            _ if self.graph.holds(inner) => self.fail(x.value.span, Category::Invalid, carried_into(feed)),
            Frame::Base => self.fail(x.value.span, Category::Invalid, self.outside_series()),
            frame => Ok((inner, frame)),
        });
        self.frame = None;
        let (inner, frame) = inner?;
        if frame == Frame::Free {
            return Ok(Value::Expr(inner));
        }
        let ty = self.graph.ty(inner);
        self.add(Node::Read(feed, inner), ty, span).map(Value::Expr)
    }

    fn check_minute_strategy(&mut self) {
        let Some((period, span)) = self.actions.iter().find_map(|a| match &a.action {
            Action::Strategy { period, .. } if period.is_minute() => Some((*period, self.period_span.unwrap_or(a.span))),
            _ => None,
        }) else {
            return;
        };
        let code = period.code();
        let tf_spans: Vec<Span> = std::mem::take(&mut self.tf_calls).into_iter().map(|call| call.at).collect();
        for at in tf_spans {
            self.report(at, Category::NotYet, format!("분봉 전략(`{code}`)의 `tf`는 아직 지원하지 않는 기능입니다."));
        }
        let mut blocked: Vec<(Span, String)> = Vec::new();
        for a in &self.actions {
            match &a.action {
                Action::Universe { .. } => blocked.push((a.span, format!("분봉 전략(`{code}`)은 고른 종목으로만 돌아 `universe`는 쓸 수 없습니다."))),
                Action::Rebalance { .. } => blocked.push((a.span, format!("분봉 전략(`{code}`)의 `rebalance`는 아직 지원하지 않는 기능입니다."))),
                action => {
                    if action.exprs().into_iter().any(|id| self.graph.depends_on_cross(id)) {
                        blocked.push((a.span, format!("분봉 전략(`{code}`)의 `rank_top`·`rank_pct`는 아직 지원하지 않는 기능입니다.")));
                    }
                }
            }
        }
        for i in 0..self.graph.len() {
            if let Node::Series(field) = self.graph.node(self.graph.id_at(i))
                && field.is_market()
            {
                blocked.push((span, format!("분봉 전략(`{code}`)에서는 `{}` 같은 시장 계열을 쓸 수 없습니다. 일봉 이상에서만 계산합니다.", field.name())));
                break;
            }
        }
        for (at, message) in blocked {
            self.report(at, Category::NotYet, message);
        }
    }

    fn check_fill_times(&mut self) {
        let minute = self.actions.iter().find_map(|a| match &a.action {
            Action::Strategy { period, .. } if period.is_minute() => Some(*period),
            _ => None,
        });
        let rebalances = self.actions.iter().any(|a| matches!(a.action, Action::Rebalance { .. }));
        let at_close: Vec<Span> = self.buy_at_close.into_iter().chain(self.time_stop_at_close.as_ref().map(|stop| stop.at)).collect();
        for at in at_close {
            if let Some(period) = minute {
                self.report(at, Category::NotYet, format!("분봉 전략(`{}`)의 종가 체결(`at=\"close\"`)은 아직 지원하지 않는 기능입니다.", period.code()));
            } else if rebalances {
                self.report(at, Category::Invalid, "`rebalance`는 주기 마지막 봉에 정해 다음 봉 시가에 바꿔 담으므로 `at=\"close\"`를 함께 쓸 수 없습니다.");
            }
        }
        if self.buy_at_close.is_some()
            && let Some(stop) = &self.time_stop_at_close
            && self.graph.constant_bounds(stop.bars).is_some_and(|bounds| bounds.into_iter().any(|bars| bars < 1.0))
        {
            self.report(stop.bars_span, Category::Invalid, "신호일 종가에 사면 산 봉의 종가에 팔 수 없습니다. `time_stop`의 `bars`는 1 이상이어야 합니다.");
        }
    }

    fn fill_at(&mut self, function: StrategyFunction, slot: Option<(Value, Span)>, span: Span) -> Check<(FillAt, Span)> {
        let name = function.name();
        match slot {
            None => Ok((FillAt::Open, span)),
            Some((Value::Text(code), at_span)) => match FillAt::ALL.into_iter().find(|at| at.code() == code) {
                Some(at) => Ok((at, at_span)),
                None => self.fail(at_span, Category::Invalid, format!("`{name}`의 `at`은 \"open\"·\"close\" 가운데 하나입니다: \"{code}\"")),
            },
            Some((Value::Poison, _)) => Err(Fail),
            Some((_, at_span)) => self.fail(at_span, Category::Invalid, format!("`{name}`의 `at`은 \"open\"이나 \"close\"입니다.")),
        }
    }

    fn check_tf_periods(&mut self) {
        let base = self.actions.iter().find_map(|a| if let Action::Strategy { period, .. } = &a.action { Some(*period) } else { None }).unwrap_or(Period::Day);
        let rank = |p: Period| Period::ALL.iter().position(|q| *q == p).unwrap_or(0);
        for TfCall { feed, writes_current, at: span } in std::mem::take(&mut self.tf_calls) {
            let (Feed::Period(period) | Feed::Forming(period)) = feed else {
                continue;
            };
            if writes_current && base != Period::Day {
                self.report(span, Category::Invalid, format!("`current`는 일봉 전략에서만 씁니다. 전략 봉 주기가 \"{}\"입니다.", base.code()));
            } else if rank(period) <= rank(base) {
                self.report(span, Category::Invalid, format!("`tf`의 봉 주기 \"{}\"{} 전략 봉 주기 \"{}\"보다 길어야 합니다.", period.code(), particle(period.code(), "은", "는"), base.code()));
            }
        }
    }

    fn integer_in(&mut self, id: ExprId, span: Span, what: &str, low: f64, high: f64) -> Check<()> {
        let Some(bounds) = self.graph.constant_bounds(id) else {
            return self.fail(span, Category::Invalid, format!("{} 컴파일 때 값을 알 수 있는 숫자여야 합니다.", topic_phrase(what)));
        };
        for value in bounds {
            if value.fract() != 0.0 || value < low || value > high {
                return self.fail(span, Category::Invalid, format!("{} {} 이상 {} 이하의 정수여야 합니다: {}", topic_phrase(what), number_text(low), number_text(high), number_text(value)));
            }
        }
        Ok(())
    }

    fn number_in(&mut self, id: ExprId, span: Span, what: &str, Range { low, high, low_open }: Range) -> Check<()> {
        if self.graph.ty(id) != Ty::Number {
            let ty = self.graph.ty(id);
            let text = self.snippet(span);
            return self.fail(span, Category::Invalid, format!("{} 숫자여야 하는데 {}(`{text}`)입니다.", topic_phrase(what), ty.korean()));
        }
        let Some(bounds) = self.graph.constant_bounds(id) else {
            return self.fail(span, Category::Invalid, format!("{} 컴파일 때 값을 알 수 있는 숫자여야 합니다.", topic_phrase(what)));
        };
        for value in bounds {
            let below = if low_open { value <= low } else { value < low };
            if below || value > high || !value.is_finite() {
                let range = if low_open { format!("{} 초과 {} 이하", number_text(low), number_text(high)) } else { format!("{} 이상 {} 이하", number_text(low), number_text(high)) };
                return self.fail(span, Category::Invalid, format!("{} {range}여야 합니다: {}", topic_phrase(what), number_text(value)));
            }
        }
        Ok(())
    }

    fn builtin_call(&mut self, signature: &Signature, evaluated: Vec<Evaluated>, span: Span) -> Check<Value> {
        if matches!(signature.builtin, builtins::Builtin::Min | builtins::Builtin::Max) && evaluated.iter().filter(|e| e.name.is_none()).count() > 2 {
            return self.folded(signature.builtin, evaluated, span);
        }
        let (ids, ty) = self.builtin_ids(signature, signature.builtin.name(), evaluated, span)?;
        self.builtin_node(signature.builtin, ty, ids, span)
    }

    fn folded(&mut self, builtin: builtins::Builtin, evaluated: Vec<Evaluated>, span: Span) -> Check<Value> {
        let name = builtin.name();
        if let Some(named) = evaluated.iter().find_map(|e| e.name.as_ref()) {
            return self.fail(named.span, Category::Invalid, format!("`{name}`에 값을 셋 이상 줄 때는 이름을 붙이지 않습니다. `{name}(a, b, c)`처럼 쓰세요."));
        }
        let ids: Vec<Check<ExprId>> = evaluated
            .into_iter()
            .enumerate()
            .map(|(at, item)| {
                let id = item.value.and_then(|value| self.as_expr(value, item.span))?;
                let what = match at {
                    0 => format!("`{name}`의 `a`"),
                    1 => format!("`{name}`의 `b`"),
                    _ => format!("`{name}`의 {}번째 값", at + 1),
                };
                self.expect_numeric(id, item.span, &what)?;
                Ok(id)
            })
            .collect();
        let ids = ids.into_iter().collect::<Check<Vec<_>>>()?;
        let mut held = ids[0];
        for &next in &ids[1..] {
            let ty = Ty::numeric_of(self.graph.ty(held).is_series() || self.graph.ty(next).is_series());
            let Value::Expr(folded) = self.builtin_node(builtin, ty, vec![held, next], span)? else { return Err(Fail) };
            held = folded;
        }
        Ok(Value::Expr(held))
    }

    fn builtin_ids(&mut self, signature: &Signature, name: &'static str, evaluated: Vec<Evaluated>, span: Span) -> Check<(Vec<ExprId>, Ty)> {
        let names: Vec<&'static str> = signature.params.iter().map(|p| p.name).collect();
        let given_positional = evaluated.iter().filter(|e| e.name.is_none()).count();
        if given_positional > names.len() {
            return self.fail(span, Category::Invalid, format!("{} 인수 {}개를 받는데 {given_positional}개가 왔습니다.", topic(name), names.len()));
        }
        let slots = self.bind(name, &names, names.len(), evaluated, span)?;
        let mut ids = Vec::with_capacity(slots.len());
        let mut any_series = false;
        let mut failed = false;
        for (spec, slot) in signature.params.iter().zip(slots) {
            let (value, arg_span) = match slot {
                Some(v) => v,
                None => match spec.default {
                    Some(default) => {
                        ids.push(self.number(default, span)?);
                        continue;
                    }
                    None => {
                        failed = true;
                        self.report(span, Category::Invalid, format!("`{name}`에 `{}` 인수가 없습니다.", spec.name));
                        continue;
                    }
                },
            };
            let Ok(id) = self.as_expr(value, arg_span) else {
                failed = true;
                continue;
            };
            let ty = self.graph.ty(id);
            let what = format!("`{name}`의 `{}`", spec.name);
            let ok = match spec.kind {
                ArgKind::Series => self.expect_numeric(id, arg_span, &what).is_ok(),
                ArgKind::Condition => self.expect_boolean(id, arg_span, &what).is_ok(),
                ArgKind::Length | ArgKind::Lag | ArgKind::Number | ArgKind::Rate | ArgKind::Digits => {
                    if ty != Ty::Number {
                        let text = self.snippet(arg_span);
                        self.report(arg_span, Category::Invalid, format!("{} 숫자여야 하는데 {}(`{text}`)이 왔습니다.", topic_phrase(&what), ty.korean()));
                        false
                    } else {
                        match spec.kind {
                            ArgKind::Length => self.integer_in(id, arg_span, &what, 1.0, limits::LENGTH_MAX).is_ok(),
                            ArgKind::Digits => self.integer_in(id, arg_span, &what, 0.0, 10.0).is_ok(),
                            ArgKind::Lag => self.lag(id, arg_span, None).is_ok(),
                            ArgKind::Rate => self.number_in(id, arg_span, &what, Range::closed(0.0, 1.0)).is_ok(),
                            _ => self.number_in(id, arg_span, &what, Range::closed(f64::MIN, f64::MAX)).is_ok(),
                        }
                    }
                }
            };
            if !ok {
                failed = true;
                continue;
            }
            any_series |= ty.is_series();
            ids.push(id);
        }
        if failed {
            return Err(Fail);
        }
        if signature.builtin.is_cross_sectional() {
            if self.frame.is_some() {
                return self.fail(span, Category::Invalid, format!("`tf` 안에서는 {} 쓸 수 없습니다. 횡단면 순위는 전략 봉 주기에서만 냅니다.", object(name)));
            }
            if self.graph.depends_on_cross(ids[0]) {
                return self.fail(span, Category::Invalid, format!("{}의 대상 안에 다른 횡단면 순위를 쓸 수 없습니다.", format_args!("`{name}`")));
            }
            if !self.graph.ty(ids[0]).is_series() {
                return self.fail(span, Category::Invalid, format!("{}의 대상은 종목마다 다른 숫자 계열이어야 합니다.", format_args!("`{name}`")));
            }
        }
        let ty = match signature.returns {
            Returns::Series => Ty::Series,
            Returns::Condition => Ty::Condition,
            Returns::Elementwise => Ty::numeric_of(any_series),
        };
        Ok((ids, ty))
    }

    fn builtin_node(&mut self, builtin: builtins::Builtin, ty: Ty, mut ids: Vec<ExprId>, span: Span) -> Check<Value> {
        if !fold::is_pointwise(builtin) && ids.iter().any(|&id| self.graph.holds(id)) {
            let message = if builtin == builtins::Builtin::Shift {
                "`[ ]`와 `shift`로는 `for … in bars:` 안에서 이어 계산하는 값의 지난 봉을 읽을 수 없습니다. 값을 바꾸기 전에 `이전 = x`처럼 다른 변수에 담아 쓰세요.".to_string()
            } else {
                format!("{} 여러 봉을 보는 함수라 `for … in bars:` 안에서 이어 계산하는 값을 넣을 수 없습니다. 묶음 뒤에서 부르세요.", topic(builtin.name()))
            };
            return self.fail(span, Category::Invalid, message);
        }
        if let Some(feed) = self.frame
            && ty.is_series()
            && ids.iter().all(|&id| self.graph.frame(id) == Frame::Free)
        {
            ids.push(self.add(Node::SeriesIn(SeriesField::Close, feed), Ty::Series, span)?);
        }
        self.add(Node::Call(builtin, ids), ty, span).map(Value::Expr)
    }

    fn lag(&mut self, id: ExprId, span: Span, written: Option<&str>) -> Check<()> {
        let (what, spelled, example) = match written {
            None => ("`shift`의 `n`".to_string(), "`shift`".to_string(), String::new()),
            Some(x) => (format!("`{x}[…]`의 봉 수"), format!("`{x}[…]`"), format!(" `{x}[1]`처럼 씁니다.")),
        };
        let Some(bounds) = self.graph.constant_bounds(id) else {
            return self.fail(span, Category::Invalid, format!("{} 컴파일 때 값을 알 수 있는 숫자여야 합니다.{example}", topic_phrase(&what)));
        };
        if let Some(negative) = bounds.into_iter().find(|v| *v < 0.0) {
            let instead = written.map(|x| format!(" 지난 값은 `{x}[1]`처럼 씁니다.")).unwrap_or_default();
            return self.fail(span, Category::Blocked(Blocked::Lookahead), format!("미래참조입니다. {spelled}의 봉 수는 0 이상이어야 합니다. {} 아직 오지 않은 봉을 봅니다.{instead}{}", topic(&number_text(negative)), self.mode.lookahead_hint()));
        }
        if let Some(bad) = bounds.into_iter().find(|v| v.fract() != 0.0 || *v > limits::LENGTH_MAX) {
            let instead = written.map(|_| format!(".{example}")).unwrap_or_default();
            return self.fail(span, Category::Invalid, format!("{} 0 이상 {} 이하의 정수여야 합니다: {}{instead}", topic_phrase(&what), number_text(limits::LENGTH_MAX), number_text(bad)));
        }
        Ok(())
    }

    fn param_call(&mut self, args: &[Arg], span: Span, locals: Option<&Locals>) -> Check<Value> {
        if self.in_bars {
            let _ = self.evaluate_args(args, locals);
            return self.fail(span, Category::Invalid, "`param`은 `for … in bars:` 안에서 쓸 수 없습니다. 묶음 앞에서 변수에 대입해 쓰세요.");
        }
        if locals.is_some() {
            let _ = self.evaluate_args(args, locals);
            return self.fail(span, Category::Invalid, "`param`은 함수 안에서 쓸 수 없습니다. 바깥에서 변수에 대입한 뒤 함수에 넘기세요.");
        }
        let evaluated = self.evaluate_args(args, locals);
        let names = ["default", "lo", "hi", "step", "label"];
        let slots = self.bind("param", &names, 3, evaluated, span)?;
        let mut numbers = [None; 4];
        let mut failed = false;
        for (i, slot) in slots.iter().take(4).enumerate() {
            let Some((value, arg_span)) = slot.clone() else {
                if i < 3 {
                    failed = true;
                    self.report(span, Category::Invalid, format!("`param`에 `{}` 인수가 없습니다. `param(기본값, 최소, 최대)`로 씁니다.", names[i]));
                }
                continue;
            };
            let Ok(id) = self.as_expr(value, arg_span) else {
                failed = true;
                continue;
            };
            match self.graph.constant_bounds(id) {
                Some([a, b, c]) if self.graph.ty(id) == Ty::Number && a == b && b == c && a.is_finite() => numbers[i] = Some((a, arg_span)),
                _ => {
                    failed = true;
                    self.report(arg_span, Category::Invalid, "`param`의 값은 숫자 상수여야 합니다.");
                }
            }
        }
        let label = match slots[4].clone() {
            Some((Value::Text(text), _)) => Some(text),
            Some((_, label_span)) => {
                failed = true;
                self.report(label_span, Category::Invalid, "`param`의 `label`은 문자열이어야 합니다.");
                None
            }
            None => None,
        };
        if failed {
            return Err(Fail);
        }
        let (Some((default, default_span)), Some((low, _)), Some((high, _))) = (numbers[0], numbers[1], numbers[2]) else { return Err(Fail) };
        let [default_text, low_text, high_text] = [default, low, high].map(number_text);
        if low >= high {
            return self.fail(span, Category::Invalid, format!("`param`의 최소 {low_text}{} 최대 {high_text}보다 작아야 합니다.", particle(&low_text, "은", "는")));
        }
        if default < low || default > high {
            return self.fail(default_span, Category::Invalid, format!("`param`의 기본값 {default_text}{} 최소 {low_text}{} 최대 {high_text} 사이여야 합니다.", particle(&default_text, "은", "는"), particle(&low_text, "과", "와")));
        }
        let step = numbers[3].map(|(s, _)| s);
        if let Some((s, step_span)) = numbers[3]
            && (s <= 0.0 || s > high - low)
        {
            return self.fail(step_span, Category::Invalid, format!("`param`의 `step`은 0보다 크고 {} 이하여야 합니다: {}", number_text(high - low), number_text(s)));
        }
        if self.params.len() >= limits::PARAMS {
            return self.fail(span, Category::Limit, format!("한도를 넘었습니다: `param` 수 {} / {}", self.params.len() + 1, limits::PARAMS));
        }
        let id = ParamId(self.params.len() as u16);
        let name = self.assign_target.as_ref().filter(|(_, s)| *s == span).map(|(n, _)| n.clone());
        let expr = match self.graph.param(id, Bounds { default, low, high }) {
            Ok(e) => e,
            Err(full) => return self.graph_full(full, span),
        };
        self.params.push(Param { id, name, default, low, high, step, label, span, default_span });
        Ok(Value::Expr(expr))
    }

    fn call_def(&mut self, index: usize, args: &[Arg], span: Span, locals: Option<&Locals>) -> Check<Value> {
        let evaluated = self.evaluate_args(args, locals);
        if !self.defs[index].usable {
            return Err(Fail);
        }
        if self.expand_depth >= limits::DEF_DEPTH {
            return self.fail(span, Category::Limit, format!("한도를 넘었습니다: 함수 펼치기 깊이 {} / {}", self.expand_depth + 1, limits::DEF_DEPTH));
        }
        let def = self.defs[index].def;
        let name = def.name.name.clone();
        let param_names: Vec<String> = def.params.iter().map(|p| p.name.name.clone()).collect();
        let given_positional = evaluated.iter().filter(|e| e.name.is_none()).count();
        if given_positional > param_names.len() {
            return self.fail(span, Category::Invalid, format!("{} 인수 {}개를 받는데 {given_positional}개가 왔습니다.", topic(&name), param_names.len()));
        }
        let mut slots: Vec<Option<Value>> = vec![None; param_names.len()];
        let mut failed = false;
        for (i, item) in evaluated.into_iter().enumerate() {
            let value = match item.value {
                Ok(v) => v,
                Err(Fail) => {
                    failed = true;
                    continue;
                }
            };
            let slot = match &item.name {
                None => i,
                Some(arg) => match param_names.iter().position(|n| *n == arg.name) {
                    Some(at) => at,
                    None => {
                        failed = true;
                        self.report(arg.span, Category::Invalid, format!("`{name}`에는 {} 인수가 없습니다.", naming(&arg.name)));
                        continue;
                    }
                },
            };
            if slots[slot].is_some() {
                failed = true;
                self.report(item.span, Category::Invalid, format!("`{}` 인수를 두 번 줬습니다.", param_names[slot]));
                continue;
            }
            slots[slot] = Some(value);
        }
        let mut values = HashMap::new();
        let mut key_values = Vec::with_capacity(param_names.len());
        for (i, slot) in slots.into_iter().enumerate() {
            match slot.or_else(|| self.defs[index].defaults[i].clone()) {
                Some(v) => {
                    key_values.push(v.clone());
                    values.insert(param_names[i].clone(), v);
                }
                None => {
                    failed = true;
                    self.report(span, Category::Invalid, format!("`{name}`에 `{}` 인수가 없습니다.", param_names[i]));
                }
            }
        }
        if failed {
            return Err(Fail);
        }
        let key = (index, self.in_bars, key_values, self.globals_version, self.frame);
        if let Some(done) = self.expansions.get(&key) {
            return match done {
                Value::Poison => Err(Fail),
                other => Ok(other.clone()),
            };
        }
        let mut frame = Locals { values, assigned: self.defs[index].assigned.clone() };
        self.expand_depth += 1;
        let depth = std::mem::take(&mut self.block_depth);
        let mut result = Err(Fail);
        for stmt in &def.body {
            match &stmt.kind {
                StmtKind::Return(value) => {
                    result = self.eval(value, Some(&frame));
                    break;
                }
                _ => self.statement(stmt, &mut Env::Local(&mut frame), true),
            }
        }
        self.block_depth = depth;
        self.expand_depth -= 1;
        self.expansions.insert(key, result.as_ref().map_or(Value::Poison, Clone::clone));
        result
    }

    fn strategy_call(&mut self, function: StrategyFunction, args: &[Arg], span: Span) -> Check<()> {
        if function == StrategyFunction::Plot
            && let Some(color) = args.iter().filter_map(|a| a.name.as_ref()).find(|n| n.name == "color")
        {
            return self.fail(color.span, Category::Invalid, "`color`는 차트에만 그리는 기능이라 백테스트에서는 쓸 수 없습니다. 지표 코드에서 쓰세요.");
        }
        let evaluated = self.evaluate_args(args, None);
        let name = function.name();
        if function.once() && self.seen.contains(&function) {
            return self.fail(span, Category::Invalid, format!("{} 한 번만 쓸 수 있습니다.", topic(name)));
        }
        if function == StrategyFunction::Strategy && self.other_action {
            return self.fail(span, Category::Invalid, "`strategy(…)`는 다른 전략 함수보다 앞에 써야 합니다.");
        }
        let mut slots = self.bind(name, function.params(), function.positional(), evaluated, span)?;
        if function == StrategyFunction::Plot {
            slots[1] = slots[1].take().or_else(|| plotted_name(args));
        }
        let action = self.action(function, slots, span)?;
        self.seen.insert(function);
        if function != StrategyFunction::Strategy {
            self.other_action = true;
        }
        self.expand(&action.exprs(), span)?;
        self.actions.push(ActionAt { action, span });
        Ok(())
    }

    fn expand(&mut self, roots: &[ExprId], span: Span) -> Check<()> {
        let size: u64 = roots.iter().map(|id| self.graph.tree_size(*id)).fold(0, u64::saturating_add);
        self.expanded_nodes = self.expanded_nodes.saturating_add(size);
        if self.expanded_nodes > limits::EXPANDED_NODES {
            return self.fail(span, Category::Limit, format!("한도를 넘었습니다: 펼친 뒤 식 마디 수 {} / {}", grouped(self.expanded_nodes), grouped(limits::EXPANDED_NODES)));
        }
        Ok(())
    }

    fn plot_room(&mut self, taken: usize, span: Span) -> Check<()> {
        if taken >= limits::PLOTS {
            return self.fail(span, Category::Limit, format!("한도를 넘었습니다: `plot` 수 {} / {}", taken + 1, limits::PLOTS));
        }
        Ok(())
    }

    fn plot_label(&mut self, slot: Option<(Value, Span)>, span: Span) -> Check<String> {
        if slot.is_none() {
            return self.fail(span, Category::Invalid, "`plot`에 `label` 인수가 없습니다. 식에는 따로 이름이 없으니 `plot(sma(close, 20), \"20일선\")`처럼 적거나, `이평 = sma(close, 20)`로 담아 `plot(이평)`으로 씁니다.");
        }
        self.label_arg("plot", "plot(sma(close, 20), \"20일선\")", slot, span)
    }

    fn label_arg(&mut self, function: &str, example: &str, slot: Option<(Value, Span)>, span: Span) -> Check<String> {
        match slot {
            Some((Value::Text(text), _)) => Ok(text),
            Some((Value::Poison, _)) => Err(Fail),
            Some((_, arg_span)) => self.fail(arg_span, Category::Invalid, format!("`{function}`의 {} 문자열이어야 합니다.", topic("label"))),
            None => self.fail(span, Category::Invalid, format!("`{function}`에 `label` 인수가 없습니다. `{example}`처럼 씁니다.")),
        }
    }

    fn outputs_taken(&self) -> impl Iterator<Item = (&'static str, &str)> {
        let plots = self.plots.iter().map(|p| ("plot", p.label.as_str()));
        let marks = self.marks.iter().map(|m| ("mark", m.label.as_str()));
        let fills = self.fills.iter().map(|f| ("fill", f.label.as_str()));
        let paints = self.paints.iter().map(|p| (paint_function(p.kind).name(), p.label.as_str()));
        let numbers = self.numbers.iter().map(|n| (DrawFunction::Number.name(), n.label.as_str()));
        plots.chain(marks).chain(fills).chain(paints).chain(numbers)
    }

    fn output_room(&mut self, function: &str, thing: &str, label: &str, span: Span) -> Check<()> {
        self.named(function, thing, label, span)?;
        let holder = self.outputs_taken().find(|(_, taken)| *taken == label).map(|(holder, _)| holder);
        if let Some(holder) = holder {
            let rule = if holder == function { format!("{thing}마다 다른 이름을 쓰세요.") } else { "`plot`·`mark`·`fill`·`background`·`bar_color`·`number`는 서로 다른 이름을 씁니다.".to_string() };
            return self.fail(span, Category::Invalid, format!("`{function}` 이름 \"{label}\"{} 이미 있습니다. {rule}", particle(before_parentheses(label), "이", "가")));
        }
        let taken = self.plots.len() + self.marks.len() + self.fills.len() + self.paints.len() + self.numbers.len();
        if taken >= limits::PLOTS {
            return self.fail(span, Category::Limit, format!("한도를 넘었습니다: `plot`·`mark`·`fill`·`background`·`bar_color`·`number` 수 {} / {}", taken + 1, limits::PLOTS));
        }
        Ok(())
    }

    fn named(&mut self, function: &str, thing: &str, label: &str, span: Span) -> Check<()> {
        if label.trim().is_empty() {
            return self.fail(span, Category::Invalid, format!("`{function}`의 이름이 비었습니다. {} 알아볼 이름을 적으세요.", object_word(thing)));
        }
        Ok(())
    }

    fn alert_room(&mut self, label: &str, span: Span) -> Check<()> {
        self.named("alert", "알림", label, span)?;
        if self.alerts.iter().any(|a| a.label == label) {
            return self.fail(span, Category::Invalid, format!("`alert` 이름 \"{label}\"{} 이미 있습니다. 알림마다 다른 이름을 쓰세요.", particle(before_parentheses(label), "이", "가")));
        }
        if self.alerts.len() >= limits::ALERTS {
            return self.fail(span, Category::Limit, format!("한도를 넘었습니다: `alert` 수 {} / {}", self.alerts.len() + 1, limits::ALERTS));
        }
        Ok(())
    }

    fn output_value(&mut self, function: &str, name: &str, slot: Option<(Value, Span)>, boolean: bool, span: Span) -> Check<ExprId> {
        let (value, arg_span) = self.required_value(function, slot, name, span)?;
        let id = self.as_expr(value, arg_span)?;
        let what = format!("`{function}`의 `{name}`");
        if boolean {
            self.expect_boolean(id, arg_span, &what)?;
        } else {
            self.expect_numeric(id, arg_span, &what)?;
        }
        Ok(id)
    }

    fn draw_slots(&mut self, function: DrawFunction, args: &[Arg], span: Span) -> Check<Vec<Option<(Value, Span)>>> {
        let evaluated = self.evaluate_args(args, None);
        self.bind(function.name(), function.params(), function.positional(), evaluated, span)
    }

    fn indicator_mark(&mut self, args: &[Arg], span: Span) -> Check<()> {
        let mut slots = self.draw_slots(DrawFunction::Mark, args, span)?.into_iter();
        let mut next = move || slots.next().flatten();
        let (when_slot, label_slot, at_slot) = (next(), next(), next());
        let when = self.output_value("mark", "c", when_slot, true, span);
        let label = self.label_arg("mark", "mark(cross_up(close, sma(close, 20)), \"돌파\")", label_slot, span);
        let at = self.mark_side("mark", MarkAt::Below, at_slot);
        let (when, label, at) = (when?, label?, at?);
        self.output_room("mark", "표시", &label, span)?;
        self.expand(&[when], span)?;
        self.marks.push(Mark { when, label, at, span });
        self.steps_at(span, &[(None, when)]);
        Ok(())
    }

    fn mark_side(&mut self, function: &str, default: MarkAt, slot: Option<(Value, Span)>) -> Check<MarkAt> {
        match slot {
            None => Ok(default),
            Some((Value::Poison, _)) => Err(Fail),
            Some((Value::Text(text), arg_span)) => match MarkAt::ALL.into_iter().find(|side| side.wire() == text) {
                Some(side) => Ok(side),
                None => self.fail(arg_span, Category::Invalid, format!("`{function}`의 `at`은 \"above\"나 \"below\"입니다: \"{text}\"")),
            },
            Some((_, arg_span)) => self.fail(arg_span, Category::Invalid, format!("`{function}`의 `at`은 \"above\"나 \"below\"입니다.")),
        }
    }

    fn indicator_paint(&mut self, kind: PaintKind, args: &[Arg], span: Span) -> Check<()> {
        let function = paint_function(kind);
        let mut slots = self.draw_slots(function, args, span)?.into_iter();
        let mut next = move || slots.next().flatten();
        let (when_slot, label_slot) = (next(), next());
        let name = function.name();
        let (thing, example) = match kind {
            PaintKind::Background => ("배경색", "background(rsi(close) > 70, \"과열\")"),
            PaintKind::BarColor => ("봉 색", "bar_color(close > sma(close, 20), \"추세\")"),
        };
        let when = self.output_value(name, "c", when_slot, true, span);
        let label = self.label_arg(name, example, label_slot, span);
        let (when, label) = (when?, label?);
        self.output_room(name, thing, &label, span)?;
        self.expand(&[when], span)?;
        self.paints.push(Paint { when, label, kind, span });
        self.steps_at(span, &[(None, when)]);
        Ok(())
    }

    fn indicator_number(&mut self, args: &[Arg], span: Span) -> Check<()> {
        let mut slots = self.draw_slots(DrawFunction::Number, args, span)?.into_iter();
        let mut next = move || slots.next().flatten();
        let (when_slot, value_slot, label_slot, at_slot) = (next(), next(), next(), next());
        let when = self.output_value("number", "c", when_slot, true, span);
        let value = self.output_value("number", "x", value_slot, false, span);
        let label = self.label_arg("number", "number(cross_up(close, sma(close, 20)), close, \"돌파가\")", label_slot, span);
        let at = self.mark_side("number", MarkAt::Above, at_slot);
        let (when, value, label, at) = (when?, value?, label?, at?);
        self.output_room("number", "숫자", &label, span)?;
        self.expand(&[when, value], span)?;
        self.numbers.push(Number { when, value, label, at, span });
        self.steps_at(span, &[(None, value)]);
        Ok(())
    }

    fn indicator_fill(&mut self, args: &[Arg], span: Span) -> Check<()> {
        let mut slots = self.draw_slots(DrawFunction::Fill, args, span)?.into_iter();
        let mut next = move || slots.next().flatten();
        let (a_slot, b_slot, label_slot) = (next(), next(), next());
        let upper = self.output_value("fill", "a", a_slot, false, span);
        let lower = self.output_value("fill", "b", b_slot, false, span);
        let label = self.label_arg("fill", "fill(bb_upper(close), bb_lower(close), \"밴드\")", label_slot, span);
        let (upper, lower, label) = (upper?, lower?, label?);
        self.output_room("fill", "면", &label, span)?;
        self.expand(&[upper, lower], span)?;
        self.fills.push(Fill { upper, lower, label, span });
        self.steps_at(span, &[(None, upper), (None, lower)]);
        Ok(())
    }

    fn indicator_alert(&mut self, args: &[Arg], span: Span) -> Check<()> {
        let mut slots = self.draw_slots(DrawFunction::Alert, args, span)?.into_iter();
        let mut next = move || slots.next().flatten();
        let (when_slot, label_slot) = (next(), next());
        let when = self.output_value("alert", "c", when_slot, true, span);
        let label = self.label_arg("alert", "alert(cross_up(close, sma(close, 20)), \"돌파\")", label_slot, span);
        let (when, label) = (when?, label?);
        self.alert_room(&label, span)?;
        self.expand(&[when], span)?;
        self.alerts.push(Alert { when, label, span });
        self.steps_at(span, &[(None, when)]);
        Ok(())
    }

    fn indicator_plot(&mut self, args: &[Arg], span: Span) -> Check<()> {
        let evaluated = self.evaluate_args(args, None);
        let f = StrategyFunction::Plot;
        let slots = self.bind(f.name(), &["x", "label", "shift", "own_scale", "color"], f.positional(), evaluated, span)?;
        let mut slots = slots.into_iter();
        let mut next = move || slots.next().flatten();
        let (x_slot, label_slot, shift_slot, own_scale_slot, color_slot) = (next(), next(), next(), next(), next());
        let value = self.required(f, x_slot, "x", span).and_then(|(value, arg_span)| self.as_expr(value, arg_span));
        let label = self.plot_label(label_slot.or_else(|| plotted_name(args)), span);
        let shift = self.plot_shift(shift_slot);
        let own_scale = self.plot_own_scale(own_scale_slot);
        let color = match color_slot {
            None => Ok(None),
            slot => self.output_value("plot", "color", slot, true, span).map(Some),
        };
        let (value, label, shift, own_scale, color) = (value?, label?, shift?, own_scale?, color?);
        self.output_room("plot", "선", &label, span)?;
        match color {
            Some(color) => self.expand(&[value, color], span)?,
            None => self.expand(&[value], span)?,
        }
        self.plots.push(Plot { value, label, shift, own_scale, color, span });
        self.steps_at(span, &[(None, value)]);
        Ok(())
    }

    fn plot_shift(&mut self, slot: Option<(Value, Span)>) -> Check<i32> {
        let Some((value, span)) = slot else { return Ok(0) };
        let id = self.as_expr(value, span)?;
        let what = "`plot`의 `shift`";
        if self.graph.depends_on_param(id) {
            return self.fail(span, Category::Invalid, format!("{what}에는 `param`을 쓸 수 없습니다. `shift=25`처럼 정수를 바로 적으세요."));
        }
        if self.graph.ty(id) != Ty::Number {
            let text = self.snippet(span);
            return self.fail(span, Category::Invalid, format!("{} 숫자여야 하는데 {}(`{text}`)입니다. `shift=25`처럼 정수를 적으세요.", topic_phrase(what), self.graph.ty(id).korean()));
        }
        self.integer_in(id, span, what, -limits::PLOT_SHIFT_MAX, limits::PLOT_SHIFT_MAX)?;
        Ok(self.graph.constant(id).map_or(0, |v| v as i32))
    }

    fn plot_own_scale(&mut self, slot: Option<(Value, Span)>) -> Check<bool> {
        let Some((value, span)) = slot else { return Ok(false) };
        let id = self.as_expr(value, span)?;
        match self.graph.node(id) {
            Node::Bool(own) => Ok(*own),
            _ => self.fail(span, Category::Invalid, "`plot`의 `own_scale`은 `True`나 `False`입니다."),
        }
    }

    fn required_value(&mut self, function: &str, slot: Option<(Value, Span)>, param: &str, span: Span) -> Check<(Value, Span)> {
        match slot {
            Some(v) => Ok(v),
            None => self.fail(span, Category::Invalid, format!("`{function}`에 `{param}` 인수가 없습니다.")),
        }
    }

    fn required(&mut self, function: StrategyFunction, slot: Option<(Value, Span)>, param: &str, span: Span) -> Check<(Value, Span)> {
        match slot {
            Some(v) => Ok(v),
            None => self.fail(span, Category::Invalid, format!("`{}`에 `{param}` 인수가 없습니다.", function.name())),
        }
    }

    fn condition(&mut self, function: StrategyFunction, param: &str, (value, span): (Value, Span)) -> Check<ExprId> {
        let id = self.as_expr(value, span)?;
        self.expect_boolean(id, span, &format!("`{}`의 `{param}`", function.name()))?;
        Ok(id)
    }

    fn numeric_arg(&mut self, what: &str, slot: Option<(Value, Span)>, default: f64, range: Range, span: Span) -> Check<ExprId> {
        let Some((value, arg_span)) = slot else { return self.number(default, span) };
        let id = self.as_expr(value, arg_span)?;
        self.number_in(id, arg_span, what, range)?;
        Ok(id)
    }

    fn text_arg(&mut self, function: StrategyFunction, param: &str, slot: Option<(Value, Span)>) -> Check<Option<String>> {
        match slot {
            None => Ok(None),
            Some((Value::Text(text), _)) => Ok(Some(text)),
            Some((Value::Poison, _)) => Err(Fail),
            Some((_, arg_span)) => self.fail(arg_span, Category::Invalid, format!("`{}`의 {} 문자열이어야 합니다.", function.name(), topic(param))),
        }
    }

    fn action(&mut self, function: StrategyFunction, slots: Vec<Option<(Value, Span)>>, span: Span) -> Check<Action> {
        let mut slots = slots.into_iter();
        let mut next = move || slots.next().flatten();
        let f = function;
        match function {
            StrategyFunction::Strategy => {
                let (name_slot, period_slot, start_slot, end_slot, capital_slot, benchmark_slot) = (next(), next(), next(), next(), next(), next());
                let name = match self.text_arg(f, "name", name_slot)? {
                    Some(n) => n,
                    None => return self.fail(span, Category::Invalid, "`strategy`에 `name` 인수가 없습니다. `strategy(\"전략 이름\")`처럼 씁니다."),
                };
                let given_period = period_slot.as_ref().map(|s| s.1);
                let period_span = given_period.unwrap_or(span);
                let period = match self.text_arg(f, "period", period_slot)? {
                    None => Period::Day,
                    Some(code) => match Period::ALL.into_iter().chain(Period::MINUTES).find(|p| p.code() == code) {
                        Some(p) => p,
                        None => return self.fail(period_span, Category::Invalid, format!("`period`는 `\"1D\"`, `\"1W\"`, `\"1M\"`, `\"1Q\"`, `\"1Y\"`나 분봉 `\"1m\"`·`\"3m\"`·`\"5m\"`·`\"10m\"`·`\"15m\"`·`\"30m\"`·`\"60m\"` 가운데 하나여야 합니다: `\"{code}\"`")),
                    },
                };
                let start_span = start_slot.as_ref().map_or(span, |s| s.1);
                let end_span = end_slot.as_ref().map_or(span, |s| s.1);
                let start = self.text_arg(f, "start", start_slot)?;
                let end = self.text_arg(f, "end", end_slot)?;
                for (text, at) in [(&start, start_span), (&end, end_span)] {
                    if let Some(text) = text
                        && !valid_date(text)
                    {
                        return self.fail(at, Category::Invalid, format!("날짜는 `\"YYYY-MM-DD\"`로 씁니다: `\"{text}\"`"));
                    }
                }
                if let (Some(s), Some(e)) = (&start, &end)
                    && s >= e
                {
                    return self.fail(end_span, Category::Invalid, format!("`end`({e})는 `start`({s})보다 뒤여야 합니다."));
                }
                let capital = self.numeric_arg("`strategy`의 `capital`", capital_slot, 1e8, Range::open_low(0.0, 1e15), span)?;
                let benchmark_span = benchmark_slot.as_ref().map_or(span, |s| s.1);
                let benchmark = match self.text_arg(f, "benchmark", benchmark_slot)? {
                    None => None,
                    Some(code) => match Benchmark::ALL.into_iter().find(|b| b.code() == code) {
                        Some(b) => Some(b),
                        None => return self.fail(benchmark_span, Category::Invalid, format!("`benchmark`는 `\"kospi\"`나 `\"kosdaq\"`입니다: `\"{code}\"`")),
                    },
                };
                self.strategy_span = Some(span);
                self.period_span = given_period;
                Ok(Action::Strategy { name, period, start, end, capital, benchmark })
            }
            StrategyFunction::Buy => {
                let (when_slot, rank_slot, max_slot, size_slot, at_slot) = (next(), next(), next(), next(), next());
                let when = self.required(f, when_slot, "when", span).and_then(|s| self.condition(f, "when", s));
                let rank = match rank_slot {
                    None => Ok(None),
                    Some((value, arg_span)) => self.as_expr(value, arg_span).and_then(|id| self.expect_numeric(id, arg_span, "`buy`의 `rank`").map(|_| Some(id))),
                };
                let max_positions = match max_slot {
                    None => self.number(10.0, span),
                    Some((value, arg_span)) => self.as_expr(value, arg_span).and_then(|id| {
                        let ty = self.graph.ty(id);
                        if ty != Ty::Number {
                            let text = self.snippet(arg_span);
                            return self.fail(arg_span, Category::Invalid, format!("`buy`의 `max_positions`는 숫자여야 하는데 {}(`{text}`)입니다.", ty.korean()));
                        }
                        self.integer_in(id, arg_span, "`buy`의 `max_positions`", 1.0, limits::MAX_POSITIONS).map(|_| id)
                    }),
                };
                let size = match size_slot {
                    None => Ok(Sizing::Equal),
                    Some((Value::Sizing(sizing), _)) => Ok(sizing),
                    Some((value, arg_span)) => self.as_expr(value, arg_span).and_then(|id| self.number_in(id, arg_span, "`buy`의 `size`", Range::open_low(0.0, 1.0)).map(|_| Sizing::Fraction(id))),
                };
                let (at, at_span) = self.fill_at(f, at_slot, span)?;
                if at == FillAt::Close {
                    self.buy_at_close = Some(at_span);
                }
                Ok(Action::Buy { when: when?, rank: rank?, max_positions: max_positions?, size: size?, at })
            }
            StrategyFunction::Sell => {
                let (when_slot, label_slot) = (next(), next());
                let when = self.required(f, when_slot, "when", span).and_then(|s| self.condition(f, "when", s));
                let label = self.text_arg(f, "label", label_slot);
                Ok(Action::Sell { when: when?, label: label? })
            }
            StrategyFunction::StopLoss | StrategyFunction::TrailingStop | StrategyFunction::TakeProfit => {
                let (pct_slot, portion_slot) = (next(), next());
                let pct_slot = self.required(f, pct_slot, "pct", span)?;
                let pct = self.numeric_arg(&format!("`{}`의 `pct`", f.name()), Some(pct_slot), 0.0, Range::open_low(0.0, 100.0), span)?;
                let portion = self.numeric_arg("`take_profit`의 `portion`", portion_slot, 1.0, Range::open_low(0.0, 1.0), span)?;
                Ok(match function {
                    StrategyFunction::StopLoss => Action::StopLoss { pct },
                    StrategyFunction::TrailingStop => Action::TrailingStop { pct },
                    _ => Action::TakeProfit { pct, portion },
                })
            }
            StrategyFunction::TimeStop => {
                let (bars_slot, at_slot) = (next(), next());
                let (value, arg_span) = self.required(f, bars_slot, "bars", span)?;
                let id = self.as_expr(value, arg_span)?;
                let ty = self.graph.ty(id);
                if ty != Ty::Number {
                    let text = self.snippet(arg_span);
                    return self.fail(arg_span, Category::Invalid, format!("`time_stop`의 `bars`는 숫자여야 하는데 {}(`{text}`)입니다.", ty.korean()));
                }
                let (at, at_span) = self.fill_at(f, at_slot, span)?;
                let low = match at {
                    FillAt::Open => 1.0,
                    FillAt::Close => 0.0,
                };
                self.integer_in(id, arg_span, "`time_stop`의 `bars`", low, limits::LENGTH_MAX)?;
                if at == FillAt::Close {
                    self.time_stop_at_close = Some(CloseStop { at: at_span, bars: id, bars_span: arg_span });
                }
                Ok(Action::TimeStop { bars: id, at })
            }
            StrategyFunction::Costs => {
                let (commission_slot, slippage_slot, tax_slot) = (next(), next(), next());
                let commission = self.numeric_arg("`costs`의 `commission`", commission_slot, 0.015, Range::closed(0.0, 100.0), span);
                let slippage = self.numeric_arg("`costs`의 `slippage`", slippage_slot, 0.1, Range::closed(0.0, 100.0), span);
                let tax = match tax_slot {
                    None => None,
                    slot => Some(self.numeric_arg("`costs`의 `tax`", slot, 0.0, Range::closed(0.0, 100.0), span)?),
                };
                Ok(Action::Costs { commission: commission?, slippage: slippage?, tax })
            }
            StrategyFunction::Universe => {
                let (markets_slot, exclude_slot, where_slot) = (next(), next(), next());
                let markets_span = markets_slot.as_ref().map_or(span, |s| s.1);
                let exclude_span = exclude_slot.as_ref().map_or(span, |s| s.1);
                let markets_text = self.text_arg(f, "markets", markets_slot)?.unwrap_or_else(|| "kospi+kosdaq".into());
                let exclude_text = self.text_arg(f, "exclude", exclude_slot)?.unwrap_or_else(|| "etf,spac".into());
                let mut markets = Vec::new();
                for part in markets_text.split('+').map(str::trim).filter(|p| !p.is_empty()) {
                    if !builtins::UNIVERSE_MARKETS.contains(&part) {
                        return self.fail(markets_span, Category::Invalid, format!("`universe`의 `markets`는 \"kospi\", \"kosdaq\"을 `+`로 잇습니다: \"{part}\""));
                    }
                    if !markets.iter().any(|m| m == part) {
                        markets.push(part.to_string());
                    }
                }
                if markets.is_empty() {
                    return self.fail(markets_span, Category::Invalid, "`universe`의 `markets`가 비었습니다. \"kospi+kosdaq\"처럼 씁니다.");
                }
                let mut exclude = Vec::new();
                for part in exclude_text.split(',').map(str::trim).filter(|p| !p.is_empty()) {
                    if builtins::STATUS_KINDS.contains(&part) {
                        return self.fail(exclude_span, Category::Blocked(Blocked::Lookahead), format!("미래참조입니다. {} 오늘 지정된 상태라 과거 날짜의 종목을 거르는 데 쓸 수 없습니다. 종목 종류(etf, etn, spac, reit, preferred, infrastructure, mutual_fund)만 거릅니다.", topic(part)));
                    }
                    if !builtins::UNIVERSE_KINDS.contains(&part) {
                        return self.fail(exclude_span, Category::Invalid, format!("`universe`의 `exclude`는 etf, etn, spac, reit, preferred, infrastructure, mutual_fund를 쉼표로 잇습니다: \"{part}\""));
                    }
                    if !exclude.iter().any(|k| k == part) {
                        exclude.push(part.to_string());
                    }
                }
                let filter = match where_slot {
                    None => None,
                    Some(slot) => {
                        let id = self.condition(f, "where", slot.clone())?;
                        if self.graph.depends_on_cross(id) {
                            return self.fail(slot.1, Category::Invalid, "`universe`의 `where`에는 횡단면 순위를 쓸 수 없습니다. 순위가 대상 종목을 정하는 이 조건에 달리기 때문입니다.");
                        }
                        Some(id)
                    }
                };
                Ok(Action::Universe { markets, exclude, filter })
            }
            StrategyFunction::Fills => {
                let (share_slot, limits_slot, halted_slot, tick_slot) = (next(), next(), next(), next());
                let volume_share = self.numeric_arg("`fills`의 `volume_share`", share_slot, 5.0, Range::open_low(0.0, 100.0), span)?;
                let mut flag = |slot: Option<(Value, Span)>, what: &str| -> Check<ExprId> {
                    match slot {
                        None => self.add(Node::Bool(true), Ty::Bool, span),
                        Some((value, arg_span)) => {
                            let id = self.as_expr(value, arg_span)?;
                            if self.graph.ty(id) != Ty::Bool || self.graph.depends_on_param(id) {
                                return self.fail(arg_span, Category::Invalid, format!("`fills`의 {} `True`나 `False`입니다.", topic(what)));
                            }
                            Ok(id)
                        }
                    }
                };
                let price_limits = flag(limits_slot, "price_limits")?;
                let halted = flag(halted_slot, "halted")?;
                let tick = flag(tick_slot, "tick")?;
                Ok(Action::Fills { volume_share, price_limits, halted, tick })
            }
            StrategyFunction::AddPosition => {
                let (when_slot, size_slot, max_slot) = (next(), next(), next());
                let when = self.required(f, when_slot, "when", span).and_then(|s| self.condition(f, "when", s))?;
                let size = self.numeric_arg("`add_position`의 `size`", size_slot, 0.5, Range::open_low(0.0, 10.0), span)?;
                let max_adds = match max_slot {
                    None => self.number(1.0, span)?,
                    Some((value, arg_span)) => {
                        let id = self.as_expr(value, arg_span)?;
                        self.integer_in(id, arg_span, "`add_position`의 `max_adds`", 1.0, 100.0)?;
                        id
                    }
                };
                Ok(Action::AddPosition { when, size, max_adds })
            }
            StrategyFunction::Rebalance => {
                let (every_slot, hold_slot) = (next(), next());
                let every_span = every_slot.as_ref().map_or(span, |s| s.1);
                let every = match self.text_arg(f, "every", every_slot)? {
                    None => Every::Monthly,
                    Some(code) => match Every::ALL.into_iter().find(|e| e.code() == code) {
                        Some(every) => every,
                        None => return self.fail(every_span, Category::Invalid, format!("`rebalance`의 `every`는 \"weekly\"·\"monthly\"·\"quarterly\" 가운데 하나입니다: \"{code}\"")),
                    },
                };
                let hold = self.required(f, hold_slot, "hold", span).and_then(|s| self.condition(f, "hold", s))?;
                Ok(Action::Rebalance { every, hold })
            }
            StrategyFunction::Holdout => {
                let (pct_slot, from_slot) = (next(), next());
                match (pct_slot, from_slot) {
                    (Some(_), Some(_)) => self.fail(span, Category::Invalid, "`holdout`에는 `pct`와 `from` 중 하나만 씁니다."),
                    (None, None) => self.fail(span, Category::Invalid, "`holdout`은 `holdout(30)`이나 `holdout(from=\"2023-01-01\")`처럼 비율이나 시작일을 받습니다."),
                    (Some((value, arg_span)), None) => {
                        let id = self.as_expr(value, arg_span)?;
                        if self.graph.depends_on_param(id) {
                            return self.fail(arg_span, Category::Invalid, "`holdout`의 `pct`에는 `param`을 쓸 수 없습니다.");
                        }
                        self.number_in(id, arg_span, "`holdout`의 `pct`", Range::open_low(0.0, 100.0))?;
                        if self.graph.constant(id).is_some_and(|v| v >= 100.0) {
                            return self.fail(arg_span, Category::Invalid, "`holdout`의 `pct`는 0 초과 100 미만이어야 합니다: 100");
                        }
                        Ok(Action::Holdout(Holdout::Percent(id)))
                    }
                    (None, Some(slot)) => {
                        let from_span = slot.1;
                        let Some(from) = self.text_arg(f, "from", Some(slot))? else { return Err(Fail) };
                        if !valid_date(&from) {
                            return self.fail(from_span, Category::Invalid, format!("날짜는 `\"YYYY-MM-DD\"`로 씁니다: `\"{from}\"`"));
                        }
                        Ok(Action::Holdout(Holdout::From(from)))
                    }
                }
            }
            StrategyFunction::Plot => {
                let (x_slot, label_slot) = (next(), next());
                let value = self.required(f, x_slot, "x", span).and_then(|(value, arg_span)| {
                    let id = self.as_expr(value, arg_span)?;
                    self.expect_numeric(id, arg_span, "`plot`의 `x`")?;
                    Ok(id)
                });
                let label = self.plot_label(label_slot, span);
                let (value, label) = (value?, label?);
                let plots = self.actions.iter().filter(|a| matches!(a.action, Action::Plot { .. })).count();
                self.plot_room(plots, span)?;
                Ok(Action::Plot { value, label })
            }
        }
    }
}
