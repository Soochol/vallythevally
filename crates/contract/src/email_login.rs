use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::session::LoginProvider;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct LoginMethods {
    pub methods: Vec<LoginProvider>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct EmailLoginRequest {
    pub email: String,
    pub return_to: String,
    #[serde(default)]
    pub app_login: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct EmailLoginSent {
    #[ts(type = "number")]
    pub expires_at: i64,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct EmailLoginCode {
    pub code: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct EmailLoginToken {
    pub token: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum SignupRefusal {
    AccountLimit,
    SignupPaused,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[ts(export, export_to = "contract/")]
pub enum LoginProgress {
    SignedIn { return_to: String },
    AppHandoff { location: String },
    ChooseLink,
    OtherBrowser { code: String },
    WrongCode { attempts_left: u32 },
    CodeSpent,
    CodeBlockedToday,
    Expired,
    Refused { reason: SignupRefusal },
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct LoginLinkOffer {
    pub id: String,
    pub verified: LoginProvider,
    pub email: String,
    pub candidates: Vec<LoginProvider>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "contract/")]
pub struct LoginLinkChoice {
    pub id: String,
}
