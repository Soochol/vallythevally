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
const UNMOVABLE_SETTING: &str = "봉마다 달라지거나 반복에 기대는 숫자 설정은 주봉·월봉 조건으로 옮길 수 없습니다.";
const UNMOVABLE_DEFAULT: &str = "함수의 기본값이 봉마다 달라지는 값을 읽으면 주봉·월봉 조건으로 옮길 수 없습니다.";
const UNMOVABLE_DRAWING: &str = "함수나 반복 안에서 그린 선·표시는 전략 코드로 옮길 수 없습니다. 값을 변수에 담아 조건에서 고르세요.";
const DIFFERING_PARAMS: &str = "반복해서 만든 숫자 설정에 서로 다른 값을 정해 전략 코드로 옮길 수 없습니다.";

pub fn inline(source: &str, rule: &Rule, params: &BTreeMap<String, f64>, prefix: &str) -> Result<Inlined, String> {
    let Extracted { body, condition, bars_to_require, .. } = extracted(source, rule, params, prefix)?;
    Ok(Inlined { statements: formatted(body), condition, bars_to_require })
}

pub fn inline_function(source: &str, rule: &Rule, params: &BTreeMap<String, f64>, prefix: &str, returned: impl FnOnce(&str, Option<u64>) -> String) -> Result<Wrapped, String> {
    let Extracted { body, condition, prefix, bars_to_require } = extracted(source, rule, params, prefix)?;
    let (mut defs, statements): (Vec<Stmt>, Vec<Stmt>) = body.into_iter().partition(|stmt| matches!(stmt.kind, StmtKind::Def(_)));
    let mut taken = BTreeSet::new();
    assigned(&statements, &mut taken);
    for def in definitions(&defs) {
        taken.insert(def.name.name.clone());
        taken.extend(def.params.iter().map(|param| param.name.name.clone()));
        assigned(&def.body, &mut taken);
    }
    let (mut top, mut inner) = settings_apart(statements, &prefix, &mut taken)?;
    pass_wrapped_variables(&mut defs, &mut inner)?;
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

fn is_constant(expr: &Expr, constants: &BTreeSet<String>) -> bool {
    match &expr.kind {
        ExprKind::Name(name) => constants.contains(name),
        ExprKind::Call { callee, args } => {
            matches!(&callee.kind, ExprKind::Name(name) if CONSTANT_CALLS.contains(&name.as_str())) && args.iter().all(|arg| is_constant(&arg.value, constants))
        }
        ExprKind::Attribute { .. } | ExprKind::Subscript { .. } => false,
        _ => children(expr).into_iter().all(|child| is_constant(child, constants)),
    }
}

fn settings_apart(statements: Vec<Stmt>, prefix: &str, taken: &mut BTreeSet<String>) -> Result<(Vec<Stmt>, Vec<Stmt>), String> {
    let mut targets = Vec::new();
    targets_of(&statements, &mut targets);
    let (mut top, mut inner) = (Vec::new(), Vec::new());
    let mut constants = BTreeSet::new();
    let mut numbered = 0;
    let mut movable = true;
    for mut stmt in statements {
        if let StmtKind::Assign { target, value } = &stmt.kind
            && targets.iter().filter(|name| **name == target.name).count() == 1
            && is_constant(value, &constants)
        {
            constants.insert(target.name.clone());
            top.push(stmt);
            continue;
        }
        rewrite(std::slice::from_mut(&mut stmt), &mut |expr| {
            let ExprKind::Call { callee, .. } = &expr.kind else { return };
            if !matches!(&callee.kind, ExprKind::Name(name) if name == crate::builtins::PARAM) {
                return;
            }
            if !is_constant(expr, &constants) {
                movable = false;
                return;
            }
            numbered += 1;
            let name = untaken(format!("{prefix}p{numbered}"), taken);
            let span = expr.span;
            let value = std::mem::replace(expr, Expr::new(ExprKind::Name(name.clone()), span));
            top.push(Stmt { kind: StmtKind::Assign { target: Ident { name, span }, value }, span, leading: Vec::new(), comment: None });
        });
        inner.push(stmt);
    }
    movable.then_some((top, inner)).ok_or_else(|| UNMOVABLE_SETTING.to_string())
}

fn pass_wrapped_variables(defs: &mut [Stmt], inner: &mut [Stmt]) -> Result<(), String> {
    let mut wrapped = BTreeSet::new();
    assigned(inner, &mut wrapped);
    let mut read: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for def in definitions(defs) {
        let mut used = BTreeSet::new();
        block_names(&def.body, &mut used);
        let mut locals: BTreeSet<String> = def.params.iter().map(|param| param.name.name.clone()).collect();
        assigned(&def.body, &mut locals);
        read.insert(def.name.name.clone(), used.difference(&locals).cloned().collect());
    }
    let mut needs: BTreeMap<String, BTreeSet<String>> = read.iter().map(|(name, used)| (name.clone(), used.intersection(&wrapped).cloned().collect())).collect();
    loop {
        let mut grown = false;
        for (name, used) in &read {
            let through: Vec<String> = used.iter().filter_map(|called| needs.get(called)).flatten().cloned().collect();
            let held = needs.entry(name.clone()).or_default();
            for variable in through {
                grown |= held.insert(variable);
            }
        }
        if !grown {
            break;
        }
    }
    needs.retain(|_, variables| !variables.is_empty());
    for def in definitions(defs) {
        let mut used = BTreeSet::new();
        def.params.iter().filter_map(|param| param.default.as_ref()).for_each(|default| names(default, &mut used));
        if used.iter().any(|name| wrapped.contains(name) || needs.contains_key(name)) {
            return Err(UNMOVABLE_DEFAULT.to_string());
        }
    }
    let pass = &mut |expr: &mut Expr| {
        let span = expr.span;
        if let ExprKind::Call { callee, args } = &mut expr.kind
            && let ExprKind::Name(name) = &callee.kind
            && let Some(variables) = needs.get(name)
        {
            args.splice(0..0, variables.iter().map(|variable| Arg { name: None, value: Expr::new(ExprKind::Name(variable.clone()), span) }));
        }
    };
    rewrite(defs, pass);
    rewrite(inner, pass);
    for stmt in defs {
        if let StmtKind::Def(def) = &mut stmt.kind
            && let Some(variables) = needs.get(&def.name.name)
        {
            let span = def.name.span;
            def.params.splice(0..0, variables.iter().map(|variable| DefParam { name: Ident { name: variable.clone(), span }, default: None }));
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

fn rewrite(body: &mut [Stmt], change: &mut impl FnMut(&mut Expr)) {
    fn each(expr: &mut Expr, change: &mut impl FnMut(&mut Expr)) {
        change(expr);
        for child in children_mut(expr) {
            each(child, change);
        }
    }
    for stmt in body {
        match &mut stmt.kind {
            StmtKind::Assign { value, .. } | StmtKind::Update { value, .. } | StmtKind::Expr(value) | StmtKind::Return(value) => each(value, change),
            StmtKind::Unpack { values, .. } => values.iter_mut().for_each(|value| each(value, change)),
            StmtKind::Def(def) => rewrite(&mut def.body, change),
            StmtKind::For { iter, body, .. } => {
                each(iter, change);
                rewrite(body, change);
            }
            StmtKind::If { branches, otherwise } => {
                for branch in branches {
                    each(&mut branch.test, change);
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
                    let mut locals: BTreeSet<String> = def.params.iter().map(|param| param.name.name.clone()).collect();
                    assigned(&def.body, &mut locals);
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
                    let mut locals: BTreeSet<String> = def.params.iter().map(|param| param.name.name.clone()).collect();
                    assigned(&def.body, &mut locals);
                    needed.extend(used.difference(&locals).cloned());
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
