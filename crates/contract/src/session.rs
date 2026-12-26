use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ops::Role;
use crate::ticket::AccountId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum LoginProvider {
    Google,
    Naver,
    Email,
}

impl LoginProvider {
    pub fn parse(text: &str) -> Option<LoginProvider> {
        match text {
            "google" => Some(LoginProvider::Google),
            "naver" => Some(LoginProvider::Naver),
            "email" => Some(LoginProvider::Email),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            LoginProvider::Google => "google",
            LoginProvider::Naver => "naver",
            LoginProvider::Email => "email",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct SessionView {
    #[ts(type = "string")]
    pub account: AccountId,
    pub provider: LoginProvider,
    #[serde(default)]
    pub linked_providers: Vec<LoginProvider>,
    #[ts(type = "number")]
    pub created_at: i64,
    pub device_key_bound: bool,
    #[serde(default)]
    pub catalog_editor: bool,
    #[serde(default)]
    pub roles: Vec<Role>,
    #[serde(default)]
    pub nickname: Option<String>,
    #[serde(default)]
    pub chosen_nickname: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct ApiErrorBody {
    pub code: String,
    pub message: String,
}
