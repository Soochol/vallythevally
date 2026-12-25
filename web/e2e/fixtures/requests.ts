import type { Request } from "@playwright/test";
import type { Role } from "../../src/api/generated/contract/Role";
import type {
  CreateRequestInput,
  MyRequestListResponse,
  OpsRequestListResponse,
  OpsRequestStatusAction,
  RequestDetailItem,
  RequestImageItem,
  RequestKind,
  RequestMessageItem,
  RequestStatus,
  RequestSummaryItem,
  ScreenContext,
} from "../../src/api/requests";
import { CommunityFixture } from "./community";
import type { FixtureReply, Scenario } from "./scenario";

const TINY_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#888"/></svg>';

const failure = (status: number, code: string, message: string): FixtureReply => ({
  status,
  body: { code, message },
});

export interface SeedRequest {
  readonly id: string;
  readonly ownerAccount: string;
  readonly authorName: string;
  readonly kind: RequestKind;
  readonly status: RequestStatus;
  readonly screenContext?: ScreenContext | null;
  readonly images?: readonly RequestImageItem[];
  readonly messages: readonly RequestMessageItem[];
  readonly hasUnreadReply?: boolean;
  readonly closedAtMs?: number | null;
}

interface StoredRequest {
  readonly id: string;
  readonly ownerAccount: string;
  readonly authorName: string;
  readonly kind: RequestKind;
  status: RequestStatus;
  readonly screenContext: ScreenContext | null;
  readonly images: RequestImageItem[];
  readonly messages: RequestMessageItem[];
  hasUnreadReply: boolean;
  closedAtMs: number | null;
}

export interface RequestsFixtureOptions {
  readonly accountId?: string;
  readonly nickname?: string;
  readonly roles?: readonly Role[];
  readonly requests?: readonly SeedRequest[];
  readonly rateLimitedMessage?: string | null;
}

export class RequestsFixture {
  readonly community: CommunityFixture;
  readonly accountId: string;
  readonly roles: readonly Role[];
  readonly createdPayloads: CreateRequestInput[] = [];
  rateLimitedMessage: string | null;

  private readonly requests: StoredRequest[] = [];
  private readonly uploadedImages = new Map<string, RequestImageItem>();
  private nextRequestSeq = 1;
  private nextMessageSeq = 1;
  private nextImageSeq = 1;
  private nextNotificationSeq = 1;
  private clockOffsetMs = 0;

  constructor(private readonly scenario: Scenario, options: RequestsFixtureOptions = {}) {
    this.accountId = options.accountId ?? "acct-user-1";
    this.roles = options.roles ?? [];
    this.rateLimitedMessage = options.rateLimitedMessage ?? null;
    this.community = new CommunityFixture(scenario, {
      accountId: this.accountId,
      nickname: options.nickname ?? "개미투자자",
      roles: this.roles,
    });

    for (const seed of options.requests ?? []) {
      this.requests.push({
        id: seed.id,
        ownerAccount: seed.ownerAccount,
        authorName: seed.authorName,
        kind: seed.kind,
        status: seed.status,
        screenContext: seed.screenContext ?? null,
        images: [...(seed.images ?? [])],
        messages: seed.messages.map((msg) => ({ ...msg })),
        hasUnreadReply: seed.hasUnreadReply ?? false,
        closedAtMs: seed.closedAtMs ?? null,
      });
    }

    this.install();
  }

  get isOperator(): boolean {
    return this.roles.includes("operator");
  }

  private nowMs(): number {
    this.clockOffsetMs += 1000;
    return this.scenario.now + this.clockOffsetMs;
  }

  replyAsOperator(requestId: string, body: string): RequestDetailItem {
    const req = this.requests.find((item) => item.id === requestId);
    if (!req) throw new Error(`요청을 찾을 수 없습니다: ${requestId}`);
    const now = this.nowMs();
    req.messages.push({
      id: `msg-op-${this.nextMessageSeq++}`,
      authorRole: "ops",
      authorName: "리트레이딩 운영",
      body,
      createdAtMs: now,
    });
    req.status = "answered";
    if (req.ownerAccount === this.accountId) {
      req.hasUnreadReply = true;
      this.community.notifications.unshift({
        id: `notif-req-${this.nextNotificationSeq++}`,
        kind: "request_reply",
        title: "요청에 답변이 왔습니다",
        body: this.firstLineOf(req),
        refId: req.id,
        readAtMs: null,
        createdAtMs: now,
      });
      this.community.pushLiveEvent("inbox", { kind: "request_reply", refId: req.id });
    }
    return this.toDetail(req);
  }

  private requireSession(run: () => FixtureReply): FixtureReply {
    if (this.scenario.publicMode.session === null) {
      return failure(401, "unauthorized", "로그인이 필요합니다");
    }
    return run();
  }

  private firstLineOf(req: StoredRequest): string {
    return (req.messages[0]?.body ?? "").split("\n")[0]?.trim() ?? "";
  }

  private toSummary(req: StoredRequest): RequestSummaryItem {
    const first = req.messages[0]!;
    const last = req.messages[req.messages.length - 1]!;
    return {
      id: req.id,
      kind: req.kind,
      status: req.status,
      firstLine: this.firstLineOf(req),
      authorName: req.authorName,
      createdAtMs: first.createdAtMs,
      lastMessageAtMs: last.createdAtMs,
      lastMessageRole: last.authorRole,
      hasUnreadReply: req.hasUnreadReply,
      closedAtMs: req.closedAtMs,
    };
  }

  private toDetail(req: StoredRequest): RequestDetailItem {
    return {
      ...this.toSummary(req),
      screenContext: req.screenContext,
      images: [...req.images],
      messages: req.messages.map((msg) => ({ ...msg })),
    };
  }

  private install(): void {
    this.scenario.on("/v1/requests/images", (request) =>
      this.requireSession(() => this.handleUploadImage(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/requests\/images\/[^/]+$/.test(url.pathname),
      (request) => this.handleGetImage(request),
    );
    this.scenario.on("/v1/requests", (request) =>
      this.requireSession(() => this.handleMyRequests(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/requests\/[^/]+$/.test(url.pathname) && !url.pathname.startsWith("/v1/requests/images"),
      (request) => this.requireSession(() => this.handleMyRequestItem(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/requests\/[^/]+\/read$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleMarkRead(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/requests\/[^/]+\/messages$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleUserMessage(request)),
    );
    this.scenario.on("/v1/ops/requests/summary", () =>
      this.requireSession(() => {
        if (!this.isOperator) return failure(403, "operator_forbidden", "운영자 권한이 필요합니다");
        const waitingCount = this.requests.filter((item) => item.status === "waiting").length;
        return { body: { waitingCount } };
      }),
    );
    this.scenario.on("/v1/ops/requests", (request) =>
      this.requireSession(() => this.handleOpsList(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/ops\/requests\/[^/]+$/.test(url.pathname) && url.pathname !== "/v1/ops/requests/summary",
      (request) => this.requireSession(() => this.handleOpsDetail(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/ops\/requests\/[^/]+\/replies$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsReply(request)),
    );
    this.scenario.on(
      (url) => /^\/v1\/ops\/requests\/[^/]+\/status$/.test(url.pathname),
      (request) => this.requireSession(() => this.handleOpsStatus(request)),
    );
  }

  private handleUploadImage(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const mime = request.headers()["content-type"] ?? "image/png";
    const id = `img-${this.nextImageSeq++}`;
    const item: RequestImageItem = {
      id,
      mime,
      width: 1,
      height: 1,
      url: `/v1/requests/images/${id}`,
    };
    this.uploadedImages.set(id, item);
    return { status: 201, body: item };
  }

  private handleGetImage(request: Request): FixtureReply {
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const found = this.uploadedImages.get(id);
    if (!found) return failure(404, "not_found", "그림을 찾을 수 없습니다");
    return { status: 200, text: TINY_SVG, headers: { "Content-Type": "image/svg+xml" } };
  }

  private handleMyRequests(request: Request): FixtureReply {
    if (request.method() === "GET") {
      const mine = this.requests
        .filter((item) => item.ownerAccount === this.accountId)
        .map((item) => this.toSummary(item))
        .sort((a, b) => b.lastMessageAtMs - a.lastMessageAtMs);
      const body: MyRequestListResponse = {
        items: mine,
        unreadCount: mine.filter((item) => item.hasUnreadReply).length,
      };
      return { body };
    }

    if (request.method() === "POST") {
      if (this.rateLimitedMessage !== null) {
        return failure(429, "rate_limited", this.rateLimitedMessage);
      }
      const payload = request.postDataJSON() as CreateRequestInput;
      this.createdPayloads.push(payload);
      const trimmed = (payload.body ?? "").trim();
      if (!trimmed) return failure(400, "bad_request", "내용을 입력하세요");
      const now = this.nowMs();
      const images: RequestImageItem[] = [];
      for (const imageId of payload.imageIds ?? []) {
        const stored = this.uploadedImages.get(imageId);
        if (stored) images.push(stored);
      }
      const created: StoredRequest = {
        id: `req-${this.nextRequestSeq++}`,
        ownerAccount: this.accountId,
        authorName: this.community.nickname ?? "개미투자자",
        kind: payload.kind,
        status: "waiting",
        screenContext: payload.screenContext ?? null,
        images,
        messages: [
          {
            id: `msg-${this.nextMessageSeq++}`,
            authorRole: "user",
            authorName: this.community.nickname ?? "개미투자자",
            body: trimmed,
            createdAtMs: now,
          },
        ],
        hasUnreadReply: false,
        closedAtMs: null,
      };
      this.requests.push(created);
      return { status: 201, body: this.toDetail(created) };
    }

    return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
  }

  private handleMyRequestItem(request: Request): FixtureReply {
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
    const idx = this.requests.findIndex((item) => item.id === id && item.ownerAccount === this.accountId);
    if (idx < 0) return failure(404, "not_found", "요청을 찾을 수 없습니다");
    if (request.method() === "GET") {
      return { body: this.toDetail(this.requests[idx]!) };
    }
    if (request.method() === "DELETE") {
      this.requests.splice(idx, 1);
      for (let i = this.community.notifications.length - 1; i >= 0; i -= 1) {
        if (this.community.notifications[i]!.refId === id) {
          this.community.notifications.splice(i, 1);
        }
      }
      return { status: 204 };
    }
    return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
  }

  private handleMarkRead(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
    const found = this.requests.find((item) => item.id === id && item.ownerAccount === this.accountId);
    if (!found) return failure(404, "not_found", "요청을 찾을 수 없습니다");
    found.hasUnreadReply = false;
    for (const notif of this.community.notifications) {
      if (notif.kind === "request_reply" && notif.refId === id) {
        this.community.readNotificationIds.add(notif.id);
      }
    }
    return { status: 204 };
  }

  private handleUserMessage(request: Request): FixtureReply {
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
    const found = this.requests.find((item) => item.id === id && item.ownerAccount === this.accountId);
    if (!found) return failure(404, "not_found", "요청을 찾을 수 없습니다");
    const payload = request.postDataJSON() as { body?: string };
    const trimmed = (payload.body ?? "").trim();
    if (!trimmed) return failure(400, "bad_request", "내용을 입력하세요");
    found.messages.push({
      id: `msg-${this.nextMessageSeq++}`,
      authorRole: "user",
      authorName: found.authorName,
      body: trimmed,
      createdAtMs: this.nowMs(),
    });
    found.status = "waiting";
    return { status: 201, body: this.toDetail(found) };
  }

  private handleOpsList(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "operator_forbidden", "운영자 권한이 필요합니다");
    if (request.method() !== "GET") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const filter = new URL(request.url()).searchParams.get("filter") ?? "todo";
    const allSummaries = this.requests.map((item) => this.toSummary(item));
    const waiting = allSummaries
      .filter((item) => item.status === "waiting")
      .sort((a, b) => a.lastMessageAtMs - b.lastMessageAtMs);
    const items =
      filter === "all"
        ? [...allSummaries].sort((a, b) => b.lastMessageAtMs - a.lastMessageAtMs)
        : waiting;
    const body: OpsRequestListResponse = {
      items,
      waitingCount: waiting.length,
      totalCount: allSummaries.length,
    };
    return { body };
  }

  private handleOpsDetail(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "operator_forbidden", "운영자 권한이 필요합니다");
    if (request.method() !== "GET") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const found = this.requests.find((item) => item.id === id);
    if (!found) return failure(404, "not_found", "요청을 찾을 수 없습니다");
    return { body: this.toDetail(found) };
  }

  private handleOpsReply(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "operator_forbidden", "운영자 권한이 필요합니다");
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const payload = request.postDataJSON() as { body?: string };
    const trimmed = (payload.body ?? "").trim();
    if (!trimmed) return failure(400, "bad_request", "답변을 입력하세요");
    return { status: 201, body: this.replyAsOperator(id, trimmed) };
  }

  private handleOpsStatus(request: Request): FixtureReply {
    if (!this.isOperator) return failure(403, "operator_forbidden", "운영자 권한이 필요합니다");
    if (request.method() !== "POST") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[4] ?? "");
    const found = this.requests.find((item) => item.id === id);
    if (!found) return failure(404, "not_found", "요청을 찾을 수 없습니다");
    const payload = request.postDataJSON() as { action?: OpsRequestStatusAction };
    if (payload.action === "done") {
      found.status = "done";
      found.closedAtMs = this.nowMs();
    } else if (payload.action === "reopen") {
      const last = found.messages[found.messages.length - 1]!;
      found.status = last.authorRole === "ops" ? "answered" : "waiting";
      found.closedAtMs = null;
    } else {
      return failure(400, "bad_request", "알 수 없는 상태 변경입니다");
    }
    return { body: this.toDetail(found) };
  }
}
