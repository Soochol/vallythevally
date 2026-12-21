import type { Request } from "@playwright/test";
import type { AccountProvider } from "../../src/api/accountTypes";
import type { ApiError } from "../../src/api/generated/ApiError";
import type { ServerModeKind } from "../../src/api/generated/ServerModeKind";
import type { StoredDocument } from "../../src/api/generated/contract/StoredDocument";
import type { DocumentKind } from "../../src/api/generated/contract/DocumentKind";
import type { FixtureReply, UserDocuments } from "./scenario";

export interface PublicSession {
  provider: AccountProvider;
  createdAt: number;
  nickname?: string | null;
  email?: string | null;
}

const UNAVAILABLE_API = /^\/api\/(ws|account|system|trading)(\/|$)/;
const PUBLIC_HOME_INDEX_SYMBOLS = new Set(["IDX:001", "IDX:101"]);
const PUBLIC_HOME_SYMBOL_PATH = /^\/api\/symbols\/[^/]+$/;

export function isPublicHomeRead(method: string, url: URL): boolean {
  const { pathname, searchParams } = url;
  if (method === "GET") {
    if (
      pathname === "/api/market-overview/index"
      || pathname === "/api/market-overview/flow"
      || pathname === "/api/market-overview/sectors"
      || pathname === "/v1/community/posts"
    ) {
      return true;
    }
    if (PUBLIC_HOME_SYMBOL_PATH.test(pathname)) return true;
    if (pathname === "/api/bars") {
      const symbols = searchParams.getAll("symbol");
      return symbols.length === 1 && PUBLIC_HOME_INDEX_SYMBOLS.has(symbols[0]!);
    }
    if (pathname === "/api/quotes") {
      const values = searchParams.getAll("symbols");
      if (values.length !== 1 || !values[0]) return false;
      const symbols = values[0].split(",").map((token) => token.trim());
      return symbols.length > 0 && symbols.every((symbol) => PUBLIC_HOME_INDEX_SYMBOLS.has(symbol));
    }
    return false;
  }
  return method === "POST" && pathname === "/api/rankings";
}

const refusal = (status: number, code: ApiError["error"]["code"], message: string): FixtureReply => ({
  status,
  body: { error: { code, message, reason: null, retryAt: null, manualActionRequired: false } } satisfies ApiError,
});

const failure = (status: number, code: string, message: string): FixtureReply => ({ status, body: { code, message } });
const DOCUMENT_PATH = /^\/v1\/documents\/([a-z_]+)(?:\/([^/]+))?$/;
const DOCUMENT_KINDS: readonly string[] = ["watchlists", "screens", "layouts", "drawings", "settings", "heatmap_themes", "similar_patterns", "strategies", "journal"] satisfies DocumentKind[];

export class PublicDocuments {
  private readonly stored = new Map<string, StoredDocument>();
  private readonly seeded = new Set<string>();
  constructor(private readonly seed: UserDocuments, private readonly now: () => number) {}

  read(kind: DocumentKind, id: string): StoredDocument | undefined {
    this.seedFromFixtures(kind, id);
    return this.stored.get(`${kind}/${id}`);
  }

  ids(kind: DocumentKind): string[] {
    return [...this.stored.values()].filter((document) => document.kind === kind && !document.deleted).map((document) => document.id);
  }

  body(kind: DocumentKind, id: string): unknown {
    return this.read(kind, id)?.body;
  }

  omit(kind: DocumentKind, id = "main"): void {
    const key = `${kind}/${id}`;
    this.seeded.add(key);
    this.stored.delete(key);
  }

  private store(kind: DocumentKind, id: string, version: number, body: unknown, deleted = false): StoredDocument {
    const document: StoredDocument = { kind, id, version, deleted, body, updatedAtMs: this.now() };
    this.stored.set(`${kind}/${id}`, document);
    return document;
  }

  private seedFromFixtures(kind: DocumentKind, id: string): void {
    const key = `${kind}/${id}`;
    if (this.seeded.has(key)) return;
    this.seeded.add(key);
    if (kind === "watchlists") this.store(kind, id, 1, this.seed.watchlists());
    if (kind === "screens") this.store(kind, id, 1, this.seed.screens());
    if (kind === "heatmap_themes") this.store(kind, id, 1, this.seed.heatmapThemes());
    if (kind === "settings") this.store(kind, id, 1, this.seed.uiState());
    if (kind === "layouts" && this.seed.layoutSummaries().some((layout) => layout.id === id)) this.store(kind, id, 1, this.seed.layout(id));
    if (kind === "drawings") {
      const items = Object.fromEntries(this.seed.drawings(id).map((drawing) => [drawing.id, drawing]));
      if (Object.keys(items).length > 0) this.store(kind, id, 1, { items });
    }
  }

  private seedLayouts(): void {
    for (const layout of this.seed.layoutSummaries()) this.seedFromFixtures("layouts", layout.id);
  }

  handle(request: Request): FixtureReply | null {
    const match = DOCUMENT_PATH.exec(new URL(request.url()).pathname);
    if (match === null) return null;
    const kind = match[1] as DocumentKind;
    if (!DOCUMENT_KINDS.includes(kind)) return failure(404, "not_found", "없는 길입니다");
    const id = match[2] === undefined ? undefined : decodeURIComponent(match[2]);
    const method = request.method();
    if (id === undefined) {
      if (kind === "layouts") this.seedLayouts();
      return { body: [...this.stored.values()].filter((d) => d.kind === kind && !d.deleted).sort((a, b) => a.id.localeCompare(b.id)) };
    }
    const current = this.read(kind, id);
    if (method === "GET") return current ? { body: current } : failure(404, "document_not_found", "문서가 없습니다");
    const payload = request.postDataJSON() as { readVersion?: number; baseVersion?: number; body?: unknown; ops?: { op: string; itemId: string; item?: unknown }[] };
    const expected = method === "PATCH" ? payload.baseVersion : payload.readVersion;
    if (expected !== undefined && expected !== (current?.version ?? 0)) return { status: 409, body: { code: "version_conflict", latest: current ?? null } };
    const version = (current?.version ?? 0) + 1;
    if (method === "PUT") return { body: this.store(kind, id, version, payload.body) };
    if (method === "DELETE") return current && !current.deleted ? { body: this.store(kind, id, version, null, true) } : failure(404, "document_not_found", "문서가 없습니다");
    if (method !== "PATCH") return failure(405, "method_not_allowed", "허용하지 않는 메서드입니다");
    const items = { ...((current?.body as { items?: Record<string, unknown> } | null | undefined)?.items ?? {}) };
    for (const op of payload.ops ?? []) {
      if (op.op === "put") items[op.itemId] = op.item;
      else delete items[op.itemId];
    }
    return { body: this.store(kind, id, version, { items }) };
  }
}

export class PublicMode {
  kind: ServerModeKind = "local";
  session: PublicSession | null = null;
  readonly documents: PublicDocuments;

  constructor(seed: UserDocuments, now: () => number) {
    this.documents = new PublicDocuments(seed, now);
  }

  enable(session: PublicSession | null): void {
    this.kind = "public";
    this.session = session;
  }

  baseline(request: Request): FixtureReply | null {
    const url = new URL(request.url());
    const { pathname } = url;
    const method = request.method();
    if (pathname === "/api/server-mode" && method === "GET") return { body: { mode: this.kind } };
    if (this.kind !== "public") return null;
    if (pathname === "/v1/session" && method === "GET") return this.session ? { body: this.session } : refusal(401, "signed_out", "로그인이 필요합니다");
    if (pathname === "/v1/session/logout" && method === "POST") return this.signOut();
    if (pathname === "/v1/account" && method === "DELETE") return this.signOut();
    if (/^\/v1\/session\/[a-z]+\/start$/.test(pathname)) return { body: {} };
    if (this.session === null && !isPublicHomeRead(method, url)) {
      if (pathname.startsWith("/api/")) return refusal(401, "signed_out", "로그인이 필요합니다");
      if (pathname.startsWith("/v1/documents") || pathname.startsWith("/v1/community") || pathname.startsWith("/v1/live")) {
        return failure(401, "unauthorized", "로그인이 필요합니다");
      }
    }
    if (pathname === "/v1/heatmap/catalog" && method === "GET") return this.session ? { body: { version: 0, updatedAtMs: 0, themes: [] } } : failure(401, "unauthorized", "로그인이 필요합니다");
    if (pathname === "/v1/community/inbox" && method === "GET") {
      return { body: { broadcasts: [], importantBanner: null, notifications: [], unreadCount: 0 } };
    }
    if (pathname === "/v1/community/posts" && method === "GET") {
      return { body: { notices: [], posts: [], total: 0, hasMore: false } };
    }
    if (pathname === "/v1/community/chat" && method === "GET") {
      return { body: { messages: [], onlineCount: 0 } };
    }
    if (pathname === "/v1/community/mutes" && method === "GET") {
      return { body: { mutes: [] } };
    }
    if (pathname === "/v1/live" && method === "GET") {
      return { text: 'retry: 60000\nevent: ready\ndata: {"connectionId":"e2e-conn"}\n\n' };
    }
    if (pathname === "/v1/live/focus" && method === "POST") {
      return { status: 204 };
    }
    const documentReply = this.documents.handle(request);
    if (documentReply) return documentReply;
    if (UNAVAILABLE_API.test(pathname)) return refusal(404, "not_found", "공개 리스너에 없는 경로입니다");
    return null;
  }

  private signOut(): FixtureReply {
    this.session = null;
    return { status: 204 };
  }
}
