use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;

use broker_gw::settings::{ENV_PREFIX, GatewaySettings, certify, encode_seed, new_root_pkcs8, new_seed, parse_env_file, parse_seed, root_public_key};
use broker_gw::{Cell, Gateway, GatewayConfig, GatewaySecret, HttpAudit, LeaseRunner, LiveAccountSockets, MemoryLeases, SystemNow, Transports, router, spawn_ticker};
use contract::envelope::RecipientKeyId;
use zeroize::Zeroizing;

const USAGE: &str = "broker-gw [serve]\nbroker-gw new-seed\nbroker-gw new-root <루트 키 파일>\nbroker-gw root-public <루트 키 파일>\nbroker-gw certify <루트 키 파일> <recipient> <유효 일수>   (시드는 표준 입력)";
const MAX_CERTIFICATE_DAYS: i64 = 400;

fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |elapsed| i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX))
}

fn read_private_file(path: &Path) -> Result<Zeroizing<Vec<u8>>, String> {
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::metadata(path).map_err(|error| format!("{}을 읽지 못했다: {error}", path.display()))?.permissions().mode();
    if mode & 0o077 != 0 {
        return Err(format!("{}의 권한이 다른 사용자에게 열려 있다(600으로 줄여야 한다)", path.display()));
    }
    std::fs::read(path).map(Zeroizing::new).map_err(|error| format!("{}을 읽지 못했다: {error}", path.display()))
}

fn read_values() -> Result<HashMap<String, String>, String> {
    let mut values = HashMap::new();
    if let Some(path) = std::env::var_os("TIKK_GW_ENV_FILE") {
        let bytes = read_private_file(Path::new(&path))?;
        values.extend(parse_env_file(std::str::from_utf8(&bytes).map_err(|_| "env 파일이 UTF-8이 아니다".to_owned())?));
    }
    values.extend(std::env::vars().filter(|(name, _)| name.starts_with(ENV_PREFIX)));
    Ok(values)
}

async fn serve() -> Result<(), String> {
    let settings = GatewaySettings::from_values(&read_values()?, now_secs()).map_err(|error| error.to_string())?;
    let transports = Transports::live().map_err(|error| format!("증권사 HTTP 클라이언트를 만들지 못했다: {error}"))?;
    let audit = HttpAudit::new(&settings.api_url, settings.internal_token.clone()).map_err(|error| format!("감사 클라이언트를 만들지 못했다: {error}"))?;
    let cell = Cell::new(settings.cell, MemoryLeases::default(), GatewaySecret::from_seed(&settings.proof_seed));
    let config = GatewayConfig { app_origin: settings.app_origin.clone(), vault_origin: settings.vault_origin.clone(), ticket_key: settings.ticket_key, certificate: settings.key.certificate };
    let mut gateway = Gateway::new(cell, transports, settings.key.key(), config, SystemNow).with_account_socket(Arc::new(LiveAccountSockets::live())).with_audit(Arc::new(audit));
    match settings.lease_key.as_ref() {
        Some(lease) => gateway = gateway.with_lease_runner(LeaseRunner { key: lease.key(), certificate: lease.certificate, internal_token: settings.internal_token.expose().to_owned() }),
        None => tracing::warn!("임대 키가 없어 모으기 실행과 Actor 회수 내부 경로를 끈다"),
    }
    let gateway = Arc::new(gateway);
    spawn_ticker(gateway.clone());
    let listener = tokio::net::TcpListener::bind(settings.bind).await.map_err(|error| format!("{}에 묶지 못했다: {error}", settings.bind))?;
    tracing::info!(bind = %settings.bind, cell = settings.cell.id.0, capacity = settings.cell.capacity, lease = settings.lease_key.is_some(), "게이트웨이 셀을 열었다");
    axum::serve(listener, router(gateway)).await.map_err(|error| format!("게이트웨이가 멈췄다: {error}"))
}

fn certify_command(args: &[String]) -> Result<String, String> {
    let [root, recipient, days] = args else { return Err(USAGE.to_owned()) };
    let recipient = recipient.parse::<u32>().ok().filter(|id| *id > 0).ok_or("recipient는 1 이상 정수다(0은 금고 몫)")?;
    let days = days.parse::<i64>().ok().filter(|days| (1..=MAX_CERTIFICATE_DAYS).contains(days)).ok_or(format!("유효 일수는 1~{MAX_CERTIFICATE_DAYS}일이다"))?;
    let mut text = Zeroizing::new(String::new());
    std::io::stdin().read_to_string(&mut text).map_err(|error| format!("표준 입력을 읽지 못했다: {error}"))?;
    let seed = parse_seed("시드", &text).map_err(|error| error.to_string())?;
    let certificate = certify(&read_private_file(Path::new(root))?, RecipientKeyId(recipient), &seed, now_secs() + days * 86_400).map_err(|error| error.to_string())?;
    serde_json::to_string(&certificate).map_err(|error| error.to_string())
}

fn new_root_command(args: &[String]) -> Result<String, String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let [path] = args else { return Err(USAGE.to_owned()) };
    let pkcs8 = new_root_pkcs8().map_err(|error| error.to_string())?;
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path).map_err(|error| format!("{path}을 만들지 못했다: {error}"))?;
    file.write_all(&pkcs8).map_err(|error| format!("{path}에 쓰지 못했다: {error}"))?;
    Ok(root_public_key(&pkcs8).map_err(|error| error.to_string())?.to_base64url())
}

fn command(args: &[String]) -> Result<Option<Zeroizing<String>>, String> {
    match args.split_first() {
        None => Ok(None),
        Some((name, rest)) => match (name.as_str(), rest) {
            ("serve", []) => Ok(None),
            ("new-seed", []) => Ok(Some(encode_seed(&new_seed().map_err(|error| error.to_string())?))),
            ("new-root", rest) => new_root_command(rest).map(|text| Some(Zeroizing::new(text))),
            ("root-public", [path]) => Ok(Some(Zeroizing::new(root_public_key(&read_private_file(Path::new(path))?).map_err(|error| error.to_string())?.to_base64url()))),
            ("certify", rest) => certify_command(rest).map(|text| Some(Zeroizing::new(text))),
            _ => Err(USAGE.to_owned()),
        },
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match command(&args) {
        Ok(Some(text)) => {
            println!("{}", text.as_str());
            return ExitCode::SUCCESS;
        }
        Ok(None) => {}
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::FAILURE;
        }
    }
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::try_from_env("TIKK_GW_LOG").unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))).init();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("런타임을 만들지 못했다: {error}");
            return ExitCode::FAILURE;
        }
    };
    match runtime.block_on(serve()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            tracing::error!("{message}");
            ExitCode::FAILURE
        }
    }
}
