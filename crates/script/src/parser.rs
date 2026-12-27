use crate::ast::{Arg, BinaryOp, Branch, CompareOp, Def, DefParam, Expr, ExprKind, Ident, LogicOp, Module, Stmt, StmtKind, Trivia, UnaryOp};
use crate::check::{object, subject, topic};
use crate::diagnostic::{Blocked, Category, Diagnostics, Pos, Span};
use crate::lexer::{Token, TokenKind, TriviaItem, TriviaKind};
use crate::limits;

const KEYWORDS: [&str; 35] = [
    "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
];

pub(crate) fn is_keyword(name: &str) -> bool {
    KEYWORDS.contains(&name)
}

#[derive(Debug)]
pub(crate) struct Fail;

type Parse<T> = Result<T, Fail>;

pub(crate) struct Parser<'a> {
    tokens: Vec<Token>,
    pos: usize,
    trivia: Vec<TriviaItem>,
    next_trivia: usize,
    nesting: usize,
    recursion: usize,
    diagnostics: &'a mut Diagnostics,
}

pub(crate) fn parse(tokens: Vec<Token>, trivia: Vec<TriviaItem>, diagnostics: &mut Diagnostics) -> Option<Module> {
    let mut parser = Parser { tokens, pos: 0, trivia, next_trivia: 0, nesting: 0, recursion: 0, diagnostics };
    let module = parser.module();
    if parser.diagnostics.is_empty() { Some(module) } else { None }
}

fn outside(keyword: &str) -> String {
    let advice = match keyword {
        "class" => " 식과 `def` 함수로 쓰세요.",
        "lambda" => " `def`로 함수를 만드세요.",
        "try" | "except" | "finally" | "raise" | "assert" => " 계산할 수 없는 칸은 결측으로 처리됩니다.",
        "with" => " 전략 코드는 파일이나 자원을 열지 않습니다.",
        "global" | "nonlocal" => " 함수는 값을 `return`으로 돌려주세요.",
        "del" => " 이름에 새 값을 대입하세요.",
        "yield" | "async" | "await" => " 식은 전 구간에 한 번에 계산됩니다.",
        "break" | "continue" => " 반복은 `for … in range(상수)`와 `for bar in bars:`만 받고, 중간에 멈추거나 건너뛰지 않습니다.",
        "pass" => " 빈 함수는 만들 수 없습니다.",
        "None" => " 값이 없는 칸은 결측으로 처리됩니다.",
        _ => "",
    };
    format!("{} 전략 코드에서 쓰지 않습니다.{advice}", topic(keyword))
}

impl Parser<'_> {
    fn peek(&self) -> &TokenKind {
        &self.tokens[self.pos.min(self.tokens.len() - 1)].kind
    }

    fn peek_at(&self, offset: usize) -> &TokenKind {
        &self.tokens[(self.pos + offset).min(self.tokens.len() - 1)].kind
    }

    fn span(&self) -> Span {
        self.tokens[self.pos.min(self.tokens.len() - 1)].span
    }

    fn previous_span(&self) -> Span {
        self.tokens[self.pos.saturating_sub(1).min(self.tokens.len() - 1)].span
    }

    fn advance(&mut self) -> Token {
        let token = self.tokens[self.pos.min(self.tokens.len() - 1)].clone();
        if self.pos < self.tokens.len() - 1 {
            self.pos += 1;
        }
        token
    }

    fn is_op(&self, op: &str) -> bool {
        matches!(self.peek(), TokenKind::Op(o) if *o == op)
    }

    fn is_name(&self, name: &str) -> bool {
        matches!(self.peek(), TokenKind::Name(n) if n == name)
    }

    fn eat_op(&mut self, op: &str) -> bool {
        if self.is_op(op) {
            self.advance();
            true
        } else {
            false
        }
    }

    fn eat_name(&mut self, name: &str) -> bool {
        if self.is_name(name) {
            self.advance();
            true
        } else {
            false
        }
    }

    fn error<T>(&mut self, span: Span, category: Category, message: impl Into<String>) -> Parse<T> {
        self.diagnostics.report(span, category, message);
        Err(Fail)
    }

    fn describe_subject(&self) -> String {
        match self.peek() {
            TokenKind::Name(name) => subject(name),
            TokenKind::Number { text, .. } => subject(text),
            TokenKind::Str { .. } => "문자열이".to_string(),
            TokenKind::Op(op) => subject(op),
            TokenKind::Newline => "줄 끝이".to_string(),
            TokenKind::Indent => "들여쓰기가".to_string(),
            TokenKind::Dedent => "내어쓰기가".to_string(),
            TokenKind::End => "코드 끝이".to_string(),
        }
    }

    fn expect_op(&mut self, op: &str) -> Parse<Span> {
        if self.is_op(op) {
            Ok(self.advance().span)
        } else {
            let found = self.describe_subject();
            self.error(self.span(), Category::Syntax, format!("`{op}`가 와야 하는데 {found} 왔습니다."))
        }
    }

    fn expect_newline(&mut self) -> Parse<()> {
        match self.peek() {
            TokenKind::Newline => {
                self.advance();
                Ok(())
            }
            TokenKind::End | TokenKind::Dedent => Ok(()),
            TokenKind::Op(";") => self.error(self.span(), Category::OutsideSubset, "`;`는 전략 코드에서 쓰지 않습니다. 한 줄에 문장 하나만 쓰세요."),
            _ => {
                let found = self.describe_subject();
                self.error(self.span(), Category::Syntax, format!("줄이 끝나야 하는데 {found} 왔습니다."))
            }
        }
    }

    fn take_leading(&mut self, line: u32) -> Vec<Trivia> {
        let mut leading = Vec::new();
        while let Some(item) = self.trivia.get(self.next_trivia) {
            if item.line >= line {
                break;
            }
            let trivia = match &item.kind {
                TriviaKind::Blank => Trivia::Blank,
                TriviaKind::Comment { text, .. } => Trivia::Comment(text.clone()),
            };
            self.next_trivia += 1;
            push_trivia(&mut leading, trivia);
        }
        leading
    }

    fn take_line_end(&mut self, end_line: u32, leading: &mut Vec<Trivia>) -> Option<String> {
        let mut comment = None;
        while let Some(item) = self.trivia.get(self.next_trivia) {
            if item.line > end_line {
                break;
            }
            self.next_trivia += 1;
            match &item.kind {
                TriviaKind::Comment { text, after_code: true } if item.line == end_line && comment.is_none() => comment = Some(text.clone()),
                TriviaKind::Comment { text, .. } => leading.push(Trivia::Comment(text.clone())),
                TriviaKind::Blank => {}
            }
        }
        comment
    }

    fn take_rest(&mut self) -> Vec<Trivia> {
        let mut rest = Vec::new();
        while let Some(item) = self.trivia.get(self.next_trivia) {
            self.next_trivia += 1;
            let trivia = match &item.kind {
                TriviaKind::Blank => Trivia::Blank,
                TriviaKind::Comment { text, .. } => Trivia::Comment(text.clone()),
            };
            push_trivia(&mut rest, trivia);
        }
        rest
    }

    fn module(&mut self) -> Module {
        let mut body = Vec::new();
        loop {
            match self.peek() {
                TokenKind::End => break,
                TokenKind::Newline | TokenKind::Dedent => {
                    self.advance();
                }
                TokenKind::Indent => {
                    let span = self.span();
                    self.diagnostics.report(span, Category::Syntax, "들여쓰기가 필요 없는 자리에 들여썼습니다.");
                    self.advance();
                }
                _ => {
                    if self.diagnostics.full() {
                        break;
                    }
                    if let Ok(stmt) = self.statement() {
                        body.push(stmt);
                    }
                }
            }
        }
        let trailing = self.take_rest();
        Module { body, trailing }
    }

    fn sync(&mut self) {
        loop {
            match self.peek() {
                TokenKind::End => return,
                TokenKind::Newline => {
                    self.advance();
                    break;
                }
                TokenKind::Dedent => return,
                _ => {
                    self.advance();
                }
            }
        }
        self.skip_block();
    }

    fn skip_block(&mut self) {
        if !matches!(self.peek(), TokenKind::Indent) {
            return;
        }
        self.advance();
        let mut depth = 1usize;
        while depth > 0 {
            match self.peek() {
                TokenKind::End => return,
                TokenKind::Indent => depth += 1,
                TokenKind::Dedent => depth -= 1,
                _ => {}
            }
            self.advance();
        }
    }

    fn sync_compound(&mut self) {
        self.sync();
        while matches!(self.peek(), TokenKind::Name(n) if matches!(n.as_str(), "except" | "finally" | "else" | "elif")) {
            self.sync();
        }
    }

    fn statement(&mut self) -> Parse<Stmt> {
        let start = self.span();
        let mut leading = self.take_leading(start.start.line);
        let parsed = self.statement_kind(start, &mut leading);
        let (kind, comment) = match parsed {
            Ok(done) => done,
            Err(Fail) => {
                self.next_trivia_after(self.previous_span().end.line);
                return Err(Fail);
            }
        };
        let span = start.to(self.statement_end(&kind));
        Ok(Stmt { kind, span, leading, comment })
    }

    fn next_trivia_after(&mut self, line: u32) {
        while self.trivia.get(self.next_trivia).is_some_and(|t| t.line <= line) {
            self.next_trivia += 1;
        }
    }

    fn statement_end(&self, kind: &StmtKind) -> Span {
        match kind {
            StmtKind::Assign { value, .. } | StmtKind::Update { value, .. } => value.span,
            StmtKind::Expr(expr) | StmtKind::Return(expr) => expr.span,
            StmtKind::Unpack { targets, values } => values.last().map_or(targets[0].span, |v| v.span),
            StmtKind::Def(def) => def.body.last().map_or(def.name.span, |s| s.span),
            StmtKind::For { body, var, .. } => body.last().map_or(var.span, |s| s.span),
            StmtKind::If { branches, otherwise } => otherwise.as_ref().and_then(|b| b.last()).or_else(|| branches.last().and_then(|b| b.body.last())).map_or(self.previous_span(), |s| s.span),
        }
    }

    fn statement_kind(&mut self, start: Span, leading: &mut Vec<Trivia>) -> Parse<(StmtKind, Option<String>)> {
        let keyword = match self.peek() {
            TokenKind::Name(name) if is_keyword(name) => Some(name.clone()),
            _ => None,
        };
        match keyword.as_deref() {
            Some("def") => self.def(leading),
            Some("for") => self.for_stmt(leading),
            Some("if") => self.if_stmt(leading),
            Some("return") => {
                self.advance();
                if matches!(self.peek(), TokenKind::Newline | TokenKind::End | TokenKind::Dedent) {
                    let span = self.previous_span();
                    self.sync();
                    return self.error(span, Category::Invalid, "`return`에 돌려줄 값이 없습니다.");
                }
                let value = self.guarded(|p| p.expression())?;
                if self.is_op(",") {
                    let span = self.span();
                    self.sync();
                    return self.error(span, Category::OutsideSubset, "`return`은 값 하나만 돌려줍니다. `return a`처럼 하나만 쓰고, 다른 값은 함수를 하나 더 만드세요.");
                }
                self.finish_simple(StmtKind::Return(value), leading)
            }
            Some("import" | "from") => {
                self.sync();
                self.error(start, Category::Blocked(Blocked::Import), "`import`는 쓸 수 없습니다. 전략 코드는 외부 모듈을 불러올 수 없고, 필요한 함수는 내장 함수로 제공됩니다.")
            }
            Some("while") => {
                self.sync_compound();
                self.error(start, Category::Blocked(Blocked::While), "`while`은 쓸 수 없습니다. 끝나지 않을 수 있는 반복이라 막습니다. 상수 횟수 반복은 `for … in range(상수)`, 봉을 따라 이어 계산할 때는 `for bar in bars:`를 쓰세요.")
            }
            Some(kw @ ("class" | "try" | "with" | "async")) => {
                let message = outside(kw);
                self.sync_compound();
                self.error(start, Category::OutsideSubset, message)
            }
            Some(kw @ ("raise" | "assert" | "global" | "nonlocal" | "del" | "yield" | "await" | "pass" | "break" | "continue")) => {
                let message = outside(kw);
                self.sync();
                self.error(start, Category::OutsideSubset, message)
            }
            Some(kw @ ("elif" | "else" | "except" | "finally")) => {
                let message = format!("`{kw}` 앞에 짝이 되는 문장이 없습니다.");
                self.sync();
                self.error(start, Category::Syntax, message)
            }
            _ if self.is_op("@") => {
                self.sync();
                self.error(start, Category::OutsideSubset, "데코레이터(`@`)는 전략 코드에서 쓰지 않습니다.")
            }
            _ => self.simple_statement(leading),
        }
    }

    fn finish_simple(&mut self, kind: StmtKind, leading: &mut Vec<Trivia>) -> Parse<(StmtKind, Option<String>)> {
        let end_line = self.previous_span().end.line;
        if let Err(fail) = self.expect_newline() {
            self.sync();
            return Err(fail);
        }
        let comment = self.take_line_end(end_line, leading);
        Ok((kind, comment))
    }

    fn guarded<T>(&mut self, f: impl FnOnce(&mut Self) -> Parse<T>) -> Parse<T> {
        match f(self) {
            Ok(value) => Ok(value),
            Err(fail) => {
                self.sync();
                Err(fail)
            }
        }
    }

    fn after_doubled_sign(&self) -> bool {
        let sign = |back: usize| self.pos.checked_sub(back).map(|at| &self.tokens[at].kind);
        matches!((sign(2), sign(1)), (Some(TokenKind::Op("+")), Some(TokenKind::Op("+"))) | (Some(TokenKind::Op("-")), Some(TokenKind::Op("-"))))
    }

    fn doubled_sign(&self) -> Option<(&str, char)> {
        let TokenKind::Name(name) = self.peek() else { return None };
        let sign = match (self.peek_at(1), self.peek_at(2)) {
            (TokenKind::Op("+"), TokenKind::Op("+")) => '+',
            (TokenKind::Op("-"), TokenKind::Op("-")) => '-',
            _ => return None,
        };
        matches!(self.peek_at(3), TokenKind::Newline | TokenKind::End | TokenKind::Dedent).then_some((name, sign))
    }

    fn simple_statement(&mut self, leading: &mut Vec<Trivia>) -> Parse<(StmtKind, Option<String>)> {
        if let Some((name, sign)) = self.doubled_sign() {
            let message = format!("`{sign}{sign}`는 전략 코드에서 쓰지 않습니다. `{name} {sign}= 1`처럼 쓰세요.");
            self.advance();
            let span = self.span();
            self.sync();
            return self.error(span, Category::OutsideSubset, message);
        }
        let expr = self.guarded(|p| p.expression())?;
        if self.is_op(",") {
            return self.unpack_statement(expr, leading);
        }
        if let TokenKind::Op(op) = self.peek() {
            let op = *op;
            if let Some(update) = update_op(op) {
                return self.update_statement(expr, update, op, leading);
            }
            if op == ":=" {
                let span = self.span();
                self.sync();
                return self.error(span, Category::OutsideSubset, "`:=`는 전략 코드에서 쓰지 않습니다. `x = 1`처럼 `=`로 대입하세요.");
            }
            if op.len() >= 2 && op.ends_with('=') && !matches!(op, "==" | "!=" | "<=" | ">=") {
                let span = self.span();
                self.sync();
                let base = &op[..op.len() - 1];
                return self.error(span, Category::OutsideSubset, format!("`{op}`는 전략 코드에서 쓰지 않습니다. `x = x {base} …`처럼 쓰세요."));
            }
            if op == ":" {
                let span = self.span();
                self.sync();
                return self.error(span, Category::OutsideSubset, "형 표기(`x: int`)는 전략 코드에서 쓰지 않습니다.");
            }
        }
        if !self.is_op("=") {
            return self.finish_simple(StmtKind::Expr(expr), leading);
        }
        let eq = self.advance().span;
        let target = self.target(expr)?;
        let value = self.assigned_value(eq, "=")?;
        self.refuse_chain()?;
        if self.is_op(",") {
            let span = self.span();
            self.sync();
            return self.error(span, Category::OutsideSubset, format!("`{}` 하나에 값을 여럿 담을 수 없습니다. `a, b = 5, 20`처럼 값마다 이름을 쓰세요.", target.name));
        }
        self.finish_simple(StmtKind::Assign { target, value }, leading)
    }

    fn refuse_chain(&mut self) -> Parse<()> {
        if !self.is_op("=") {
            return Ok(());
        }
        let span = self.span();
        self.sync();
        self.error(span, Category::OutsideSubset, "`a = b = 값`처럼 이어 대입하는 문법은 전략 코드에서 쓰지 않습니다. `b = 값`, `a = b`처럼 한 줄에 하나씩 쓰세요.")
    }

    fn at_statement_end(&self) -> bool {
        matches!(self.peek(), TokenKind::Newline | TokenKind::End | TokenKind::Dedent)
    }

    fn unpack_statement(&mut self, first: Expr, leading: &mut Vec<Trivia>) -> Parse<(StmtKind, Option<String>)> {
        let mut names = vec![first];
        while self.is_op(",") {
            let comma = self.advance().span;
            if self.is_op("=") || self.at_statement_end() {
                self.sync();
                return self.error(comma, Category::Syntax, "`,` 뒤에 이름이 없습니다. `a, b = 5, 20`처럼 쓰세요.");
            }
            names.push(self.guarded(|p| p.expression())?);
        }
        if let TokenKind::Op(op) = self.peek()
            && update_op(op).is_some()
        {
            let message = format!("`{op}`는 이름 하나에만 씁니다. `a {op} 1`, `b {op} 1`처럼 한 줄에 하나씩 쓰세요.");
            let span = self.span();
            self.sync();
            return self.error(span, Category::OutsideSubset, message);
        }
        if !self.is_op("=") {
            let span = self.span();
            self.sync();
            return self.error(span, Category::Syntax, "이름을 `,`로 늘어놓으면 `=`가 뒤따라야 합니다. `a, b = 5, 20`처럼 쓰세요.");
        }
        let eq = self.advance().span;
        let targets = names.into_iter().map(|name| self.target(name)).collect::<Parse<Vec<_>>>()?;
        let mut values = vec![self.assigned_value(eq, "=")?];
        while self.is_op(",") {
            let comma = self.advance().span;
            if self.at_statement_end() {
                return self.error(comma, Category::Syntax, "값 뒤의 `,`를 지우세요. `a, b = 5, 20`처럼 씁니다.");
            }
            values.push(self.guarded(|p| p.expression())?);
        }
        self.refuse_chain()?;
        self.finish_simple(StmtKind::Unpack { targets, values }, leading)
    }

    fn target(&mut self, expr: Expr) -> Parse<Ident> {
        let target = match expr.kind {
            ExprKind::Name(name) => Ident { name, span: expr.span },
            ExprKind::Attribute { name, .. } => {
                self.sync();
                return self.error(name.span, Category::Blocked(Blocked::Escape), format!("속성 접근 {} 쓸 수 없습니다. `.shift(n)`만 받습니다.", topic(&format!(".{}", name.name))));
            }
            ExprKind::Subscript { .. } => {
                self.sync();
                return self.error(expr.span, Category::OutsideSubset, "지난 봉에는 대입할 수 없습니다. `x = …`처럼 이번 봉의 값을 정하세요.");
            }
            _ => {
                self.sync();
                return self.error(expr.span, Category::Syntax, "대입할 수 없는 자리입니다. `=` 왼쪽에는 `x = …`, `a, b = …`처럼 이름만 씁니다.");
            }
        };
        if is_keyword(&target.name) {
            self.sync();
            return self.error(target.span, Category::Syntax, format!("`{}`에는 대입할 수 없습니다.", target.name));
        }
        Ok(target)
    }

    fn assigned_value(&mut self, at: Span, symbol: &str) -> Parse<Expr> {
        if self.at_statement_end() {
            self.sync();
            return self.error(at, Category::Syntax, format!("`{symbol}` 오른쪽에 값이 없습니다. `x {symbol} 1`처럼 씁니다."));
        }
        self.guarded(|p| p.expression())
    }

    fn update_statement(&mut self, expr: Expr, op: BinaryOp, symbol: &str, leading: &mut Vec<Trivia>) -> Parse<(StmtKind, Option<String>)> {
        let at = self.advance().span;
        let target = self.target(expr)?;
        let value = self.assigned_value(at, symbol)?;
        self.finish_simple(StmtKind::Update { target, op, value }, leading)
    }

    fn ident(&mut self) -> Parse<Ident> {
        match self.peek().clone() {
            TokenKind::Name(name) if !is_keyword(&name) => {
                let span = self.advance().span;
                Ok(Ident { name, span })
            }
            _ => {
                let found = self.describe_subject();
                self.error(self.span(), Category::Syntax, format!("이름이 와야 하는데 {found} 왔습니다."))
            }
        }
    }

    fn suite(&mut self, leading: &mut Vec<Trivia>) -> Parse<(Vec<Stmt>, Option<String>)> {
        let colon_line = self.previous_span().end.line;
        if !matches!(self.peek(), TokenKind::Newline) {
            let start = self.span();
            let mut inner_leading = Vec::new();
            let (kind, comment) = self.statement_kind(start, &mut inner_leading)?;
            let span = start.to(self.statement_end(&kind));
            return Ok((vec![Stmt { kind, span, leading: inner_leading, comment }], None));
        }
        self.advance();
        let header_comment = self.take_line_end(colon_line, leading);
        if !matches!(self.peek(), TokenKind::Indent) {
            let found = self.describe_subject();
            return self.error(self.span(), Category::Syntax, format!("`:` 다음 줄은 들여써야 하는데 {found} 왔습니다."));
        }
        self.advance();
        self.nesting += 1;
        let mut body = Vec::new();
        loop {
            match self.peek() {
                TokenKind::Dedent => {
                    self.advance();
                    break;
                }
                TokenKind::End => break,
                TokenKind::Newline => {
                    self.advance();
                }
                TokenKind::Indent => {
                    let span = self.span();
                    self.diagnostics.report(span, Category::Syntax, "들여쓰기가 필요 없는 자리에 들여썼습니다.");
                    self.skip_block();
                }
                _ => {
                    if self.diagnostics.full() {
                        break;
                    }
                    if let Ok(stmt) = self.statement() {
                        body.push(stmt);
                    }
                }
            }
        }
        self.nesting -= 1;
        Ok((body, header_comment))
    }

    fn def(&mut self, leading: &mut Vec<Trivia>) -> Parse<(StmtKind, Option<String>)> {
        self.advance();
        let header = self.guarded(|p| {
            let name = p.ident()?;
            p.expect_op("(")?;
            let mut params: Vec<DefParam> = Vec::new();
            while !p.is_op(")") {
                if p.is_op("*") || p.is_op("**") || p.is_op("/") {
                    return p.error(p.span(), Category::OutsideSubset, "`*`, `**`, `/` 매개변수는 전략 코드에서 쓰지 않습니다.");
                }
                let param = p.ident()?;
                if p.is_op(":") {
                    return p.error(p.span(), Category::OutsideSubset, "형 표기(`x: int`)는 전략 코드에서 쓰지 않습니다.");
                }
                let default = if p.eat_op("=") { Some(p.expression()?) } else { None };
                if default.is_none() && params.last().is_some_and(|q| q.default.is_some()) {
                    return p.error(param.span, Category::Syntax, "기본값이 있는 매개변수 뒤에 기본값 없는 매개변수를 쓸 수 없습니다.");
                }
                if params.iter().any(|q| q.name.name == param.name) {
                    return p.error(param.span, Category::Syntax, format!("매개변수 {} 두 번 썼습니다.", object(&param.name)));
                }
                params.push(DefParam { name: param, default });
                if !p.eat_op(",") {
                    break;
                }
            }
            p.expect_op(")")?;
            if p.is_op("->") {
                return p.error(p.span(), Category::OutsideSubset, "형 표기(`-> int`)는 전략 코드에서 쓰지 않습니다.");
            }
            p.expect_op(":")?;
            Ok((name, params))
        })?;
        let (name, params) = header;
        if self.nesting > 0 {
            let span = name.span;
            self.suite(leading)?;
            return self.error(span, Category::OutsideSubset, "함수 안에 함수를 만드는 문법은 전략 코드에서 쓰지 않습니다.");
        }
        let (body, comment) = self.suite(leading)?;
        Ok((StmtKind::Def(Def { name, params, body }), comment))
    }

    fn for_stmt(&mut self, leading: &mut Vec<Trivia>) -> Parse<(StmtKind, Option<String>)> {
        self.advance();
        let (var, iter) = self.guarded(|p| {
            let var = p.ident()?;
            if p.is_op(",") {
                return p.error(p.span(), Category::OutsideSubset, "`for`의 변수는 하나입니다(튜플은 쓰지 않습니다). `for i in range(3):`처럼 쓰세요.");
            }
            if !p.eat_name("in") {
                let found = p.describe_subject();
                return p.error(p.span(), Category::Syntax, format!("`in`이 와야 하는데 {found} 왔습니다."));
            }
            let iter = p.expression()?;
            p.expect_op(":")?;
            Ok((var, iter))
        })?;
        let (body, comment) = self.suite(leading)?;
        if self.is_name("else") {
            let span = self.span();
            self.sync_compound();
            return self.error(span, Category::OutsideSubset, "`for … else`는 전략 코드에서 쓰지 않습니다.");
        }
        Ok((StmtKind::For { var, iter, body }, comment))
    }

    fn if_stmt(&mut self, leading: &mut Vec<Trivia>) -> Parse<(StmtKind, Option<String>)> {
        self.advance();
        let test = self.guarded(|p| {
            let test = p.expression()?;
            p.expect_op(":")?;
            Ok(test)
        })?;
        let (body, comment) = self.suite(leading)?;
        let mut branches = vec![Branch { test, body }];
        let mut otherwise = None;
        loop {
            if self.eat_name("elif") {
                let test = self.guarded(|p| {
                    let test = p.expression()?;
                    p.expect_op(":")?;
                    Ok(test)
                })?;
                let body = self.clause_suite()?;
                branches.push(Branch { test, body });
            } else if self.eat_name("else") {
                if self.is_name("if") {
                    let span = self.span();
                    self.sync_compound();
                    return self.error(span, Category::OutsideSubset, "`else if`는 전략 코드에서 쓰지 않습니다. `elif 조건:`으로 쓰세요.");
                }
                self.guarded(|p| p.expect_op(":"))?;
                otherwise = Some(self.clause_suite()?);
                break;
            } else {
                break;
            }
        }
        Ok((StmtKind::If { branches, otherwise }, comment))
    }

    fn clause_suite(&mut self) -> Parse<Vec<Stmt>> {
        let mut moved = Vec::new();
        let (mut body, comment) = self.suite(&mut moved)?;
        moved.extend(comment.map(Trivia::Comment));
        if let Some(first) = body.first_mut() {
            moved.append(&mut first.leading);
            first.leading = moved;
        }
        Ok(body)
    }

    fn make(&mut self, kind: ExprKind, span: Span) -> Parse<Expr> {
        let expr = Expr::new(kind, span);
        if expr.depth > limits::EXPR_DEPTH {
            return self.error(span, Category::Limit, format!("한도를 넘었습니다: 식 깊이 {} / {}", expr.depth, limits::EXPR_DEPTH));
        }
        Ok(expr)
    }

    fn enter(&mut self) -> Parse<()> {
        if self.recursion >= usize::from(limits::EXPR_DEPTH) {
            return self.error(self.span(), Category::Limit, format!("한도를 넘었습니다: 식 깊이 {} / {}", self.recursion + 1, limits::EXPR_DEPTH));
        }
        Ok(())
    }

    pub(crate) fn expression(&mut self) -> Parse<Expr> {
        self.enter()?;
        self.recursion += 1;
        let result = self.conditional();
        self.recursion -= 1;
        result
    }

    fn conditional(&mut self) -> Parse<Expr> {
        if self.is_name("lambda") {
            return self.error(self.span(), Category::OutsideSubset, outside("lambda"));
        }
        let then = self.or_test()?;
        if !self.eat_name("if") {
            return Ok(then);
        }
        let test = self.or_test()?;
        if !self.eat_name("else") {
            let found = self.describe_subject();
            return self.error(self.span(), Category::Syntax, format!("조건식에 `else`가 와야 하는데 {found} 왔습니다. `a if 조건 else b`로 씁니다."));
        }
        let otherwise = self.expression()?;
        let span = then.span.to(otherwise.span);
        self.make(ExprKind::Conditional { then: Box::new(then), test: Box::new(test), otherwise: Box::new(otherwise) }, span)
    }

    fn or_test(&mut self) -> Parse<Expr> {
        let mut left = self.and_test()?;
        while self.eat_name("or") {
            let right = self.and_test()?;
            let span = left.span.to(right.span);
            left = self.make(ExprKind::Logic { op: LogicOp::Or, left: Box::new(left), right: Box::new(right) }, span)?;
        }
        Ok(left)
    }

    fn and_test(&mut self) -> Parse<Expr> {
        let mut left = self.not_test()?;
        while self.eat_name("and") {
            let right = self.not_test()?;
            let span = left.span.to(right.span);
            left = self.make(ExprKind::Logic { op: LogicOp::And, left: Box::new(left), right: Box::new(right) }, span)?;
        }
        Ok(left)
    }

    fn not_test(&mut self) -> Parse<Expr> {
        if self.is_name("not") {
            let start = self.advance().span;
            self.enter()?;
            self.recursion += 1;
            let operand = self.not_test();
            self.recursion -= 1;
            let operand = operand?;
            let span = start.to(operand.span);
            return self.make(ExprKind::Unary { op: UnaryOp::Not, operand: Box::new(operand) }, span);
        }
        self.comparison()
    }

    fn compare_op(&mut self) -> Parse<Option<CompareOp>> {
        let op = match self.peek() {
            TokenKind::Op("<") => CompareOp::Lt,
            TokenKind::Op("<=") => CompareOp::Le,
            TokenKind::Op(">") => CompareOp::Gt,
            TokenKind::Op(">=") => CompareOp::Ge,
            TokenKind::Op("==") => CompareOp::Eq,
            TokenKind::Op("!=") => CompareOp::Ne,
            TokenKind::Name(n) if n == "in" || n == "is" || (n == "not" && matches!(self.peek_at(1), TokenKind::Name(m) if m == "in")) => {
                let word = if n == "not" { "not in".to_string() } else { n.clone() };
                return self.error(self.span(), Category::OutsideSubset, format!("`{word}` 비교는 전략 코드에서 쓰지 않습니다. `==`, `<` 같은 비교를 쓰세요."));
            }
            _ => return Ok(None),
        };
        self.advance();
        Ok(Some(op))
    }

    fn comparison(&mut self) -> Parse<Expr> {
        let left = self.bitwise()?;
        let mut rest = Vec::new();
        while let Some(op) = self.compare_op()? {
            rest.push((op, self.bitwise()?));
        }
        if rest.is_empty() {
            return Ok(left);
        }
        let span = left.span.to(rest.last().map_or(left.span, |(_, e)| e.span));
        self.make(ExprKind::Compare { left: Box::new(left), rest }, span)
    }

    fn bitwise(&mut self) -> Parse<Expr> {
        let left = self.arith()?;
        if let TokenKind::Op(op @ ("&" | "|" | "^" | "<<" | ">>")) = self.peek() {
            let advice = match *op {
                "&" => " `and`를 쓰세요.",
                "|" => " `or`를 쓰세요.",
                _ => "",
            };
            let message = format!("비트 연산 `{op}`는 전략 코드에서 쓰지 않습니다.{advice}");
            return self.error(self.span(), Category::OutsideSubset, message);
        }
        Ok(left)
    }

    fn arith(&mut self) -> Parse<Expr> {
        let mut left = self.term()?;
        loop {
            let op = match self.peek() {
                TokenKind::Op("+") => BinaryOp::Add,
                TokenKind::Op("-") => BinaryOp::Sub,
                _ => break,
            };
            self.advance();
            let right = self.term()?;
            let span = left.span.to(right.span);
            left = self.make(ExprKind::Binary { op, left: Box::new(left), right: Box::new(right) }, span)?;
        }
        Ok(left)
    }

    fn term(&mut self) -> Parse<Expr> {
        let mut left = self.factor()?;
        loop {
            let op = match self.peek() {
                TokenKind::Op("*") => BinaryOp::Mul,
                TokenKind::Op("/") => BinaryOp::Div,
                TokenKind::Op("//") => BinaryOp::FloorDiv,
                TokenKind::Op("%") => BinaryOp::Mod,
                TokenKind::Op("@") => return self.error(self.span(), Category::OutsideSubset, "행렬 곱 `@`는 전략 코드에서 쓰지 않습니다."),
                _ => break,
            };
            self.advance();
            let right = self.factor()?;
            let span = left.span.to(right.span);
            left = self.make(ExprKind::Binary { op, left: Box::new(left), right: Box::new(right) }, span)?;
        }
        Ok(left)
    }

    fn factor(&mut self) -> Parse<Expr> {
        let op = match self.peek() {
            TokenKind::Op("-") => Some(UnaryOp::Neg),
            TokenKind::Op("+") => Some(UnaryOp::Pos),
            TokenKind::Op("~") => return self.error(self.span(), Category::OutsideSubset, "비트 연산 `~`는 전략 코드에서 쓰지 않습니다. `not`을 쓰세요."),
            _ => None,
        };
        let Some(op) = op else { return self.power() };
        let start = self.advance().span;
        self.enter()?;
        self.recursion += 1;
        let operand = self.factor();
        self.recursion -= 1;
        let operand = operand?;
        let span = start.to(operand.span);
        self.make(ExprKind::Unary { op, operand: Box::new(operand) }, span)
    }

    fn power(&mut self) -> Parse<Expr> {
        let base = self.primary()?;
        if !self.eat_op("**") {
            return Ok(base);
        }
        self.enter()?;
        self.recursion += 1;
        let exponent = self.factor();
        self.recursion -= 1;
        let exponent = exponent?;
        let span = base.span.to(exponent.span);
        self.make(ExprKind::Binary { op: BinaryOp::Pow, left: Box::new(base), right: Box::new(exponent) }, span)
    }

    fn primary(&mut self) -> Parse<Expr> {
        let mut expr = self.atom()?;
        loop {
            if self.is_op("(") {
                self.advance();
                let args = self.arguments()?;
                let close = self.expect_op(")")?;
                let span = expr.span.to(close);
                expr = self.make(ExprKind::Call { callee: Box::new(expr), args }, span)?;
            } else if self.is_op(".") {
                self.advance();
                let name = self.ident()?;
                let span = expr.span.to(name.span);
                expr = self.make(ExprKind::Attribute { value: Box::new(expr), name }, span)?;
            } else if self.is_op("[") {
                expr = self.subscript(expr)?;
            } else {
                return Ok(expr);
            }
        }
    }

    fn subscript(&mut self, value: Expr) -> Parse<Expr> {
        self.advance();
        if self.is_op("]") {
            return self.error(self.span(), Category::Syntax, "빈 첨자 `x[]`는 쓸 수 없습니다. `x[1]`처럼 몇 봉 전인지 적으세요.");
        }
        if self.is_op(":") {
            return self.slice();
        }
        let index = self.expression()?;
        if self.is_op(":") {
            return self.slice();
        }
        if self.is_op(",") {
            return self.error(self.span(), Category::OutsideSubset, "첨자에는 봉 수 하나만 씁니다. `x[1]`, `x[2]`처럼 따로 쓰세요.");
        }
        let close = self.expect_op("]")?;
        let span = value.span.to(close);
        self.make(ExprKind::Subscript { value: Box::new(value), index: Box::new(index) }, span)
    }

    fn slice(&mut self) -> Parse<Expr> {
        self.error(self.span(), Category::OutsideSubset, "슬라이스 `x[1:3]`는 전략 코드에서 쓰지 않습니다. 식은 봉마다 값 하나라 구간을 담지 못합니다. 지난 값은 `x[1]`, 구간의 값은 `sum(x, 3)`·`highest(x, 3)`처럼 씁니다.")
    }

    fn arguments(&mut self) -> Parse<Vec<Arg>> {
        let mut args: Vec<Arg> = Vec::new();
        while !self.is_op(")") {
            if self.is_op("*") || self.is_op("**") {
                return self.error(self.span(), Category::OutsideSubset, "`*`, `**` 인수 펼치기는 전략 코드에서 쓰지 않습니다.");
            }
            let named = matches!(self.peek(), TokenKind::Name(n) if !is_keyword(n) || n == "from") && matches!(self.peek_at(1), TokenKind::Op("="));
            if named {
                let TokenKind::Name(raw) = self.peek().clone() else { unreachable!("이름 토큰을 위에서 확인했다") };
                let span = self.advance().span;
                let name = Ident { name: raw, span };
                self.advance();
                let value = self.expression()?;
                args.push(Arg { name: Some(name), value });
            } else {
                let value = self.expression()?;
                if args.iter().any(|a| a.name.is_some()) {
                    return self.error(value.span, Category::Syntax, "이름 있는 인수 뒤에 위치 인수를 쓸 수 없습니다.");
                }
                args.push(Arg { name: None, value });
            }
            if self.is_name("for") {
                return self.error(self.span(), Category::OutsideSubset, "내포(`… for … in …`)는 전략 코드에서 쓰지 않습니다.");
            }
            if !self.eat_op(",") {
                break;
            }
        }
        Ok(args)
    }

    fn atom(&mut self) -> Parse<Expr> {
        let token = self.peek().clone();
        let span = self.span();
        match token {
            TokenKind::Number { value, text } => {
                self.advance();
                self.make(ExprKind::Number { value, text }, span)
            }
            TokenKind::Str { value, text } => {
                self.advance();
                if matches!(self.peek(), TokenKind::Str { .. }) {
                    return self.error(self.span(), Category::OutsideSubset, "문자열 이어 붙이기는 전략 코드에서 쓰지 않습니다.");
                }
                self.make(ExprKind::Str { value, text }, span)
            }
            TokenKind::Name(name) => match name.as_str() {
                "True" | "False" => {
                    self.advance();
                    self.make(ExprKind::Bool(name == "True"), span)
                }
                "None" | "lambda" | "yield" | "await" => self.error(span, Category::OutsideSubset, outside(&name)),
                _ if is_keyword(&name) => self.error(span, Category::Syntax, format!("여기에 {} 올 수 없습니다.", subject(&name))),
                _ => {
                    self.advance();
                    self.make(ExprKind::Name(name), span)
                }
            },
            TokenKind::Op("(") => {
                self.advance();
                if self.is_op(")") {
                    return self.error(span, Category::OutsideSubset, "빈 괄호 `()`(튜플)는 전략 코드에서 쓰지 않습니다. 인수 없는 함수는 `atr()`처럼 이름 뒤에 붙여 씁니다.");
                }
                let inner = self.expression()?;
                if self.is_op(",") {
                    return self.error(self.span(), Category::OutsideSubset, "괄호로 묶은 여러 값(튜플)은 전략 코드에서 쓰지 않습니다. `a, b = 5, 20`처럼 괄호 없이 씁니다.");
                }
                if self.is_name("for") {
                    return self.error(self.span(), Category::OutsideSubset, "내포(`… for … in …`)는 전략 코드에서 쓰지 않습니다.");
                }
                if self.is_op(":=") {
                    return self.error(self.span(), Category::OutsideSubset, "`:=` 대입식은 전략 코드에서 쓰지 않습니다.");
                }
                let close = self.expect_op(")")?;
                self.make(ExprKind::Paren(Box::new(inner)), span.to(close))
            }
            TokenKind::Op("[") => self.error(span, Category::OutsideSubset, "리스트 `[…]`는 전략 코드에서 쓰지 않습니다. 여러 값은 `a, b = 5, 20`처럼 이름에 담고, 지난 값은 `x[1]`로 씁니다."),
            TokenKind::Op("{") => self.error(span, Category::OutsideSubset, "딕셔너리·집합 `{…}`는 전략 코드에서 쓰지 않습니다."),
            TokenKind::Op("...") => self.error(span, Category::OutsideSubset, "`...`는 전략 코드에서 쓰지 않습니다."),
            _ if self.at_statement_end() && self.after_doubled_sign() => self.error(self.previous_span(), Category::OutsideSubset, "`++`·`--`는 전략 코드에서 쓰지 않습니다. `x += 1`을 한 줄에 따로 쓰세요."),
            _ => {
                let found = self.describe_subject();
                self.error(span, Category::Syntax, format!("값이 와야 하는데 {found} 왔습니다."))
            }
        }
    }
}

fn update_op(op: &str) -> Option<BinaryOp> {
    match op {
        "+=" => Some(BinaryOp::Add),
        "-=" => Some(BinaryOp::Sub),
        "*=" => Some(BinaryOp::Mul),
        "/=" => Some(BinaryOp::Div),
        _ => None,
    }
}

fn push_trivia(list: &mut Vec<Trivia>, trivia: Trivia) {
    if trivia == Trivia::Blank && list.len() >= 2 && list[list.len() - 1] == Trivia::Blank && list[list.len() - 2] == Trivia::Blank {
        return;
    }
    list.push(trivia);
}

impl Pos {
    pub(crate) fn origin() -> Pos {
        Pos { line: 1, col: 1 }
    }
}
