import { deleteJson, getJson, postBlob, putJson, sendJson, sendNoContent } from "./http";

export const COMMUNITY_DISCLAIMER = "사용자 의견이며 투자 권유가 아닙니다";

export const BOARD_CATEGORIES = [
  { id: "analysis", label: "분석" },
  { id: "strategy", label: "전략" },
  { id: "question", label: "질문" },
  { id: "free", label: "자유" },
] as const;

export type BoardCategoryId = (typeof BOARD_CATEGORIES)[number]["id"];
export type PostKind = "analysis" | "symbol_note" | "notice";
export type BoardFeed = "popular" | "latest";
export type ReportTargetKind = "post" | "comment" | "chat";
export type BroadcastKind = "broadcast" | "notice" | "both";
export type BroadcastSeverity = "normal" | "important";
export type SanctionDuration = "1d" | "7d" | "permanent";

export interface ImageItem {
  readonly id: string;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly url: string;
}

export interface PostItem {
  readonly id: string;
  readonly kind: PostKind;
  readonly category: string;
  readonly title: string;
  readonly body: string;
  readonly symbols: readonly string[];
  readonly images: readonly ImageItem[];
  readonly authorAccount: string | null;
  readonly authorName: string;
  readonly authorIsOperator: boolean;
  readonly authorLevel?: number | null;
  readonly isMine: boolean;
  readonly pinnedNotice: boolean;
  readonly editorPick: boolean;
  readonly hidden: boolean;
  readonly hiddenReason: string | null;
  readonly folded: boolean;
  readonly voteCount: number;
  readonly voted: boolean;
  readonly commentCount: number;
  readonly reportCount: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface CommentItem {
  readonly id: string;
  readonly postId: string;
  readonly body: string;
  readonly authorAccount: string | null;
  readonly authorName: string;
  readonly authorIsOperator: boolean;
  readonly authorLevel?: number | null;
  readonly isMine: boolean;
  readonly hidden: boolean;
  readonly hiddenReason: string | null;
  readonly createdAtMs: number;
}

export type ChatReplyItem =
  | {
      readonly status: "available";
      readonly id: number;
      readonly authorName: string;
      readonly excerpt: string;
    }
  | {
      readonly status: "unavailable";
      readonly id: number | null;
    };

export interface ChatAuthorSanctionItem {
  readonly id: string;
  readonly duration: SanctionDuration;
  readonly expiresAtMs: number | null;
}

export interface ChatMention {
  readonly start: number;
  readonly length: number;
  readonly accountId: string | null;
}

export interface ChatMentionInput {
  readonly accountId: string;
  readonly start: number;
  readonly length: number;
}

export interface ChatCalls {
  readonly unseenIds: readonly number[];
}

export interface ChatMessageItem {
  readonly id: number;
  readonly accountId: string | null;
  readonly authorName: string;
  readonly authorIsOperator: boolean;
  readonly authorLevel?: number | null;
  readonly authorAttendanceDays?: number | null;
  readonly isMine: boolean;
  readonly body: string;
  readonly image?: ImageItem | null;
  readonly hidden: boolean;
  readonly createdAtMs: number;
  readonly voteCount: number;
  readonly voted: boolean;
  readonly replyTo: ChatReplyItem | null;
  readonly mentions: readonly ChatMention[];
  readonly callsMe: boolean;
  readonly authorSanction?: ChatAuthorSanctionItem | null;
}

export interface MutedAccountItem {
  readonly accountId: string;
  readonly displayName: string;
  readonly level?: number | null;
  readonly createdAtMs: number;
}

export interface CommunityProfile {
  readonly accountId: string;
  readonly displayName: string;
  readonly isOperator: boolean;
  readonly level: number | null;
  readonly attendanceDays: number | null;
  readonly postCount: number | null;
  readonly commentCount: number | null;
  readonly editorPickCount: number | null;
  readonly activeSanction?: ChatAuthorSanctionItem | null;
}

export interface MyLevelSummary {
  readonly isOperator: boolean;
  readonly level: number | null;
  readonly score: number;
  readonly currentLevelScore: number;
  readonly nextLevelScore: number | null;
  readonly pointsToNextLevel: number | null;
  readonly todayAttendancePoints: number;
  readonly todayAttendanceMax: number;
  readonly todayWritingPoints: number;
  readonly todayWritingMax: number;
  readonly attendanceDays: number;
  readonly postCount: number;
  readonly commentCount: number;
  readonly editorPickCount: number;
}

export interface BroadcastItem {
  readonly id: string;
  readonly kind: BroadcastKind;
  readonly severity: BroadcastSeverity;
  readonly title: string;
  readonly body: string;
  readonly noticePostId?: string | null;
  readonly visibleUntilMs: number;
  readonly createdBy?: string;
  readonly createdAtMs: number;
  readonly retractedAtMs?: number | null;
  readonly retractedBy?: string | null;
  readonly dismissed?: boolean;
  readonly read?: boolean;
}

export interface InboxNotificationItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly body: string;
  readonly refId: string | null;
  readonly readAtMs: number | null;
  readonly createdAtMs: number;
}

export interface OpsBroadcastItem extends BroadcastItem {
  readonly retractedAtMs: number | null;
}

export interface OpsReportItem {
  readonly id: string;
  readonly targetKind: ReportTargetKind;
  readonly targetId: string;
  readonly reporterAccount: string;
  readonly reason: string;
  readonly status: string;
  readonly createdAtMs: number;
  readonly reviewedBy: string | null;
  readonly reviewedAtMs: number | null;
  readonly targetPreview: string | null;
  readonly targetImageUrl?: string | null;
  readonly targetAuthorAccount: string | null;
  readonly targetAuthorName: string | null;
  readonly targetHidden: boolean;
  readonly targetFolded: boolean;
  readonly targetEditorPick: boolean;
  readonly targetReportCount: number;
}

export interface SymbolSpikeItem {
  readonly symbol: string;
  readonly postCount: number;
  readonly uniqueAuthors: number;
}

export interface SanctionItem {
  readonly id: string;
  readonly accountId: string;
  readonly duration: SanctionDuration;
  readonly reason: string;
  readonly expiresAtMs: number | null;
  readonly issuedBy: string;
  readonly createdAtMs: number;
  readonly liftedAtMs: number | null;
  readonly active: boolean;
}

export interface ChatPauseItem {
  readonly id: string;
  readonly accountId: string;
  readonly authorName: string | null;
  readonly reason: "repeat" | "burst";
  readonly step: number;
  readonly startedAtMs: number;
  readonly untilMs: number;
  readonly liftedAtMs: number | null;
  readonly active: boolean;
}

export interface OpsSanctions {
  readonly sanctions: readonly SanctionItem[];
  readonly chatPauses: readonly ChatPauseItem[];
}

export interface FetchPostsParams {
  readonly kind?: PostKind;
  readonly feed?: BoardFeed;
  readonly cat?: string;
  readonly symbol?: string;
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface PostsListResponse {
  readonly notices: readonly PostItem[];
  readonly posts: readonly PostItem[];
  readonly total: number;
  readonly hasMore: boolean;
}

export interface CreatePostInput {
  readonly kind: PostKind;
  readonly category?: string;
  readonly title?: string;
  readonly body: string;
  readonly symbols?: readonly string[];
  readonly imageIds?: readonly string[];
}

export interface CreatePostResponse {
  readonly post: PostItem;
  readonly disclaimer: string;
}

export interface PostDetailResponse {
  readonly post: PostItem;
  readonly comments: readonly CommentItem[];
  readonly disclaimer: string;
}

export interface ChatListResponse {
  readonly messages: readonly ChatMessageItem[];
  readonly onlineCount: number;
}

export interface InboxResponse {
  readonly broadcasts: readonly BroadcastItem[];
  readonly importantBanner: BroadcastItem | null;
  readonly notifications: readonly InboxNotificationItem[];
  readonly unreadCount: number;
}

export interface CreateOpsBroadcastInput {
  readonly kind: BroadcastKind;
  readonly severity: BroadcastSeverity;
  readonly title: string;
  readonly body: string;
  readonly visibleUntilMs: number;
}

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

export function categoryLabelOf(cat: string | null | undefined): string {
  if (!cat) return "";
  const found = BOARD_CATEGORIES.find((item) => item.id === cat);
  if (found) return found.label;
  if (cat === "notice") return "공지";
  if (cat === "symbol_note") return "종목";
  return cat;
}

export function formatCommunityTime(ms: number, nowMs = Date.now()): string {
  const diffSec = Math.floor((nowMs - ms) / 1000);
  if (diffSec < 60) return "방금";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}시간 전`;
  const d = new Date(ms);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${month}.${day}`;
}

export function formatFullDateTime(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hour = String(d.getHours()).padStart(2, "0");
  const minute = String(d.getMinutes()).padStart(2, "0");
  return `${year}.${month}.${day} ${hour}:${minute}`;
}

export function updateNickname(nickname: string): Promise<{ nickname: string }> {
  return putJson<{ nickname: string }>("/v1/profile/nickname", { nickname });
}

export async function uploadCommunityImage(file: File | Blob): Promise<ImageItem> {
  const mime = file.type;
  if (!ALLOWED_IMAGE_MIMES.has(mime)) {
    throw new Error("PNG, JPEG, WEBP 이미지만 올릴 수 있습니다");
  }
  return postBlob<ImageItem>("/v1/community/images", file);
}

export function fetchPosts(params: FetchPostsParams = {}, signal?: AbortSignal): Promise<PostsListResponse> {
  const query = new URLSearchParams();
  if (params.kind) query.set("kind", params.kind);
  if (params.feed) query.set("feed", params.feed);
  if (params.cat) query.set("cat", params.cat);
  if (params.symbol) query.set("symbol", params.symbol);
  if (params.q) query.set("q", params.q);
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.offset !== undefined) query.set("offset", String(params.offset));
  const suffix = query.size > 0 ? `?${query}` : "";
  return getJson<PostsListResponse>(`/v1/community/posts${suffix}`, signal);
}

export function createPost(payload: CreatePostInput): Promise<CreatePostResponse> {
  return sendJson<CreatePostResponse>("POST", "/v1/community/posts", JSON.stringify(payload));
}

export function fetchPostDetail(id: string, signal?: AbortSignal): Promise<PostDetailResponse> {
  return getJson<PostDetailResponse>(`/v1/community/posts/${encodeURIComponent(id)}`, signal);
}

export function deletePost(id: string): Promise<void> {
  return deleteJson(`/v1/community/posts/${encodeURIComponent(id)}`);
}

export function createComment(postId: string, body: string): Promise<{ comment: CommentItem }> {
  return sendJson<{ comment: CommentItem }>(
    "POST",
    `/v1/community/posts/${encodeURIComponent(postId)}/comments`,
    JSON.stringify({ body }),
  );
}

export function deleteComment(id: string): Promise<void> {
  return deleteJson(`/v1/community/comments/${encodeURIComponent(id)}`);
}

export function togglePostVote(id: string): Promise<{ voted: boolean; voteCount: number }> {
  return sendJson<{ voted: boolean; voteCount: number }>(
    "POST",
    `/v1/community/posts/${encodeURIComponent(id)}/vote`,
    "{}",
  );
}

export function reportContent(payload: {
  readonly targetKind: ReportTargetKind;
  readonly targetId: string;
  readonly reason: string;
}): Promise<{ id: string; reportCount: number; folded: boolean }> {
  return sendJson<{ id: string; reportCount: number; folded: boolean }>(
    "POST",
    "/v1/community/reports",
    JSON.stringify(payload),
  );
}

export function fetchMutedAccounts(signal?: AbortSignal): Promise<{ mutes: readonly MutedAccountItem[] }> {
  return getJson<{ mutes: readonly MutedAccountItem[] }>("/v1/community/mutes", signal);
}

export function fetchCommunityProfile(accountId: string, signal?: AbortSignal): Promise<CommunityProfile> {
  return getJson<CommunityProfile>(`/v1/community/profiles/${encodeURIComponent(accountId)}`, signal);
}

export function fetchMyLevel(signal?: AbortSignal): Promise<MyLevelSummary> {
  return getJson<MyLevelSummary>("/v1/community/me/level", signal);
}

export function muteAccount(accountId: string): Promise<void> {
  return sendNoContent("POST", "/v1/community/mutes", JSON.stringify({ accountId }));
}

export function unmuteAccount(accountId: string): Promise<void> {
  return deleteJson(`/v1/community/mutes/${encodeURIComponent(accountId)}`);
}

export function fetchChatMessages(
  params: { readonly limit?: number; readonly before?: number } = {},
  signal?: AbortSignal,
): Promise<ChatListResponse> {
  const query = new URLSearchParams();
  query.set("limit", String(params.limit ?? 50));
  if (params.before !== undefined) query.set("before", String(params.before));
  return getJson<ChatListResponse>(`/v1/community/chat?${query}`, signal);
}

export function sendChatMessage(
  body: string,
  replyToId?: number | null,
  mentions: readonly ChatMentionInput[] = [],
  imageId: string | null = null,
): Promise<{ message: ChatMessageItem; eventId: number }> {
  return sendJson<{ message: ChatMessageItem; eventId: number }>(
    "POST",
    "/v1/community/chat",
    JSON.stringify({
      body,
      ...(replyToId != null ? { replyToId } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(imageId !== null ? { imageId } : {}),
    }),
  );
}

export function fetchChatCalls(signal?: AbortSignal): Promise<ChatCalls> {
  return getJson<ChatCalls>("/v1/community/chat/calls", signal);
}

export function postChatCallsSeen(ids: readonly number[]): Promise<void> {
  return sendNoContent("POST", "/v1/community/chat/calls/seen", JSON.stringify({ ids }));
}

export function toggleChatVote(id: number): Promise<{ voted: boolean; voteCount: number }> {
  return sendJson<{ voted: boolean; voteCount: number }>("POST", `/v1/community/chat/${id}/vote`, "{}");
}

export function deleteChatMessage(id: number): Promise<void> {
  return deleteJson(`/v1/community/chat/${id}`);
}

export function fetchInbox(signal?: AbortSignal): Promise<InboxResponse> {
  return getJson<InboxResponse>("/v1/community/inbox", signal);
}

export function markInboxRead(payload: {
  readonly ids?: readonly string[];
  readonly broadcastIds?: readonly string[];
  readonly all?: boolean;
}): Promise<void> {
  return sendNoContent("POST", "/v1/community/inbox/read", JSON.stringify(payload));
}

export function dismissBroadcast(id: string): Promise<void> {
  return sendNoContent("POST", `/v1/community/broadcasts/${encodeURIComponent(id)}/dismiss`, "{}");
}

export function fetchOpsBroadcasts(signal?: AbortSignal): Promise<{ broadcasts: readonly OpsBroadcastItem[] }> {
  return getJson<{ broadcasts: readonly OpsBroadcastItem[] }>("/v1/ops/broadcasts", signal);
}

export function createOpsBroadcast(payload: CreateOpsBroadcastInput): Promise<{ broadcast: OpsBroadcastItem }> {
  return sendJson<{ broadcast: OpsBroadcastItem }>("POST", "/v1/ops/broadcasts", JSON.stringify(payload));
}

export function retractOpsBroadcast(id: string): Promise<{ broadcast: OpsBroadcastItem }> {
  return sendJson<{ broadcast: OpsBroadcastItem }>("POST", `/v1/ops/broadcasts/${encodeURIComponent(id)}/retract`, "{}");
}

export function fetchOpsReports(signal?: AbortSignal): Promise<{
  readonly reports: readonly OpsReportItem[];
  readonly symbolSpikes: readonly SymbolSpikeItem[];
}> {
  return getJson<{
    readonly reports: readonly OpsReportItem[];
    readonly symbolSpikes: readonly SymbolSpikeItem[];
  }>("/v1/ops/community/reports", signal);
}

export function setPostEditorPick(id: string, picked: boolean): Promise<{ editorPick: boolean }> {
  return sendJson<{ editorPick: boolean }>(
    "POST",
    `/v1/ops/community/posts/${encodeURIComponent(id)}/pick`,
    JSON.stringify({ pick: picked }),
  );
}

export function setPostHidden(
  id: string,
  hidden: boolean,
  reason?: string,
): Promise<{ hidden: boolean; hiddenReason: string | null }> {
  return sendJson<{ hidden: boolean; hiddenReason: string | null }>(
    "POST",
    `/v1/ops/community/posts/${encodeURIComponent(id)}/hide`,
    JSON.stringify(reason === undefined ? { hidden } : { hidden, reason }),
  );
}

const REPORT_TARGET_PATHS: Record<OpsReportItem["targetKind"], string> = {
  post: "posts",
  comment: "comments",
  chat: "chat",
};

export function resolveReports(targetKind: OpsReportItem["targetKind"], targetId: string): Promise<void> {
  return sendNoContent(
    "POST",
    `/v1/ops/community/${REPORT_TARGET_PATHS[targetKind]}/${encodeURIComponent(targetId)}/resolve-reports`,
    "{}",
  );
}

export interface OpsChatMessage extends ChatMessageItem {
  readonly reportCount: number;
}

export interface OpsChatPage {
  readonly messages: readonly OpsChatMessage[];
  readonly hasMore: boolean;
}

export interface OpsChatDetail {
  readonly conversation: readonly OpsChatMessage[];
  readonly authorMessageCount: number;
}

export type ChatEraseScope =
  | { readonly kind: "messages"; readonly ids: readonly number[] }
  | { readonly kind: "author"; readonly accountId: string }
  | { readonly kind: "recent"; readonly hours: 1 | 24 }
  | { readonly kind: "older"; readonly days: 1 | 3 }
  | { readonly kind: "all" };

export interface ErasableChatCount {
  readonly count: number;
  readonly reportedCount: number;
  readonly asOfMs: number;
}

export function fetchOpsChat(text: string, before: number | null, signal?: AbortSignal): Promise<OpsChatPage> {
  const query = new URLSearchParams();
  if (text !== "") query.set("q", text);
  if (before !== null) query.set("before", String(before));
  return getJson<OpsChatPage>(`/v1/ops/community/chat?${query}`, signal);
}

export function fetchOpsChatDetail(id: number, signal?: AbortSignal): Promise<OpsChatDetail> {
  return getJson<OpsChatDetail>(`/v1/ops/community/chat/${id}`, signal);
}

export function countErasableChat(scope: ChatEraseScope): Promise<ErasableChatCount> {
  return sendJson<ErasableChatCount>("POST", "/v1/ops/community/chat/count", JSON.stringify({ scope }));
}

export function eraseChat(scope: ChatEraseScope, asOfMs: number): Promise<{ readonly erased: number }> {
  return sendJson<{ readonly erased: number }>("POST", "/v1/ops/community/chat/erase", JSON.stringify({ scope, asOfMs }));
}

export function fetchOpsSanctions(signal?: AbortSignal): Promise<OpsSanctions> {
  return getJson<OpsSanctions>("/v1/ops/community/sanctions", signal);
}

export function createOpsSanction(payload: {
  readonly accountId: string;
  readonly duration: SanctionDuration;
  readonly reason: string;
}): Promise<{ sanction: SanctionItem }> {
  return sendJson<{ sanction: SanctionItem }>(
    "POST",
    "/v1/ops/community/sanctions",
    JSON.stringify(payload),
  );
}

export function deleteOpsSanction(id: string): Promise<void> {
  return deleteJson(`/v1/ops/community/sanctions/${encodeURIComponent(id)}`);
}

export function liftChatPause(id: string): Promise<void> {
  return deleteJson(`/v1/ops/community/chat-pauses/${encodeURIComponent(id)}`);
}
