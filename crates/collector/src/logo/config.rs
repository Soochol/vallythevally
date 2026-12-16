use std::path::PathBuf;
use std::time::Duration;

use server::symbol_logos::{CALL_SPACING, DEFAULT_LOGO_BASE_URL};

use crate::args::{ArgSpec, Arguments};
use crate::financials::config::official_or_loopback;

pub const RUN_SPEC: ArgSpec = ArgSpec { value_options: &["shared", "logo-base-url", "spacing-millis"], flag_options: &[] };

#[derive(Debug)]
pub struct RunConfig {
    pub shared_dir: PathBuf,
    pub logo_base_url: String,
    pub spacing: Duration,
}

impl RunConfig {
    pub fn load(arguments: &Arguments) -> Result<RunConfig, String> {
        let shared_dir = arguments.value("shared").map(PathBuf::from).unwrap_or_else(|| arguments.data_dir().join("shared"));
        let logo_base_url = official_or_loopback("logo-base-url", arguments.value("logo-base-url"), DEFAULT_LOGO_BASE_URL)?;
        let spacing = match arguments.value("spacing-millis") {
            None => CALL_SPACING,
            Some(_) if logo_base_url == DEFAULT_LOGO_BASE_URL => {
                return Err("--spacing-millis는 루프백 주소와 함께만 쓸 수 있습니다".to_owned());
            }
            Some(text) => Duration::from_millis(text.parse().map_err(|_| format!("--spacing-millis가 숫자가 아닙니다: {text}"))?),
        };
        Ok(RunConfig { shared_dir, logo_base_url, spacing })
    }
}
