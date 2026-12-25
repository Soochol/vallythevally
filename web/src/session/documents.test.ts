import { describe, expect, test } from "vitest";
import type { DocumentKind } from "../api/generated/contract/DocumentKind";
import type { StoredDocument } from "../api/generated/contract/StoredDocument";
import { DEFAULT_WATCH_PACK } from "../lib/watchPacks";
import { FIRST_WATCH_GROUP_ID } from "../lib/watchlist";
import { DEFAULT_UI_PREFS, parseUiState, toUiState } from "../persist/uiState";
import { DocumentAdapter, monthsInRange } from "./documents";

const NOW_MS = 1_800_000_000_000;

class FakeApi {
  readonly stored = new Map<string, StoredDocument>();
  readonly calls: { method: string; path: string; body: unknown }[] = [];
  signedOut = false;

  put(kind: DocumentKind, id: string, body: unknown): StoredDocument {
    const version = (this.stored.get(`${kind}/${id}`)?.version ?? 0) + 1;
    const document: StoredDocument = { kind, id, version, deleted: false, body, updatedAtMs: NOW_MS };
    this.stored.set(`${kind}/${id}`, document);
    return document;
  }

  fetch = async (path: string, init: RequestInit): Promise<Response> => {
    const method = init.method ?? "GET";
    const body: unknown = init.body === undefined ? undefined : JSON.parse(String(init.body));
    this.calls.push({ method, path, body });
    if (this.signedOut) return Response.json({ code: "unauthorized", message: "로그인이 필요합니다" }, { status: 401 });
    const [, , , kind, rawId] = path.split("/");
    const id = rawId === undefined ? undefined : decodeURIComponent(rawId);
    if (id === undefined) return Response.json([...this.stored.values()].filter((d) => d.kind === kind && !d.deleted).sort((a, b) => a.id.localeCompare(b.id)));
    const current = this.stored.get(`${kind}/${id}`);
    if (method === "GET") return current ? Response.json(current) : Response.json({ code: "document_not_found", message: "문서가 없습니다" }, { status: 404 });
    const request = body as { readVersion?: number; baseVersion?: number; ops?: { op: string; itemId: string; item?: unknown }[]; body?: unknown };
    const expected = request.readVersion ?? request.baseVersion;
    if (expected !== undefined && expected > 0 && current === undefined) return Response.json({ code: "document_gone", latest: null }, { status: 409 });
    if (expected !== undefined && expected !== (current?.version ?? 0)) return Response.json({ code: "version_conflict", latest: current ?? null }, { status: 409 });
    const next = (version: number, content: unknown, deleted = false): StoredDocument => {
      const document: StoredDocument = { kind: kind as DocumentKind, id, version, deleted, body: content, updatedAtMs: NOW_MS };
      this.stored.set(`${kind}/${id}`, document);
      return document;
    };
    if (method === "PUT") return Response.json(next((current?.version ?? 0) + 1, request.body));
    if (method === "DELETE") return current ? Response.json(next(current.version + 1, null, true)) : Response.json({ code: "document_not_found", message: "문서가 없습니다" }, { status: 404 });
    const items = { ...((current?.body as { items?: Record<string, unknown> } | null | undefined)?.items ?? {}) };
    for (const op of request.ops ?? []) {
      if (op.op === "put") items[op.itemId] = op.item;
      else delete items[op.itemId];
    }
    return Response.json(next((current?.version ?? 0) + 1, { items }));
  };
}

const compilesUnlessSmaa = async (source: string) => !source.includes("smaa");
const setup = () => {
  const api = new FakeApi();
  return { api, adapter: new DocumentAdapter(api.fetch, compilesUnlessSmaa) };
};
const init = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
const layout = (id: string, name: string, revision: number) => ({ id, name, sync: { crosshair: true, scroll: true }, windows: [], placement: {}, revision });

describe("라우팅", () => {
  test("옛 문서 경로만 가로챈다", () => {
    const { adapter } = setup();
    expect(adapter.handles("GET", "/api/watchlists")).toBe(true);
    expect(adapter.handles("PUT", "/api/heatmap/themes")).toBe(true);
    expect(adapter.handles("GET", "/api/drawings?symbol=005930")).toBe(true);
    expect(adapter.handles("DELETE", "/api/layouts/a")).toBe(true);
    expect(adapter.handles("GET", "/api/setup/similar-patterns")).toBe(true);
    expect(adapter.handles("PUT", "/api/setup/similar-patterns/p1")).toBe(true);
    expect(adapter.handles("POST", "/api/setup/similar-patterns/p1")).toBe(false);
    expect(adapter.handles("POST", "/api/patterns/similar")).toBe(false);
    expect(adapter.handles("GET", "/api/heatmap/board")).toBe(false);
    expect(adapter.handles("POST", "/api/screener/run")).toBe(false);
    expect(adapter.handles("GET", "/api/layouts/a/extra")).toBe(false);
  });
});

describe("단일 문서", () => {
  test("저장된 것이 없으면 옛 서버의 빈 기본값을 읽는다", async () => {
    const { api, adapter } = setup();
    expect(await (await adapter.handle("/api/screens", init("GET"))).json()).toEqual({ screens: [], revision: 0 });
    expect(await (await adapter.handle("/api/heatmap/themes", init("GET"))).json()).toEqual({ themes: [], revision: 0 });
    const watchlists = await adapter.handle("/api/watchlists", init("GET"));
    expect(watchlists.headers.get("x-vally-watchlists-version")).toBe("2");
    const body = (await watchlists.json()) as { lists: { symbols: string[]; groups: { id: string; name: string; symbols: string[] }[] }[]; revision: number };
    expect(body.lists).toHaveLength(1);
    expect(body.lists[0]?.symbols).toEqual([...DEFAULT_WATCH_PACK.codes]);
    expect(body.lists[0]?.groups).toEqual([{ id: FIRST_WATCH_GROUP_ID, name: DEFAULT_WATCH_PACK.name, symbols: [...DEFAULT_WATCH_PACK.codes] }]);
    expect(body.revision).toBe(0);
    expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
  });

  test("스스로 비워 저장한 관심종목 문서는 빈 목록 그대로 읽고, 기본 묶음에서 고치면 readVersion 0으로 전체를 쓴다", async () => {
    const { api, adapter } = setup();
    api.put("watchlists", "main", { lists: [{ id: "w1", name: "기본", symbols: [], groups: [] }], revision: 4 });
    const emptySaved = (await (await adapter.handle("/api/watchlists", init("GET"))).json()) as { lists: { symbols: string[] }[] };
    expect(emptySaved.lists[0]?.symbols).toEqual([]);

    const fresh = setup();
    const initial = (await (await fresh.adapter.handle("/api/watchlists", init("GET"))).json()) as { lists: { id: string; name: string; symbols: string[]; groups: unknown[] }[] };
    const trimmed = { ...initial.lists[0]!, symbols: initial.lists[0]!.symbols.slice(1) };
    await fresh.adapter.handle("/api/watchlists", init("PUT", { lists: [trimmed], revision: 1 }));
    expect(fresh.api.calls.at(-1)).toMatchObject({
      method: "PUT",
      path: "/v1/documents/watchlists/main",
      body: { readVersion: 0, body: { lists: [trimmed], revision: 1 } },
    });
  });

  test("본문을 revision까지 그대로 저장하고 같은 모양으로 돌려준다", async () => {
    const { api, adapter } = setup();
    const themes = { themes: [{ id: "t", name: "테마", symbols: ["005930"] }], revision: 5 };
    const saved = await adapter.handle("/api/heatmap/themes", init("PUT", themes));
    expect(await saved.json()).toEqual(themes);
    expect(api.stored.get("heatmap_themes/main")?.body).toEqual(themes);
    expect(api.calls.at(-1)).toMatchObject({ method: "PUT", path: "/v1/documents/heatmap_themes/main", body: { readVersion: 0, body: themes } });
    expect(await (await adapter.handle("/api/heatmap/themes", init("GET"))).json()).toEqual(themes);
  });

  test("ui-state는 settings 문서이다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/ui-state", init("PUT", { theme: "light", revision: 3 }));
    expect(api.stored.get("settings/main")?.body).toEqual({ theme: "light", revision: 3 });
  });

  test("연속 저장은 마지막으로 본 버전을 읽은 버전으로 쓴다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/screens", init("PUT", { screens: [], revision: 1 }));
    await adapter.handle("/api/screens", init("PUT", { screens: [], revision: 2 }));
    expect(api.calls.filter((c) => c.method === "PUT").map((c) => (c.body as { readVersion: number }).readVersion)).toEqual([0, 1]);
    expect(api.calls.some((c) => c.method === "GET")).toBe(true);
  });

  test("다른 곳에 더 새 revision이 있으면 stale_revision이다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/screens", init("GET"));
    api.put("screens", "main", { screens: [], revision: 9 });
    const res = await adapter.handle("/api/screens", init("PUT", { screens: [], revision: 9 }));
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("stale_revision");
  });

  test("다른 곳의 revision이 더 낮으면 최신 버전으로 한 번 다시 보낸다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/screens", init("GET"));
    api.put("screens", "main", { screens: [], revision: 2 });
    const res = await adapter.handle("/api/screens", init("PUT", { screens: [], revision: 3 }));
    expect(res.status).toBe(200);
    expect(api.stored.get("screens/main")).toMatchObject({ version: 2, body: { revision: 3 } });
  });

  test("api 오류를 옛 오류 코드로 바꾼다", async () => {
    const { api, adapter } = setup();
    api.signedOut = true;
    const res = await adapter.handle("/api/watchlists", init("GET"));
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe("signed_out");
  });
});

describe("계정 설정 문서의 매매 규칙", () => {
  const rule = { id: "r1", on: true, kind: "stop", percent: 1.5 };
  const settings = (patch: Partial<typeof DEFAULT_UI_PREFS>, revision: number) => ({ ...toUiState({ ...DEFAULT_UI_PREFS, ...patch }, {}), revision });
  const rulesAfterReload = async (api: FakeApi) => {
    const reloaded = new DocumentAdapter(api.fetch, compilesUnlessSmaa);
    return parseUiState(await (await reloaded.handle("/api/ui-state", init("GET"))).json()).prefs;
  };

  test("저장한 규칙은 settings 문서에 남고 새로 열어도 그대로 읽힌다", async () => {
    const { api, adapter } = setup();
    expect((await adapter.handle("/api/ui-state", init("PUT", settings({ journalRules: [rule] }, 1)))).status).toBe(200);
    expect(api.stored.get("settings/main")?.body).toMatchObject({ journalRules: [rule] });
    expect((await rulesAfterReload(api)).journalRules).toEqual([rule]);
  });

  test("먼저 열어 둔 탭의 더 오래된 저장은 거절되어 다른 기기의 규칙이 남는다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/ui-state", init("GET"));
    api.put("settings", "main", settings({ journalRules: [rule] }, 10));
    const refused = await adapter.handle("/api/ui-state", init("PUT", settings({ theme: "light" }, 9)));
    expect(await errorCode(refused)).toBe("stale_revision");
    expect((await rulesAfterReload(api)).journalRules).toEqual([rule]);
  });

  test("먼저 열어 둔 탭이 나중에 저장하면 다른 설정처럼 규칙도 그 탭의 값이 된다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/ui-state", init("GET"));
    api.put("settings", "main", settings({ journalRules: [rule], theme: "light" }, 10));
    expect((await adapter.handle("/api/ui-state", init("PUT", settings({}, 11)))).status).toBe(200);
    const prefs = await rulesAfterReload(api);
    expect(prefs.journalRules).toEqual([]);
    expect(prefs.theme).toBe(DEFAULT_UI_PREFS.theme);
  });
});

describe("레이아웃", () => {
  test("목록은 id 순서의 요약이고 상세는 updatedAt을 붙인다", async () => {
    const { api, adapter } = setup();
    api.put("layouts", "b", layout("b", "둘째", 2));
    api.put("layouts", "a", layout("a", "첫째", 1));
    const summaries = await (await adapter.handle("/api/layouts", init("GET"))).json();
    expect(summaries).toEqual([{ id: "a", name: "첫째", updatedAt: NOW_MS / 1000 }, { id: "b", name: "둘째", updatedAt: NOW_MS / 1000 }]);
    expect(await (await adapter.handle("/api/layouts/a", init("GET"))).json()).toEqual({ ...layout("a", "첫째", 1), updatedAt: NOW_MS / 1000 });
    const missing = await adapter.handle("/api/layouts/zzz", init("GET"));
    expect(missing.status).toBe(404);
    expect(await errorCode(missing)).toBe("not_found");
  });

  test("같은 이름은 conflict, 마지막 하나는 지울 수 없고, 지우면 목록에서 빠진다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/layouts/a", init("PUT", layout("a", "기본", 1)));
    const duplicate = await adapter.handle("/api/layouts/b", init("PUT", layout("b", " 기본 ", 2)));
    expect(await errorCode(duplicate)).toBe("conflict");
    expect(api.stored.has("layouts/b")).toBe(false);
    expect(await errorCode(await adapter.handle("/api/layouts/a", init("DELETE")))).toBe("conflict");
    await adapter.handle("/api/layouts/b", init("PUT", layout("b", "둘째", 2)));
    expect((await adapter.handle("/api/layouts/a", init("DELETE"))).status).toBe(204);
    expect(await (await adapter.handle("/api/layouts", init("GET"))).json()).toEqual([{ id: "b", name: "둘째", updatedAt: NOW_MS / 1000 }]);
    expect((await adapter.handle("/api/layouts/a", init("DELETE"))).status).toBe(404);
  });
});

const pattern = (id: string, name: string, revision: number) => ({
  id,
  name,
  memo: "",
  tags: ["눌림"],
  ref: { code: "005930", name: "삼성전자", start: "2026-11-02", end: "2026-11-06", market: "kospi", barCount: 5, features: [], frame: "d20", bars: [], coreStartIndex: 0 },
  filters: { align: true },
  bookmarks: [{ code: "000660", end: "2026-11-06", score: 80 }],
  snapshot: [],
  savedLastDay: "2026-11-06",
  revision,
});

describe("유사 패턴", () => {
  test("목록은 수정 시각 내림차순 요약이고 상세는 본문에 updatedAt을 붙인다", async () => {
    const { api, adapter } = setup();
    api.put("similar_patterns", "a", pattern("a", "첫째", 1));
    api.put("similar_patterns", "b", pattern("b", "둘째", 2));
    const summaries = (await (await adapter.handle("/api/setup/similar-patterns", init("GET"))).json()) as Record<string, unknown>[];
    expect(summaries.map((s) => s.id)).toEqual(["a", "b"]);
    expect(summaries[0]).toMatchObject({ id: "a", name: "첫째", code: "005930", stockName: "삼성전자", barCount: 5, bookmarkCount: 1, snapshotCount: 0, revision: 1, updatedAt: NOW_MS / 1000 });
    expect(summaries[0]).not.toHaveProperty("ref");
    expect(await (await adapter.handle("/api/setup/similar-patterns/a", init("GET"))).json()).toEqual({ ...pattern("a", "첫째", 1), updatedAt: NOW_MS / 1000 });
    const missing = await adapter.handle("/api/setup/similar-patterns/zzz", init("GET"));
    expect(missing.status).toBe(404);
    expect(await errorCode(missing)).toBe("not_found");
  });

  test("모양이 어긋난 문서는 목록에서 건너뛰고 나머지 요약은 그대로 낸다", async () => {
    const { api, adapter } = setup();
    api.put("similar_patterns", "a", pattern("a", "첫째", 1));
    api.put("similar_patterns", "broken", { id: "broken", name: "깨짐", revision: 1 });
    api.put("similar_patterns", "listless", { ...pattern("listless", "목록 없음", 1), bookmarks: "x" });
    const response = await adapter.handle("/api/setup/similar-patterns", init("GET"));
    expect(response.status).toBe(200);
    expect(((await response.json()) as Record<string, unknown>[]).map((s) => s.id)).toEqual(["a"]);
  });

  test("저장은 본문을 revision까지 그대로 documents에 쓰고, 다른 곳에 더 새 revision이 있으면 stale_revision이다", async () => {
    const { api, adapter } = setup();
    const saved = await adapter.handle("/api/setup/similar-patterns/p1", init("PUT", pattern("p1", "눌림", 5)));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ...pattern("p1", "눌림", 5), updatedAt: NOW_MS / 1000 });
    expect(api.stored.get("similar_patterns/p1")?.body).toEqual(pattern("p1", "눌림", 5));
    api.put("similar_patterns", "p1", pattern("p1", "다른 기기", 9));
    const stale = await adapter.handle("/api/setup/similar-patterns/p1", init("PUT", pattern("p1", "눌림", 6)));
    expect(stale.status).toBe(409);
    expect(await errorCode(stale)).toBe("stale_revision");
  });

  test("지우면 목록에서 빠지고, 이미 없는 것을 지워도 204이며, 지운 시각 이전 편집은 되살리지 못한다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/setup/similar-patterns/p1", init("PUT", pattern("p1", "눌림", 5)));
    expect((await adapter.handle("/api/setup/similar-patterns/p1", init("DELETE"))).status).toBe(204);
    expect(api.stored.get("similar_patterns/p1")?.deleted).toBe(true);
    expect(await (await adapter.handle("/api/setup/similar-patterns", init("GET"))).json()).toEqual([]);
    expect((await adapter.handle("/api/setup/similar-patterns/p1", init("DELETE"))).status).toBe(204);
    expect((await adapter.handle("/api/setup/similar-patterns/zzz", init("DELETE"))).status).toBe(204);
    const revived = await adapter.handle("/api/setup/similar-patterns/p1", init("PUT", pattern("p1", "눌림", 5)));
    expect(await errorCode(revived)).toBe("stale_revision");
  });

  test("200개 상한에 걸리면 서버의 400을 bad_request로 보여준다", async () => {
    const full = async (_path: string, request: RequestInit) =>
      (request.method ?? "GET") === "GET"
        ? Response.json({ code: "document_not_found", message: "문서가 없습니다" }, { status: 404 })
        : Response.json({ code: "invalid_request", message: "이 종류의 문서가 상한 개수에 도달했습니다" }, { status: 400 });
    const res = await new DocumentAdapter(full, compilesUnlessSmaa).handle("/api/setup/similar-patterns/p1", init("PUT", pattern("p1", "눌림", 1)));
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("bad_request");
  });
});

describe("내 지표", () => {
  const indicator = (id: string, revision: number, name = "내 이평") => ({ id, name, source: "plot(sma(close, 20), \"이평\")\n", look: { place: "price", plots: [{ label: "이평", color: null, width: null, view: null }] }, revision });

  test("목록과 단건은 코드까지 담고 updatedAt을 붙이며, 저장은 본문을 custom_indicators 문서에 그대로 쓴다", async () => {
    const { api, adapter } = setup();
    expect(adapter.handles("GET", "/api/setup/custom-indicators")).toBe(true);
    expect(adapter.handles("PUT", "/api/setup/custom-indicators/a")).toBe(true);
    expect(adapter.handles("POST", "/api/setup/custom-indicators/a")).toBe(false);
    const saved = await adapter.handle("/api/setup/custom-indicators/a", init("PUT", indicator("a", 5)));
    expect(await saved.json()).toEqual({ ...indicator("a", 5), updatedAt: NOW_MS / 1000 });
    expect(api.stored.get("custom_indicators/a")?.body).toEqual(indicator("a", 5));
    api.put("custom_indicators", "broken", { id: "broken", name: "깨짐", revision: 1 });
    expect(await (await adapter.handle("/api/setup/custom-indicators", init("GET"))).json()).toEqual([{ ...indicator("a", 5), updatedAt: NOW_MS / 1000 }]);
    expect(await (await adapter.handle("/api/setup/custom-indicators/a", init("GET"))).json()).toEqual({ ...indicator("a", 5), updatedAt: NOW_MS / 1000 });
    const missing = await adapter.handle("/api/setup/custom-indicators/zzz", init("GET"));
    expect([missing.status, await errorCode(missing)]).toEqual([404, "not_found"]);
  });

  test("더 오래된 revision은 거절하고, 지운 것은 지운 시각보다 큰 revision으로 저장하면 돌아온다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/setup/custom-indicators/a", init("PUT", indicator("a", 5)));
    api.put("custom_indicators", "a", indicator("a", 9, "다른 기기"));
    const stale = await adapter.handle("/api/setup/custom-indicators/a", init("PUT", indicator("a", 6)));
    expect([stale.status, await errorCode(stale)]).toEqual([409, "stale_revision"]);
    expect((await adapter.handle("/api/setup/custom-indicators/a", init("DELETE"))).status).toBe(204);
    expect(await (await adapter.handle("/api/setup/custom-indicators", init("GET"))).json()).toEqual([]);
    const old = await adapter.handle("/api/setup/custom-indicators/a", init("PUT", indicator("a", 9)));
    expect([old.status, await errorCode(old)]).toEqual([409, "stale_revision"]);
    expect((await adapter.handle("/api/setup/custom-indicators/a", init("PUT", indicator("a", NOW_MS + 1)))).status).toBe(200);
    expect(api.stored.get("custom_indicators/a")?.deleted).toBe(false);
  });
});

describe("드로잉", () => {
  const drawing = (id: string, revision: number) => ({ id, symbol: "005930", tool: "trend_line", points: [], revision });

  test("종목 문서에 항목으로 넣고 종목별로 읽는다", async () => {
    const { api, adapter } = setup();
    const saved = await adapter.handle("/api/drawings/d1", init("PUT", drawing("d1", 5)));
    expect(await saved.json()).toEqual({ ...drawing("d1", 5), updatedAt: NOW_MS / 1000 });
    expect(api.stored.get("drawings/005930")?.body).toEqual({ items: { d1: drawing("d1", 5) } });
    const listed = (await (await adapter.handle("/api/drawings?symbol=005930", init("GET"))).json()) as { id: string }[];
    expect(listed.map((d) => d.id)).toEqual(["d1"]);
    expect(await (await adapter.handle("/api/drawings?symbol=000660", init("GET"))).json()).toEqual([]);
    expect((await adapter.handle("/api/drawings", init("GET"))).status).toBe(400);
  });

  test("저장된 항목 revision 이하면 stale_revision이다", async () => {
    const { api, adapter } = setup();
    api.put("drawings", "005930", { items: { d1: drawing("d1", 7) } });
    const res = await adapter.handle("/api/drawings/d1", init("PUT", drawing("d1", 7)));
    expect(await errorCode(res)).toBe("stale_revision");
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  test("다른 곳에서 문서가 바뀌었으면 다시 읽고 이어 저장한다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/drawings/d1", init("PUT", drawing("d1", 1)));
    api.put("drawings", "005930", { items: { d1: drawing("d1", 1), d2: drawing("d2", 1) } });
    expect((await adapter.handle("/api/drawings/d1", init("PUT", drawing("d1", 2)))).status).toBe(200);
    expect(Object.keys((api.stored.get("drawings/005930")?.body as { items: object }).items)).toEqual(["d1", "d2"]);
  });

  test("지우기는 배운 종목으로 보내고, 모르는 항목은 드로잉 문서 목록에서 찾는다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/drawings/d1", init("PUT", drawing("d1", 1)));
    expect((await adapter.handle("/api/drawings/d1", init("DELETE"))).status).toBe(204);
    expect(api.stored.get("drawings/005930")?.body).toEqual({ items: {} });
    const before = api.calls.length;
    expect((await adapter.handle("/api/drawings/unknown", init("DELETE"))).status).toBe(204);
    expect(api.calls.slice(before).map((c) => `${c.method} ${c.path}`)).toEqual(["GET /v1/documents/drawings"]);
  });

  test("새 탭이 다시 보내는 지우기도 종목을 몰라도 지운다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/drawings/d1", init("PUT", drawing("d1", 1)));
    const reopened = new DocumentAdapter(api.fetch, compilesUnlessSmaa);
    expect((await reopened.handle("/api/drawings/d1", init("DELETE"))).status).toBe(204);
    expect(api.stored.get("drawings/005930")?.body).toEqual({ items: {} });
  });

  test("다른 탭이 지운 드로잉을 지우기 전 편집이 되살리지 않는다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/drawings/d1", init("PUT", drawing("d1", 1)));
    await new DocumentAdapter(api.fetch, compilesUnlessSmaa).handle("/api/drawings/d1", init("DELETE"));
    expect(await errorCode(await adapter.handle("/api/drawings/d1", init("PUT", drawing("d1", NOW_MS - 1))))).toBe("stale_revision");
    expect(api.stored.get("drawings/005930")?.body).toEqual({ items: {} });
    expect((await adapter.handle("/api/drawings/d2", init("PUT", drawing("d2", 2)))).status).toBe(200);
  });
});

describe("지운 문서", () => {
  test("다른 탭이 지운 레이아웃은 지운 시각 이전 편집으로 되살리지 않는다", async () => {
    const { api, adapter } = setup();
    await adapter.handle("/api/layouts/a", init("PUT", layout("a", "첫째", 1)));
    await adapter.handle("/api/layouts/b", init("PUT", layout("b", "둘째", 1)));
    expect((await new DocumentAdapter(api.fetch, compilesUnlessSmaa).handle("/api/layouts/b", init("DELETE"))).status).toBe(204);
    expect(await errorCode(await adapter.handle("/api/layouts/b", init("PUT", layout("b", "둘째", NOW_MS - 1))))).toBe("stale_revision");
    expect(api.stored.get("layouts/b")?.deleted).toBe(true);
    expect((await adapter.handle("/api/layouts/b", init("PUT", layout("b", "둘째", NOW_MS + 1)))).status).toBe(200);
  });
});

describe("전략", () => {
  const strategy = (id: string, revision: number, name = "전략") => ({ id, name, source: "buy(when=close > open)\n", lastRun: null, revision });

  test("목록은 최근 저장 순 요약, 단건은 본문에 updatedAt을 붙여 strategies 문서에서 읽는다", async () => {
    const { api, adapter } = setup();
    expect(adapter.handles("GET", "/api/strategies")).toBe(true);
    expect(adapter.handles("PUT", "/api/strategies/a")).toBe(true);
    expect(adapter.handles("POST", "/api/strategies/a")).toBe(false);
    api.put("strategies", "a", strategy("a", 1, "가"));
    const summaries = (await (await adapter.handle("/api/strategies", init("GET"))).json()) as Record<string, unknown>[];
    expect(summaries).toEqual([{ id: "a", name: "가", lastRun: null, revision: 1, updatedAt: NOW_MS / 1000, compiles: true }]);
    expect(await (await adapter.handle("/api/strategies/a", init("GET"))).json()).toEqual({ ...strategy("a", 1, "가"), updatedAt: NOW_MS / 1000 });
    expect((await adapter.handle("/api/strategies/none", init("GET"))).status).toBe(404);
  });

  test("목록의 compiles는 전략 코드를 실제로 검사한 결과다", async () => {
    const { api, adapter } = setup();
    api.put("strategies", "ok", strategy("ok", 1, "정상"));
    api.put("strategies", "bad", { ...strategy("bad", 1, "깨짐"), source: "buy(when=smaa(close, 5) > 1)\n" });
    const summaries = (await (await adapter.handle("/api/strategies", init("GET"))).json()) as { id: string; compiles: boolean }[];
    expect(summaries.map(({ id, compiles }) => [id, compiles]).sort()).toEqual([["bad", false], ["ok", true]]);
  });

  test("서버가 회수해 없는 문서를 옛 버전으로 저장하면 되살리지 않고 거절한다", async () => {
    const { api, adapter } = setup();
    api.put("strategies", "a", strategy("a", 1, "가"));
    expect((await adapter.handle("/api/strategies/a", init("GET"))).status).toBe(200);
    api.stored.delete("strategies/a");
    const res = await adapter.handle("/api/strategies/a", init("PUT", strategy("a", 2, "가")));
    expect(res.status).toBe(409);
    expect(api.stored.has("strategies/a")).toBe(false);
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  });

  test("document_gone을 받은 뒤 같은 옛 저장을 다시 보내도 되살리지 않고, 더 새 편집만 새 문서로 쓴다", async () => {
    const { api, adapter } = setup();
    api.put("strategies", "a", strategy("a", 1, "가"));
    expect((await adapter.handle("/api/strategies/a", init("GET"))).status).toBe(200);
    api.stored.delete("strategies/a");
    expect((await adapter.handle("/api/strategies/a", init("PUT", strategy("a", 2, "가")))).status).toBe(409);
    const again = await adapter.handle("/api/strategies/a", init("PUT", strategy("a", 2, "가")));
    expect(await errorCode(again)).toBe("stale_revision");
    expect(api.stored.has("strategies/a")).toBe(false);
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    expect((await adapter.handle("/api/strategies/a", init("PUT", strategy("a", 3, "가")))).status).toBe(200);
    expect(api.stored.get("strategies/a")?.body).toMatchObject({ revision: 3 });
  });

  test("저장은 읽은 버전으로 본문 그대로 PUT하고, 더 새 revision이 있으면 stale_revision으로 거절한다", async () => {
    const { api, adapter } = setup();
    const saved = await adapter.handle("/api/strategies/a", init("PUT", strategy("a", 5)));
    expect(await saved.json()).toMatchObject({ id: "a", revision: 5, updatedAt: NOW_MS / 1000 });
    expect(api.calls.at(-1)).toMatchObject({ method: "PUT", path: "/v1/documents/strategies/a", body: { readVersion: 0, body: strategy("a", 5) } });
    api.put("strategies", "a", strategy("a", 9));
    const stale = await adapter.handle("/api/strategies/a", init("PUT", strategy("a", 6)));
    expect(stale.status).toBe(409);
    expect(await errorCode(stale)).toBe("stale_revision");
  });

  test("지우면 204이고 없는 전략을 지워도 204이다", async () => {
    const { api, adapter } = setup();
    api.put("strategies", "a", strategy("a", 1));
    expect((await adapter.handle("/api/strategies/a", init("DELETE"))).status).toBe(204);
    expect(api.stored.get("strategies/a")?.deleted).toBe(true);
    expect((await adapter.handle("/api/strategies/a", init("DELETE"))).status).toBe(204);
    expect((await adapter.handle("/api/strategies/zzz", init("DELETE"))).status).toBe(204);
  });
});

describe("매매 복기 일지 문서", () => {
  test("달 범위 계산과 제거된 실행 문맥 경로를 거부한다", () => {
    const { adapter } = setup();
    expect(adapter.handles("GET", "/api/trading/executions/context?from=2026-10-28&to=2026-11-05")).toBe(false);
    expect(monthsInRange("2026-10-28", "2026-11-05")).toEqual(["2026-10", "2026-11"]);
    expect(monthsInRange("2026-12-30", "2027-01-03")).toEqual(["2026-12", "2027-01"]);
  });
});

describe("요청 한도(429) 전달", () => {
  test("429 JSON 응답의 rate_limited 사유와 Retry-After 시각을 유지한다", async () => {
    const serverDate = new Date(NOW_MS).toUTCString();
    const limited = new DocumentAdapter(
      async () =>
        Response.json(
          { code: "rate_limited", message: "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요." },
          { status: 429, headers: { Date: serverDate, "Retry-After": "7" } },
        ),
      compilesUnlessSmaa,
    );
    const res = await limited.handle("/api/ui-state", init("PUT", { theme: "dark", revision: 1 }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: {
        code: "internal",
        message: "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.",
        reason: "rate_limited",
        retryAt: NOW_MS / 1000 + 7,
        manualActionRequired: false,
      },
    });
  });

  test("429 본문에 retryAt이 있으면 Retry-After보다 우선하고 Date 헤더를 함께 전달한다", async () => {
    const serverDate = new Date(NOW_MS).toUTCString();
    const bodyRetryAt = NOW_MS / 1000 + 3;
    const limited = new DocumentAdapter(
      async () =>
        Response.json(
          { code: "rate_limited", message: "잠시 뒤", retryAt: bodyRetryAt },
          { status: 429, headers: { Date: serverDate, "Retry-After": "12" } },
        ),
      compilesUnlessSmaa,
    );
    const res = await limited.handle("/api/screens", init("GET"));
    expect(res.status).toBe(429);
    expect(res.headers.get("Date")).toBe(serverDate);
    expect(await res.json()).toEqual({
      error: {
        code: "internal",
        message: "잠시 뒤",
        reason: "rate_limited",
        retryAt: bodyRetryAt,
        manualActionRequired: false,
      },
    });
  });

  test("429 본문이 비어 있어도 중립 문구와 rate_limited 사유를 돌려준다", async () => {
    const limited = new DocumentAdapter(async () => new Response("too many", { status: 429 }), compilesUnlessSmaa);
    const res = await limited.handle("/api/screens", init("GET"));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: {
        code: "internal",
        message: "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.",
        reason: "rate_limited",
        retryAt: null,
        manualActionRequired: false,
      },
    });
  });
});
