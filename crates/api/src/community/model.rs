use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PostKind {
    #[default]
    Analysis,
    SymbolNote,
    Notice,
}

impl PostKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            PostKind::Analysis => "analysis",
            PostKind::SymbolNote => "symbol_note",
            PostKind::Notice => "notice",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "analysis" => Some(PostKind::Analysis),
            "symbol_note" => Some(PostKind::SymbolNote),
            "notice" => Some(PostKind::Notice),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PostCategory {
    #[default]
    Analysis,
    Strategy,
    Question,
    Free,
    SymbolNote,
    Notice,
}

impl PostCategory {
    pub const fn as_str(self) -> &'static str {
        match self {
            PostCategory::Analysis => "analysis",
            PostCategory::Strategy => "strategy",
            PostCategory::Question => "question",
            PostCategory::Free => "free",
            PostCategory::SymbolNote => "symbol_note",
            PostCategory::Notice => "notice",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "analysis" => Some(PostCategory::Analysis),
            "strategy" => Some(PostCategory::Strategy),
            "question" => Some(PostCategory::Question),
            "free" => Some(PostCategory::Free),
            "symbol_note" => Some(PostCategory::SymbolNote),
            "notice" => Some(PostCategory::Notice),
            _ => None,
        }
    }

    pub const fn is_analysis_board_category(self) -> bool {
        matches!(self, PostCategory::Analysis | PostCategory::Strategy | PostCategory::Question | PostCategory::Free)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedSort {
    #[default]
    Latest,
    Popular,
}

impl FeedSort {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "latest" => Some(FeedSort::Latest),
            "popular" => Some(FeedSort::Popular),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BroadcastKind {
    Notice,
    Broadcast,
    Both,
}

impl BroadcastKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            BroadcastKind::Notice => "notice",
            BroadcastKind::Broadcast => "broadcast",
            BroadcastKind::Both => "both",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "notice" => Some(BroadcastKind::Notice),
            "broadcast" => Some(BroadcastKind::Broadcast),
            "both" => Some(BroadcastKind::Both),
            _ => None,
        }
    }

    pub const fn creates_notice_post(self) -> bool {
        matches!(self, BroadcastKind::Notice | BroadcastKind::Both)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BroadcastSeverity {
    #[default]
    Normal,
    Important,
}

impl BroadcastSeverity {
    pub const fn as_str(self) -> &'static str {
        match self {
            BroadcastSeverity::Normal => "normal",
            BroadcastSeverity::Important => "important",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "normal" => Some(BroadcastSeverity::Normal),
            "important" => Some(BroadcastSeverity::Important),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SanctionDuration {
    #[serde(rename = "1d")]
    OneDay,
    #[serde(rename = "7d")]
    SevenDays,
    #[serde(rename = "permanent")]
    Permanent,
}

impl SanctionDuration {
    pub const fn as_str(self) -> &'static str {
        match self {
            SanctionDuration::OneDay => "1d",
            SanctionDuration::SevenDays => "7d",
            SanctionDuration::Permanent => "permanent",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "1d" => Some(SanctionDuration::OneDay),
            "7d" => Some(SanctionDuration::SevenDays),
            "permanent" => Some(SanctionDuration::Permanent),
            _ => None,
        }
    }

    pub const fn duration_ms(self) -> Option<i64> {
        match self {
            SanctionDuration::OneDay => Some(86_400_000),
            SanctionDuration::SevenDays => Some(7 * 86_400_000),
            SanctionDuration::Permanent => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportTargetKind {
    Post,
    Comment,
    Chat,
}

impl ReportTargetKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            ReportTargetKind::Post => "post",
            ReportTargetKind::Comment => "comment",
            ReportTargetKind::Chat => "chat",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "post" => Some(ReportTargetKind::Post),
            "comment" => Some(ReportTargetKind::Comment),
            "chat" => Some(ReportTargetKind::Chat),
            _ => None,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateNicknameRequest {
    pub nickname: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNicknameResponse {
    pub nickname: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageUploadResponse {
    pub id: String,
    pub mime: String,
    pub width: i64,
    pub height: i64,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostImageView {
    pub id: String,
    pub url: String,
    pub mime: String,
    pub width: i64,
    pub height: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostView {
    pub id: String,
    pub kind: PostKind,
    pub category: PostCategory,
    pub title: String,
    pub body: String,
    pub symbols: Vec<String>,
    pub images: Vec<PostImageView>,
    pub author_account: Option<String>,
    pub author_name: String,
    pub author_is_operator: bool,
    pub author_level: Option<u8>,
    pub is_mine: bool,
    pub pinned_notice: bool,
    pub editor_pick: bool,
    pub hidden: bool,
    pub hidden_reason: Option<String>,
    pub folded: bool,
    pub vote_count: i64,
    pub voted: bool,
    pub comment_count: i64,
    pub report_count: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostListResponse {
    pub notices: Vec<PostView>,
    pub posts: Vec<PostView>,
    pub total: i64,
    pub has_more: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreatePostRequest {
    #[serde(default)]
    pub kind: PostKind,
    pub category: Option<PostCategory>,
    #[serde(default)]
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub symbols: Vec<String>,
    #[serde(default)]
    pub image_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePostResponse {
    pub post: PostView,
    pub disclaimer: &'static str,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentView {
    pub id: String,
    pub post_id: String,
    pub body: String,
    pub author_account: Option<String>,
    pub author_name: String,
    pub author_is_operator: bool,
    pub author_level: Option<u8>,
    pub is_mine: bool,
    pub hidden: bool,
    pub hidden_reason: Option<String>,
    pub created_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostDetailResponse {
    pub post: PostView,
    pub comments: Vec<CommentView>,
    pub disclaimer: &'static str,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateCommentRequest {
    pub body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCommentResponse {
    pub comment: CommentView,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoteResponse {
    pub voted: bool,
    pub vote_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateReportRequest {
    pub target_kind: ReportTargetKind,
    pub target_id: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateReportResponse {
    pub id: String,
    pub report_count: i64,
    pub folded: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateMuteRequest {
    pub account_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MutedAccountView {
    pub account_id: String,
    pub display_name: String,
    pub level: Option<u8>,
    pub created_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MuteListResponse {
    pub mutes: Vec<MutedAccountView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ChatReplyView {
    Available {
        id: i64,
        #[serde(rename = "authorName")]
        author_name: String,
        excerpt: String,
    },
    Unavailable {
        id: Option<i64>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAuthorSanctionView {
    pub id: String,
    pub duration: SanctionDuration,
    pub expires_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageView {
    pub id: i64,
    pub account_id: Option<String>,
    pub author_name: String,
    pub author_is_operator: bool,
    pub author_level: Option<u8>,
    pub author_attendance_days: Option<u64>,
    pub is_mine: bool,
    pub body: String,
    pub image: Option<PostImageView>,
    pub mentions: Vec<ChatMentionView>,
    pub calls_me: bool,
    pub hidden: bool,
    pub vote_count: i64,
    pub voted: bool,
    pub reply_to: Option<ChatReplyView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_sanction: Option<ChatAuthorSanctionView>,
    pub created_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatListResponse {
    pub messages: Vec<ChatMessageView>,
    pub online_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpsChatItemView {
    #[serde(flatten)]
    pub message: ChatMessageView,
    pub report_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpsChatListResponse {
    pub messages: Vec<OpsChatItemView>,
    pub has_more: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpsChatDetailResponse {
    pub conversation: Vec<OpsChatItemView>,
    pub author_message_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum ChatEraseScope {
    Messages { ids: Vec<i64> },
    Author { account_id: String },
    Recent { hours: i64 },
    Older { days: i64 },
    All,
}

impl ChatEraseScope {
    pub fn label(&self) -> String {
        match self {
            ChatEraseScope::Messages { .. } => "messages".to_owned(),
            ChatEraseScope::Author { .. } => "author".to_owned(),
            ChatEraseScope::Recent { hours } => format!("recent_{hours}h"),
            ChatEraseScope::Older { days } => format!("older_{days}d"),
            ChatEraseScope::All => "all".to_owned(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CountChatRequest {
    pub scope: ChatEraseScope,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountChatResponse {
    pub count: i64,
    pub reported_count: i64,
    pub as_of_ms: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EraseChatRequest {
    pub scope: ChatEraseScope,
    pub as_of_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EraseChatResponse {
    pub erased: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SendChatRequest {
    pub body: String,
    #[serde(default)]
    pub reply_to_id: Option<i64>,
    #[serde(default)]
    pub image_id: Option<String>,
    #[serde(default)]
    pub mentions: Vec<ChatMentionView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChatMentionView {
    pub start: usize,
    pub length: usize,
    pub account_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatCallsResponse {
    pub unseen_ids: Vec<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarkChatCallsSeenRequest {
    pub ids: Vec<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendChatResponse {
    pub message: ChatMessageView,
    pub event_id: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastView {
    pub id: String,
    pub kind: BroadcastKind,
    pub severity: BroadcastSeverity,
    pub title: String,
    pub body: String,
    pub notice_post_id: Option<String>,
    pub visible_until_ms: i64,
    pub created_by: String,
    pub created_at_ms: i64,
    pub retracted_at_ms: Option<i64>,
    pub retracted_by: Option<String>,
    pub dismissed: bool,
    pub read: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxItemView {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub ref_id: Option<String>,
    pub read_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxResponse {
    pub broadcasts: Vec<BroadcastView>,
    pub important_banner: Option<BroadcastView>,
    pub notifications: Vec<InboxItemView>,
    pub unread_count: i64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarkInboxReadRequest {
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub broadcast_ids: Vec<String>,
    #[serde(default)]
    pub all: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LiveFocusRequest {
    pub connection_id: String,
    pub symbol: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateBroadcastRequest {
    pub kind: BroadcastKind,
    #[serde(default)]
    pub severity: BroadcastSeverity,
    pub title: String,
    pub body: String,
    pub visible_hours: Option<i64>,
    pub visible_until_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastResponse {
    pub broadcast: BroadcastView,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastListResponse {
    pub broadcasts: Vec<BroadcastView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportItemView {
    pub id: String,
    pub target_kind: ReportTargetKind,
    pub target_id: String,
    pub reporter_account: String,
    pub reason: String,
    pub status: String,
    pub created_at_ms: i64,
    pub reviewed_by: Option<String>,
    pub reviewed_at_ms: Option<i64>,
    pub target_preview: Option<String>,
    pub target_image_url: Option<String>,
    pub target_author_account: Option<String>,
    pub target_author_name: Option<String>,
    pub target_hidden: bool,
    pub target_folded: bool,
    pub target_editor_pick: bool,
    pub target_report_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolSpikeView {
    pub symbol: String,
    pub post_count: i64,
    pub unique_authors: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpsReportsResponse {
    pub reports: Vec<ReportItemView>,
    pub symbol_spikes: Vec<SymbolSpikeView>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PickPostRequest {
    pub pick: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickPostResponse {
    pub editor_pick: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HidePostRequest {
    pub hidden: Option<bool>,
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HidePostResponse {
    pub hidden: bool,
    pub hidden_reason: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolveReportsRequest {
    #[serde(default)]
    pub keep_folded: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveReportsResponse {
    pub folded: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SanctionView {
    pub id: String,
    pub account_id: String,
    pub duration: SanctionDuration,
    pub reason: String,
    pub expires_at_ms: Option<i64>,
    pub issued_by: String,
    pub created_at_ms: i64,
    pub lifted_at_ms: Option<i64>,
    pub active: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateSanctionRequest {
    pub account_id: String,
    pub duration: SanctionDuration,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SanctionResponse {
    pub sanction: SanctionView,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SanctionListResponse {
    pub sanctions: Vec<SanctionView>,
    pub chat_pauses: Vec<ChatPauseView>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatPauseReason {
    Repeat,
    Burst,
}

impl ChatPauseReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            ChatPauseReason::Repeat => "repeat",
            ChatPauseReason::Burst => "burst",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "repeat" => Some(ChatPauseReason::Repeat),
            "burst" => Some(ChatPauseReason::Burst),
            _ => None,
        }
    }

    pub const fn explanation(self) -> &'static str {
        match self {
            ChatPauseReason::Repeat => "같은 말을 되풀이해",
            ChatPauseReason::Burst => "너무 자주 보내",
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPauseView {
    pub id: String,
    pub account_id: String,
    pub author_name: Option<String>,
    pub reason: ChatPauseReason,
    pub step: i64,
    pub started_at_ms: i64,
    pub until_ms: i64,
    pub lifted_at_ms: Option<i64>,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityProfileResponse {
    pub account_id: String,
    pub display_name: String,
    pub is_operator: bool,
    pub level: Option<u8>,
    pub attendance_days: Option<u64>,
    pub post_count: Option<u64>,
    pub comment_count: Option<u64>,
    pub editor_pick_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_sanction: Option<ChatAuthorSanctionView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyLevelResponse {
    pub is_operator: bool,
    pub level: Option<u8>,
    pub score: u64,
    pub current_level_score: u64,
    pub next_level_score: Option<u64>,
    pub points_to_next_level: Option<u64>,
    pub today_attendance_points: u8,
    pub today_attendance_max: u8,
    pub today_writing_points: u8,
    pub today_writing_max: u8,
    pub attendance_days: u64,
    pub post_count: u64,
    pub comment_count: u64,
    pub editor_pick_count: u64,
}
