use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::process::Command;

pub const DELIVERY_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_SENDER_NAME: &str = "vally-collector-alert-telegram";

pub trait AlertDeliverer: Send + Sync {
    fn deliver(&self, message: &str) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + '_>>;
}

#[derive(Debug, Clone)]
pub struct ScriptDeliverer {
    pub script_path: PathBuf,
    pub telegram_file: Option<PathBuf>,
    pub telegram_api: Option<String>,
    pub timeout: Duration,
}

impl ScriptDeliverer {
    pub fn default_script_path(home: Option<&str>) -> PathBuf {
        match home.filter(|value| !value.is_empty()) {
            Some(home) => PathBuf::from(home).join(".local/bin").join(DEFAULT_SENDER_NAME),
            None => PathBuf::from(DEFAULT_SENDER_NAME),
        }
    }

    pub async fn send(&self, message: &str) -> Result<(), String> {
        let mut command = Command::new(&self.script_path);
        command.arg(message);
        command.kill_on_drop(true);
        if let Some(file) = &self.telegram_file {
            command.env("VALLY_TELEGRAM", file);
        }
        if let Some(api) = &self.telegram_api {
            command.env("VALLY_TELEGRAM_API", api);
        }
        let output = tokio::time::timeout(self.timeout, command.output())
            .await
            .map_err(|_| format!("알림 전달 시간 초과({}초)", self.timeout.as_secs()))?
            .map_err(|error| format!("알림 스크립트({}) 실행 실패: {error}", self.script_path.display()))?;
        if output.status.success() {
            Ok(())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            if stderr.is_empty() {
                Err(format!("알림 스크립트 종료 코드 {:?}", output.status.code()))
            } else {
                Err(format!("알림 스크립트 실패: {stderr}"))
            }
        }
    }
}

impl AlertDeliverer for ScriptDeliverer {
    fn deliver(&self, message: &str) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + '_>> {
        let owned = message.to_owned();
        Box::pin(async move { self.send(&owned).await })
    }
}

pub fn spawn_delivery(deliverer: Arc<dyn AlertDeliverer>, message: String, timeout: Duration) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        match tokio::time::timeout(timeout, deliverer.deliver(&message)).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => tracing::warn!(%error, "시세 수신 운영 알림을 보내지 못했습니다"),
            Err(_) => tracing::warn!(timeout_secs = timeout.as_secs(), "시세 수신 운영 알림 전달이 시간 초과됐습니다"),
        }
    })
}
