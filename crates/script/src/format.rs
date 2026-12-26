use crate::ast::{Expr, ExprKind, Module, Stmt, StmtKind, Trivia};

pub(crate) fn module(module: &Module) -> String {
    let mut out = String::new();
    block(&mut out, &module.body, 0);
    trivia(&mut out, &module.trailing, 0);
    out
}

fn indent(out: &mut String, level: usize) {
    for _ in 0..level {
        out.push_str("    ");
    }
}

fn trivia(out: &mut String, items: &[Trivia], level: usize) {
    for item in items {
        match item {
            Trivia::Blank => out.push('\n'),
            Trivia::Comment(text) => {
                indent(out, level);
                out.push_str(text);
                out.push('\n');
            }
        }
    }
}

fn block(out: &mut String, body: &[Stmt], level: usize) {
    for stmt in body {
        statement(out, stmt, level);
    }
}

fn line_end(out: &mut String, comment: &Option<String>) {
    if let Some(text) = comment {
        out.push_str("  ");
        out.push_str(text);
    }
    out.push('\n');
}

fn statement(out: &mut String, stmt: &Stmt, level: usize) {
    trivia(out, &stmt.leading, level);
    indent(out, level);
    match &stmt.kind {
        StmtKind::Assign { target, value } => {
            out.push_str(&target.name);
            out.push_str(" = ");
            expr(out, value);
            line_end(out, &stmt.comment);
        }
        StmtKind::Update { target, op, value } => {
            out.push_str(&target.name);
            out.push(' ');
            out.push_str(op.symbol());
            out.push_str("= ");
            expr(out, value);
            line_end(out, &stmt.comment);
        }
        StmtKind::Unpack { targets, values } => {
            for (i, target) in targets.iter().enumerate() {
                if i > 0 {
                    out.push_str(", ");
                }
                out.push_str(&target.name);
            }
            out.push_str(" = ");
            for (i, value) in values.iter().enumerate() {
                if i > 0 {
                    out.push_str(", ");
                }
                expr(out, value);
            }
            line_end(out, &stmt.comment);
        }
        StmtKind::Expr(value) => {
            expr(out, value);
            line_end(out, &stmt.comment);
        }
        StmtKind::Return(value) => {
            out.push_str("return ");
            expr(out, value);
            line_end(out, &stmt.comment);
        }
        StmtKind::Def(def) => {
            out.push_str("def ");
            out.push_str(&def.name.name);
            out.push('(');
            for (i, param) in def.params.iter().enumerate() {
                if i > 0 {
                    out.push_str(", ");
                }
                out.push_str(&param.name.name);
                if let Some(default) = &param.default {
                    out.push('=');
                    expr(out, default);
                }
            }
            out.push_str("):");
            line_end(out, &stmt.comment);
            block(out, &def.body, level + 1);
        }
        StmtKind::For { var, iter, body } => {
            out.push_str("for ");
            out.push_str(&var.name);
            out.push_str(" in ");
            expr(out, iter);
            out.push(':');
            line_end(out, &stmt.comment);
            block(out, body, level + 1);
        }
        StmtKind::If { branches, otherwise } => {
            for (i, branch) in branches.iter().enumerate() {
                if i > 0 {
                    indent(out, level);
                    out.push_str("elif ");
                } else {
                    out.push_str("if ");
                }
                expr(out, &branch.test);
                out.push(':');
                if i == 0 {
                    line_end(out, &stmt.comment);
                } else {
                    out.push('\n');
                }
                block(out, &branch.body, level + 1);
            }
            if let Some(body) = otherwise {
                indent(out, level);
                out.push_str("else:\n");
                block(out, body, level + 1);
            }
        }
    }
}

pub(crate) fn expr(out: &mut String, value: &Expr) {
    match &value.kind {
        ExprKind::Number { text, .. } | ExprKind::Str { text, .. } => out.push_str(text),
        ExprKind::Bool(true) => out.push_str("True"),
        ExprKind::Bool(false) => out.push_str("False"),
        ExprKind::Name(name) => out.push_str(name),
        ExprKind::Paren(inner) => {
            out.push('(');
            expr(out, inner);
            out.push(')');
        }
        ExprKind::Unary { op, operand } => {
            out.push_str(op.symbol());
            if matches!(op, crate::ast::UnaryOp::Not) {
                out.push(' ');
            }
            expr(out, operand);
        }
        ExprKind::Binary { op, left, right } => {
            expr(out, left);
            out.push(' ');
            out.push_str(op.symbol());
            out.push(' ');
            expr(out, right);
        }
        ExprKind::Logic { op, left, right } => {
            expr(out, left);
            out.push(' ');
            out.push_str(op.symbol());
            out.push(' ');
            expr(out, right);
        }
        ExprKind::Compare { left, rest } => {
            expr(out, left);
            for (op, operand) in rest {
                out.push(' ');
                out.push_str(op.symbol());
                out.push(' ');
                expr(out, operand);
            }
        }
        ExprKind::Conditional { then, test, otherwise } => {
            expr(out, then);
            out.push_str(" if ");
            expr(out, test);
            out.push_str(" else ");
            expr(out, otherwise);
        }
        ExprKind::Call { callee, args } => {
            expr(out, callee);
            out.push('(');
            for (i, arg) in args.iter().enumerate() {
                if i > 0 {
                    out.push_str(", ");
                }
                if let Some(name) = &arg.name {
                    out.push_str(&name.name);
                    out.push('=');
                }
                expr(out, &arg.value);
            }
            out.push(')');
        }
        ExprKind::Attribute { value, name } => {
            expr(out, value);
            out.push('.');
            out.push_str(&name.name);
        }
        ExprKind::Subscript { value, index } => {
            expr(out, value);
            out.push('[');
            expr(out, index);
            out.push(']');
        }
    }
}
