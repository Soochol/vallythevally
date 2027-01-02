import type { BrowserContext, Page, Request } from "@playwright/test";
import type { Role } from "../../src/api/generated/contract/Role";
import {
  COMMUNITY_DISCLAIMER,
  type ChatAuthorSanctionItem,
  type ChatEraseScope,
  type ChatListResponse,
  type ChatMention,
  type ChatMentionInput,
  type ChatMessageItem,
  type ChatPauseItem,
  type CommentItem,
  type CommunityProfile,
  type CreateOpsBroadcastInput,
  type CreatePostInput,
  type CreatePostResponse,
  type ImageItem,
  type InboxNotificationItem,
  type MutedAccountItem,
  type MyLevelSummary,
  type OpsBroadcastItem,
  type OpsReportItem,
  type PostDetailResponse,
  type PostItem,
  type ReportTargetKind,
  type SanctionDuration,
  type SanctionItem,
  type SymbolSpikeItem,
} from "../../src/api/community";
import {
  buildCommunityProfile,
  buildFixtureMyLevel,
  buildInboxResponse,
  buildPostsListResponse,
  type ChatMessageSeed,
  filterLiveEventsForViewer,
  formatSseEvents,
  type LiveEventRecord,
  makeSampleBroadcast,
  makeSamplePost,
  materializeChatSeed,
  mentionIn,
  renderMentions,
  resolveAccountDisplayName,
  resolveAuthorAttendanceDays,
  resolveAuthorLevel,
  resolveChatReplyTo,
} from "./communityLevel";
import type { PublicSession } from "./public-mode-data";
import type { FixtureReply, Scenario } from "./scenario";

export { type ChatMessageSeed, makeSampleBroadcast, makeSamplePost, mentionIn };

export interface CommunityFixtureOptions {
  readonly session?: PublicSession | null;
  readonly accountId?: string;
  readonly nickname?: string | null;
  readonly providerName?: string | null;
  readonly names?: Readonly<Record<string, string>>;
  readonly roles?: readonly Role[];
  readonly posts?: readonly PostItem[];
  readonly comments?: Readonly<Record<string, readonly CommentItem[]>>;
  readonly chatMessages?: readonly ChatMessageSeed[];
  readonly mutes?: readonly MutedAccountItem[];
  readonly broadcasts?: readonly OpsBroadcastItem[];
  readonly notifications?: readonly InboxNotificationItem[];
  readonly reports?: readonly OpsReportItem[];
  readonly sanctions?: readonly SanctionItem[];
  readonly chatPauses?: readonly ChatPauseItem[];
  readonly profiles?: Readonly<Record<string, Partial<CommunityProfile>>>;
  readonly myLevel?: Partial<MyLevelSummary>;
  readonly onlineCount?: number;
  readonly now?: () => number;
}

const CHAT_MAX_CHARS = 300;
const CHAT_COOLDOWN_MS = 3000;

const failure = (status: number, code: string, message: string): FixtureReply => ({
  status,
  body: { code, message },
});

const NICKNAME_MAX_CHARS = 12;
const RESERVED_NICKNAMES = ["운영자", "관리자"];
const MAX_CALLED_ACCOUNTS = 3;
const NO_MUTES: ReadonlyMap<string, MutedAccountItem> = new Map();

export interface SeatOptions {
  readonly accountId: string;
  readonly nickname: string | null;
  readonly providerName?: string | null;
}

interface Viewer {
  readonly accountId: string;
  readonly providerName: string | null;
  chosenNickname: string | null;
  readonly roles: readonly Role[];
}

const validMentions = (body: string, mentions: readonly ChatMentionInput[]): boolean => {
  const chars = Array.from(body);
  let end = 0;
  for (const mention of [...mentions].sort((a, b) => a.start - b.start)) {
    if (mention.start < end || mention.length < 2 || mention.start + mention.length > chars.length || chars[mention.start] !== "@") return false;
    end = mention.start + mention.length;
  }
  return new Set(mentions.map((mention) => mention.accountId)).size <= MAX_CALLED_ACCOUNTS;
};

const nicknameRequired = () => failure(400, "nickname_required", "닉네임을 먼저 설정해 주세요");

function webpSize(bytes: Buffer): { readonly width: number; readonly height: number } {
  if (bytes.toString("ascii", 12, 16) === "VP8X") return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
}

export class CommunityFixture {
  readonly accountId: string;
  readonly roles: readonly Role[];
  onlineCount: number;
  readonly posts: PostItem[];
  readonly comments = new Map<string, CommentItem[]>();
  readonly chatMessages: ChatMessageItem[];
  readonly broadcasts: OpsBroadcastItem[];
  readonly notifications: InboxNotificationItem[];
  readonly reports: OpsReportItem[];
  readonly sanctions: SanctionItem[];
  readonly chatPauses: ChatPauseItem[];
  readonly profiles = new Map<string, Partial<CommunityProfile>>();
  readonly myLevelOverrides: Partial<MyLevelSummary>;
  readonly dismissedBroadcastIds = new Set<string>();
  readonly readBroadcastIds = new Set<string>();
  readonly readNotificationIds = new Set<string>();
  readonly votedPostIds = new Set<string>();
  readonly votedChatIds = new Set<number>();
  readonly chatReplyTargetIds = new Map<number, number>();
  readonly mutedAccounts = new Map<string, MutedAccountItem>();
  readonly postRequests: Array<{
    kind: string | null;
    feed: string | null;
    cat: string | null;
    symbol: string | null;
    q: string | null;
  }> = [];

  private readonly primary: Viewer;
  private readonly seats = new WeakMap<BrowserContext, Viewer>();
  private readonly names = new Map<string, string>();
  private readonly seenCalls = new Map<string, Set<number>>();
  private readonly nowFn: () => number;
  private readonly liveEvents: LiveEventRecord[] = [];
  private readonly liveWaiters = new Set<() => void>();
  private readonly pageLiveCursor = new WeakMap<Page, number>();
  private readonly lastChatSentAt = new Map<string, number>();
  private closed = false;
  private nextEventId = 1;
  private nextConnId = 1;
  readonly uploadedImages = new Map<string, ImageItem>();
  private nextChatId: number;
  private nextPostSeq = 1;
  private nextCommentSeq = 1;
  private nextReportSeq = 1;
  private nextBroadcastSeq = 1;
  private nextSanctionSeq = 1;

  constructor(private readonly scenario: Scenario, options: CommunityFixtureOptions = {}) {
    this.accountId = options.accountId ?? "acct-user-1";
    this.roles = options.roles ?? [];
    const nickname = options.nickname === undefined ? "개미투자자" : options.nickname;
    this.primary = {
      accountId: this.accountId,
      providerName: options.providerName === undefined ? nickname : options.providerName,
      chosenNickname: nickname,
      roles: this.roles,
    };
    for (const [accountId, name] of Object.entries(options.names ?? {})) this.names.set(accountId, name);
    if (nickname !== null) this.names.set(this.accountId, nickname);
    this.onlineCount = options.onlineCount ?? 12;
    this.nowFn = options.now ?? (() => Date.now());
    this.posts = (options.posts ?? []).map((p) => ({ ...p }));
    for (const [postId, list] of Object.entries(options.comments ?? {})) {
      this.comments.set(postId, list.map((c) => ({ ...c })));
    }
    this.chatMessages = (options.chatMessages ?? []).map((m) => {
      if (m.voted) this.votedChatIds.add(m.id);
      return materializeChatSeed(m, m.id, this.chatReplyTargetIds);
    });
    for (const mute of options.mutes ?? []) {
      this.mutedAccounts.set(mute.accountId, { ...mute });
    }
    this.broadcasts = (options.broadcasts ?? []).map((b) => ({ ...b }));
    this.notifications = (options.notifications ?? []).map((n) => ({ ...n }));
    this.reports = (options.reports ?? []).map((r) => ({ ...r }));
    this.chatPauses = (options.chatPauses ?? []).map((pause) => ({ ...pause }));
    this.sanctions = (options.sanctions ?? []).map((s) => ({ ...s }));
    for (const [accountId, profile] of Object.entries(options.profiles ?? {})) {
      this.profiles.set(accountId, { ...profile });
    }
    this.myLevelOverrides = { ...(options.myLevel ?? {}) };
    for (const post of this.posts) {
      if (post.voted) this.votedPostIds.add(post.id);
    }
    for (const broadcast of this.broadcasts) {
      if (broadcast.dismissed) this.dismissedBroadcastIds.add(broadcast.id);
      if (broadcast.read) this.readBroadcastIds.add(broadcast.id);
    }
    for (const notification of this.notifications) {
      if (notification.readAtMs !== null) this.readNotificationIds.add(notification.id);
    }
    this.nextChatId = this.chatMessages.reduce((max, msg) => Math.max(max, msg.id), 0) + 1;

    this.install(options.session);
  }

  get isOperator(): boolean {
    return this.roles.includes("operator");
  }

  get nickname(): string | null {
    return this.primary.chosenNickname;
  }

  async seat(context: BrowserContext, options: SeatOptions): Promise<void> {
    this.seats.set(context, {
      accountId: options.accountId,
      providerName: options.providerName === undefined ? options.nickname : options.providerName,
      chosenNickname: options.nickname,
      roles: [],
    });
    if (options.nickname !== null) this.names.set(options.accountId, options.nickname);
    await this.scenario.install(context);
  }

  private viewerOf(request: Request): Viewer {
    return this.seats.get(request.frame().page().context()) ?? this.primary;
  }

  private mutesOf(viewer: Viewer): ReadonlyMap<string, MutedAccountItem> {
    return viewer === this.primary ? this.mutedAccounts : NO_MUTES;
  }

  private callsViewer(message: ChatMessageItem, viewer: Viewer): boolean {
    if (message.hidden || message.accountId === viewer.accountId) return false;
    if (message.accountId !== null && this.mutesOf(viewer).has(message.accountId)) return false;
    const targetId = this.chatReplyTargetIds.get(message.id);
    return message.mentions.some((mention) => mention.accountId === viewer.accountId)
      || this.chatMessages.some((target) => target.id === targetId && target.accountId === viewer.accountId);
  }

  private unseenCallIds(viewer: Viewer): number[] {
    const seen = this.seenCalls.get(viewer.accountId);
    return this.chatMessages
      .filter((message) => this.callsViewer(message, viewer) && !seen?.has(message.id))
      .map((message) => message.id)
      .sort((a, b) => a - b);
  }

  private shown(message: ChatMessageItem): { readonly body: string; readonly mentions: readonly ChatMention[] } {
    return renderMentions(message.body, message.mentions, (accountId) => this.names.get(accountId));
  }

  get liveWaitingCount(): number {
    return this.liveWaiters.size;
  }

  pushLiveEvent(event: string, data: unknown, target?: string): number {
    const id = this.nextEventId++;
    this.liveEvents.push({ id, event, data, ...(target === undefined ? {} : { target }) });
    for (const wake of [...this.liveWaiters]) wake();
    return id;
  }

  pushBroadcast(broadcast: OpsBroadcastItem): number {
    this.broadcasts.unshift({ ...broadcast });
    return this.pushLiveEvent("broadcast", { broadcast });
  }

  pushChatMessage(message: Omit<ChatMessageSeed, "id">): ChatMessageItem {
    const id = this.nextChatId++;
    const item = materializeChatSeed(message, id, this.chatReplyTargetIds);
    this.chatMessages.push(item);
    const decorated = this.decorateChatMessage(item, this.primary);
    this.pushLiveEvent("chat", { message: decorated, eventId: this.nextEventId });
    return decorated;
  }

  deleteChatMessage(id: number): void {
    const index = this.chatMessages.findIndex((message) => message.id === id);
    if (index < 0) throw new Error(`없는 채팅 메시지: ${id}`);
    this.chatMessages[index] = { ...this.chatMessages[index]!, hidden: true };
    this.pushLiveEvent("chat_deleted", { id });
  }

  resetChatCooldown(): void {
    this.lastChatSentAt.clear();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const wake of [...this.liveWaiters]) wake();
    this.liveWaiters.clear();
  }

  private requireSession(run: () => FixtureReply | Promise<FixtureReply>): FixtureReply | Promise<FixtureReply> {
    if (this.scenario.publicMode.session === null) {
      return failure(401, "unauthorized", "로그인이 필요합니다");
    }
    return run();
  }

  private install(initialSession?: PublicSession | null): void {
    const defaultSession: PublicSession = {
      provider: "google",
      createdAt: Math.floor(this.scenario.now / 1000) - 1800,
      nickname: this.primary.providerName,
    };
    this.scenario.publicMode.enable(initialSession === undefined ? defaultSession : initialSession);
    this.scenario.onClose(() => this.close());

    this.scenario.on("/v1/session", (request) => {
      if (request.method() !== "GET") return { status: 204 };
      const current = this.scenario.publicMode.session;
      if (current === null) {
        return {
          status: 401,
          body: { error: { code: "signed_out", message: "로그인이 필요합니다", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      const viewer = this.viewerOf(request);
      return {
        body: {
          ...current,
          account: viewer.accountId,
          nickname: viewer.providerName,
          chosenNickname: viewer.chosenNickname,
          catalogEditor: viewer.roles.includes("catalog_editor") || viewer.roles.includes("operator"),
          roles: [...viewer.roles],
        },
      };
    });

    this.scenario.on("/v1/profile/nickname", (request) =>
      this.requireSession(() => {
        if (request.method() !== "PUT") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
        const payload = request.postDataJSON() as { nickname?: string };
        const cleaned = (payload.nickname ?? "").trim();
        const length = [...cleaned].length;
        if (length < 1 || length > NICKNAME_MAX_CHARS) return failure(400, "invalid_request", "닉네임은 1자 이상 12자 이하여야 합니다");
        if (RESERVED_NICKNAMES.some((reserved) => cleaned.includes(reserved))) return failure(400, "invalid_request", "사용할 수 없는 예약 닉네임입니다");
        this.rename(this.viewerOf(request), cleaned);
        return { body: { nickname: cleaned } };
      }),
    );

    this.scenario.on("/v1/live", (request) => this.requireSession(() => this.handleLiveSse(request)));

    this.scenario.on("/v1/community/posts", (request) => this.handlePostsCollection(request));
    this.scenario.on(
      (url) => /^\/v1\/community\/posts\/[^/]+$/.test(url.pathname),
      (request) => this.requireSession(() => this.handlePostItem(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/community\/posts\/[^/]+\/vote$/.test(url.pathname),
      (request) => this.requireSession(() => this.handlePostVote(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/community\/posts\/[^/]+\/comments$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleCreateComment(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/community\/comments\/[^/]+$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleDeleteComment(request)),
    );
    this.scenario.on("/v1/community/reports", (request) => this.requireSession(() => this.handleReport(request)));
    this.scenario.on("/v1/community/mutes", (request) => this.requireSession(() => this.handleMute(request)));
    this.scenario.on(
      (url) => /^\/v1\/community\/mutes\/[^/]+$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleUnmute(request)),
    );
    this.scenario.on("/v1/community/me/level", (request) => this.requireSession(() => this.handleMyLevel(request)));
    this.scenario.on(
      (url) => /^\/v1\/community\/profiles\/[^/]+$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleProfile(request)),
    );
    this.scenario.on("/v1/community/images", (request) => this.requireSession(() => this.handleUploadImage(request)));
    this.scenario.on("/v1/community/chat", (request) => this.requireSession(() => this.handleChatCollection(request)));
    this.scenario.on("/v1/community/chat/calls", (request) => this.requireSession(() => ({ body: { unseenIds: this.unseenCallIds(this.viewerOf(request)) } })));
    this.scenario.on("/v1/community/chat/calls/seen", (request) => this.requireSession(() => this.handleCallsSeen(request)));
    this.scenario.on(
      (url) => /^\/v1\/community\/chat\/\d+\/vote$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleChatVote(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/community\/chat\/\d+$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleDeleteChat(request)),
    );
    this.scenario.on("/v1/community/inbox", (request) => this.requireSession(() => this.handleInbox(request)));
    this.scenario.on("/v1/community/inbox/read", (request) => this.requireSession(() => this.handleInboxRead(request)));
    this.scenario.on(
      (url) => /^\/v1\/community\/broadcasts\/[^/]+\/dismiss$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleDismissBroadcast(request)),
    );

    this.scenario.on("/v1/ops/broadcasts", (request) => this.requireSession(() => this.handleOpsBroadcasts(request)));
    this.scenario.on(
      (url) => /^\/v1\/ops\/broadcasts\/[^/]+\/retract$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsRetractBroadcast(request)),
    );
    this.scenario.on("/v1/ops/community/reports", (request) => this.requireSession(() => this.handleOpsReports(request)));
    this.scenario.on(
      (url) => /^\/v1\/ops\/community\/posts\/[^/]+\/pick$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsPick(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/ops\/community\/posts\/[^/]+\/hide$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsHide(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/ops\/community\/(posts|comments|chat)\/[^/]+\/resolve-reports$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsResolveReports(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/ops\/community\/chat(\/(\d+|count|erase))?$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsChat(request)),
    );
    this.scenario.on(
      (url, request) => url.pathname.startsWith("/v1/ops/community/chat-pauses/") && request.method() === "DELETE",
      (request) =>
        this.requireSession(() => {
          const index = this.chatPauses.findIndex((pause) => pause.id === new URL(request.url()).pathname.split("/").at(-1));
          if (index < 0) return failure(404, "not_found", "멈춘 채팅을 찾을 수 없습니다");
          this.chatPauses[index] = { ...this.chatPauses[index]!, liftedAtMs: this.nowFn(), active: false };
          return { status: 204 };
        }),
    );
    this.scenario.on("/v1/ops/community/sanctions", (request) => this.requireSession(() => this.handleOpsSanctions(request)));
    this.scenario.on(
      (url) => /^\/v1\/ops\/community\/sanctions\/[^/]+$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsDeleteSanction(request)),
    );
    this.scenario.on("/v1/ops/requests/summary", () =>
      this.requireSession(() =>
        this.isOperator
          ? { body: { waitingCount: 0 } }
          : failure(403, "operator_forbidden", "운영자 권한이 필요합니다"),
      ),
    );
    this.scenario.on("/v1/requests", () =>
      this.requireSession(() => ({ body: { items: [], unreadCount: 0 } })),
    );
  }

  private rename(viewer: Viewer, nickname: string): void {
    viewer.chosenNickname = nickname;
    this.names.set(viewer.accountId, nickname);
    for (const [index, message] of this.chatMessages.entries()) {
      if (message.accountId === viewer.accountId) this.chatMessages[index] = { ...message, authorName: nickname };
    }
    for (const [index, post] of this.posts.entries()) {
      if (post.authorAccount === viewer.accountId) this.posts[index] = { ...post, authorName: nickname };
    }
    for (const list of this.comments.values()) {
      for (const [index, comment] of list.entries()) {
        if (comment.authorAccount === viewer.accountId) list[index] = { ...comment, authorName: nickname };
      }
    }
  }

  private handleCallsSeen(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const viewer = this.viewerOf(request);
    const { ids = [] } = request.postDataJSON() as { ids?: readonly number[] };
    const newlySeen = this.unseenCallIds(viewer).filter((id) => ids.includes(id));
    this.seenCalls.set(viewer.accountId, new Set([...(this.seenCalls.get(viewer.accountId) ?? []), ...newlySeen]));
    if (newlySeen.length > 0) this.pushLiveEvent("chat_calls_seen", { ids: newlySeen }, viewer.accountId);
    return { status: 204 };
  }

  private async handleLiveSse(request: Request): Promise<FixtureReply> {
    if (this.closed) return { status: 204 };
    const page = request.frame().page();
    const viewer = this.viewerOf(request);
    if (!this.pageLiveCursor.has(page)) {
      const connectionId = `conn-${this.nextConnId++}`;
      const cursor = this.liveEvents.at(-1)?.id ?? 0;
      this.pageLiveCursor.set(page, cursor);
      const text = `retry: 50\nid: ${cursor}\nevent: ready\ndata: ${JSON.stringify({ connectionId, onlineCount: this.onlineCount })}\n\n`;
      return { text };
    }
    const baselineId = this.pageLiveCursor.get(page) ?? 0;
    const immediate = this.filterLiveEventsForViewer(this.liveEvents.filter((e) => e.id > baselineId), viewer);
    if (immediate.length > 0) {
      this.pageLiveCursor.set(page, this.liveEvents.at(-1)!.id);
      return { text: formatSseEvents(immediate) };
    }
    return new Promise<FixtureReply>((resolve) => {
      const onPageClose = () => {
        this.liveWaiters.delete(wake);
        resolve({ status: 204 });
      };
      const wake = () => {
        this.liveWaiters.delete(wake);
        page.off("close", onPageClose);
        if (this.closed || page.isClosed()) {
          resolve({ status: 204 });
          return;
        }
        const rawPending = this.liveEvents.filter((e) => e.id > baselineId);
        if (rawPending.length > 0) {
          this.pageLiveCursor.set(page, rawPending.at(-1)!.id);
          const pending = this.filterLiveEventsForViewer(rawPending, viewer);
          if (pending.length > 0) {
            resolve({ text: formatSseEvents(pending) });
            return;
          }
        }
        resolve({ text: "retry: 50\n: keepalive\n\n" });
      };
      page.once("close", onPageClose);
      this.liveWaiters.add(wake);
    });
  }

  private handlePostsCollection(request: Request): FixtureReply {
    const url = new URL(request.url());
    if (request.method() === "GET") {
      const kind = url.searchParams.get("kind");
      const feed = url.searchParams.get("feed") ?? "popular";
      const cat = url.searchParams.get("cat");
      const symbol = url.searchParams.get("symbol")?.toUpperCase() ?? null;
      const q = url.searchParams.get("q")?.trim().toLowerCase() ?? null;
      const limit = Number(url.searchParams.get("limit") ?? "24");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      this.postRequests.push({ kind, feed, cat, symbol, q });

      if (feed === "picks" || feed === "picked") {
        return failure(400, "invalid_request", "알 수 없는 정렬 기준입니다");
      }

      return {
        body: buildPostsListResponse({
          posts: this.posts,
          mutedAccounts: this.mutedAccounts,
          signedIn: this.scenario.publicMode.session !== null,
          isOperator: this.isOperator,
          kind,
          feed,
          cat,
          symbol,
          q,
          limit,
          offset,
          nowMs: this.nowFn(),
          decorate: (post, signedIn) => this.decoratePost(post, signedIn),
        }),
      };
    }

    if (request.method() === "POST") {
      if (this.scenario.publicMode.session === null) {
        return failure(401, "unauthorized", "로그인이 필요합니다");
      }
      const viewer = this.viewerOf(request);
      if (viewer.chosenNickname === null) return nicknameRequired();
      const payload = request.postDataJSON() as CreatePostInput;
      const trimmedBody = (payload.body ?? "").trim();
      if (!trimmedBody) return failure(400, "bad_request", "내용을 입력하세요");
      const now = this.nowFn();
      const post: PostItem = {
        id: `post-new-${this.nextPostSeq++}`,
        kind: payload.kind,
        category: payload.category ?? "analysis",
        title: (payload.title ?? "").trim(),
        body: trimmedBody,
        symbols: [...(payload.symbols ?? [])],
        images: [],
        authorAccount: viewer.accountId,
        authorName: viewer.chosenNickname,
        authorIsOperator: viewer.roles.includes("operator"),
        isMine: true,
        pinnedNotice: false,
        editorPick: false,
        hidden: false,
        hiddenReason: null,
        folded: false,
        voteCount: 0,
        voted: false,
        commentCount: 0,
        reportCount: 0,
        createdAtMs: now,
        updatedAtMs: now,
      };
      this.posts.unshift(post);
      const body: CreatePostResponse = { post: this.decoratePost(post), disclaimer: COMMUNITY_DISCLAIMER };
      return { status: 201, body };
    }

    return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
  }

  private handlePostItem(request: Request): FixtureReply {
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const idx = this.posts.findIndex((p) => p.id === id);
    if (idx < 0) return failure(404, "not_found", "글을 찾을 수 없습니다");
    if (request.method() === "GET") {
      const rawPost = this.posts[idx]!;
      if (!this.isOperator && rawPost.authorAccount !== null && this.mutedAccounts.has(rawPost.authorAccount)) {
        return failure(404, "not_found", "글을 찾을 수 없습니다");
      }
      const post = this.decoratePost(rawPost);
      const comments = (this.comments.get(id) ?? [])
        .filter((c) => this.isOperator || c.authorAccount === null || !this.mutedAccounts.has(c.authorAccount))
        .map((c) => ({
          ...c,
          authorLevel: resolveAuthorLevel(this.profiles, c.authorAccount, c.authorIsOperator, c.authorLevel),
          isMine: c.authorAccount === this.viewerOf(request).accountId,
        }));
      const body: PostDetailResponse = { post, comments, disclaimer: COMMUNITY_DISCLAIMER };
      return { body };
    }
    if (request.method() === "DELETE") {
      this.posts.splice(idx, 1);
      this.comments.delete(id);
      return { status: 204 };
    }
    return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
  }

  private handlePostVote(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const idx = this.posts.findIndex((p) => p.id === id);
    if (idx < 0) return failure(404, "not_found", "글을 찾을 수 없습니다");
    const post = this.posts[idx]!;
    const alreadyVoted = this.votedPostIds.has(id);
    const nextCount = alreadyVoted ? Math.max(0, post.voteCount - 1) : post.voteCount + 1;
    if (alreadyVoted) this.votedPostIds.delete(id);
    else this.votedPostIds.add(id);
    this.posts[idx] = { ...post, voteCount: nextCount, voted: !alreadyVoted };
    return { body: { voted: !alreadyVoted, voteCount: nextCount } };
  }

  private handleCreateComment(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const postId = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const idx = this.posts.findIndex((p) => p.id === postId);
    if (idx < 0) return failure(404, "not_found", "글을 찾을 수 없습니다");
    const payload = request.postDataJSON() as { body?: string };
    const trimmed = (payload.body ?? "").trim();
    if (!trimmed) return failure(400, "bad_request", "댓글 내용을 입력하세요");
    const viewer = this.viewerOf(request);
    if (viewer.chosenNickname === null) return nicknameRequired();
    const comment: CommentItem = {
      id: `cmt-new-${this.nextCommentSeq++}`,
      postId,
      body: trimmed,
      authorAccount: viewer.accountId,
      authorName: viewer.chosenNickname,
      authorIsOperator: viewer.roles.includes("operator"),
      isMine: true,
      hidden: false,
      hiddenReason: null,
      createdAtMs: this.nowFn(),
    };
    const existing = this.comments.get(postId) ?? [];
    existing.push(comment);
    this.comments.set(postId, existing);
    const post = this.posts[idx]!;
    this.posts[idx] = { ...post, commentCount: post.commentCount + 1 };
    return { status: 201, body: { comment } };
  }

  private handleDeleteComment(request: Request): FixtureReply {
    if (request.method() !== "DELETE") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const commentId = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    for (const [postId, list] of this.comments.entries()) {
      const idx = list.findIndex((c) => c.id === commentId);
      if (idx >= 0) {
        list.splice(idx, 1);
        const postIdx = this.posts.findIndex((p) => p.id === postId);
        if (postIdx >= 0) {
          const post = this.posts[postIdx]!;
          this.posts[postIdx] = { ...post, commentCount: Math.max(0, post.commentCount - 1) };
        }
        return { status: 204 };
      }
    }
    return failure(404, "not_found", "댓글을 찾을 수 없습니다");
  }

  private handleReport(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const payload = request.postDataJSON() as { targetKind: ReportTargetKind; targetId: string; reason: string };
    const id = `rep-${this.nextReportSeq++}`;
    let reportCount = 1;
    let folded = false;
    let editorPick = false;
    if (payload.targetKind === "post") {
      const idx = this.posts.findIndex((p) => p.id === payload.targetId);
      if (idx >= 0) {
        const post = this.posts[idx]!;
        reportCount = post.reportCount + 1;
        folded = reportCount >= 3 || post.folded;
        editorPick = post.editorPick;
        this.posts[idx] = { ...post, reportCount, folded };
      }
    }
    this.reports.unshift({
      id,
      targetKind: payload.targetKind,
      targetId: payload.targetId,
      reporterAccount: this.accountId,
      reason: payload.reason,
      status: "open",
      createdAtMs: this.nowFn(),
      reviewedBy: null,
      reviewedAtMs: null,
      targetPreview: payload.targetId,
      targetAuthorAccount: null,
      targetAuthorName: null,
      targetHidden: false,
      targetFolded: folded,
      targetEditorPick: editorPick,
      targetReportCount: reportCount,
    });
    return { status: 201, body: { id, reportCount, folded } };
  }

  private handleMute(request: Request): FixtureReply {
    if (request.method() === "GET") {
      const mutes = [...this.mutedAccounts.values()].sort((a, b) => b.createdAtMs - a.createdAtMs);
      return { body: { mutes } };
    }
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const payload = request.postDataJSON() as { accountId?: string };
    if (payload.accountId) {
      const existing = this.mutedAccounts.get(payload.accountId);
      if (!existing) {
        this.mutedAccounts.set(payload.accountId, {
          accountId: payload.accountId,
          displayName: resolveAccountDisplayName(
            payload.accountId,
            this.chatMessages,
            this.posts,
            this.comments,
          ),
          level: resolveAuthorLevel(this.profiles, payload.accountId, false, undefined),
          createdAtMs: this.nowFn(),
        });
      }
    }
    return { status: 204 };
  }

  private handleUnmute(request: Request): FixtureReply {
    if (request.method() !== "DELETE") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const accountId = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    this.mutedAccounts.delete(accountId);
    return { status: 204 };
  }

  private activeSanctionFor(accountId: string | null): ChatAuthorSanctionItem | null {
    if (accountId === null) return null;
    const now = this.nowFn();
    const found = this.sanctions.find(
      (s) => s.accountId === accountId && s.active && (s.expiresAtMs === null || s.expiresAtMs > now),
    );
    if (!found) return null;
    return { id: found.id, duration: found.duration, expiresAtMs: found.expiresAtMs };
  }

  private handleMyLevel(request: Request): FixtureReply {
    if (request.method() !== "GET") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    return { body: buildFixtureMyLevel(this.isOperator, this.myLevelOverrides) };
  }

  private handleProfile(request: Request): FixtureReply {
    if (request.method() !== "GET") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const accountId = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const viewer = this.viewerOf(request);
    const profile = buildCommunityProfile({
      accountId,
      viewerAccountId: viewer.accountId,
      viewerNickname: viewer.chosenNickname,
      viewerIsOperator: viewer.roles.includes("operator"),
      profiles: this.profiles,
      chatMessages: this.chatMessages,
      posts: this.posts,
      comments: this.comments,
      activeSanction: this.activeSanctionFor(accountId),
    });
    const current = this.names.get(accountId);
    return { body: current === undefined ? profile : { ...profile, displayName: current } };
  }

  private decorateChatMessage(msg: ChatMessageItem, viewer: Viewer): ChatMessageItem {
    const isOperator = viewer.roles.includes("operator");
    const replyTo = resolveChatReplyTo({
      msg,
      replyTargetIds: this.chatReplyTargetIds,
      chatMessages: this.chatMessages,
      isOperator,
      mutedAccounts: this.mutesOf(viewer),
    });
    const target = replyTo?.status === "available" ? this.chatMessages.find((item) => item.id === replyTo.id) : undefined;
    const base: ChatMessageItem = {
      ...msg,
      ...this.shown(msg),
      callsMe: this.callsViewer(msg, viewer),
      authorLevel: resolveAuthorLevel(this.profiles, msg.accountId, msg.authorIsOperator, msg.authorLevel),
      authorAttendanceDays: resolveAuthorAttendanceDays(
        this.profiles,
        msg.accountId,
        msg.authorIsOperator,
        msg.authorAttendanceDays,
      ),
      isMine: msg.accountId === viewer.accountId,
      voted: this.votedChatIds.has(msg.id),
      replyTo: target !== undefined && replyTo?.status === "available" ? { ...replyTo, excerpt: this.shown(target).body.slice(0, 80) } : replyTo,
    };
    if (isOperator) {
      return { ...base, authorSanction: this.activeSanctionFor(msg.accountId) };
    }
    const { authorSanction: _omitted, ...withoutSanction } = base;
    void _omitted;
    return withoutSanction;
  }

  private filterLiveEventsForViewer(events: readonly LiveEventRecord[], viewer: Viewer): LiveEventRecord[] {
    return filterLiveEventsForViewer({
      events: events.filter((event) => event.target === undefined || event.target === viewer.accountId),
      isOperator: viewer.roles.includes("operator"),
      mutedAccounts: this.mutesOf(viewer),
      chatMessages: this.chatMessages,
      decorateChat: (msg) => this.decorateChatMessage(msg, viewer),
    });
  }

  private handleUploadImage(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const mime = request.headers()["content-type"] ?? "";
    const bytes = request.postDataBuffer();
    if (bytes === null) return failure(400, "bad_request", "그림이 비어 있습니다");
    const image: ImageItem = {
      id: `img-${this.uploadedImages.size + 1}`,
      mime,
      ...webpSize(bytes),
      url: `data:${mime};base64,${bytes.toString("base64")}`,
    };
    this.uploadedImages.set(image.id, image);
    return { status: 201, body: image };
  }

  private handleChatCollection(request: Request): FixtureReply {
    const viewer = this.viewerOf(request);
    if (request.method() === "GET") {
      const url = new URL(request.url());
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const beforeParam = url.searchParams.get("before");
      const before = beforeParam ? Number(beforeParam) : null;
      const mutes = this.mutesOf(viewer);
      const visible = this.chatMessages
        .filter(
          (m) =>
            !m.hidden &&
            (before === null || m.id < before) &&
            (viewer.roles.includes("operator") || m.accountId === null || !mutes.has(m.accountId)),
        )
        .slice(-limit)
        .map((m) => this.decorateChatMessage(m, viewer));
      const body: ChatListResponse = { messages: visible, onlineCount: this.onlineCount };
      return { body };
    }

    if (request.method() === "POST") {
      if (this.scenario.publicMode.session === null) {
        return failure(401, "unauthorized", "로그인이 필요합니다");
      }
      if (viewer.chosenNickname === null) return nicknameRequired();
      const activeSanction = this.sanctions.find(
        (s) =>
          s.accountId === viewer.accountId &&
          s.active &&
          (s.expiresAtMs === null || s.expiresAtMs > this.nowFn()),
      );
      if (activeSanction) {
        return failure(403, "sanctioned", `활동이 제한되었습니다: ${activeSanction.reason}`);
      }
      const payload = request.postDataJSON() as { body?: string; replyToId?: number | null; mentions?: readonly ChatMentionInput[]; imageId?: string };
      const trimmed = (payload.body ?? "").trim();
      const image = payload.imageId === undefined ? null : this.uploadedImages.get(payload.imageId);
      if (image === undefined) return failure(404, "not_found", "그림을 찾을 수 없습니다");
      if (!trimmed && image === null) return failure(400, "bad_request", "메시지를 입력하세요");
      if ([...trimmed].length > CHAT_MAX_CHARS) {
        return failure(400, "bad_request", `채팅은 ${CHAT_MAX_CHARS}자 이내로 입력해 주세요`);
      }
      const mentions = payload.mentions ?? [];
      if (!validMentions(trimmed, mentions)) return failure(400, "invalid_request", "부르기 자리가 맞지 않습니다");
      const now = this.nowFn();
      const prev = this.lastChatSentAt.get(viewer.accountId) ?? 0;
      if (now - prev < CHAT_COOLDOWN_MS) {
        return failure(429, "rate_limited", "채팅은 3초 간격으로 보낼 수 있습니다");
      }
      this.lastChatSentAt.set(viewer.accountId, now);
      const id = this.nextChatId++;
      if (typeof payload.replyToId === "number") {
        this.chatReplyTargetIds.set(id, payload.replyToId);
      }
      const message: ChatMessageItem = {
        id,
        accountId: viewer.accountId,
        authorName: viewer.chosenNickname,
        authorIsOperator: viewer.roles.includes("operator"),
        isMine: true,
        body: trimmed,
        image,
        hidden: false,
        createdAtMs: now,
        voteCount: 0,
        voted: false,
        replyTo: null,
        mentions: [...mentions].sort((a, b) => a.start - b.start),
        callsMe: false,
      };
      this.chatMessages.push(message);
      const decoratedSelf = this.decorateChatMessage(message, viewer);
      const eventId = this.pushLiveEvent("chat", {
        message: decoratedSelf,
        eventId: this.nextEventId,
      });
      return { status: 201, body: { message: decoratedSelf, eventId } };
    }

    return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
  }

  private handleChatVote(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = Number(new URL(request.url()).pathname.split("/")[4] ?? "0");
    const idx = this.chatMessages.findIndex((m) => m.id === id);
    if (idx < 0 || this.chatMessages[idx]!.hidden) {
      return failure(404, "not_found", "메시지를 찾을 수 없습니다");
    }
    const target = this.chatMessages[idx]!;
    if (target.accountId === this.accountId) {
      return failure(403, "forbidden", "본인 메시지는 추천할 수 없습니다");
    }
    const alreadyVoted = this.votedChatIds.has(id);
    const nextCount = alreadyVoted ? Math.max(0, target.voteCount - 1) : target.voteCount + 1;
    if (alreadyVoted) this.votedChatIds.delete(id);
    else this.votedChatIds.add(id);
    this.chatMessages[idx] = { ...target, voteCount: nextCount, voted: !alreadyVoted };
    this.pushLiveEvent("chat_voted", { id, voteCount: nextCount });
    return { body: { voted: !alreadyVoted, voteCount: nextCount } };
  }

  private handleDeleteChat(request: Request): FixtureReply {
    if (request.method() !== "DELETE") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = Number(new URL(request.url()).pathname.split("/")[4] ?? "0");
    const idx = this.chatMessages.findIndex((m) => m.id === id);
    if (idx < 0) return failure(404, "not_found", "메시지를 찾을 수 없습니다");
    this.chatMessages[idx] = { ...this.chatMessages[idx]!, hidden: true };
    this.pushLiveEvent("chat_deleted", { id });
    return { status: 204 };
  }

  private handleInbox(request: Request): FixtureReply {
    if (request.method() !== "GET") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    return {
      body: buildInboxResponse({
        broadcasts: this.broadcasts,
        notifications: this.notifications,
        dismissedBroadcastIds: this.dismissedBroadcastIds,
        readBroadcastIds: this.readBroadcastIds,
        readNotificationIds: this.readNotificationIds,
        nowMs: this.nowFn(),
      }),
    };
  }

  private handleInboxRead(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const payload = request.postDataJSON() as { all?: boolean; ids?: readonly string[]; broadcastIds?: readonly string[] };
    if (payload.all) {
      for (const b of this.broadcasts) this.readBroadcastIds.add(b.id);
      for (const n of this.notifications) this.readNotificationIds.add(n.id);
    }
    for (const id of payload.broadcastIds ?? []) this.readBroadcastIds.add(id);
    for (const id of payload.ids ?? []) this.readNotificationIds.add(id);
    return { status: 204 };
  }

  private handleDismissBroadcast(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    this.dismissedBroadcastIds.add(id);
    this.pushLiveEvent("broadcast_dismissed", { broadcastId: id });
    return { status: 204 };
  }

  private handleOpsBroadcasts(request: Request): FixtureReply {
    if (!this.isOperator) return failure(404, "not_found", "없는 경로입니다");
    if (request.method() === "GET") {
      return { body: { broadcasts: this.broadcasts } };
    }
    if (request.method() === "POST") {
      if (this.scenario.publicMode.session === null) {
        return failure(401, "unauthorized", "로그인이 필요합니다");
      }
      const payload = request.postDataJSON() as CreateOpsBroadcastInput;
      const broadcast: OpsBroadcastItem = {
        id: `bc-new-${this.nextBroadcastSeq++}`,
        kind: payload.kind,
        severity: payload.severity,
        title: payload.title,
        body: payload.body,
        noticePostId: null,
        visibleUntilMs: payload.visibleUntilMs,
        createdBy: this.accountId,
        createdAtMs: this.nowFn(),
        retractedAtMs: null,
        retractedBy: null,
      };
      this.pushBroadcast(broadcast);
      return { status: 201, body: { broadcast } };
    }
    return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
  }

  private handleOpsRetractBroadcast(request: Request): FixtureReply {
    if (!this.isOperator) return failure(404, "not_found", "없는 경로입니다");
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const idx = this.broadcasts.findIndex((b) => b.id === id);
    if (idx < 0) return failure(404, "not_found", "공지를 찾을 수 없습니다");
    const updated: OpsBroadcastItem = {
      ...this.broadcasts[idx]!,
      retractedAtMs: this.nowFn(),
      retractedBy: this.accountId,
    };
    this.broadcasts[idx] = updated;
    this.pushLiveEvent("broadcast_retracted", { broadcastId: id });
    return { body: { broadcast: updated } };
  }

  private handleOpsReports(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    if (request.method() !== "GET") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const symbolSpikes: SymbolSpikeItem[] = [];
    return { body: { reports: this.reports, symbolSpikes } };
  }

  private handleOpsPick(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[5] ?? "");
    const payload = request.postDataJSON() as { pick?: boolean };
    const idx = this.posts.findIndex((p) => p.id === id);
    if (idx < 0) return failure(404, "not_found", "글을 찾을 수 없습니다");
    const editorPick = payload.pick === true;
    this.posts[idx] = { ...this.posts[idx]!, editorPick };
    for (let i = 0; i < this.reports.length; i++) {
      const report = this.reports[i]!;
      if (report.targetKind === "post" && report.targetId === id) {
        this.reports[i] = { ...report, targetEditorPick: editorPick };
      }
    }
    return { body: { editorPick } };
  }

  private handleOpsHide(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[5] ?? "");
    const payload = request.postDataJSON() as { hidden?: boolean; reason?: string };
    const idx = this.posts.findIndex((p) => p.id === id);
    if (idx < 0) return failure(404, "not_found", "글을 찾을 수 없습니다");
    const hidden = payload.hidden === true;
    const hiddenReason = hidden ? (payload.reason ?? null) : null;
    this.posts[idx] = { ...this.posts[idx]!, hidden, hiddenReason };
    for (const [i, report] of this.reports.entries()) {
      if (report.targetKind === "post" && report.targetId === id) {
        this.reports[i] = { ...report, targetHidden: hidden, status: hidden ? "reviewed" : report.status };
      }
    }
    return { body: { hidden, hiddenReason } };
  }

  private handleOpsResolveReports(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const [collection, encodedId] = new URL(request.url()).pathname.split("/").slice(4);
    const targetKind = collection === "comments" ? "comment" : collection === "chat" ? "chat" : "post";
    const id = decodeURIComponent(encodedId ?? "");
    const idx = targetKind === "post" ? this.posts.findIndex((p) => p.id === id) : -1;
    if (idx >= 0) this.posts[idx] = { ...this.posts[idx]!, folded: false };
    for (let i = 0; i < this.reports.length; i++) {
      const report = this.reports[i]!;
      if (report.targetKind === targetKind && report.targetId === id) this.reports[i] = { ...report, status: "reviewed", targetFolded: false };
    }
    return targetKind === "post" ? { body: { folded: false } } : { status: 204 };
  }

  private erasableChat(scope: ChatEraseScope, asOfMs: number): ChatMessageItem[] {
    const inScope = (message: ChatMessageItem): boolean => {
      const age = asOfMs - message.createdAtMs;
      switch (scope.kind) {
        case "messages":
          return scope.ids.includes(message.id);
        case "author":
          return message.accountId === scope.accountId;
        case "recent":
          return age < scope.hours * 3_600_000;
        case "older":
          return age >= scope.days * 86_400_000;
        case "all":
          return true;
      }
    };
    return this.chatMessages.filter((message) => !message.hidden && message.createdAtMs <= asOfMs && inScope(message));
  }

  private chatReportCount(id: number): number {
    return this.reports.filter((item) => item.targetKind === "chat" && item.targetId === String(id)).length;
  }

  private handleOpsChat(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    const url = new URL(request.url());
    const action = url.pathname.split("/")[5];
    const forOps = (message: ChatMessageItem) => ({ ...message, reportCount: this.chatReportCount(message.id) });
    const live = this.chatMessages.filter((message) => !message.hidden);
    if (action === undefined) {
      const text = url.searchParams.get("q") ?? "";
      const before = Number(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
      const found = live.filter((message) => message.id < before && (message.body.includes(text) || message.authorName.includes(text))).reverse();
      return { body: { messages: found.slice(0, 50).map(forOps), hasMore: found.length > 50 } };
    }
    if (action === "count") {
      const { scope } = request.postDataJSON() as { scope: ChatEraseScope };
      const asOfMs = this.nowFn();
      const found = this.erasableChat(scope, asOfMs);
      return { body: { count: found.length, reportedCount: found.filter((message) => this.chatReportCount(message.id) > 0).length, asOfMs } };
    }
    if (action === "erase") {
      const { scope, asOfMs } = request.postDataJSON() as { scope: ChatEraseScope; asOfMs: number };
      const ids = this.erasableChat(scope, asOfMs).map((message) => message.id);
      for (const [index, message] of this.chatMessages.entries()) {
        if (ids.includes(message.id)) this.chatMessages[index] = { ...message, body: "", hidden: true };
      }
      if (ids.length > 0) this.pushLiveEvent("chat_deleted", { id: ids[0], ids });
      return { body: { erased: ids.length } };
    }
    const index = live.findIndex((message) => message.id === Number(action));
    if (index < 0) return failure(404, "not_found", "메시지를 찾을 수 없습니다");
    return {
      body: {
        conversation: live.slice(Math.max(0, index - 3), index + 4).map(forOps),
        authorMessageCount: live.filter((message) => message.accountId === live[index]!.accountId).length,
      },
    };
  }

  private handleOpsSanctions(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    if (request.method() === "GET") return { body: { sanctions: this.sanctions, chatPauses: this.chatPauses } };
    if (request.method() === "POST") {
      if (this.scenario.publicMode.session === null) {
        return failure(401, "unauthorized", "로그인이 필요합니다");
      }
      const payload = request.postDataJSON() as { accountId: string; duration: SanctionDuration; reason: string };
      const now = this.nowFn();
      const durationMs = payload.duration === "1d" ? 86_400_000 : payload.duration === "7d" ? 7 * 86_400_000 : null;
      const sanction: SanctionItem = {
        id: `sanc-${this.nextSanctionSeq++}`,
        accountId: payload.accountId,
        duration: payload.duration,
        reason: payload.reason,
        expiresAtMs: durationMs === null ? null : now + durationMs,
        issuedBy: this.accountId,
        createdAtMs: now,
        liftedAtMs: null,
        active: true,
      };
      this.sanctions.unshift(sanction);
      return { status: 201, body: { sanction } };
    }
    return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
  }

  private handleOpsDeleteSanction(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    if (request.method() !== "DELETE") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[5] ?? "");
    const idx = this.sanctions.findIndex((s) => s.id === id);
    if (idx < 0) return failure(404, "not_found", "제재를 찾을 수 없습니다");
    this.sanctions[idx] = { ...this.sanctions[idx]!, active: false, liftedAtMs: this.nowFn() };
    return { status: 204 };
  }

  private decoratePost(post: PostItem, signedIn = true): PostItem {
    return {
      ...post,
      authorAccount: signedIn ? post.authorAccount : null,
      authorLevel: resolveAuthorLevel(this.profiles, post.authorAccount, post.authorIsOperator, post.authorLevel),
      isMine: signedIn && post.authorAccount === this.accountId,
      voted: signedIn && this.votedPostIds.has(post.id),
    };
  }
}
