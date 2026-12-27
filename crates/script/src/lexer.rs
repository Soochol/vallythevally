use crate::check::{object, subject, topic};
use crate::diagnostic::{Category, Diagnostics, Pos, Span};
use crate::limits;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum TokenKind {
    Name(String),
    Number { value: f64, text: String },
    Str { value: String, text: String },
    Op(&'static str),
    Newline,
    Indent,
    Dedent,
    End,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Token {
    pub kind: TokenKind,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum TriviaKind {
    Blank,
    Comment { text: String, after_code: bool },
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TriviaItem {
    pub line: u32,
    pub kind: TriviaKind,
}

pub(crate) struct Lexed {
    pub tokens: Vec<Token>,
    pub trivia: Vec<TriviaItem>,
}

const OPERATORS: [&str; 47] = [
    "**=", "//=", ">>=", "<<=", "...", "**", "//", "==", "!=", "<=", ">=", "<<", ">>", "->", ":=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "@=", "+", "-", "*", "/", "%", "<", ">", "=", "(", ")", "[", "]", "{", "}", ",", ":", ".", ";", "@", "&", "|", "^", "~",
];

const BYTES_PER_TOKEN: usize = 3;

const STRING_PREFIXES: [&str; 12] = ["f", "r", "b", "u", "rb", "br", "fr", "rf", "t", "tr", "rt", "bR"];

const LEADING_JAMO: (char, char) = ('\u{1100}', '\u{1112}');
const VOWEL_JAMO: (char, char) = ('\u{1161}', '\u{1175}');
const TRAILING_JAMO: (char, char) = ('\u{11a8}', '\u{11c2}');
const BEFORE_TRAILING_JAMO: u32 = 0x11a7;
const TRAILING_SOUNDS: u32 = 28;
const VOWEL_SOUNDS: u32 = 21;

fn jamo_index(c: Option<char>, (first, last): (char, char)) -> Option<u32> {
    c.filter(|c| (first..=last).contains(c)).map(|c| u32::from(c) - u32::from(first))
}

fn name_char(chars: &[char], first: bool) -> Option<(char, usize)> {
    let c = *chars.first()?;
    let trailing = |at: usize| chars.get(at).filter(|t| (TRAILING_JAMO.0..=TRAILING_JAMO.1).contains(t)).map(|&t| u32::from(t) - BEFORE_TRAILING_JAMO);
    match c {
        'a'..='z' | 'A'..='Z' | '_' => Some((c, 1)),
        '0'..='9' if !first => Some((c, 1)),
        'ㄱ'..='ㅣ' => Some((c, 1)),
        '가'..='힣' => {
            let open = (u32::from(c) - u32::from('가')).is_multiple_of(TRAILING_SOUNDS);
            match trailing(1).filter(|_| open) {
                Some(last) => char::from_u32(u32::from(c) + last).map(|whole| (whole, 2)),
                None => Some((c, 1)),
            }
        }
        _ => {
            let lead = jamo_index(Some(c), LEADING_JAMO)?;
            let vowel = jamo_index(chars.get(1).copied(), VOWEL_JAMO)?;
            let last = trailing(2);
            let syllable = u32::from('가') + (lead * VOWEL_SOUNDS + vowel) * TRAILING_SOUNDS + last.unwrap_or(0);
            char::from_u32(syllable).map(|whole| (whole, 2 + usize::from(last.is_some())))
        }
    }
}

struct Lexer<'a> {
    chars: Vec<char>,
    index: usize,
    line: u32,
    col: u32,
    tokens: Vec<Token>,
    trivia: Vec<TriviaItem>,
    indents: Vec<usize>,
    brackets: Vec<(char, Span)>,
    diagnostics: &'a mut Diagnostics,
}

pub(crate) fn longer_than(source: &str, limit: usize, diagnostics: &mut Diagnostics) -> bool {
    let long = source.len() > limit;
    if long {
        diagnostics.report(Span::new(Pos { line: 1, col: 1 }, Pos { line: 1, col: 1 }), Category::Limit, format!("한도를 넘었습니다: 코드 크기 {}바이트 / {limit}바이트", source.len()));
    }
    long
}

pub(crate) fn lex(source: &str, diagnostics: &mut Diagnostics) -> Option<Lexed> {
    if longer_than(source, limits::SOURCE_BYTES, diagnostics) {
        return None;
    }
    let line_count = source.lines().count();
    if line_count > limits::LINES {
        diagnostics.report(Span::new(Pos { line: 1, col: 1 }, Pos { line: 1, col: 1 }), Category::Limit, format!("한도를 넘었습니다: 줄 수 {line_count} / {}", limits::LINES));
        return None;
    }
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    let mut lexer = Lexer { chars: source.chars().collect(), index: 0, line: 1, col: 1, tokens: Vec::with_capacity(source.len() / BYTES_PER_TOKEN + 4), trivia: Vec::new(), indents: vec![0], brackets: Vec::new(), diagnostics };
    lexer.run();
    if lexer.diagnostics.is_empty() { Some(Lexed { tokens: lexer.tokens, trivia: lexer.trivia }) } else { None }
}

impl Lexer<'_> {
    fn pos(&self) -> Pos {
        Pos { line: self.line, col: self.col }
    }

    fn peek(&self, offset: usize) -> Option<char> {
        self.chars.get(self.index + offset).copied()
    }

    fn bump(&mut self) -> Option<char> {
        let c = self.chars.get(self.index).copied()?;
        self.index += 1;
        if c == '\n' {
            self.line += 1;
            self.col = 1;
        } else {
            self.col += 1;
        }
        Some(c)
    }

    fn peek_name_char(&self, first: bool) -> Option<(char, usize)> {
        name_char(&self.chars[self.index..], first)
    }

    fn bump_name_char(&mut self, first: bool) -> Option<char> {
        let (c, width) = self.peek_name_char(first)?;
        for _ in 0..width {
            self.bump();
        }
        Some(c)
    }

    fn at_line_break(&self) -> bool {
        matches!(self.peek(0), Some('\n')) || (self.peek(0) == Some('\r') && self.peek(1) == Some('\n')) || self.peek(0) == Some('\r')
    }

    fn eat_line_break(&mut self) {
        if self.peek(0) == Some('\r') {
            self.index += 1;
            if self.peek(0) == Some('\n') {
                self.bump();
            } else {
                self.line += 1;
                self.col = 1;
            }
        } else {
            self.bump();
        }
    }

    fn push(&mut self, kind: TokenKind, start: Pos) {
        let span = Span::new(start, self.pos());
        self.tokens.push(Token { kind, span });
    }

    fn error(&mut self, span: Span, category: Category, message: impl Into<String>) {
        self.diagnostics.report(span, category, message);
    }

    fn run(&mut self) {
        let mut line_start = true;
        while self.index < self.chars.len() && !self.diagnostics.full() {
            if line_start && self.brackets.is_empty() {
                line_start = false;
                if !self.line_start() {
                    line_start = true;
                    continue;
                }
            }
            let Some(c) = self.peek(0) else { break };
            let start = self.pos();
            if c == '\n' || c == '\r' {
                self.eat_line_break();
                if self.brackets.is_empty() {
                    self.push_newline(start);
                    line_start = true;
                }
            } else if c == ' ' || c == '\t' || c == '\u{c}' {
                self.bump();
            } else if c == '#' {
                let text = self.read_comment();
                self.trivia.push(TriviaItem { line: start.line, kind: TriviaKind::Comment { text, after_code: true } });
            } else if c == '\\' {
                self.bump();
                if self.at_line_break() {
                    self.eat_line_break();
                }
                self.error(Span::new(start, self.pos()), Category::OutsideSubset, "줄 끝 `\\` 이어 쓰기는 전략 코드에서 쓰지 않습니다. 괄호 안에서 줄을 넘기세요.");
            } else if self.peek_name_char(true).is_some() {
                self.read_name(start);
            } else if c.is_ascii_digit() || (c == '.' && self.peek(1).is_some_and(|d| d.is_ascii_digit())) {
                self.read_number(start);
            } else if c == '"' || c == '\'' {
                self.read_string(start);
            } else if let Some(op) = OPERATORS.iter().find(|op| char::from(op.as_bytes()[0]) == c && op.chars().enumerate().all(|(i, oc)| self.peek(i) == Some(oc))) {
                for _ in 0..op.chars().count() {
                    self.bump();
                }
                self.bracket(op, start);
                self.push(TokenKind::Op(op), start);
            } else {
                self.bump();
                let span = Span::new(start, self.pos());
                if c.is_alphabetic() {
                    self.error(span, Category::Syntax, format!("알 수 없는 글자 `{c}`입니다. 이름은 한글·영문자·숫자·`_`로 씁니다."));
                } else {
                    self.error(span, Category::Syntax, format!("알 수 없는 글자 `{c}`입니다."));
                }
            }
        }
        let end = self.pos();
        if let Some((open, span)) = self.brackets.last().copied() {
            self.error(span, Category::Syntax, format!("괄호 `{open}`가 닫히지 않았습니다."));
        }
        self.push_newline(end);
        while self.indents.len() > 1 {
            self.indents.pop();
            self.push(TokenKind::Dedent, end);
        }
        self.push(TokenKind::End, end);
    }

    fn push_newline(&mut self, start: Pos) {
        let needs = self.tokens.last().is_some_and(|t| !matches!(t.kind, TokenKind::Newline | TokenKind::Indent | TokenKind::Dedent));
        if needs {
            self.tokens.push(Token { kind: TokenKind::Newline, span: Span::new(start, start) });
        }
    }

    fn line_start(&mut self) -> bool {
        let start = self.pos();
        let mut width = 0usize;
        let mut tab = None;
        while let Some(c) = self.peek(0) {
            match c {
                ' ' => width += 1,
                '\t' => {
                    tab.get_or_insert(self.pos());
                    width += 1;
                }
                '\u{c}' => {}
                _ => break,
            }
            self.bump();
        }
        if self.index >= self.chars.len() {
            return false;
        }
        if self.at_line_break() {
            self.trivia.push(TriviaItem { line: start.line, kind: TriviaKind::Blank });
            self.eat_line_break();
            return false;
        }
        if self.peek(0) == Some('#') {
            let text = self.read_comment();
            self.trivia.push(TriviaItem { line: start.line, kind: TriviaKind::Comment { text, after_code: false } });
            if self.at_line_break() {
                self.eat_line_break();
            }
            return false;
        }
        if let Some(at) = tab {
            self.error(Span::new(at, at), Category::Syntax, "들여쓰기에 탭을 쓸 수 없습니다. 공백을 쓰세요.");
        }
        let here = self.pos();
        let current = *self.indents.last().unwrap_or(&0);
        if width > current {
            if self.indents.len() > limits::NESTING {
                self.error(Span::new(start, here), Category::Limit, format!("한도를 넘었습니다: 들여쓰기 깊이 {} / {}", self.indents.len(), limits::NESTING));
            }
            self.indents.push(width);
            self.push(TokenKind::Indent, start);
        } else if width < current {
            while self.indents.last().is_some_and(|&level| level > width) {
                self.indents.pop();
                self.tokens.push(Token { kind: TokenKind::Dedent, span: Span::new(here, here) });
            }
            if self.indents.last() != Some(&width) {
                self.error(Span::new(start, here), Category::Syntax, "들여쓰기가 바깥 줄과 맞지 않습니다.");
                self.indents.push(width);
            }
        }
        true
    }

    fn read_comment(&mut self) -> String {
        let mut text = String::new();
        while let Some(c) = self.peek(0) {
            if c == '\n' || c == '\r' {
                break;
            }
            text.push(c);
            self.bump();
        }
        text.trim_end().to_string()
    }

    fn bracket(&mut self, op: &str, start: Pos) {
        let span = Span::new(start, self.pos());
        match op {
            "(" | "[" | "{" => {
                let open = op.chars().next().unwrap_or('(');
                self.brackets.push((open, span));
                if self.brackets.len() > limits::NESTING {
                    self.error(span, Category::Limit, format!("한도를 넘었습니다: 괄호 깊이 {} / {}", self.brackets.len(), limits::NESTING));
                }
            }
            ")" | "]" | "}" => {
                let expected = match op {
                    ")" => '(',
                    "]" => '[',
                    _ => '{',
                };
                match self.brackets.pop() {
                    Some((open, _)) if open == expected => {}
                    Some((open, _)) => self.error(span, Category::Syntax, format!("괄호 `{open}`를 `{op}`로 닫았습니다.")),
                    None => self.error(span, Category::Syntax, format!("여는 괄호 없이 `{op}`가 나왔습니다.")),
                }
            }
            _ => {}
        }
    }

    fn read_name(&mut self, start: Pos) {
        let mut name = String::new();
        while let Some(c) = self.bump_name_char(false) {
            name.push(c);
        }
        if matches!(self.peek(0), Some('"' | '\'')) && STRING_PREFIXES.iter().any(|p| p.eq_ignore_ascii_case(&name)) {
            self.error(Span::new(start, self.pos()), Category::OutsideSubset, format!("문자열 접두사 {} 전략 코드에서 쓰지 않습니다. 문자열은 `\"…\"`로 씁니다.", topic(&name)));
            let quote_start = self.pos();
            self.read_string(quote_start);
            self.tokens.pop();
            return;
        }
        if self.peek(0).is_some_and(|c| c.is_alphabetic() && !c.is_ascii()) {
            return;
        }
        self.push(TokenKind::Name(name), start);
    }

    fn read_number(&mut self, start: Pos) {
        let mut text = String::new();
        let mut bad = false;
        let digits = |lexer: &mut Self, text: &mut String, bad: &mut bool| {
            let mut last_underscore = false;
            let mut any = false;
            while let Some(c) = lexer.peek(0) {
                if c.is_ascii_digit() {
                    last_underscore = false;
                    any = true;
                } else if c == '_' {
                    if last_underscore || !any {
                        *bad = true;
                    }
                    last_underscore = true;
                } else {
                    break;
                }
                text.push(c);
                lexer.bump();
            }
            if last_underscore {
                *bad = true;
            }
            any
        };
        digits(self, &mut text, &mut bad);
        if self.peek(0) == Some('.') {
            text.push('.');
            self.bump();
            digits(self, &mut text, &mut bad);
        }
        if matches!(self.peek(0), Some('e' | 'E')) {
            let sign = matches!(self.peek(1), Some('+' | '-'));
            let digit_at = if sign { 2 } else { 1 };
            if self.peek(digit_at).is_some_and(|c| c.is_ascii_digit()) {
                for _ in 0..digit_at {
                    if let Some(c) = self.bump() {
                        text.push(c);
                    }
                }
                digits(self, &mut text, &mut bad);
            } else {
                bad = true;
            }
        }
        while let Some(c) = self.bump_name_char(false) {
            text.push(c);
            bad = true;
        }
        let span = Span::new(start, self.pos());
        let value = text.replace('_', "").parse::<f64>().ok();
        match value {
            Some(value) if !bad && value.is_finite() => self.tokens.push(Token { kind: TokenKind::Number { value, text }, span }),
            Some(value) if !bad && !value.is_finite() => self.error(span, Category::Syntax, format!("숫자 {} 너무 큽니다.", subject(&text))),
            _ => self.error(span, Category::Syntax, format!("숫자 {} 읽을 수 없습니다.", object(&text))),
        }
    }

    fn read_string(&mut self, start: Pos) {
        let Some(quote) = self.bump() else { return };
        let mut text = String::from(quote);
        let triple = self.peek(0) == Some(quote) && self.peek(1) == Some(quote);
        if triple {
            self.bump();
            self.bump();
            text.push(quote);
            text.push(quote);
        }
        let mut value = String::new();
        loop {
            let Some(c) = self.peek(0) else {
                self.error(Span::new(start, self.pos()), Category::Syntax, "문자열이 닫히지 않았습니다.");
                return;
            };
            if !triple && (c == '\n' || c == '\r') {
                self.error(Span::new(start, self.pos()), Category::Syntax, "문자열이 닫히지 않았습니다.");
                return;
            }
            if c == quote && (!triple || (self.peek(1) == Some(quote) && self.peek(2) == Some(quote))) {
                let closing = if triple { 3 } else { 1 };
                for _ in 0..closing {
                    self.bump();
                    text.push(quote);
                }
                break;
            }
            self.bump();
            text.push(c);
            if c == '\\' {
                let Some(next) = self.bump() else { continue };
                text.push(next);
                match next {
                    'n' => value.push('\n'),
                    't' => value.push('\t'),
                    '\\' | '\'' | '"' => value.push(next),
                    '\n' => {}
                    other => {
                        value.push('\\');
                        value.push(other);
                    }
                }
            } else {
                value.push(c);
            }
        }
        self.push(TokenKind::Str { value, text }, start);
    }
}
