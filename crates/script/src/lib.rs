pub mod ast;
pub mod builtins;
pub mod calendar;
pub mod catalog;
mod check;
pub mod diagnostic;
pub mod exec;
mod fold;
mod forming;
mod format;
mod kernels;
pub mod graph;
pub mod indicator;
pub mod inline;
mod lexer;
pub mod limits;
mod parser;
pub mod plan;
pub mod program;
pub mod screening;
pub mod stream;
pub mod summary;

use diagnostic::{Diagnostic, Diagnostics};

pub use ast::Module;
pub use diagnostic::{Blocked, Category, Pos, Span};
pub use indicator::Indicator;
pub use program::Program;

pub fn parse(source: &str) -> Result<Module, Vec<Diagnostic>> {
    let mut diagnostics = Diagnostics::default();
    let Some(lexed) = lexer::lex(source, &mut diagnostics) else { return Err(diagnostics.into_sorted()) };
    parser::parse(lexed.tokens, lexed.trivia, &mut diagnostics).ok_or_else(|| diagnostics.into_sorted())
}

pub fn compile(source: &str) -> Result<Program, Vec<Diagnostic>> {
    let module = parse(source)?;
    check::check(source, &module, Diagnostics::default()).map_err(Diagnostics::into_sorted)
}

pub fn compile_indicator(source: &str) -> Result<Indicator, Vec<Diagnostic>> {
    let mut over = Diagnostics::default();
    if lexer::longer_than(source, limits::INDICATOR_SOURCE_BYTES, &mut over) {
        return Err(over.into_sorted());
    }
    parse(source)
        .and_then(|module| check::check_indicator(source, &module, Diagnostics::default()).map_err(Diagnostics::into_sorted))
        .map_err(|errors| errors.into_iter().map(|d| Diagnostic { message: catalog::Mode::Indicator.worded(d.message), ..d }).collect())
}

pub fn format(source: &str) -> Result<String, Vec<Diagnostic>> {
    parse(source).map(|module| format_module(&module))
}

pub fn format_module(module: &Module) -> String {
    format::module(module)
}
