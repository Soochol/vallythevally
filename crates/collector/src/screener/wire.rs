use serde::{Deserialize, Serialize};
use server::screener::status_file::CopyStatusFile;

pub const VERSION: u32 = 1;
pub const MAX_REQUEST_BYTES: u64 = 1024;
pub const MAX_REPLY_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Command {
    Status,
    Start { full: bool },
    Cancel,
    Pause,
    Resume,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Request {
    pub v: u32,
    pub command: Command,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    #[serde(flatten)]
    pub status: CopyStatusFile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refused: Option<String>,
}
