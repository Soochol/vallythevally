import type { Page, Request } from "@playwright/test";
import type { Role } from "../../src/api/generated/contract/Role";
import {
  COMMUNITY_DISCLAIMER,
  type BroadcastItem,
  type ChatAuthorSanctionItem,
  type ChatListResponse,
  type ChatMessageItem,
  type ChatReplyItem,
  type CommentItem,
  type CreateOpsBroadcastInput,
  type CreatePostInput,
  type CreatePostResponse,
  type InboxNotificationItem,
  type InboxResponse,
  type MutedAccountItem,
  type OpsBroadcastItem,
  type OpsReportItem,
  type PostDetailResponse,
  type PostItem,
  type PostsListResponse,
  type ReportTargetKind,
  type SanctionDuration,
  type SanctionItem,
  type SymbolSpikeItem,
} from "../../src/api/community";
import type { PublicSession } from "./public-mode-data";
import type { FixtureReply, Scenario } from "./scenario";

export type ChatMessageSeed = Omit<ChatMessageItem, "voteCount" | "voted" | "replyTo"> & {
  readonly voteCount?: number;
  readonly voted?: boolean;
  readonly replyTo?: ChatReplyItem | null;
  readonly replyToId?: number | null;
};

export interface CommunityFixtureOptions {
  readonly session?: PublicSession | null;
  readonly accountId?: string;
  readonly nickname?: string | null;
  readonly roles?: readonly Role[];
  readonly posts?: readonly PostItem[];
  readonly comments?: Readonly<Record<string, readonly CommentItem[]>>;
  readonly chatMessages?: readonly ChatMessageSeed[];
  readonly mutes?: readonly MutedAccountItem[];
  readonly broadcasts?: readonly OpsBroadcastItem[];
  readonly notifications?: readonly InboxNotificationItem[];
  readonly reports?: readonly OpsReportItem[];
  readonly sanctions?: readonly SanctionItem[];
  readonly onlineCount?: number;
  readonly now?: () => number;
}

interface LiveEventRecord {
  readonly id: number;
  readonly event: string;
  readonly data: unknown;
}

const CHAT_MAX_CHARS = 300;
const CHAT_COOLDOWN_MS = 3000;

const failure = (status: number, code: string, message: string): FixtureReply => ({
  status,
  body: { code, message },
});

function formatSseEvents(events: readonly LiveEventRecord[], retryMs = 50): string {
  const lines = [`retry: ${retryMs}`];
  for (const item of events) {
    lines.push(`id: ${item.id}`);
    lines.push(`event: ${item.event}`);
    lines.push(`data: ${JSON.stringify(item.data)}`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export class CommunityFixture {
  readonly accountId: string;
  readonly roles: readonly Role[];
  nickname: string | null;
  onlineCount: number;
  readonly posts: PostItem[];
  readonly comments = new Map<string, CommentItem[]>();
  readonly chatMessages: ChatMessageItem[];
  readonly broadcasts: OpsBroadcastItem[];
  readonly notifications: InboxNotificationItem[];
  readonly reports: OpsReportItem[];
  readonly sanctions: SanctionItem[];
  readonly dismissedBroadcastIds = new Set<string>();
  readonly readBroadcastIds = new Set<string>();
  readonly readNotificationIds = new Set<string>();
  readonly votedPostIds = new Set<string>();
  readonly votedChatIds = new Set<number>();
  readonly chatReplyTargetIds = new Map<number, number>();
  readonly mutedAccounts = new Map<string, MutedAccountItem>();
  readonly focusHistory: Array<{ connectionId: string; symbol: string | null }> = [];
  readonly postRequests: Array<{
    kind: string | null;
    feed: string | null;
    cat: string | null;
    symbol: string | null;
    q: string | null;
  }> = [];

  private readonly nowFn: () => number;
  private readonly liveEvents: LiveEventRecord[] = [];
  private readonly liveWaiters = new Set<() => void>();
  private readonly pageLiveCursor = new WeakMap<Page, number>();
  private readonly lastChatSentAt = new Map<string, number>();
  private closed = false;
  private nextEventId = 1;
  private nextConnId = 1;
  private nextChatId: number;
  private nextPostSeq = 1;
  private nextCommentSeq = 1;
  private nextReportSeq = 1;
  private nextBroadcastSeq = 1;
  private nextSanctionSeq = 1;

  constructor(private readonly scenario: Scenario, options: CommunityFixtureOptions = {}) {
    this.accountId = options.accountId ?? "acct-user-1";
    this.roles = options.roles ?? [];
    this.nickname = options.nickname === undefined ? "개미투자자" : options.nickname;
    this.onlineCount = options.onlineCount ?? 12;
    this.nowFn = options.now ?? (() => Date.now());
    this.posts = (options.posts ?? []).map((p) => ({ ...p }));
    for (const [postId, list] of Object.entries(options.comments ?? {})) {
      this.comments.set(postId, list.map((c) => ({ ...c })));
    }
    this.chatMessages = (options.chatMessages ?? []).map((m) => {
      if (m.replyToId != null) {
        this.chatReplyTargetIds.set(m.id, m.replyToId);
      } else if (m.replyTo?.status === "available") {
        this.chatReplyTargetIds.set(m.id, m.replyTo.id);
      }
      if (m.voted) this.votedChatIds.add(m.id);
      return {
        id: m.id,
        accountId: m.accountId,
        authorName: m.authorName,
        authorIsOperator: m.authorIsOperator,
        isMine: m.isMine,
        body: m.body,
        hidden: m.hidden,
        createdAtMs: m.createdAtMs,
        voteCount: m.voteCount ?? 0,
        voted: m.voted ?? false,
        replyTo: m.replyTo ?? null,
        ...(m.authorSanction !== undefined ? { authorSanction: m.authorSanction } : {}),
      };
    });
    for (const mute of options.mutes ?? []) {
      this.mutedAccounts.set(mute.accountId, { ...mute });
    }
    this.broadcasts = (options.broadcasts ?? []).map((b) => ({ ...b }));
    this.notifications = (options.notifications ?? []).map((n) => ({ ...n }));
    this.reports = (options.reports ?? []).map((r) => ({ ...r }));
    this.sanctions = (options.sanctions ?? []).map((s) => ({ ...s }));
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

  get liveWaitingCount(): number {
    return this.liveWaiters.size;
  }

  pushLiveEvent(event: string, data: unknown): number {
    const id = this.nextEventId++;
    this.liveEvents.push({ id, event, data });
    for (const wake of [...this.liveWaiters]) wake();
    return id;
  }

  pushBroadcast(broadcast: OpsBroadcastItem): number {
    this.broadcasts.unshift({ ...broadcast });
    return this.pushLiveEvent("broadcast", { broadcast });
  }

  pushChatMessage(message: Omit<ChatMessageSeed, "id">): ChatMessageItem {
    const id = this.nextChatId++;
    if (message.replyToId != null) {
      this.chatReplyTargetIds.set(id, message.replyToId);
    } else if (message.replyTo?.status === "available") {
      this.chatReplyTargetIds.set(id, message.replyTo.id);
    }
    const item: ChatMessageItem = {
      id,
      accountId: message.accountId,
      authorName: message.authorName,
      authorIsOperator: message.authorIsOperator,
      isMine: message.isMine,
      body: message.body,
      hidden: message.hidden,
      createdAtMs: message.createdAtMs,
      voteCount: message.voteCount ?? 0,
      voted: message.voted ?? false,
      replyTo: message.replyTo ?? null,
      ...(message.authorSanction !== undefined ? { authorSanction: message.authorSanction } : {}),
    };
    this.chatMessages.push(item);
    const decorated = this.decorateChatMessage(item, false);
    const eventId = this.pushLiveEvent("chat", {
      message: decorated,
      eventId: this.nextEventId,
    });
    void eventId;
    return decorated;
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
      nickname: this.nickname,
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
      return {
        body: {
          ...current,
          account: this.accountId,
          nickname: this.nickname,
          catalogEditor: this.roles.includes("catalog_editor") || this.isOperator,
          roles: [...this.roles],
        },
      };
    });

    this.scenario.on("/v1/profile/nickname", (request) =>
      this.requireSession(() => {
        if (request.method() !== "PUT") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
        const payload = request.postDataJSON() as { nickname?: string };
        const cleaned = (payload.nickname ?? "").trim();
        if ([...cleaned].length < 2) return failure(400, "bad_request", "닉네임은 2자 이상 입력하세요");
        this.nickname = cleaned;
        return { body: { nickname: cleaned } };
      }),
    );

    this.scenario.on("/v1/live", (request) => this.requireSession(() => this.handleLiveSse(request)));

    this.scenario.on("/v1/live/focus", (request) =>
      this.requireSession(() => {
        if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
        const payload = request.postDataJSON() as { connectionId?: string; symbol?: string | null };
        this.focusHistory.push({
          connectionId: payload.connectionId ?? "",
          symbol: payload.symbol ?? null,
        });
        return { status: 204 };
      }),
    );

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
    this.scenario.on("/v1/community/chat", (request) => this.requireSession(() => this.handleChatCollection(request)));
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
      (url) => /^\/v1\/ops\/community\/posts\/[^/]+\/resolve-reports$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsResolveReports(request)),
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

  private async handleLiveSse(request: Request): Promise<FixtureReply> {
    if (this.closed) return { status: 204 };
    const page = request.frame().page();
    if (!this.pageLiveCursor.has(page)) {
      const connectionId = `conn-${this.nextConnId++}`;
      const cursor = this.liveEvents.at(-1)?.id ?? 0;
      this.pageLiveCursor.set(page, cursor);
      const text = `retry: 50\nid: ${cursor}\nevent: ready\ndata: ${JSON.stringify({ connectionId, onlineCount: this.onlineCount })}\n\n`;
      return { text };
    }
    const baselineId = this.pageLiveCursor.get(page) ?? 0;
    const immediate = this.filterLiveEventsForViewer(this.liveEvents.filter((e) => e.id > baselineId));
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
          const pending = this.filterLiveEventsForViewer(rawPending);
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

      const signedIn = this.scenario.publicMode.session !== null;
      const visible = this.posts.filter(
        (p) =>
          (!p.hidden || (signedIn && this.isOperator)) &&
          !(signedIn && !this.isOperator && p.authorAccount !== null && this.mutedAccounts.has(p.authorAccount)),
      );
      const notices = visible
        .filter((p) => p.kind === "notice" && p.pinnedNotice)
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .map((p) => this.decoratePost(p, signedIn));

      let filtered = visible.filter((p) => {
        if (kind && p.kind !== kind) return false;
        if (cat && cat !== "notice" && p.category !== cat) return false;
        if (symbol && !p.symbols.includes(symbol)) return false;
        if (q && !`${p.title} ${p.body}`.toLowerCase().includes(q)) return false;
        return true;
      });

      const nowMs = this.nowFn();
      const halfLifeMs = 3 * 86_400_000;
      const popularityScore = (p: PostItem) => p.voteCount * 0.5 ** ((nowMs - p.createdAtMs) / halfLifeMs);

      filtered = filtered.sort((a, b) => {
        if (feed === "popular") {
          return popularityScore(b) - popularityScore(a) || b.createdAtMs - a.createdAtMs;
        }
        return b.createdAtMs - a.createdAtMs;
      });

      const pageSlice = filtered.slice(offset, offset + limit).map((p) => this.decoratePost(p, signedIn));
      const body: PostsListResponse = {
        notices: kind === "symbol_note" ? [] : notices,
        posts: pageSlice,
        total: filtered.length,
        hasMore: offset + pageSlice.length < filtered.length,
      };
      return { body };
    }

    if (request.method() === "POST") {
      if (this.scenario.publicMode.session === null) {
        return failure(401, "unauthorized", "로그인이 필요합니다");
      }
      const payload = request.postDataJSON() as CreatePostInput;
      const trimmedBody = (payload.body ?? "").trim();
      if (!trimmedBody) return failure(400, "bad_request", "내용을 입력하세요");
      const now = this.nowFn();
      const post: PostItem = {
        id: `post-new-${this.nextPostSeq++}`,
        kind: payload.kind,
        category: payload.category ?? (payload.kind === "symbol_note" ? "symbol_note" : "analysis"),
        title: (payload.title ?? "").trim(),
        body: trimmedBody,
        symbols: [...(payload.symbols ?? [])],
        images: [],
        authorAccount: this.accountId,
        authorName: this.nickname ?? "익명",
        authorIsOperator: this.isOperator,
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
      if (post.kind === "symbol_note") {
        this.pushLiveEvent("symbol_note", { post: { ...post, isMine: false } });
      }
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
          isMine: c.authorAccount === this.accountId,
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
    const comment: CommentItem = {
      id: `cmt-new-${this.nextCommentSeq++}`,
      postId,
      body: trimmed,
      authorAccount: this.accountId,
      authorName: this.nickname ?? "익명",
      authorIsOperator: this.isOperator,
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

  private resolveAccountDisplayName(accountId: string): string {
    const chatMatch = [...this.chatMessages].reverse().find((m) => m.accountId === accountId);
    if (chatMatch) return chatMatch.authorName;
    const postMatch = this.posts.find((p) => p.authorAccount === accountId);
    if (postMatch) return postMatch.authorName;
    for (const list of this.comments.values()) {
      const commentMatch = list.find((c) => c.authorAccount === accountId);
      if (commentMatch) return commentMatch.authorName;
    }
    return accountId;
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
          displayName: this.resolveAccountDisplayName(payload.accountId),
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

  private resolveReplyTo(msg: ChatMessageItem): ChatReplyItem | null {
    const targetId = this.chatReplyTargetIds.get(msg.id);
    if (targetId === undefined) {
      return msg.replyTo;
    }
    const target = this.chatMessages.find((item) => item.id === targetId);
    if (
      !target ||
      target.hidden ||
      (!this.isOperator && target.accountId !== null && this.mutedAccounts.has(target.accountId))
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

  private decorateChatMessage(msg: ChatMessageItem, isMineOverride?: boolean): ChatMessageItem {
    const isMine = isMineOverride !== undefined ? isMineOverride : msg.accountId === this.accountId;
    const base: ChatMessageItem = {
      ...msg,
      isMine,
      voted: this.votedChatIds.has(msg.id),
      replyTo: this.resolveReplyTo(msg),
    };
    if (this.isOperator) {
      return { ...base, authorSanction: this.activeSanctionFor(msg.accountId) };
    }
    const { authorSanction: _omitted, ...withoutSanction } = base;
    void _omitted;
    return withoutSanction;
  }

  private filterLiveEventsForViewer(events: readonly LiveEventRecord[]): LiveEventRecord[] {
    const out: LiveEventRecord[] = [];
    for (const item of events) {
      if (item.event === "chat" && typeof item.data === "object" && item.data !== null) {
        const record = item.data as { readonly message?: ChatMessageItem; readonly eventId?: number };
        const msg = record.message;
        if (msg) {
          if (!this.isOperator && msg.accountId !== null && this.mutedAccounts.has(msg.accountId)) {
            continue;
          }
          const stored = this.chatMessages.find((candidate) => candidate.id === msg.id) ?? msg;
          out.push({
            ...item,
            data: { ...record, message: this.decorateChatMessage(stored, false) },
          });
          continue;
        }
      }
      out.push(item);
    }
    return out;
  }

  private handleChatCollection(request: Request): FixtureReply {
    if (request.method() === "GET") {
      const url = new URL(request.url());
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const beforeParam = url.searchParams.get("before");
      const before = beforeParam ? Number(beforeParam) : null;
      const visible = this.chatMessages
        .filter(
          (m) =>
            !m.hidden &&
            (before === null || m.id < before) &&
            (this.isOperator || m.accountId === null || !this.mutedAccounts.has(m.accountId)),
        )
        .slice(-limit)
        .map((m) => this.decorateChatMessage(m));
      const body: ChatListResponse = { messages: visible, onlineCount: this.onlineCount };
      return { body };
    }

    if (request.method() === "POST") {
      if (this.scenario.publicMode.session === null) {
        return failure(401, "unauthorized", "로그인이 필요합니다");
      }
      const activeSanction = this.sanctions.find(
        (s) =>
          s.accountId === this.accountId &&
          s.active &&
          (s.expiresAtMs === null || s.expiresAtMs > this.nowFn()),
      );
      if (activeSanction) {
        return failure(403, "sanctioned", `활동이 제한되었습니다: ${activeSanction.reason}`);
      }
      const payload = request.postDataJSON() as { body?: string; replyToId?: number | null };
      const trimmed = (payload.body ?? "").trim();
      if (!trimmed) return failure(400, "bad_request", "메시지를 입력하세요");
      if ([...trimmed].length > CHAT_MAX_CHARS) {
        return failure(400, "bad_request", `채팅은 ${CHAT_MAX_CHARS}자 이내로 입력해 주세요`);
      }
      const now = this.nowFn();
      const prev = this.lastChatSentAt.get(this.accountId) ?? 0;
      if (now - prev < CHAT_COOLDOWN_MS) {
        return failure(429, "rate_limited", "채팅은 3초 간격으로 보낼 수 있습니다");
      }
      this.lastChatSentAt.set(this.accountId, now);
      const id = this.nextChatId++;
      if (typeof payload.replyToId === "number") {
        this.chatReplyTargetIds.set(id, payload.replyToId);
      }
      const message: ChatMessageItem = {
        id,
        accountId: this.accountId,
        authorName: this.nickname ?? "익명",
        authorIsOperator: this.isOperator,
        isMine: true,
        body: trimmed,
        hidden: false,
        createdAtMs: now,
        voteCount: 0,
        voted: false,
        replyTo: null,
      };
      this.chatMessages.push(message);
      const decoratedSelf = this.decorateChatMessage(message, true);
      const decoratedBroadcast = this.decorateChatMessage(message, false);
      const eventId = this.pushLiveEvent("chat", {
        message: decoratedBroadcast,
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
    const activeBroadcasts: BroadcastItem[] = this.broadcasts
      .filter((b) => b.retractedAtMs === null)
      .map((b) => ({
        ...b,
        dismissed: this.dismissedBroadcastIds.has(b.id),
        read: this.readBroadcastIds.has(b.id),
      }));
    const importantBanner =
      activeBroadcasts.find((b) => b.severity === "important" && !this.dismissedBroadcastIds.has(b.id)) ?? null;
    const notifications: InboxNotificationItem[] = this.notifications.map((n) => ({
      ...n,
      readAtMs: this.readNotificationIds.has(n.id) ? (n.readAtMs ?? this.nowFn()) : n.readAtMs,
    }));
    const unreadBroadcasts = activeBroadcasts.filter((b) => !this.readBroadcastIds.has(b.id)).length;
    const unreadNotifications = notifications.filter((n) => n.readAtMs === null).length;
    const body: InboxResponse = {
      broadcasts: activeBroadcasts,
      importantBanner,
      notifications,
      unreadCount: unreadBroadcasts + unreadNotifications,
    };
    return { body };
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
    return { body: { hidden, hiddenReason } };
  }

  private handleOpsResolveReports(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[5] ?? "");
    const idx = this.posts.findIndex((p) => p.id === id);
    if (idx >= 0) this.posts[idx] = { ...this.posts[idx]!, folded: false };
    return { body: { folded: false } };
  }

  private handleOpsSanctions(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "forbidden", "운영 권한이 필요합니다");
    if (request.method() === "GET") return { body: { sanctions: this.sanctions } };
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
      isMine: signedIn && post.authorAccount === this.accountId,
      voted: signedIn && this.votedPostIds.has(post.id),
    };
  }
}

export function makeSamplePost(patch: Partial<PostItem> & { readonly id: string; readonly title: string }): PostItem {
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
