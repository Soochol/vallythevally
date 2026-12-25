import type { ApiErrorCode } from "../api/generated/ApiErrorCode";
import type { ApiErrorReason } from "../api/generated/ApiErrorReason";
import type { DocumentConflict } from "../api/generated/contract/DocumentConflict";
import type { DocumentDelete } from "../api/generated/contract/DocumentDelete";
import type { DocumentKind } from "../api/generated/contract/DocumentKind";
import type { DocumentWrite } from "../api/generated/contract/DocumentWrite";
import type { DrawingOp } from "../api/generated/contract/DrawingOp";
import type { DrawingPatch } from "../api/generated/contract/DrawingPatch";
import type { JournalEntry } from "../api/generated/contract/JournalEntry";
import type { StoredDocument } from "../api/generated/contract/StoredDocument";
import type { CustomIndicator } from "../api/generated/CustomIndicator";
import type { CustomIndicatorInput } from "../api/generated/CustomIndicatorInput";
import type { EntryContext } from "../api/generated/EntryContext";
import type { SimilarPatternInput } from "../api/generated/SimilarPatternInput";
import type { SimilarPatternSummary } from "../api/generated/SimilarPatternSummary";
import { RATE_LIMITED_TEXT } from "../lib/loginFailure";
import { DEFAULT_WATCH_PACK } from "../lib/watchPacks";
import { FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID, WATCHLISTS_VERSION } from "../lib/watchlist";

export type Transport = (path: string, init: RequestInit) => Promise<Response>;

export interface SendOptions {
  signal?: AbortSignal | null;
  keepalive?: boolean;
}

export const DOCUMENTS_PATH = "/v1/documents";
export const SINGLETON_ID = "main";
const WATCHLISTS_VERSION_HEADER = { "x-vally-watchlists-version": "2" };
const NO_SUCH_LAYOUT = "없는 레이아웃입니다";
const NO_SUCH_STRATEGY = "전략이 없습니다";
const SIMILAR_PATTERNS_PATH = "/api/setup/similar-patterns";
const CUSTOM_INDICATORS_PATH = "/api/setup/custom-indicators";
const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const noSuchPattern = (id: string) => `유사 패턴이 없습니다: ${id}`;
const noSuchIndicator = (id: string) => `내 지표가 없습니다: ${id}`;

interface Singleton {
  kind: DocumentKind;
  empty: unknown;
  headers?: Record<string, string>;
}

const SINGLETONS: Readonly<Record<string, Singleton>> = {
  "/api/watchlists": {
    kind: "watchlists",
    empty: {
      lists: [{
        id: FIRST_WATCHLIST_ID,
        name: "기본",
        symbols: [...DEFAULT_WATCH_PACK.codes],
        groups: [{ id: FIRST_WATCH_GROUP_ID, name: DEFAULT_WATCH_PACK.name, symbols: [...DEFAULT_WATCH_PACK.codes] }],
      }],
      revision: 0,
      version: WATCHLISTS_VERSION,
    },
    headers: WATCHLISTS_VERSION_HEADER,
  },
  "/api/screens": { kind: "screens", empty: { screens: [], revision: 0 } },
  "/api/heatmap/themes": { kind: "heatmap_themes", empty: { themes: [], revision: 0 } },
  "/api/ui-state": { kind: "settings", empty: { theme: "dark", revision: 0 } },
};

const LEGACY_CODES: Readonly<Record<string, ApiErrorCode>> = {
  unauthorized: "signed_out",
  forbidden: "forbidden",
  invalid_request: "bad_request",
  not_found: "not_found",
  document_not_found: "not_found",
  payload_too_large: "payload_too_large",
  account_documents_full: "payload_too_large",
  method_not_allowed: "method_not_allowed",
  version_conflict: "conflict",
  document_gone: "conflict",
  unsupported_media_type: "bad_request",
};

interface Failure {
  status: number;
  code: string;
  message: string;
  body: unknown;
  retryAt: number | null;
  date: string | null;
}

interface DrawingSnapshot {
  version: number;
  updatedAtMs: number;
  items: Record<string, unknown>;
}

export type SourceCheck = (source: string) => Promise<boolean>;

const GONE_MESSAGE = "다른 곳에서 지워진 문서라 저장하지 않았습니다";

type Removal = "removed" | "absent" | "conflict";

type Route = (init: RequestInit) => Promise<Response>;

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export const revisionOf = (value: unknown): number => (isRecord(value) && typeof value.revision === "number" ? value.revision : Number.NEGATIVE_INFINITY);
const secondsOf = (document: StoredDocument): number => Math.floor(document.updatedAtMs / 1000);
export const documentPath = (kind: DocumentKind, id: string) => `${DOCUMENTS_PATH}/${kind}/${encodeURIComponent(id)}`;
const cacheKey = (kind: DocumentKind, id: string) => `${kind}/${id}`;

function legacyFailure(
  status: number,
  code: ApiErrorCode,
  message: string,
  extra: { reason?: ApiErrorReason | null; retryAt?: number | null; date?: string | null } = {},
): Response {
  const headers = extra.date ? { Date: extra.date } : undefined;
  return Response.json(
    { error: { code, message, reason: extra.reason ?? null, retryAt: extra.retryAt ?? null, manualActionRequired: false } },
    headers === undefined ? { status } : { status, headers },
  );
}

const staleRevision = (stored: number) => legacyFailure(409, "stale_revision", `더 새 편집(revision ${stored})이 이미 저장돼 있습니다`);

class Refusal extends Error {
  constructor(readonly response: Response) {
    super("documents adapter refusal");
  }
}

function parseRetryAfter(headers: Headers): number | null {
  const raw = headers.get("Retry-After")?.trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const waitSeconds = Number.parseInt(raw, 10);
  if (!Number.isFinite(waitSeconds) || waitSeconds <= 0) return null;
  const dateHeader = headers.get("Date");
  const parsedDate = dateHeader ? Date.parse(dateHeader) : Number.NaN;
  const baseSeconds = Number.isFinite(parsedDate) ? Math.floor(parsedDate / 1000) : Math.floor(Date.now() / 1000);
  return baseSeconds + waitSeconds;
}

async function readFailure(res: Response): Promise<Failure> {
  const body: unknown = await res.json().catch(() => null);
  const code = isRecord(body) && typeof body.code === "string" ? body.code : res.status === 429 ? "rate_limited" : "internal";
  const rawMessage = isRecord(body) && typeof body.message === "string" && body.message.trim() !== "" ? body.message : null;
  const message = rawMessage ?? (res.status === 429 ? RATE_LIMITED_TEXT : `서버 응답을 읽지 못했습니다 (HTTP ${res.status})`);
  const bodyRetryAt = isRecord(body) && typeof body.retryAt === "number" && Number.isFinite(body.retryAt) ? body.retryAt : null;
  const retryAt = res.status === 429 ? (bodyRetryAt ?? parseRetryAfter(res.headers)) : null;
  return { status: res.status, code, message, body, retryAt, date: res.headers.get("Date") };
}

const refusalOf = (failure: Failure) =>
  new Refusal(
    legacyFailure(failure.status, LEGACY_CODES[failure.code] ?? "internal", failure.message, {
      reason: failure.status === 429 || failure.code === "rate_limited" ? "rate_limited" : null,
      retryAt: failure.retryAt,
      date: failure.date,
    }),
  );

function latestOf(failure: Failure): StoredDocument | null {
  const conflict = failure.body as Partial<DocumentConflict> | null;
  return conflict?.latest ?? null;
}

export function itemsOf(document: StoredDocument | null): Record<string, unknown> {
  if (document === null || document.deleted || !isRecord(document.body) || !isRecord(document.body.items)) return {};
  return document.body.items;
}

export class DocumentAdapter {
  private readonly versions = new Map<string, number>();
  private readonly deletedAtMs = new Map<string, number>();
  private readonly drawings = new Map<string, DrawingSnapshot>();
  private readonly drawingSymbols = new Map<string, string>();
  private layoutNames = new Map<string, string>();
  private lastDate: string | null = null;

  constructor(
    private readonly transport: Transport,
    private readonly compiles: SourceCheck,
  ) {}

  handles(method: string, path: string): boolean {
    return this.route(method, path) !== null;
  }

  async handle(path: string, init: RequestInit): Promise<Response> {
    const route = this.route(init.method ?? "GET", path);
    if (route === null) throw new Error(`문서 어댑터가 모르는 경로입니다: ${path}`);
    try {
      return await route(init);
    } catch (e) {
      if (e instanceof Refusal) return e.response;
      throw e;
    }
  }

  private route(method: string, path: string): Route | null {
    const url = new URL(path, "http://adapter.invalid");
    const singleton = SINGLETONS[url.pathname];
    if (singleton) {
      if (method === "GET") return (init) => this.getSingleton(singleton, init);
      if (method === "PUT") return (init) => this.putSingleton(singleton, init);
      return null;
    }
    if (url.pathname === "/api/layouts" && method === "GET") return (init) => this.listLayouts(init);
    if (url.pathname === "/api/strategies" && method === "GET") return (init) => this.listStrategies(init);
    const strategyId = idAfter(url.pathname, "/api/strategies/");
    if (strategyId !== null) {
      if (method === "GET") return (init) => this.getStrategy(strategyId, init);
      if (method === "PUT") return (init) => this.putStrategy(strategyId, init);
      if (method === "DELETE") return (init) => this.deleteStrategy(strategyId, init);
      return null;
    }
    if (url.pathname === "/api/drawings" && method === "GET") return (init) => this.listDrawings(url.searchParams.get("symbol"), init);
    const layoutId = idAfter(url.pathname, "/api/layouts/");
    if (layoutId !== null) {
      if (method === "GET") return (init) => this.getLayout(layoutId, init);
      if (method === "PUT") return (init) => this.putLayout(layoutId, init);
      if (method === "DELETE") return (init) => this.deleteLayout(layoutId, init);
      return null;
    }
    if (url.pathname === SIMILAR_PATTERNS_PATH && method === "GET") return (init) => this.listSimilarPatterns(init);
    const patternId = idAfter(url.pathname, `${SIMILAR_PATTERNS_PATH}/`);
    if (patternId !== null) {
      if (method === "GET") return (init) => this.getSimilarPattern(patternId, init);
      if (method === "PUT") return (init) => this.putSimilarPattern(patternId, init);
      if (method === "DELETE") return (init) => this.deleteSimilarPattern(patternId, init);
      return null;
    }
    if (url.pathname === CUSTOM_INDICATORS_PATH && method === "GET") return (init) => this.listCustomIndicators(init);
    const indicatorId = idAfter(url.pathname, `${CUSTOM_INDICATORS_PATH}/`);
    if (indicatorId !== null) {
      if (method === "GET") return (init) => this.getCustomIndicator(indicatorId, init);
      if (method === "PUT") return (init) => this.putCustomIndicator(indicatorId, init);
      if (method === "DELETE") return (init) => this.deleteCustomIndicator(indicatorId, init);
      return null;
    }
    const drawingId = idAfter(url.pathname, "/api/drawings/");
    if (drawingId !== null) {
      if (method === "PUT") return (init) => this.putDrawing(drawingId, init);
      if (method === "DELETE") return (init) => this.deleteDrawing(drawingId, init);
    }
    return null;
  }

  private ok(body: unknown, headers: Record<string, string> = {}): Response {
    return Response.json(body, { headers: this.lastDate === null ? headers : { ...headers, Date: this.lastDate } });
  }

  private noContent(): Response {
    return new Response(null, { status: 204, headers: this.lastDate === null ? {} : { Date: this.lastDate } });
  }

  private async call(method: string, path: string, body: unknown, options: SendOptions): Promise<Response> {
    const res = await this.transport(path, {
      method,
      headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: options.signal,
      keepalive: options.keepalive,
    });
    this.lastDate = res.headers.get("Date") ?? this.lastDate;
    return res;
  }

  private remember(document: StoredDocument) {
    const key = cacheKey(document.kind, document.id);
    this.versions.set(key, document.version);
    if (document.deleted) this.deletedAtMs.set(key, document.updatedAtMs);
    else this.deletedAtMs.delete(key);
  }

  private refuseOlderThanDeletion(kind: DocumentKind, id: string, body: unknown) {
    const deletedAt = this.deletedAtMs.get(cacheKey(kind, id));
    if (deletedAt !== undefined && revisionOf(body) <= deletedAt) throw new Refusal(staleRevision(deletedAt));
  }

  private async readDocument(kind: DocumentKind, id: string, options: SendOptions): Promise<StoredDocument | null> {
    const res = await this.call("GET", documentPath(kind, id), undefined, options);
    if (res.ok) {
      const document = (await res.json()) as StoredDocument;
      this.remember(document);
      return document.deleted ? null : document;
    }
    const failure = await readFailure(res);
    if (failure.code !== "document_not_found") throw refusalOf(failure);
    this.versions.set(cacheKey(kind, id), 0);
    return null;
  }

  private async readVersion(kind: DocumentKind, id: string, options: SendOptions): Promise<number> {
    const known = this.versions.get(cacheKey(kind, id));
    if (known !== undefined) return known;
    await this.readDocument(kind, id, options);
    return this.versions.get(cacheKey(kind, id)) ?? 0;
  }

  private forgetGone(kind: DocumentKind, id: string, refusedRevision = Number.NEGATIVE_INFINITY) {
    const key = cacheKey(kind, id);
    this.versions.delete(key);
    const deletedAt = Math.max(this.deletedAtMs.get(key) ?? Number.NEGATIVE_INFINITY, refusedRevision);
    if (Number.isFinite(deletedAt)) this.deletedAtMs.set(key, deletedAt);
  }

  private async writeDocument(kind: DocumentKind, id: string, body: unknown, options: SendOptions): Promise<StoredDocument> {
    let readVersion = await this.readVersion(kind, id, options);
    for (let attempt = 0; ; attempt += 1) {
      this.refuseOlderThanDeletion(kind, id, body);
      const res = await this.call("PUT", documentPath(kind, id), { readVersion, body } satisfies DocumentWrite, options);
      if (res.ok) {
        const document = (await res.json()) as StoredDocument;
        this.remember(document);
        return document;
      }
      const failure = await readFailure(res);
      if (failure.code === "document_gone") {
        this.forgetGone(kind, id, revisionOf(body));
        throw new Refusal(legacyFailure(409, "conflict", GONE_MESSAGE));
      }
      if (failure.code !== "version_conflict") throw refusalOf(failure);
      const latest = latestOf(failure);
      if (latest) this.remember(latest);
      else this.versions.set(cacheKey(kind, id), 0);
      if (latest && !latest.deleted && revisionOf(latest.body) >= revisionOf(body)) throw new Refusal(staleRevision(revisionOf(latest.body)));
      if (attempt > 0) throw new Refusal(legacyFailure(409, "conflict", "다른 곳에서 먼저 바뀌어 저장하지 못했습니다"));
      readVersion = latest?.version ?? 0;
    }
  }

  private async removeDocument(kind: DocumentKind, id: string, options: SendOptions): Promise<Removal> {
    let readVersion = await this.readVersion(kind, id, options);
    for (let attempt = 0; ; attempt += 1) {
      const res = await this.call("DELETE", documentPath(kind, id), { readVersion } satisfies DocumentDelete, options);
      if (res.ok) {
        this.remember((await res.json()) as StoredDocument);
        return "removed";
      }
      const failure = await readFailure(res);
      if (failure.code === "document_not_found") return "absent";
      if (failure.code === "document_gone") {
        this.forgetGone(kind, id);
        return "absent";
      }
      if (failure.code !== "version_conflict") throw refusalOf(failure);
      const latest = latestOf(failure);
      if (latest) this.remember(latest);
      if (latest === null || latest.deleted) return "absent";
      if (attempt > 0) return "conflict";
      readVersion = latest.version;
    }
  }

  private async getSingleton({ kind, empty, headers }: Singleton, options: SendOptions): Promise<Response> {
    const document = await this.readDocument(kind, SINGLETON_ID, options);
    return this.ok(document?.body ?? empty, headers);
  }

  private async putSingleton({ kind, headers }: Singleton, init: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init.body)) as unknown;
    await this.writeDocument(kind, SINGLETON_ID, body, init);
    return this.ok(body, headers);
  }

  private async layoutDocuments(options: SendOptions): Promise<StoredDocument[]> {
    const res = await this.call("GET", `${DOCUMENTS_PATH}/layouts`, undefined, options);
    if (!res.ok) throw refusalOf(await readFailure(res));
    const documents = (await res.json()) as StoredDocument[];
    this.layoutNames = new Map(documents.map((document) => [document.id, layoutName(document.body)]));
    for (const document of documents) this.remember(document);
    return documents;
  }

  private async listLayouts(options: SendOptions): Promise<Response> {
    const documents = await this.layoutDocuments(options);
    return this.ok(documents.map((document) => ({ id: document.id, name: layoutName(document.body), updatedAt: secondsOf(document) })));
  }

  private async getLayout(id: string, options: SendOptions): Promise<Response> {
    const document = await this.readDocument("layouts", id, options);
    if (document === null || !isRecord(document.body)) return legacyFailure(404, "not_found", NO_SUCH_LAYOUT);
    this.layoutNames.set(id, layoutName(document.body));
    return this.ok({ ...document.body, updatedAt: secondsOf(document) });
  }

  private async putLayout(id: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const name = layoutName(body);
    for (const [otherId, otherName] of this.layoutNames) {
      if (otherId !== id && otherName === name) return legacyFailure(409, "conflict", `같은 이름의 레이아웃이 이미 있습니다: ${name}`);
    }
    const document = await this.writeDocument("layouts", id, body, init);
    this.layoutNames.set(id, name);
    return this.ok({ ...body, updatedAt: secondsOf(document) });
  }

  private async deleteLayout(id: string, options: SendOptions): Promise<Response> {
    const documents = await this.layoutDocuments(options);
    if (!documents.some((document) => document.id === id)) return legacyFailure(404, "not_found", NO_SUCH_LAYOUT);
    if (documents.length <= 1) return legacyFailure(409, "conflict", "마지막 레이아웃은 지울 수 없습니다");
    const removal = await this.removeDocument("layouts", id, options);
    if (removal === "absent") return legacyFailure(404, "not_found", NO_SUCH_LAYOUT);
    if (removal === "conflict") return legacyFailure(409, "conflict", "다른 곳에서 먼저 바뀌어 지우지 못했습니다");
    this.layoutNames.delete(id);
    return this.noContent();
  }

  private async listStrategies(options: SendOptions): Promise<Response> {
    const res = await this.call("GET", `${DOCUMENTS_PATH}/strategies`, undefined, options);
    if (!res.ok) throw refusalOf(await readFailure(res));
    const documents = ((await res.json()) as StoredDocument[]).filter((document) => isRecord(document.body));
    for (const document of documents) this.remember(document);
    const summaries = await Promise.all(
      documents.map(async (document) => {
        const { id, name, lastRun, revision, source } = document.body as Record<string, unknown>;
        const compiles = typeof source === "string" && (await this.compiles(source));
        return { id, name, lastRun: lastRun ?? null, revision, updatedAt: secondsOf(document), compiles };
      }),
    );
    return this.ok(summaries.sort((a, b) => b.updatedAt - a.updatedAt || String(a.id).localeCompare(String(b.id))));
  }

  private async getStrategy(id: string, options: SendOptions): Promise<Response> {
    const document = await this.readDocument("strategies", id, options);
    if (document === null || !isRecord(document.body)) return legacyFailure(404, "not_found", `${NO_SUCH_STRATEGY}: ${id}`);
    return this.ok({ ...document.body, updatedAt: secondsOf(document) });
  }

  private async putStrategy(id: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const document = await this.writeDocument("strategies", id, body, init);
    return this.ok({ ...body, updatedAt: secondsOf(document) });
  }

  private async deleteStrategy(id: string, options: SendOptions): Promise<Response> {
    const removal = await this.removeDocument("strategies", id, options);
    if (removal === "conflict") return legacyFailure(409, "conflict", "다른 곳에서 먼저 바뀌어 지우지 못했습니다");
    return this.noContent();
  }

  private async listSimilarPatterns(options: SendOptions): Promise<Response> {
    const res = await this.call("GET", `${DOCUMENTS_PATH}/similar_patterns`, undefined, options);
    if (!res.ok) throw refusalOf(await readFailure(res));
    const documents = (await res.json()) as StoredDocument[];
    for (const document of documents) this.remember(document);
    const summaries = documents.flatMap((document) => patternSummary(document) ?? []);
    summaries.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    return this.ok(summaries);
  }

  private async getSimilarPattern(id: string, options: SendOptions): Promise<Response> {
    const document = await this.readDocument("similar_patterns", id, options);
    if (document === null || !isRecord(document.body)) return legacyFailure(404, "not_found", noSuchPattern(id));
    return this.ok({ ...document.body, updatedAt: secondsOf(document) });
  }

  private async putSimilarPattern(id: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const document = await this.writeDocument("similar_patterns", id, body, init);
    return this.ok({ ...body, updatedAt: secondsOf(document) });
  }

  private async deleteSimilarPattern(id: string, options: SendOptions): Promise<Response> {
    const removal = await this.removeDocument("similar_patterns", id, options);
    if (removal === "conflict") return legacyFailure(409, "conflict", "다른 곳에서 먼저 바뀌어 지우지 못했습니다");
    return this.noContent();
  }

  private async listCustomIndicators(options: SendOptions): Promise<Response> {
    const res = await this.call("GET", `${DOCUMENTS_PATH}/custom_indicators`, undefined, options);
    if (!res.ok) throw refusalOf(await readFailure(res));
    const documents = (await res.json()) as StoredDocument[];
    for (const document of documents) this.remember(document);
    const indicators = documents.flatMap((document) => customIndicator(document) ?? []);
    indicators.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    return this.ok(indicators);
  }

  private async getCustomIndicator(id: string, options: SendOptions): Promise<Response> {
    const document = await this.readDocument("custom_indicators", id, options);
    const indicator = document === null ? null : customIndicator(document);
    return indicator === null ? legacyFailure(404, "not_found", noSuchIndicator(id)) : this.ok(indicator);
  }

  private async putCustomIndicator(id: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init.body)) as CustomIndicatorInput;
    const document = await this.writeDocument("custom_indicators", id, body, init);
    return this.ok({ ...body, updatedAt: secondsOf(document) });
  }

  private async deleteCustomIndicator(id: string, options: SendOptions): Promise<Response> {
    const removal = await this.removeDocument("custom_indicators", id, options);
    if (removal === "conflict") return legacyFailure(409, "conflict", "다른 곳에서 먼저 바뀌어 지우지 못했습니다");
    return this.noContent();
  }

  private async drawingSnapshot(symbol: string, options: SendOptions, refresh = false): Promise<DrawingSnapshot> {
    const known = this.drawings.get(symbol);
    if (known && !refresh) return known;
    return this.keepDrawings(symbol, await this.readDocument("drawings", symbol, options));
  }

  private keepDrawings(symbol: string, document: StoredDocument | null): DrawingSnapshot {
    const snapshot = { version: document?.version ?? 0, updatedAtMs: document?.updatedAtMs ?? 0, items: itemsOf(document) };
    this.drawings.set(symbol, snapshot);
    for (const itemId of Object.keys(snapshot.items)) this.drawingSymbols.set(itemId, symbol);
    return snapshot;
  }

  private async listDrawings(symbol: string | null, options: SendOptions): Promise<Response> {
    if (symbol === null || symbol === "") return legacyFailure(400, "bad_request", "symbol이 필요합니다");
    const document = await this.readDocument("drawings", symbol, options);
    const snapshot = this.keepDrawings(symbol, document);
    const updatedAt = document === null ? 0 : secondsOf(document);
    return this.ok(Object.values(snapshot.items).map((item) => (isRecord(item) ? { updatedAt, ...item } : item)));
  }

  private async patchDrawings(symbol: string, op: DrawingOp, options: SendOptions, guard: (snapshot: DrawingSnapshot) => Response | null): Promise<Response | StoredDocument> {
    let snapshot = await this.drawingSnapshot(symbol, options);
    for (let attempt = 0; ; attempt += 1) {
      const refused = guard(snapshot);
      if (refused) return refused;
      const res = await this.call("PATCH", documentPath("drawings", symbol), { baseVersion: snapshot.version, ops: [op] } satisfies DrawingPatch, options);
      if (res.ok) {
        const document = (await res.json()) as StoredDocument;
        this.keepDrawings(symbol, document);
        this.remember(document);
        return document;
      }
      const failure = await readFailure(res);
      if (failure.code === "document_gone") {
        this.forgetGone("drawings", symbol);
        this.drawings.delete(symbol);
        throw new Refusal(legacyFailure(409, "conflict", GONE_MESSAGE));
      }
      if (failure.code !== "version_conflict" || attempt > 0) throw refusalOf(failure);
      snapshot = this.keepDrawings(symbol, latestOf(failure));
    }
  }

  private async putDrawing(id: string, init: RequestInit): Promise<Response> {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const symbol = typeof body.symbol === "string" ? body.symbol : "";
    const seenBefore = this.drawingSymbols.has(id);
    const stale = (snapshot: DrawingSnapshot) => {
      if (!Object.hasOwn(snapshot.items, id)) return seenBefore && snapshot.updatedAtMs >= revisionOf(body) ? staleRevision(snapshot.updatedAtMs) : null;
      const stored = revisionOf(snapshot.items[id]);
      return stored >= revisionOf(body) ? staleRevision(stored) : null;
    };
    const result = await this.patchDrawings(symbol, { op: "put", itemId: id, item: body }, init, stale);
    if (result instanceof Response) return result;
    this.drawingSymbols.set(id, symbol);
    return this.ok({ ...body, updatedAt: secondsOf(result) });
  }

  private async symbolOfDrawing(id: string, options: SendOptions): Promise<string | undefined> {
    const known = this.drawingSymbols.get(id);
    if (known !== undefined) return known;
    const res = await this.call("GET", `${DOCUMENTS_PATH}/drawings`, undefined, options);
    if (!res.ok) throw refusalOf(await readFailure(res));
    for (const document of (await res.json()) as StoredDocument[]) {
      this.remember(document);
      this.keepDrawings(document.id, document);
    }
    return this.drawingSymbols.get(id);
  }

  private async deleteDrawing(id: string, init: RequestInit): Promise<Response> {
    const symbol = await this.symbolOfDrawing(id, init);
    if (symbol === undefined) return this.noContent();
    const absent = (snapshot: DrawingSnapshot) => (Object.hasOwn(snapshot.items, id) ? null : this.noContent());
    const result = await this.patchDrawings(symbol, { op: "remove", itemId: id }, init, absent);
    if (result instanceof Response) return result;
    this.drawingSymbols.delete(id);
    return this.noContent();
  }
}

export function monthsInRange(from: string, to: string): string[] {
  if (!ISO_DAY_PATTERN.test(from) || !ISO_DAY_PATTERN.test(to) || from > to) return [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const endYear = Number(to.slice(0, 4));
  const endMonth = Number(to.slice(5, 7));
  const out: string[] = [];
  while (year < endYear || (year === endYear && month <= endMonth)) {
    out.push(`${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return out;
}

export function journalEntryToContext(entry: JournalEntry): EntryContext {
  const pending = "pending" as const;
  return {
    day: entry.day,
    orderNo: entry.orderNo,
    code: entry.code ?? "",
    name: "",
    time: "",
    price: 0,
    daily: {
      state: pending,
      dayOpen: null,
      prevOpen: null,
      prevClose: null,
      recentCloses: [],
      ma5: null,
      ma20: null,
      ma60: null,
      ma120: null,
      prevMa20: null,
      prevMa60: null,
      prevMa120: null,
      vah: null,
      poc: null,
      val: null,
      high52w: null,
      low52w: null,
      high60d: null,
      low60d: null,
      low5d: null,
    },
    size: {
      state: pending,
      marketCapWon: null,
      capBasis: "current_shares",
      avgValueWon20d: null,
      market: null,
    },
    volume: {
      state: pending,
      prevVolume: null,
      avgVolume20d: null,
      intradayState: pending,
      source: null,
      volumeToEntry: null,
      prevVolumeToSameTime: null,
      rankState: pending,
      valueRankToEntry: null,
      rankedStocks: null,
    },
    market: {
      state: pending,
      indexCode: null,
      indexPrevClose: null,
      indexMa20: null,
      indexMa5: null,
      indexMa5Prev: null,
      intradayState: pending,
      source: null,
      indexChangePctAtEntry: null,
    },
    intraday: {
      state: pending,
      source: null,
      highToEntry: null,
      lowToEntry: null,
      vwapToEntry: null,
      valueWonToEntry: null,
    },
    flow: {
      state: pending,
      source: null,
      programNetWonToEntry: null,
      programNetWonLast10m: null,
      programNetWonPrev30m: null,
      programNetWonDay: null,
      valueWonDay: null,
    },
    book: {
      state: pending,
      askTotal: null,
      bidTotal: null,
      asks: [],
      bids: [],
      snapshotAgeMs: null,
    },
  };
}

function idAfter(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix) || pathname.length === prefix.length) return null;
  const id = decodeURIComponent(pathname.slice(prefix.length));
  return id.includes("/") ? null : id;
}

function patternSummary(document: StoredDocument): SimilarPatternSummary | null {
  if (!isRecord(document.body)) return null;
  const body = document.body as unknown as SimilarPatternInput;
  const { ref } = body;
  if (typeof body.name !== "string" || !isRecord(ref) || !Array.isArray(body.bookmarks) || !Array.isArray(body.snapshot)) return null;
  return {
    id: document.id,
    name: body.name,
    memo: body.memo,
    tags: body.tags,
    code: ref.code,
    stockName: ref.name,
    start: ref.start,
    end: ref.end,
    barCount: ref.barCount,
    frame: ref.frame,
    bars: ref.bars,
    coreStartIndex: ref.coreStartIndex,
    filters: body.filters,
    bookmarkCount: body.bookmarks.length,
    snapshotCount: body.snapshot.length,
    savedLastDay: body.savedLastDay,
    revision: body.revision,
    updatedAt: secondsOf(document),
  };
}

function customIndicator(document: StoredDocument): CustomIndicator | null {
  if (!isRecord(document.body)) return null;
  const body = document.body as unknown as CustomIndicatorInput;
  if (typeof body.name !== "string" || typeof body.source !== "string" || !isRecord(body.look) || !Array.isArray(body.look.plots)) return null;
  return {
    id: document.id,
    name: body.name,
    source: body.source,
    look: body.look,
    revision: body.revision,
    updatedAt: secondsOf(document),
  };
}

function layoutName(body: unknown): string {
  return isRecord(body) && typeof body.name === "string" ? body.name.trim() : "";
}
