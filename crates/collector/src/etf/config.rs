use std::path::PathBuf;
use std::time::Duration;

use collector::args::{ArgSpec, Arguments};
use collector::financials::config::{official_or_loopback, read_key};
use server::config::Secret;
use server::etf::{DEFAULT_BACKFILL_DAYS, DEFAULT_KRX_BASE_URL, DEFAULT_NAVER_BASE_URL, MAX_BACKFILL_DAYS, PDF_CALL_SPACING};

pub const RUN_SPEC: ArgSpec = ArgSpec {
    value_options: &[
        "pdf-dir",
        "shares-dir",
        "shared",
        "krx-key",
        "backfill-days",
        "naver-base-url",
        "krx-base-url",
        "spacing-millis",
    ],
    flag_options: &[],
};

pub struct RunConfig {
    pub pdf_dir: PathBuf,
    pub shares_dir: PathBuf,
    pub shared_dir: PathBuf,
    pub krx_api_key: Option<Secret<String>>,
    pub backfill_days: u32,
    pub naver_base_url: String,
    pub krx_base_url: String,
    pub spacing: Duration,
}

impl RunConfig {
    pub fn load(arguments: &Arguments) -> Result<RunConfig, String> {
        let pdf_dir = arguments.value("pdf-dir").map(PathBuf::from).ok_or("--pdf-dir <폴더>가 필요합니다")?;
        let shares_dir = arguments.value("shares-dir").map(PathBuf::from).ok_or("--shares-dir <폴더>가 필요합니다")?;
        let shared_dir = arguments
            .value("shared")
            .map(PathBuf::from)
            .unwrap_or_else(|| arguments.data_dir().join("shared"));
        let krx_api_key = arguments.value("krx-key").map(|path| read_key(std::path::Path::new(path))).transpose()?;
        let backfill_days = match arguments.value("backfill-days") {
            None => DEFAULT_BACKFILL_DAYS,
            Some(text) => match text.parse::<u32>() {
                Ok(days) if (1..=MAX_BACKFILL_DAYS).contains(&days) => days,
                _ => return Err(format!("--backfill-days는 1~{MAX_BACKFILL_DAYS} 정수입니다: {text}")),
            },
        };
        let naver_base_url = official_or_loopback("naver-base-url", arguments.value("naver-base-url"), DEFAULT_NAVER_BASE_URL)?;
        let krx_base_url = official_or_loopback("krx-base-url", arguments.value("krx-base-url"), DEFAULT_KRX_BASE_URL)?;
        let spacing = match arguments.value("spacing-millis") {
            None => PDF_CALL_SPACING,
            Some(_) if naver_base_url == DEFAULT_NAVER_BASE_URL && krx_base_url == DEFAULT_KRX_BASE_URL => {
                return Err("--spacing-millis는 루프백 주소와 함께만 쓸 수 있습니다".to_owned());
            }
            Some(text) => Duration::from_millis(text.parse().map_err(|_| format!("--spacing-millis가 숫자가 아닙니다: {text}"))?),
        };
        Ok(RunConfig { pdf_dir, shares_dir, shared_dir, krx_api_key, backfill_days, naver_base_url, krx_base_url, spacing })
    }
}
