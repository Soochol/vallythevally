use std::process::ExitCode;

fn main() -> ExitCode {
    tikk_server::compose::entry(std::env::args().skip(1))
}
