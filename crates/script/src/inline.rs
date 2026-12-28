use std::collections::{BTreeMap, BTreeSet};

use crate::ast::{Arg, Branch, Def, DefParam, Expr, ExprKind, Ident, Module, Stmt, StmtKind};
use crate::diagnostic::Diagnostic;
use crate::screening::{Comparison, Judge, Operand, Output, OutputKind, Rule, Test};
use crate::{Indicator, Span};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Inlined {
    pub statements: String,
    pub condition: String,
    pub bars_to_require: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wrapped {
    pub statements: String,
    pub call: String,
}

struct Extracted {
    body: Vec<Stmt>,
    condition: String,
    prefix: String,
    bars_to_require: Option<u64>,
}

const CONSTANT_CALLS: [&str; 7] = ["param", "abs", "min", "max", "round", "log", "sqrt"];
const UNMOVABLE_SETTING: &str = "`param()`에 `if`·`for` 안에서 정했거나 함수로 셈한 값을 쓰면 주봉·월봉 조건으로 옮길 수 없습니다. 숫자를 직접 적으세요.";
const UNMOVABLE_DEFAULT: &str = "함수의 기본값이 봉마다 달라지는 값이나 `if`·`for`·함수로 정한 값을 읽으면 주봉·월봉 조건으로 옮길 수 없습니다. 기본값에는 숫자를 직접 적으세요.";
const REDEFINED_FUNCTION: &str = "같은 이름의 함수를 두 번 만든 지표는 주봉·월봉 조건으로 옮길 수 없습니다. 함수 이름을 다르게 지으세요.";
const UNMOVABLE_DRAWING: &str = "함수나 반복 안에서 그린 선·표시는 전략 코드로 옮길 수 없습니다. 값을 변수에 담아 조건에서 고르세요.";
const DIFFERING_PARAMS: &str = "반복해서 만든 숫자 설정에 서로 다른 값을 정해 전략 코드로 옮길 수 없습니다.";

pub fn inline(source: &str, rule: &Rule, params: &BTreeMap<String, f64>, prefix: &str) -> Result<Inlined, String> {
    let Extracted { body, condition, bars_to_require, .. } = extracted(source, rule, params, prefix)?;
    Ok(Inlined { statements: formatted(body), condition, bars_to_require })
}

pub fn inline_function(source: &str, rule: &Rule, params: &BTreeMap<String, f64>, prefix: &str, returned: impl FnOnce(&str, Option<u64>) -> String) -> Result<Wrapped, String> {
    let Extracted { mut body, condition, prefix, bars_to_require } = extracted(source, rule, params, prefix)?;
    one_meaning_each(&mut body, &prefix)?;
    let mut taken = BTreeSet::new();
    assigned(&body, &mut taken);
    for def in definitions(&body) {
        taken.insert(def.name.name.clone());
        taken.extend(locals_of(def));
    }
    let (mut top, mut rest) = settings_apart(body, &prefix, &mut taken)?;
    pass_wrapped_variables(&mut rest)?;
    let (mut defs, inner): (Vec<Stmt>, Vec<Stmt>) = rest.into_iter().partition(|stmt| matches!(stmt.kind, StmtKind::Def(_)));
    let function = untaken(format!("{prefix}tf"), &mut taken);
    top.append(&mut defs);
    let mut statements = formatted(top);
    statements.push_str(&format!("def {function}():\n"));
    for line in formatted(inner).lines().filter(|line| !line.is_empty()) {
        statements.push_str(&format!("    {line}\n"));
    }
    statements.push_str(&format!("    return {}\n", returned(&condition, bars_to_require)));
    Ok(Wrapped { statements, call: format!("{function}()") })
}

fn formatted(body: Vec<Stmt>) -> String {
    crate::format_module(&Module { body, trailing: Vec::new() })
}

fn untaken(mut name: String, taken: &mut BTreeSet<String>) -> String {
    while !taken.insert(name.clone()) {
        name.push('_');
    }
    name
}

fn definitions(body: &[Stmt]) -> impl Iterator<Item = &Def> {
    body.iter().filter_map(|stmt| match &stmt.kind {
        StmtKind::Def(def) => Some(def),
        _ => None,
    })
}

fn targets_of(body: &[Stmt], out: &mut Vec<String>) {
    for stmt in body {
        out.extend(stmt.targets().iter().map(|target| target.name.clone()));
        match &stmt.kind {
            StmtKind::For { body, .. } => targets_of(body, out),
            StmtKind::If { branches, otherwise } => {
                branches.iter().for_each(|branch| targets_of(&branch.body, out));
                otherwise.iter().for_each(|body| targets_of(body, out));
            }
            _ => {}
        }
    }
}

fn locals_of(def: &Def) -> BTreeSet<String> {
    let mut locals: BTreeSet<String> = def.params.iter().map(|param| param.name.name.clone()).collect();
    assigned(&def.body, &mut locals);
    locals
}

fn reads_through(body: &[Stmt]) -> BTreeMap<String, BTreeSet<String>> {
    let mut reads = BTreeMap::new();
    for def in definitions(body) {
        let mut used = BTreeSet::new();
        block_names(&def.body, &mut used);
        reads.insert(def.name.name.clone(), used.difference(&locals_of(def)).cloned().collect::<BTreeSet<String>>());
    }
    loop {
        let known = reads.clone();
        let mut grown = false;
        for used in reads.values_mut() {
            let through: Vec<String> = used.iter().filter_map(|called| known.get(called)).flatten().cloned().collect();
            for name in through {
                grown |= used.insert(name);
            }
        }
        if !grown {
            return reads;
        }
    }
}

fn in_run_order(body: &mut [Stmt], held: &mut BTreeSet<String>, visit: &mut impl FnMut(&mut Expr, &BTreeSet<String>)) {
    for stmt in body {
        match &mut stmt.kind {
            StmtKind::Assign { value, .. } | StmtKind::Update { value, .. } | StmtKind::Expr(value) | StmtKind::Return(value) => each_expr(value, &mut |expr| visit(expr, held)),
            StmtKind::Unpack { values, .. } => values.iter_mut().for_each(|value| each_expr(value, &mut |expr| visit(expr, held))),
            StmtKind::Def(def) => {
                def.params.iter_mut().filter_map(|param| param.default.as_mut()).for_each(|default| each_expr(default, &mut |expr| visit(expr, held)));
                held.insert(def.name.name.clone());
            }
            StmtKind::For { var, iter, body } => {
                each_expr(iter, &mut |expr| visit(expr, held));
                if !crate::check::over_bars(iter) {
                    assigned(body, held);
                }
                held.insert(var.name.clone());
                in_run_order(body, held, visit);
            }
            StmtKind::If { branches, otherwise } => {
                branches.iter_mut().for_each(|branch| each_expr(&mut branch.test, &mut |expr| visit(expr, held)));
                let before = held.clone();
                for body in branches.iter_mut().map(|branch| &mut branch.body).chain(otherwise.as_mut()) {
                    let mut within = before.clone();
                    in_run_order(body, &mut within, visit);
                    held.extend(within);
                }
            }
        }
        held.extend(stmt.targets().iter().map(|target| target.name.clone()));
    }
}

fn one_meaning_each(body: &mut [Stmt], prefix: &str) -> Result<(), String> {
    let mut shadowing = BTreeSet::new();
    if !definitions(body).all(|def| shadowing.insert(def.name.name.clone())) {
        return Err(REDEFINED_FUNCTION.to_string());
    }
    assigned(body, &mut shadowing);
    shadowing.retain(|name| name.strip_prefix(prefix).is_some_and(crate::builtins::can_be_renamed));
    let reads = reads_through(body);
    let mut early = None;
    in_run_order(body, &mut BTreeSet::new(), &mut |expr, held| {
        let ExprKind::Name(name) = &expr.kind else { return };
        let through = reads.get(name).into_iter().flatten();
        if let Some(found) = std::iter::once(name).chain(through).find(|found| shadowing.contains(*found) && !held.contains(*found)) {
            early = Some(found[prefix.len()..].to_string());
        }
    });
    match early {
        Some(name) => Err(format!("원래 있는 이름(`{name}`)을 새로 정하기 전에 읽으면 주봉·월봉 조건으로 옮길 수 없습니다. 새로 만드는 이름을 다르게 지으세요.")),
        None => Ok(()),
    }
}

fn is_constant(expr: &Expr, known: &impl Fn(&str) -> bool) -> bool {
    match &expr.kind {
        ExprKind::Name(name) => known(name),
        ExprKind::Call { callee, args } => {
            matches!(&callee.kind, ExprKind::Name(name) if CONSTANT_CALLS.contains(&name.as_str())) && args.iter().all(|arg| is_constant(&arg.value, known))
        }
        ExprKind::Attribute { .. } | ExprKind::Subscript { .. } => false,
        _ => children(expr).into_iter().all(|child| is_constant(child, known)),
    }
}

fn assignment(name: String, value: Expr) -> Stmt {
    let span = value.span;
    Stmt { kind: StmtKind::Assign { target: Ident { name, span }, value }, span, leading: Vec::new(), comment: None }
}

fn assigned_values(kind: &StmtKind) -> Vec<(String, Option<Expr>)> {
    match kind {
        StmtKind::Assign { target, value } => vec![(target.name.clone(), Some(value.clone()))],
        StmtKind::Update { target, op, value } => {
            let left = Expr::new(ExprKind::Name(target.name.clone()), target.span);
            let right = match &value.kind {
                ExprKind::Number { .. } | ExprKind::Name(_) => value.clone(),
                _ => Expr::new(ExprKind::Paren(Box::new(value.clone())), value.span),
            };
            vec![(target.name.clone(), Some(Expr::new(ExprKind::Binary { op: *op, left: Box::new(left), right: Box::new(right) }, value.span)))]
        }
        StmtKind::Unpack { targets, values } => targets.iter().enumerate().map(|(at, target)| (target.name.clone(), values.get(at).filter(|_| targets.len() == values.len()).cloned())).collect(),
        StmtKind::Expr(_) | StmtKind::Def(_) | StmtKind::Return(_) | StmtKind::For { .. } | StmtKind::If { .. } => Vec::new(),
    }
}

#[derive(Clone)]
enum Constant {
    Top(String),
    Inside { statement: usize, slot: usize, value: Expr, reads: BTreeMap<String, usize> },
}

struct Constants<'a> {
    top: Vec<Stmt>,
    rest: Vec<Stmt>,
    versions: Vec<Constant>,
    current: BTreeMap<String, usize>,
    taken: &'a mut BTreeSet<String>,
}

impl Constants<'_> {
    fn holds(&self, name: &str) -> bool {
        self.current.contains_key(name)
    }

    fn keep(&mut self, name: String, constant: Constant) {
        self.current.insert(name, self.versions.len());
        self.versions.push(constant);
    }

    fn read_from_top(&mut self, expr: &mut Expr, reads: &BTreeMap<String, usize>) {
        each_expr(expr, &mut |expr| {
            if let ExprKind::Name(name) = &mut expr.kind
                && let Some(&version) = reads.get(name.as_str())
            {
                *name = self.lifted(version, name);
            }
        });
    }

    fn lifted(&mut self, version: usize, name: &str) -> String {
        let (statement, slot, mut value, reads) = match self.versions[version].clone() {
            Constant::Top(top) => return top,
            Constant::Inside { statement, slot, value, reads } => (statement, slot, value, reads),
        };
        self.read_from_top(&mut value, &reads);
        let top = match &value.kind {
            ExprKind::Name(alias) => alias.clone(),
            _ => {
                let top = untaken(name.to_string(), self.taken);
                let span = value.span;
                self.top.push(assignment(top.clone(), value));
                let read = Expr::new(ExprKind::Name(top.clone()), span);
                match &mut self.rest[statement].kind {
                    StmtKind::Unpack { values, .. } => values[slot] = read,
                    kind => *kind = StmtKind::Assign { target: Ident { name: name.to_string(), span }, value: read },
                }
                top
            }
        };
        self.versions[version] = Constant::Top(top.clone());
        top
    }

    fn follow(&mut self, stmt: Stmt) {
        let statement = self.rest.len();
        let next: Vec<(String, Option<Constant>)> = assigned_values(&stmt.kind)
            .into_iter()
            .enumerate()
            .map(|(slot, (name, value))| {
                let constant = value.filter(|value| is_constant(value, &|name| self.holds(name))).map(|value| {
                    let mut used = BTreeSet::new();
                    names(&value, &mut used);
                    let reads = used.into_iter().filter_map(|name| self.current.get(&name).map(|&version| (name, version))).collect();
                    Constant::Inside { statement, slot, value, reads }
                });
                (name, constant)
            })
            .collect();
        for (name, constant) in next {
            match constant {
                Some(constant) => self.keep(name, constant),
                None => {
                    self.current.remove(&name);
                }
            }
        }
        self.rest.push(stmt);
    }
}

fn settings_apart(body: Vec<Stmt>, prefix: &str, taken: &mut BTreeSet<String>) -> Result<(Vec<Stmt>, Vec<Stmt>), String> {
    let mut targets = Vec::new();
    targets_of(&body, &mut targets);
    let mut constants = Constants { top: Vec::new(), rest: Vec::new(), versions: Vec::new(), current: BTreeMap::new(), taken };
    let mut whole = BTreeSet::new();
    let mut numbered = 0;
    let mut movable = true;
    for mut stmt in body {
        if let StmtKind::Assign { target, value } = &stmt.kind
            && targets.iter().filter(|name| **name == target.name).count() == 1
            && is_constant(value, &|name| whole.contains(name))
        {
            whole.insert(target.name.clone());
            constants.keep(target.name.clone(), Constant::Top(target.name.clone()));
            constants.top.push(stmt);
            continue;
        }
        if let StmtKind::Def(def) = &mut stmt.kind {
            let current = constants.current.clone();
            def.params.iter_mut().filter_map(|param| param.default.as_mut()).for_each(|default| constants.read_from_top(default, &current));
            constants.rest.push(stmt);
            continue;
        }
        if matches!(stmt.kind, StmtKind::For { .. } | StmtKind::If { .. }) {
            let mut changed = BTreeSet::new();
            assigned(std::slice::from_ref(&stmt), &mut changed);
            constants.current.retain(|name, _| !changed.contains(name));
        }
        rewrite(std::slice::from_mut(&mut stmt), &mut |expr| {
            let ExprKind::Call { callee, .. } = &expr.kind else { return };
            if !matches!(&callee.kind, ExprKind::Name(name) if name == crate::builtins::PARAM) {
                return;
            }
            if !is_constant(expr, &|name| constants.holds(name)) {
                movable = false;
                return;
            }
            let current = constants.current.clone();
            constants.read_from_top(expr, &current);
            numbered += 1;
            let name = untaken(format!("{prefix}p{numbered}"), constants.taken);
            let span = expr.span;
            let value = std::mem::replace(expr, Expr::new(ExprKind::Name(name.clone()), span));
            constants.keep(name.clone(), Constant::Top(name.clone()));
            constants.top.push(assignment(name, value));
        });
        constants.follow(stmt);
    }
    movable.then_some((constants.top, constants.rest)).ok_or_else(|| UNMOVABLE_SETTING.to_string())
}

fn pass_to(expr: &mut Expr, needs: &BTreeMap<String, BTreeSet<String>>, has_value: impl Fn(&str) -> bool) {
    let span = expr.span;
    if let ExprKind::Call { callee, args } = &mut expr.kind
        && let ExprKind::Name(name) = &callee.kind
        && let Some(variables) = needs.get(name)
    {
        let passed = variables.iter().map(|variable| {
            let kind = if has_value(variable) { ExprKind::Name(variable.clone()) } else { ExprKind::Number { value: 0.0, text: "0".to_string() } };
            Arg { name: None, value: Expr::new(kind, span) }
        });
        args.splice(0..0, passed);
    }
}

fn pass_wrapped_variables(body: &mut [Stmt]) -> Result<(), String> {
    let mut wrapped = BTreeSet::new();
    assigned(body, &mut wrapped);
    let mut needs = reads_through(body);
    needs.values_mut().for_each(|variables| variables.retain(|variable| wrapped.contains(variable)));
    needs.retain(|_, variables| !variables.is_empty());
    for def in definitions(body) {
        let mut used = BTreeSet::new();
        def.params.iter().filter_map(|param| param.default.as_ref()).for_each(|default| names(default, &mut used));
        if used.iter().any(|name| wrapped.contains(name) || needs.contains_key(name)) {
            return Err(UNMOVABLE_DEFAULT.to_string());
        }
    }
    in_run_order(body, &mut BTreeSet::new(), &mut |expr, held| pass_to(expr, &needs, |variable| held.contains(variable)));
    for stmt in body {
        if let StmtKind::Def(def) = &mut stmt.kind {
            rewrite(&mut def.body, &mut |expr| pass_to(expr, &needs, |_| true));
            if let Some(variables) = needs.get(&def.name.name) {
                let span = def.name.span;
                def.params.splice(0..0, variables.iter().map(|variable| DefParam { name: Ident { name: variable.clone(), span }, default: None }));
            }
        }
    }
    Ok(())
}

fn extracted(source: &str, rule: &Rule, params: &BTreeMap<String, f64>, prefix: &str) -> Result<Extracted, String> {
    let broken = |errors: Vec<Diagnostic>| format!("지표 코드에 오류가 있습니다. {}", errors.first().map(ToString::to_string).unwrap_or_default());
    let indicator = crate::compile_indicator(source).map_err(broken)?;
    let bars_to_require = Judge::new(&indicator, rule, params).map_err(|error| error.to_string())?.bars_to_require();
    let mut body = crate::parse(source).map_err(broken)?.body;
    set_params(&mut body, &indicator, params)?;
    let left = drawn_as_variable(&mut body, &indicator, &rule.output, "0pick")?;
    let against = match &rule.test {
        Test::Holds => None,
        Test::Compare { op, against } => Some((*op, match against {
            Operand::Value(value) => Err(value.to_string()),
            Operand::Output(output) if *output == rule.output => Ok(left.clone()),
            Operand::Output(output) => Ok(drawn_as_variable(&mut body, &indicator, output, "1pick")?),
        })),
    };
    let mut prefix = prefix.to_string();
    while source.contains(&prefix) {
        prefix.push('_');
    }
    let renamer = Renamer::of(&prefix, &body);
    renamer.block(&mut body, &mut BTreeSet::new(), true);
    let left = format!("{prefix}{left}");
    let right = against.map(|(op, operand)| (op, operand.map_or_else(|value| value, |name| format!("{prefix}{name}"))));
    let mut needed = BTreeSet::from([left.clone()]);
    needed.extend(right.iter().map(|(_, right)| right.clone()));
    grow(&body, &mut needed);
    let body = kept(body, &needed);
    let condition = match right {
        None => left,
        Some((Comparison::CrossUp, right)) => format!("cross_up({left}, {right})"),
        Some((Comparison::CrossDown, right)) => format!("cross_down({left}, {right})"),
        Some((Comparison::Above, right)) => format!("{left} > {right}"),
        Some((Comparison::Below, right)) => format!("{left} < {right}"),
    };
    Ok(Extracted { body, condition, prefix, bars_to_require })
}

fn set_params(body: &mut [Stmt], indicator: &Indicator, params: &BTreeMap<String, f64>) -> Result<(), String> {
    let mut chosen: BTreeMap<Span, (f64, f64)> = BTreeMap::new();
    let mut unlabelled: BTreeMap<Span, &str> = BTreeMap::new();
    for param in &indicator.params {
        let value = params.get(&param.key()).copied().unwrap_or(param.default);
        if chosen.insert(param.default_span, (value, param.default)).is_some_and(|(held, _)| held != value) {
            return Err(DIFFERING_PARAMS.to_string());
        }
        if let (Some(name), None) = (&param.name, &param.label) {
            unlabelled.insert(param.span, name);
        }
    }
    rewrite(body, &mut |expr| {
        if let Some(&(value, default)) = chosen.get(&expr.span)
            && value != default
        {
            *expr = Expr::new(ExprKind::Number { value, text: value.to_string() }, expr.span);
        }
        if let Some(&name) = unlabelled.get(&expr.span)
            && let ExprKind::Call { args, .. } = &mut expr.kind
        {
            let label = Expr::new(ExprKind::Str { value: name.to_string(), text: format!("\"{name}\"") }, expr.span);
            args.push(Arg { name: Some(Ident { name: "label".to_string(), span: expr.span }), value: label });
        }
    });
    Ok(())
}

fn drawn_as_variable(body: &mut [Stmt], indicator: &Indicator, output: &Output, pick: &str) -> Result<String, String> {
    let (span, argument) = match output.from {
        OutputKind::Variable => return Ok(output.name.clone()),
        OutputKind::Mark => (indicator.marks.iter().find(|mark| mark.label == output.name).map(|mark| mark.span), "c"),
        OutputKind::Plot => (indicator.plots.iter().find(|plot| plot.label == output.name).map(|plot| plot.span), "x"),
    };
    span.filter(|&span| assign_drawn(body, span, argument, pick)).map(|_| pick.to_string()).ok_or_else(|| UNMOVABLE_DRAWING.to_string())
}

fn assign_drawn(body: &mut [Stmt], drawing: Span, argument: &str, pick: &str) -> bool {
    body.iter_mut().any(|stmt| match &mut stmt.kind {
        StmtKind::Expr(call) | StmtKind::Assign { value: call, .. } if call.span == drawing => {
            let ExprKind::Call { args, .. } = &call.kind else { return false };
            let Some(drawn) = args.iter().find(|arg| arg.name.as_ref().is_none_or(|name| name.name == argument)) else { return false };
            stmt.kind = StmtKind::Assign { target: Ident { name: pick.to_string(), span: drawing }, value: drawn.value.clone() };
            true
        }
        StmtKind::If { branches, otherwise } => {
            branches.iter_mut().any(|branch| assign_drawn(&mut branch.body, drawing, argument, pick)) || otherwise.as_mut().is_some_and(|body| assign_drawn(body, drawing, argument, pick))
        }
        _ => false,
    })
}

fn children(expr: &Expr) -> Vec<&Expr> {
    match &expr.kind {
        ExprKind::Number { .. } | ExprKind::Str { .. } | ExprKind::Bool(_) | ExprKind::Name(_) => Vec::new(),
        ExprKind::Paren(inner) | ExprKind::Unary { operand: inner, .. } | ExprKind::Attribute { value: inner, .. } => vec![inner],
        ExprKind::Binary { left, right, .. } | ExprKind::Logic { left, right, .. } => vec![left, right],
        ExprKind::Compare { left, rest } => std::iter::once(&**left).chain(rest.iter().map(|(_, expr)| expr)).collect(),
        ExprKind::Conditional { then, test, otherwise } => vec![then, test, otherwise],
        ExprKind::Call { callee, args } => std::iter::once(&**callee).chain(args.iter().map(|arg| &arg.value)).collect(),
        ExprKind::Subscript { value, index } => vec![value, index],
    }
}

fn children_mut(expr: &mut Expr) -> Vec<&mut Expr> {
    match &mut expr.kind {
        ExprKind::Number { .. } | ExprKind::Str { .. } | ExprKind::Bool(_) | ExprKind::Name(_) => Vec::new(),
        ExprKind::Paren(inner) | ExprKind::Unary { operand: inner, .. } | ExprKind::Attribute { value: inner, .. } => vec![inner],
        ExprKind::Binary { left, right, .. } | ExprKind::Logic { left, right, .. } => vec![left, right],
        ExprKind::Compare { left, rest } => std::iter::once(&mut **left).chain(rest.iter_mut().map(|(_, expr)| expr)).collect(),
        ExprKind::Conditional { then, test, otherwise } => vec![then, test, otherwise],
        ExprKind::Call { callee, args } => std::iter::once(&mut **callee).chain(args.iter_mut().map(|arg| &mut arg.value)).collect(),
        ExprKind::Subscript { value, index } => vec![value, index],
    }
}

fn each_expr(expr: &mut Expr, change: &mut impl FnMut(&mut Expr)) {
    change(expr);
    for child in children_mut(expr) {
        each_expr(child, change);
    }
}

fn rewrite(body: &mut [Stmt], change: &mut impl FnMut(&mut Expr)) {
    for stmt in body {
        match &mut stmt.kind {
            StmtKind::Assign { value, .. } | StmtKind::Update { value, .. } | StmtKind::Expr(value) | StmtKind::Return(value) => each_expr(value, change),
            StmtKind::Unpack { values, .. } => values.iter_mut().for_each(|value| each_expr(value, change)),
            StmtKind::Def(def) => rewrite(&mut def.body, change),
            StmtKind::For { iter, body, .. } => {
                each_expr(iter, change);
                rewrite(body, change);
            }
            StmtKind::If { branches, otherwise } => {
                for branch in branches {
                    each_expr(&mut branch.test, change);
                    rewrite(&mut branch.body, change);
                }
                if let Some(body) = otherwise {
                    rewrite(body, change);
                }
            }
        }
    }
}

fn assigned(body: &[Stmt], out: &mut BTreeSet<String>) {
    for stmt in body {
        out.extend(stmt.targets().iter().map(|target| target.name.clone()));
        match &stmt.kind {
            StmtKind::For { body, .. } => assigned(body, out),
            StmtKind::If { branches, otherwise } => {
                branches.iter().for_each(|branch| assigned(&branch.body, out));
                otherwise.iter().for_each(|body| assigned(body, out));
            }
            _ => {}
        }
    }
}

struct Renamer<'a> {
    prefix: &'a str,
    globals: BTreeSet<String>,
    functions: BTreeSet<String>,
}

impl<'a> Renamer<'a> {
    fn of(prefix: &'a str, body: &[Stmt]) -> Renamer<'a> {
        let functions: BTreeSet<String> = body.iter().filter_map(|stmt| match &stmt.kind {
            StmtKind::Def(def) => Some(def.name.name.clone()),
            _ => None,
        }).collect();
        let mut globals = functions.clone();
        assigned(body, &mut globals);
        Renamer { prefix, globals, functions }
    }

    fn name(&self, name: &mut String, visible: &BTreeSet<String>) {
        if visible.contains(name.as_str()) {
            name.insert_str(0, self.prefix);
        }
    }

    fn expr(&self, expr: &mut Expr, visible: &BTreeSet<String>) {
        match &mut expr.kind {
            ExprKind::Name(name) => self.name(name, visible),
            ExprKind::Call { callee, args } => {
                match &mut callee.kind {
                    ExprKind::Name(name) if self.functions.contains(name.as_str()) => self.name(name, visible),
                    ExprKind::Name(_) => {}
                    _ => self.expr(callee, visible),
                }
                args.iter_mut().for_each(|arg| self.expr(&mut arg.value, visible));
            }
            _ => children_mut(expr).into_iter().for_each(|child| self.expr(child, visible)),
        }
    }

    fn target(&self, target: &mut Ident, visible: &mut BTreeSet<String>, global: bool) {
        if global {
            visible.insert(target.name.clone());
        }
        self.name(&mut target.name, visible);
    }

    fn block(&self, body: &mut [Stmt], visible: &mut BTreeSet<String>, global: bool) {
        for stmt in body {
            match &mut stmt.kind {
                StmtKind::Assign { target, value } | StmtKind::Update { target, value, .. } => {
                    self.expr(value, visible);
                    self.target(target, visible, global);
                }
                StmtKind::Unpack { targets, values } => {
                    values.iter_mut().for_each(|value| self.expr(value, visible));
                    targets.iter_mut().for_each(|target| self.target(target, visible, global));
                }
                StmtKind::Expr(value) | StmtKind::Return(value) => self.expr(value, visible),
                StmtKind::Def(def) => {
                    def.params.iter_mut().filter_map(|param| param.default.as_mut()).for_each(|default| self.expr(default, visible));
                    let locals = locals_of(def);
                    self.target(&mut def.name, visible, global);
                    self.block(&mut def.body, &mut self.globals.difference(&locals).cloned().collect(), false);
                }
                StmtKind::For { var, iter, body } => {
                    self.expr(iter, visible);
                    self.target(var, visible, global);
                    self.block(body, visible, global);
                }
                StmtKind::If { branches, otherwise } => {
                    for branch in branches {
                        self.expr(&mut branch.test, visible);
                        self.block(&mut branch.body, visible, global);
                    }
                    if let Some(body) = otherwise {
                        self.block(body, visible, global);
                    }
                }
            }
        }
    }
}

fn names(expr: &Expr, out: &mut BTreeSet<String>) {
    if let ExprKind::Name(name) = &expr.kind {
        out.insert(name.clone());
    }
    children(expr).into_iter().for_each(|child| names(child, out));
}

fn block_names(body: &[Stmt], out: &mut BTreeSet<String>) {
    for stmt in body {
        match &stmt.kind {
            StmtKind::Assign { value, .. } | StmtKind::Expr(value) | StmtKind::Return(value) => names(value, out),
            StmtKind::Update { target, value, .. } => {
                out.insert(target.name.clone());
                names(value, out);
            }
            StmtKind::Unpack { values, .. } => values.iter().for_each(|value| names(value, out)),
            StmtKind::Def(def) => block_names(&def.body, out),
            StmtKind::For { iter, body, .. } => {
                names(iter, out);
                block_names(body, out);
            }
            StmtKind::If { branches, otherwise } => {
                for branch in branches {
                    names(&branch.test, out);
                    block_names(&branch.body, out);
                }
                otherwise.iter().for_each(|body| block_names(body, out));
            }
        }
    }
}

fn assigns_any(body: &[Stmt], needed: &BTreeSet<String>) -> bool {
    let mut targets = BTreeSet::new();
    assigned(body, &mut targets);
    !targets.is_disjoint(needed)
}

fn grow(body: &[Stmt], needed: &mut BTreeSet<String>) {
    loop {
        let before = needed.len();
        for stmt in body {
            match &stmt.kind {
                StmtKind::Assign { target, value } | StmtKind::Update { target, value, .. } if needed.contains(&target.name) => names(value, needed),
                StmtKind::Unpack { targets, values } if targets.iter().any(|target| needed.contains(&target.name)) => values.iter().for_each(|value| names(value, needed)),
                StmtKind::Def(def) if needed.contains(&def.name.name) => {
                    let mut used = BTreeSet::new();
                    block_names(&def.body, &mut used);
                    needed.extend(used.difference(&locals_of(def)).cloned());
                    def.params.iter().filter_map(|param| param.default.as_ref()).for_each(|default| names(default, needed));
                }
                StmtKind::For { var, iter, body } if needed.contains(&var.name) || assigns_any(body, needed) => {
                    names(iter, needed);
                    grow(body, needed);
                }
                StmtKind::If { branches, otherwise } if branches.iter().any(|branch| assigns_any(&branch.body, needed)) || otherwise.as_ref().is_some_and(|body| assigns_any(body, needed)) => {
                    for branch in branches {
                        names(&branch.test, needed);
                        grow(&branch.body, needed);
                    }
                    if let Some(body) = otherwise {
                        grow(body, needed);
                    }
                }
                _ => {}
            }
        }
        if needed.len() == before {
            return;
        }
    }
}

fn kept(body: Vec<Stmt>, needed: &BTreeSet<String>) -> Vec<Stmt> {
    body.into_iter()
        .filter_map(|mut stmt| {
            stmt.leading.clear();
            stmt.comment = None;
            let keep = match &mut stmt.kind {
                StmtKind::Assign { target, .. } | StmtKind::Update { target, .. } => needed.contains(&target.name),
                StmtKind::Unpack { targets, .. } => targets.iter().any(|target| needed.contains(&target.name)),
                StmtKind::Def(def) => {
                    let wanted = needed.contains(&def.name.name);
                    if wanted {
                        undrawn(&mut def.body);
                    }
                    wanted
                }
                StmtKind::Expr(_) => false,
                StmtKind::Return(_) => true,
                StmtKind::For { body, .. } => {
                    *body = kept(std::mem::take(body), needed);
                    !body.is_empty()
                }
                StmtKind::If { branches, otherwise } => kept_if(branches, otherwise, needed),
            };
            keep.then_some(stmt)
        })
        .collect()
}

fn kept_if(branches: &mut [Branch], otherwise: &mut Option<Vec<Stmt>>, needed: &BTreeSet<String>) -> bool {
    for branch in branches.iter_mut() {
        branch.body = kept(std::mem::take(&mut branch.body), needed);
    }
    *otherwise = otherwise.take().map(|body| kept(body, needed)).filter(|body| !body.is_empty());
    let mut targets = BTreeSet::new();
    branches.iter().for_each(|branch| assigned(&branch.body, &mut targets));
    otherwise.iter().for_each(|body| assigned(body, &mut targets));
    let Some(name) = targets.intersection(needed).next() else { return false };
    for branch in branches.iter_mut().filter(|branch| branch.body.is_empty()) {
        let span = branch.test.span;
        let unchanged = StmtKind::Assign { target: Ident { name: name.clone(), span }, value: Expr::new(ExprKind::Name(name.clone()), span) };
        branch.body.push(Stmt { kind: unchanged, span, leading: Vec::new(), comment: None });
    }
    true
}

fn undrawn(body: &mut Vec<Stmt>) {
    body.retain(|stmt| !matches!(stmt.kind, StmtKind::Expr(_)));
    for stmt in body {
        stmt.leading.clear();
        stmt.comment = None;
        match &mut stmt.kind {
            StmtKind::For { body, .. } => undrawn(body),
            StmtKind::If { branches, otherwise } => {
                branches.iter_mut().for_each(|branch| undrawn(&mut branch.body));
                otherwise.iter_mut().for_each(undrawn);
            }
            _ => {}
        }
    }
}
