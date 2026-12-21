use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RequestKind {
    Feature,
    Bug,
    Other,
}

impl RequestKind {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            RequestKind::Feature => "feature",
            RequestKind::Bug => "bug",
            RequestKind::Other => "other",
        }
    }

    pub(crate) fn parse(text: &str) -> Option<Self> {
        match text {
            "feature" => Some(RequestKind::Feature),
            "bug" => Some(RequestKind::Bug),
            "other" => Some(RequestKind::Other),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RequestStatus {
    Waiting,
    Answered,
    Done,
}

impl RequestStatus {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            RequestStatus::Waiting => "waiting",
            RequestStatus::Answered => "answered",
            RequestStatus::Done => "done",
        }
    }

    pub(crate) fn parse(text: &str) -> Option<Self> {
        match text {
            "waiting" => Some(RequestStatus::Waiting),
            "answered" => Some(RequestStatus::Answered),
            "done" => Some(RequestStatus::Done),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RequestMessageRole {
    User,
    Ops,
}

impl RequestMessageRole {
    pub(crate) fn parse(text: &str) -> Option<Self> {
        match text {
            "user" => Some(RequestMessageRole::User),
            "ops" => Some(RequestMessageRole::Ops),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum OpsRequestStatusAction {
    Done,
    Reopen,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum OpsRequestFilter {
    #[default]
    Todo,
    All,
}

impl OpsRequestFilter {
    pub(crate) fn parse(text: &str) -> Option<Self> {
        match text {
            "todo" => Some(OpsRequestFilter::Todo),
            "all" => Some(OpsRequestFilter::All),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScreenContext {
    pub(crate) screen: String,
    pub(crate) browser: String,
    pub(crate) viewport: String,
    pub(crate) app_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RequestImageView {
    pub(crate) id: String,
    pub(crate) mime: String,
    pub(crate) width: i64,
    pub(crate) height: i64,
    pub(crate) url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RequestMessageView {
    pub(crate) id: String,
    pub(crate) author_role: RequestMessageRole,
    pub(crate) author_name: String,
    pub(crate) body: String,
    pub(crate) created_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RequestSummaryView {
    pub(crate) id: String,
    pub(crate) kind: RequestKind,
    pub(crate) status: RequestStatus,
    pub(crate) first_line: String,
    pub(crate) author_name: String,
    pub(crate) created_at_ms: i64,
    pub(crate) last_message_at_ms: i64,
    pub(crate) last_message_role: RequestMessageRole,
    pub(crate) has_unread_reply: bool,
    pub(crate) closed_at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RequestDetailView {
    pub(crate) id: String,
    pub(crate) kind: RequestKind,
    pub(crate) status: RequestStatus,
    pub(crate) first_line: String,
    pub(crate) author_name: String,
    pub(crate) screen_context: Option<ScreenContext>,
    pub(crate) images: Vec<RequestImageView>,
    pub(crate) messages: Vec<RequestMessageView>,
    pub(crate) created_at_ms: i64,
    pub(crate) last_message_at_ms: i64,
    pub(crate) last_message_role: RequestMessageRole,
    pub(crate) has_unread_reply: bool,
    pub(crate) closed_at_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MyRequestListResponse {
    pub(crate) items: Vec<RequestSummaryView>,
    pub(crate) unread_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpsRequestListResponse {
    pub(crate) items: Vec<RequestSummaryView>,
    pub(crate) waiting_count: i64,
    pub(crate) total_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpsRequestSummaryResponse {
    pub(crate) waiting_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateRequestPayload {
    pub(crate) kind: RequestKind,
    pub(crate) body: String,
    #[serde(default)]
    pub(crate) image_ids: Vec<String>,
    #[serde(default)]
    pub(crate) screen_context: Option<ScreenContext>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateMessagePayload {
    pub(crate) body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct UpdateOpsRequestStatusPayload {
    pub(crate) action: OpsRequestStatusAction,
}
