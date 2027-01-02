import type {
  BroadcastItem,
  ChatAuthorSanctionItem,
  ChatMention,
  ChatMessageItem,
  ChatReplyItem,
  CommentItem,
  CommunityProfile,
  InboxNotificationItem,
  InboxResponse,
  MutedAccountItem,
  MyLevelSummary,
  OpsBroadcastItem,
  PostItem,
  PostsListResponse,
} from "../../src/api/community";
import {
  levelForScore,
  MAX_LEVEL,
  requiredScoreForLevel,
} from "../../src/features/community/levelModel";
import type { FixtureReply } from "./scenario";

export type ChatMessageSeed = Omit<ChatMessageItem, "voteCount" | "voted" | "replyTo" | "mentions" | "callsMe"> & {
  readonly mentions?: readonly ChatMention[];
  readonly voteCount?: number;
  readonly voted?: boolean;
  readonly replyTo?: ChatReplyItem | null;
  readonly replyToId?: number | null;
};

export interface LiveEventRecord {
  readonly id: number;
  readonly event: string;
  readonly data: unknown;
  readonly target?: string;
}

export function formatSseEvents(events: readonly LiveEventRecord[], retryMs = 50): string {
  const lines = [`retry: ${retryMs}`];
  for (const item of events) {
    lines.push(`id: ${item.id}`);
    lines.push(`event: ${item.event}`);
    lines.push(`data: ${JSON.stringify(item.data)}`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function resolveChatReplyTo(params: {
  readonly msg: ChatMessageItem;
  readonly replyTargetIds: ReadonlyMap<number, number>;
  readonly chatMessages: readonly ChatMessageItem[];
  readonly isOperator: boolean;
  readonly mutedAccounts: ReadonlyMap<string, MutedAccountItem>;
}): ChatReplyItem | null {
  const { msg, replyTargetIds, chatMessages, isOperator, mutedAccounts } = params;
  const targetId = replyTargetIds.get(msg.id);
  if (targetId === undefined) return msg.replyTo;
  const target = chatMessages.find((item) => item.id === targetId);
  if (
    !target ||
    target.hidden ||
    (!isOperator && target.accountId !== null && mutedAccounts.has(target.accountId))
  ) {
    return { status: "unavailable", id: null };
  }
  return {
    status: "available",
    id: target.id,
    authorName: target.authorName,
    excerpt: target.body.slice(0, 80),
  };
}

export function filterLiveEventsForViewer(params: {
  readonly events: readonly LiveEventRecord[];
  readonly isOperator: boolean;
  readonly mutedAccounts: ReadonlyMap<string, MutedAccountItem>;
  readonly chatMessages: readonly ChatMessageItem[];
  readonly decorateChat: (msg: ChatMessageItem, isMineOverride: boolean) => ChatMessageItem;
}): LiveEventRecord[] {
  const { events, isOperator, mutedAccounts, chatMessages, decorateChat } = params;
  const out: LiveEventRecord[] = [];
  for (const item of events) {
    if (item.event === "chat" && typeof item.data === "object" && item.data !== null) {
      const record = item.data as { readonly message?: ChatMessageItem; readonly eventId?: number };
      const msg = record.message;
      if (msg) {
        if (!isOperator && msg.accountId !== null && mutedAccounts.has(msg.accountId)) {
          continue;
        }
        const stored = chatMessages.find((candidate) => candidate.id === msg.id) ?? msg;
        out.push({
          ...item,
          data: { ...record, message: decorateChat(stored, false) },
        });
        continue;
      }
    }
    out.push(item);
  }
  return out;
}

export function mentionIn(body: string, name: string, accountId: string | null): ChatMention {
  const at = body.indexOf(`@${name}`);
  if (at < 0) throw new Error(`본문에 @${name} 자리가 없습니다: ${body}`);
  return { start: Array.from(body.slice(0, at)).length, length: Array.from(name).length + 1, accountId };
}

export function renderMentions(
  body: string,
  mentions: readonly ChatMention[],
  nameOf: (accountId: string) => string | undefined,
): { readonly body: string; readonly mentions: readonly ChatMention[] } {
  const chars = Array.from(body);
  const placed: ChatMention[] = [];
  let out = "";
  let cursor = 0;
  for (const mention of [...mentions].sort((a, b) => a.start - b.start)) {
    out += chars.slice(cursor, mention.start).join("");
    cursor = mention.start + mention.length;
    const sent = chars.slice(mention.start, cursor).join("");
    const current = mention.accountId === null ? undefined : nameOf(mention.accountId);
    const text = mention.accountId === null ? "탈퇴한 사용자" : current === undefined ? sent : `@${current}`;
    placed.push({ start: Array.from(out).length, length: Array.from(text).length, accountId: mention.accountId });
    out += text;
  }
  return { body: out + chars.slice(cursor).join(""), mentions: placed };
}

export function materializeChatSeed(
  seed: Omit<ChatMessageSeed, "id">,
  id: number,
  replyTargetIds: Map<number, number>,
): ChatMessageItem {
  if (seed.replyToId != null) {
    replyTargetIds.set(id, seed.replyToId);
  } else if (seed.replyTo?.status === "available") {
    replyTargetIds.set(id, seed.replyTo.id);
  }
  return {
    id,
    accountId: seed.accountId,
    authorName: seed.authorName,
    authorIsOperator: seed.authorIsOperator,
    ...(seed.authorLevel !== undefined ? { authorLevel: seed.authorLevel } : {}),
    ...(seed.authorAttendanceDays !== undefined
      ? { authorAttendanceDays: seed.authorAttendanceDays }
      : {}),
    isMine: seed.isMine,
    body: seed.body,
    image: seed.image ?? null,
    hidden: seed.hidden,
    createdAtMs: seed.createdAtMs,
    voteCount: seed.voteCount ?? 0,
    voted: seed.voted ?? false,
    replyTo: seed.replyTo ?? null,
    mentions: seed.mentions ?? [],
    callsMe: false,
    ...(seed.authorSanction !== undefined ? { authorSanction: seed.authorSanction } : {}),
  };
}

export function buildPostsListResponse(params: {
  readonly posts: readonly PostItem[];
  readonly mutedAccounts: ReadonlyMap<string, MutedAccountItem>;
  readonly signedIn: boolean;
  readonly isOperator: boolean;
  readonly kind: string | null;
  readonly feed: string;
  readonly cat: string | null;
  readonly symbol: string | null;
  readonly q: string | null;
  readonly limit: number;
  readonly offset: number;
  readonly nowMs: number;
  readonly decorate: (post: PostItem, signedIn: boolean) => PostItem;
}): PostsListResponse {
  const {
    posts,
    mutedAccounts,
    signedIn,
    isOperator,
    kind,
    feed,
    cat,
    symbol,
    q,
    limit,
    offset,
    nowMs,
    decorate,
  } = params;
  const visible = posts.filter(
    (p) =>
      (!p.hidden || (signedIn && isOperator)) &&
      !(signedIn && !isOperator && p.authorAccount !== null && mutedAccounts.has(p.authorAccount)),
  );
  const notices = visible
    .filter((p) => p.kind === "notice" && p.pinnedNotice)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map((p) => decorate(p, signedIn));

  const halfLifeMs = 3 * 86_400_000;
  const popularityScore = (p: PostItem) => p.voteCount * 0.5 ** ((nowMs - p.createdAtMs) / halfLifeMs);

  const filtered = visible
    .filter((p) => {
      if (kind && p.kind !== kind) return false;
      if (cat && cat !== "notice" && p.category !== cat) return false;
      if (symbol && !p.symbols.includes(symbol)) return false;
      if (q && !`${p.title} ${p.body}`.toLowerCase().includes(q)) return false;
      return true;
    })
    .sort((a, b) => {
      if (feed === "popular") {
        return popularityScore(b) - popularityScore(a) || b.createdAtMs - a.createdAtMs;
      }
      return b.createdAtMs - a.createdAtMs;
    });

  const pageSlice = filtered.slice(offset, offset + limit).map((p) => decorate(p, signedIn));
  return {
    notices: kind === "symbol_note" ? [] : notices,
    posts: pageSlice,
    total: filtered.length,
    hasMore: offset + pageSlice.length < filtered.length,
  };
}

export function buildInboxResponse(params: {
  readonly broadcasts: readonly OpsBroadcastItem[];
  readonly notifications: readonly InboxNotificationItem[];
  readonly dismissedBroadcastIds: ReadonlySet<string>;
  readonly readBroadcastIds: ReadonlySet<string>;
  readonly readNotificationIds: ReadonlySet<string>;
  readonly nowMs: number;
}): InboxResponse {
  const {
    broadcasts,
    notifications,
    dismissedBroadcastIds,
    readBroadcastIds,
    readNotificationIds,
    nowMs,
  } = params;
  const activeBroadcasts: BroadcastItem[] = broadcasts
    .filter((b) => b.retractedAtMs === null)
    .map((b) => ({
      ...b,
      dismissed: dismissedBroadcastIds.has(b.id),
      read: readBroadcastIds.has(b.id),
    }));
  const importantBanner =
    activeBroadcasts.find((b) => b.severity === "important" && !dismissedBroadcastIds.has(b.id)) ??
    null;
  const mappedNotifications: InboxNotificationItem[] = notifications.map((n) => ({
    ...n,
    readAtMs: readNotificationIds.has(n.id) ? (n.readAtMs ?? nowMs) : n.readAtMs,
  }));
  const unreadBroadcasts = activeBroadcasts.filter((b) => !readBroadcastIds.has(b.id)).length;
  const unreadNotifications = mappedNotifications.filter((n) => n.readAtMs === null).length;
  return {
    broadcasts: activeBroadcasts,
    importantBanner,
    notifications: mappedNotifications,
    unreadCount: unreadBroadcasts + unreadNotifications,
  };
}

export function makeDefaultMyLevel(overrides: Partial<MyLevelSummary> = {}): MyLevelSummary {
  const score = overrides.score ?? 0;
  const level = overrides.level !== undefined ? overrides.level : levelForScore(score);
  const currentLevelScore =
    overrides.currentLevelScore ?? (level !== null ? requiredScoreForLevel(level) : 0);
  const nextLevelScore =
    overrides.nextLevelScore !== undefined
      ? overrides.nextLevelScore
      : level === null || level >= MAX_LEVEL
        ? null
        : requiredScoreForLevel(level + 1);
  const pointsToNextLevel =
    overrides.pointsToNextLevel !== undefined
      ? overrides.pointsToNextLevel
      : nextLevelScore === null
        ? null
        : Math.max(0, nextLevelScore - score);

  return {
    isOperator: false,
    level,
    score,
    currentLevelScore,
    nextLevelScore,
    pointsToNextLevel,
    todayAttendancePoints: 0,
    todayAttendanceMax: 1,
    todayWritingPoints: 0,
    todayWritingMax: 3,
    attendanceDays: 0,
    postCount: 0,
    commentCount: 0,
    editorPickCount: 0,
    ...overrides,
  };
}

export function buildFixtureMyLevel(
  isOperator: boolean,
  overrides: Partial<MyLevelSummary>,
): MyLevelSummary {
  if (isOperator) {
    return makeDefaultMyLevel({
      isOperator: true,
      level: null,
      score: 0,
      currentLevelScore: 0,
      nextLevelScore: null,
      pointsToNextLevel: null,
      ...overrides,
    });
  }
  return makeDefaultMyLevel({
    score: 68,
    todayAttendancePoints: 1,
    todayWritingPoints: 2,
    attendanceDays: 42,
    postCount: 6,
    commentCount: 14,
    editorPickCount: 1,
    ...overrides,
  });
}

export function resolveAccountDisplayName(
  accountId: string,
  chatMessages: readonly ChatMessageItem[],
  posts: readonly PostItem[],
  comments: ReadonlyMap<string, readonly CommentItem[]>,
): string {
  const chatMatch = [...chatMessages].reverse().find((m) => m.accountId === accountId);
  if (chatMatch) return chatMatch.authorName;
  const postMatch = posts.find((p) => p.authorAccount === accountId);
  if (postMatch) return postMatch.authorName;
  for (const list of comments.values()) {
    const commentMatch = list.find((c) => c.authorAccount === accountId);
    if (commentMatch) return commentMatch.authorName;
  }
  return accountId;
}

export function resolveAuthorLevel(
  profiles: ReadonlyMap<string, Partial<CommunityProfile>>,
  accountId: string | null,
  isOperator: boolean,
  explicit: number | null | undefined,
): number | null {
  if (isOperator || accountId === null) return null;
  if (explicit !== undefined) return explicit;
  const prof = profiles.get(accountId);
  if (prof?.level !== undefined) return prof.level;
  return null;
}

export function resolveAuthorAttendanceDays(
  profiles: ReadonlyMap<string, Partial<CommunityProfile>>,
  accountId: string | null,
  isOperator: boolean,
  explicit: number | null | undefined,
): number | null {
  if (isOperator || accountId === null) return null;
  if (explicit !== undefined) return explicit;
  const prof = profiles.get(accountId);
  if (prof?.attendanceDays !== undefined) return prof.attendanceDays;
  return null;
}

export function buildCommunityProfile(params: {
  readonly accountId: string;
  readonly viewerAccountId: string;
  readonly viewerNickname: string | null;
  readonly viewerIsOperator: boolean;
  readonly profiles: ReadonlyMap<string, Partial<CommunityProfile>>;
  readonly chatMessages: readonly ChatMessageItem[];
  readonly posts: readonly PostItem[];
  readonly comments: ReadonlyMap<string, readonly CommentItem[]>;
  readonly activeSanction: ChatAuthorSanctionItem | null;
}): CommunityProfile {
  const {
    accountId,
    viewerAccountId,
    viewerNickname,
    viewerIsOperator,
    profiles,
    chatMessages,
    posts,
    comments,
    activeSanction,
  } = params;
  const seed = profiles.get(accountId);
  const chatMatch = [...chatMessages].reverse().find((m) => m.accountId === accountId);
  const postMatch = posts.find((p) => p.authorAccount === accountId);
  let commentMatch: CommentItem | undefined;
  for (const list of comments.values()) {
    const found = list.find((c) => c.authorAccount === accountId);
    if (found) {
      commentMatch = found;
      break;
    }
  }
  const isOperator =
    seed?.isOperator ??
    chatMatch?.authorIsOperator ??
    postMatch?.authorIsOperator ??
    commentMatch?.authorIsOperator ??
    (accountId === viewerAccountId && viewerIsOperator);
  const displayName =
    seed?.displayName ??
    (accountId === viewerAccountId
      ? (viewerNickname ?? accountId)
      : resolveAccountDisplayName(accountId, chatMessages, posts, comments));

  if (isOperator) {
    return {
      accountId,
      displayName,
      isOperator: true,
      level: null,
      attendanceDays: null,
      postCount: null,
      commentCount: null,
      editorPickCount: null,
    };
  }

  return {
    accountId,
    displayName,
    isOperator: false,
    level:
      seed?.level ??
      chatMatch?.authorLevel ??
      postMatch?.authorLevel ??
      commentMatch?.authorLevel ??
      1,
    attendanceDays: seed?.attendanceDays ?? chatMatch?.authorAttendanceDays ?? 1,
    postCount:
      seed?.postCount ?? posts.filter((p) => p.authorAccount === accountId && !p.hidden).length,
    commentCount:
      seed?.commentCount ??
      [...comments.values()]
        .flat()
        .filter((c) => c.authorAccount === accountId && !c.hidden).length,
    editorPickCount:
      seed?.editorPickCount ??
      posts.filter((p) => p.authorAccount === accountId && !p.hidden && p.editorPick).length,
    ...(viewerIsOperator ? { activeSanction } : {}),
  };
}

export function defaultCommunityBaselineReply(
  pathname: string,
  method: string,
): FixtureReply | null {
  if (pathname === "/v1/community/inbox" && method === "GET") {
    return { body: { broadcasts: [], importantBanner: null, notifications: [], unreadCount: 0 } };
  }
  if (pathname === "/v1/release-notes" && method === "GET") {
    return { body: { releases: [], readThroughMs: 0, popupThroughMs: 0 } };
  }
  if (pathname === "/v1/community/posts" && method === "GET") {
    return { body: { notices: [], posts: [], total: 0, hasMore: false } };
  }
  if (pathname === "/v1/community/chat" && method === "GET") {
    return { body: { messages: [], onlineCount: 0 } };
  }
  if (pathname === "/v1/community/chat/calls" && method === "GET") {
    return { body: { unseenIds: [] } };
  }
  if (pathname === "/v1/requests" && method === "GET") {
    return { body: { items: [], unreadCount: 0 } };
  }
  if (pathname === "/v1/community/mutes" && method === "GET") {
    return { body: { mutes: [] } };
  }
  if (pathname === "/v1/community/me/level" && method === "GET") {
    return { body: makeDefaultMyLevel() };
  }
  if (pathname === "/v1/live" && method === "GET") {
    return { text: 'retry: 60000\nevent: ready\ndata: {"connectionId":"e2e-conn"}\n\n' };
  }
  if (pathname === "/v1/live/focus" && method === "POST") {
    return { status: 204 };
  }
  return null;
}

export function makeSamplePost(
  patch: Partial<PostItem> & { readonly id: string; readonly title: string },
): PostItem {
  const now = Date.parse("2026-11-09T09:50:00+09:00");
  return {
    kind: "analysis",
    category: "analysis",
    body: `${patch.title} 본문 내용입니다.`,
    symbols: [],
    images: [],
    authorAccount: "acct-other",
    authorName: "분석가",
    authorIsOperator: false,
    isMine: false,
    pinnedNotice: false,
    editorPick: false,
    hidden: false,
    hiddenReason: null,
    folded: false,
    voteCount: 5,
    voted: false,
    commentCount: 1,
    reportCount: 0,
    createdAtMs: now,
    updatedAtMs: now,
    ...patch,
  };
}

export function makeSampleBroadcast(
  patch: Partial<OpsBroadcastItem> & { readonly id: string; readonly title: string },
): OpsBroadcastItem {
  const now = Date.parse("2026-11-09T09:45:00+09:00");
  return {
    kind: "broadcast",
    severity: "normal",
    body: `${patch.title} 안내 내용`,
    noticePostId: null,
    visibleUntilMs: now + 24 * 3_600_000,
    createdBy: "acct-op",
    createdAtMs: now,
    retractedAtMs: null,
    retractedBy: null,
    ...patch,
  };
}
