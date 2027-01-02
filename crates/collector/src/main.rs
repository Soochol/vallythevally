use std::process::ExitCode;

use collector::{alert, build, collect, etf, finalize, financials, history, leading_sectors, logo, market_calendar, probe_tr, query, quotes, screener, serve, shared, supervise, us_futures, verify, warm};

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let Some((command, rest)) = arguments.split_first() else {
        eprintln!("사용법: collector <collect|build|verify|serve|finalize|quotes|financials|etf|us-futures|market-calendar|leading-sectors|logo|alert|history|screener|supervise|shared|query|status|restart-window|shared-check|probe-tr|warm|move-reasons-report|move-reasons-summarize|sync-recommended-themes> [--data <폴더>] ...");
        return ExitCode::from(2);
    };
    match command.as_str() {
        "collect" => collect::run(rest),
        "build" => build::run(rest),
        "verify" => verify::run(rest),
        "warm" => warm::run(rest),
        "serve" => serve::run(rest),
        "finalize" => finalize::run(rest),
        "quotes" => quotes::run(rest),
        "financials" => financials::run(rest),
        "etf" => etf::run(rest),
        "us-futures" => us_futures::run(rest),
        "market-calendar" => market_calendar::run(rest),
        "leading-sectors" => leading_sectors::run(rest),
        "logo" => logo::run(rest),
        "alert" => alert::run(rest),
        "history" => history::run(rest),
        "screener" => screener::run(rest),
        "supervise" => supervise::run(rest),
        "shared" => shared::child::run(rest),
        "query" => query::run(rest),
        "status" => supervise::run_status(rest),
        "restart-window" => supervise::run_restart_window(rest),
        "shared-check" => supervise::run_shared_check(rest),
        "probe-tr" => probe_tr::run(rest),
        "move-reasons-report" => shared::move_reasons::run_report_cli(rest),
        "move-reasons-summarize" => shared::move_reasons::run_summarize_cli(rest),
        "sync-recommended-themes" => shared::move_reasons::run_sync_cli(rest),
        unknown => {
            eprintln!("알 수 없는 하위 명령입니다: {unknown}");
            ExitCode::from(2)
        }
    }
}
