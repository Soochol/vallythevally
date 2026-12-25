import { afterEach, describe, expect, test, vi } from "vitest";
import { useServerClock } from "../../api/serverClock";
import type { DocumentKind } from "../../api/generated/contract/DocumentKind";
import type { StoredDocument } from "../../api/generated/contract/StoredDocument";
import { canonicalJson, hashDocuments, parseBundleText, readBundleFile } from "./codec";
import { defaultOverlapPolicies, executeImport, exportBundle, inspectImport, readAllAccountDocuments } from "./transfer";
import { BundleError, DESKTOP_ONLY_MESSAGE, MAX_BUNDLE_BYTES, type SetupBundle } from "./types";

const NOW_MS = 1_800_000_000_000;

class FakeDocumentApi {
  readonly stored = new Map<string, StoredDocument>();
  readonly calls: { method: string; path: string; body: unknown; at: number }[] = [];
  nextStatusQueue: { path: string; status: number; body: unknown; headers?: Record<string, string> }[] = [];
  clock = () => NOW_MS;

  seed(kind: DocumentKind, id: string, body: unknown, version = 1): void {
    this.stored.set(`${kind}/${id}`, { kind, id, version, deleted: false, body, updatedAtMs: NOW_MS });
  }

  seedDeleted(kind: DocumentKind, id: string, version: number): void {
    this.stored.set(`${kind}/${id}`, { kind, id, version, deleted: true, body: null, updatedAtMs: NOW_MS });
  }

  fetch: typeof fetch = async (input, init = {}) => {
    const path = String(input);
    const method = init.method ?? "GET";
    const body: unknown = init.body === undefined ? undefined : JSON.parse(String(init.body));
    this.calls.push({ method, path, body, at: this.clock() });

    const queuedIdx = this.nextStatusQueue.findIndex((item) => item.path === path && method === "PUT");
    if (queuedIdx >= 0) {
      const queued = this.nextStatusQueue.splice(queuedIdx, 1)[0]!;
      return Response.json(queued.body, { status: queued.status, headers: queued.headers });
    }

    const [, , , kind, rawId] = path.split("/");
    const id = rawId === undefined ? undefined : decodeURIComponent(rawId);
    if (id === undefined) {
      const list = [...this.stored.values()]
        .filter((doc) => doc.kind === kind && !doc.deleted)
        .sort((a, b) => a.id.localeCompare(b.id));
      return Response.json(list);
    }
    const current = this.stored.get(`${kind}/${id}`);
    if (method === "GET") {
      return current
        ? Response.json(current)
        : Response.json({ code: "document_not_found", message: "문서가 없습니다" }, { status: 404 });
    }
    if (method === "PUT") {
      const req = body as { readVersion: number; body: unknown };
      if (req.readVersion !== (current?.version ?? 0)) {
        return Response.json({ code: "version_conflict", latest: current ?? null }, { status: 409 });
      }
      const next: StoredDocument = {
        kind: kind as DocumentKind,
        id,
        version: (current?.version ?? 0) + 1,
        deleted: false,
        body: req.body,
        updatedAtMs: NOW_MS,
      };
      this.stored.set(`${kind}/${id}`, next);
      return Response.json(next);
    }
    return Response.json({ code: "method_not_allowed", message: "허용하지 않는 메서드입니다" }, { status: 405 });
  };
}

function operatorServerBundle(): SetupBundle {
  return {
    version: 1,
    documents: [
      { kind: "watchlists", id: "main", revision: 12, deleted: false, body: { lists: [{ id: "w1", name: "기본", symbols: ["005930", "000660"], groups: [] }] } },
      { kind: "screens", id: "main", revision: 4, deleted: false, body: { screens: [{ id: "s1", name: "거래대금", conditions: [] }] } },
      { kind: "ui_state", id: "main", revision: 7, deleted: false, body: { theme: "editorial-dark", placementMode: "canvas" } },
      { kind: "heatmap_themes", id: "main", revision: 3, deleted: false, body: { themes: [{ id: "t1", name: "반도체", symbols: ["005930"] }] } },
      { kind: "layout", id: "L1", revision: 10, deleted: false, body: { id: "L1", name: "기본", sync: {}, windows: [], placement: {}, updatedAt: NOW_MS / 1000 } },
      { kind: "layout", id: "L2", revision: 11, deleted: false, body: { id: "L2", name: "보조", sync: {}, windows: [], placement: {}, updatedAt: NOW_MS / 1000 } },
      { kind: "drawing", id: "d1", revision: 5, deleted: false, body: { id: "d1", symbol: "005930", tool: "trend_line", points: [], updatedAt: NOW_MS / 1000 } },
      { kind: "drawing", id: "d2", revision: 6, deleted: false, body: { id: "d2", symbol: "005930", tool: "hline", points: [], updatedAt: NOW_MS / 1000 } },
      { kind: "drawing", id: "d3", revision: 8, deleted: false, body: { id: "d3", symbol: "000660", tool: "trend_line", points: [], updatedAt: NOW_MS / 1000 } },
      { kind: "strategy", id: "st1", revision: 2, deleted: false, body: { id: "st1", name: "돌파", source: "buy(when=close > open)\n", lastRun: null, updatedAt: NOW_MS / 1000 } },
      { kind: "similar_pattern", id: "sp1", revision: 9, deleted: false, body: { id: "sp1", name: "눌림", memo: "", tags: [], ref: { code: "005930" }, filters: {}, bookmarks: [], snapshot: [], savedLastDay: "2026-11-06", updatedAt: NOW_MS / 1000 } },
      { kind: "custom_indicator", id: "ci1", revision: 3, deleted: false, body: { id: "ci1", name: "내 이평", source: "plot(sma(close, 20), \"이평\")\n", look: { place: "price", plots: [{ label: "이평", color: null, width: 2, view: "line" }] }, updatedAt: NOW_MS / 1000 } },
      { kind: "journal", id: "2026-11", revision: 4, deleted: false, body: { entries: [{ accountRef: "acc-opaque-1", day: "2026-11-09", orderNo: "ord-1", code: "005930", memo: "돌파 매수", tags: ["돌파"], chart: { period: "5m", indicators: ["vwap"] } }] } },
    ],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("셋업 묶음 코덱과 왕복", () => {
  test("운영자 서버 형식 묶음을 문서로 가져온 뒤 다시 내보내면 내용이 같다", async () => {
    const api = new FakeDocumentApi();
    const source = operatorServerBundle();
    const parsed = parseBundleText(JSON.stringify(source));
    const preview = await inspectImport(parsed, { fetcher: api.fetch });
    expect(preview.kinds.every((k) => k.overlapCount === 0)).toBe(true);

    const result = await executeImport(preview, defaultOverlapPolicies(), {
      fetcher: api.fetch,
      sleep: async () => {},
      nowMs: () => NOW_MS,
      writeIntervalMs: 0,
    });
    expect(result.failures).toEqual([]);
    expect(api.stored.get("drawings/005930")?.body).toMatchObject({
      items: {
        d1: { id: "d1", symbol: "005930", revision: 5 },
        d2: { id: "d2", symbol: "005930", revision: 6 },
      },
    });
    expect(api.stored.get("settings/main")?.body).toEqual({ theme: "editorial-dark", placementMode: "canvas", revision: 7 });

    const exported = await exportBundle({ fetcher: api.fetch });
    expect(exported.bundle).toEqual(source);
  });

  test("모르는 종류·칸은 가져오지 않은 항목으로 보존하고 데스크톱 전용 항목은 안내만 하고 쓰지 않는다", async () => {
    const api = new FakeDocumentApi();
    const raw = {
      version: 1,
      extraMeta: { exportedBy: "operator" },
      documents: [
        { kind: "accumulate_rules", id: "a1", revision: 1, deleted: false, body: { name: "적립" } },
        { kind: "auto_orders", id: "ao1", revision: 1, deleted: false, body: { name: "감시" } },
        { kind: "order_commands", id: "oc1", revision: 1, deleted: false, body: { cmd: "buy" } },
        { kind: "future_widget", id: "fw1", revision: 1, deleted: false, body: { x: 1 } },
        { kind: "layout", id: "gone", revision: 2, deleted: true },
      ],
    };
    const parsed = parseBundleText(JSON.stringify(raw));
    expect(parsed.items).toEqual([]);
    expect(parsed.desktopOnly).toEqual([
      { wireKind: "order_commands", label: "주문 명령", count: 1, message: DESKTOP_ONLY_MESSAGE },
    ]);
    expect(parsed.unimported.map((u) => [u.label, u.count])).toEqual([
      ["extraMeta", 1],
      ["accumulate_rules", 1],
      ["auto_orders", 1],
      ["future_widget", 1],
      ["deleted", 1],
    ]);

    const preview = await inspectImport(parsed, { fetcher: api.fetch });
    const result = await executeImport(preview, defaultOverlapPolicies(), {
      fetcher: api.fetch,
      sleep: async () => {},
      writeIntervalMs: 0,
    });
    expect(result.outcomes).toEqual([]);
    expect(api.calls.filter((c) => c.method === "PUT")).toEqual([]);
  });

  test("묶음 크기 상한을 넘으면 읽기 전에 거절한다", async () => {
    const arrayBuffer = vi.fn();
    const oversized = { size: MAX_BUNDLE_BYTES + 1, arrayBuffer } as unknown as Blob;
    await expect(readBundleFile(oversized)).rejects.toMatchObject({
      name: "BundleError",
      kind: "size_limit",
    } satisfies Partial<BundleError>);
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  test("운영자 서버 진입 맥락 묶음에서 시세·체결 금지 칸을 떼고 안내 카운트를 기록한다", async () => {
    const api = new FakeDocumentApi();
    const raw = {
      version: 1,
      documents: [
        {
          kind: "entry_contexts",
          id: "2026-11",
          revision: 3,
          deleted: false,
          body: {
            entries: [{
              accountRef: "acc-opaque-1",
              day: "2026-11-09",
              orderNo: "ord-9",
              code: "005930",
              memo: "장초반 진입",
              tags: ["오전장"],
              price: 70_000,
              daily: { state: "measured", prevClose: 69_000 },
              book: { state: "measured", askTotal: 1000 },
            }],
          },
        },
      ],
    };
    const parsed = parseBundleText(JSON.stringify(raw));
    expect(parsed.strippedJournalMarketFields).toBe(3);
    expect(parsed.items).toEqual([{
      documentKind: "journal",
      wireKind: "journal",
      id: "2026-11",
      revision: 3,
      body: {
        entries: [{
          accountRef: "acc-opaque-1",
          day: "2026-11-09",
          orderNo: "ord-9",
          code: "005930",
          memo: "장초반 진입",
          tags: ["오전장"],
        }],
      },
    }]);

    const preview = await inspectImport(parsed, { fetcher: api.fetch });
    expect(preview.strippedJournalMarketFields).toBe(3);
    const result = await executeImport(preview, defaultOverlapPolicies(), {
      fetcher: api.fetch,
      sleep: async () => {},
      writeIntervalMs: 0,
    });
    expect(result.strippedJournalMarketFields).toBe(3);
    expect(api.stored.get("journal/2026-11")?.body).toEqual({
      revision: 3,
      entries: [{
        accountRef: "acc-opaque-1",
        day: "2026-11-09",
        orderNo: "ord-9",
        code: "005930",
        memo: "장초반 진입",
        tags: ["오전장"],
      }],
    });
  });

  test("형식 오류는 원인을 사용자 말로 돌려준다", () => {
    expect(() => parseBundleText("not-json")).toThrow(/형식 오류/);
    expect(() => parseBundleText(JSON.stringify({ version: 2, documents: [] }))).toThrow(/버전/);
  });
});

describe("겹침 정책·스로틀·재시도·대조 해시", () => {
  test("기본은 건너뛰기이며 덮어쓰기를 고른 종류만 기존 문서를 덮어쓴다", async () => {
    const api = new FakeDocumentApi();
    api.seed("watchlists", "main", { lists: [{ id: "existing", name: "기존", symbols: ["005930"], groups: [] }], revision: 50 }, 3);
    api.seed("drawings", "005930", { items: { d1: { id: "d1", symbol: "005930", tool: "old", points: [], revision: 1 } } }, 2);
    api.seedDeleted("strategies", "st1", 4);

    const bundle: SetupBundle = {
      version: 1,
      documents: [
        { kind: "watchlists", id: "main", revision: 12, deleted: false, body: { lists: [{ id: "new", name: "새것", symbols: ["000660"], groups: [] }] } },
        { kind: "drawing", id: "d1", revision: 5, deleted: false, body: { id: "d1", symbol: "005930", tool: "new", points: [] } },
        { kind: "drawing", id: "d2", revision: 6, deleted: false, body: { id: "d2", symbol: "005930", tool: "hline", points: [] } },
        { kind: "strategy", id: "st1", revision: 2, deleted: false, body: { id: "st1", name: "복원", source: "buy(when=close > open)\n", lastRun: null } },
      ],
    };

    const preview = await inspectImport(parseBundleText(JSON.stringify(bundle)), { fetcher: api.fetch });
    expect(preview.kinds).toEqual([
      { documentKind: "watchlists", label: "관심종목", incomingCount: 1, overlapCount: 1 },
      { documentKind: "drawings", label: "그리기", incomingCount: 2, overlapCount: 1 },
      { documentKind: "strategies", label: "전략", incomingCount: 1, overlapCount: 0 },
    ]);

    const policies = defaultOverlapPolicies();
    const skipped = await executeImport(preview, policies, { fetcher: api.fetch, sleep: async () => {}, writeIntervalMs: 0 });
    expect(skipped.outcomes).toEqual([
      { documentKind: "watchlists", label: "관심종목", written: 0, skipped: 1, failed: 0 },
      { documentKind: "drawings", label: "그리기", written: 1, skipped: 1, failed: 0 },
      { documentKind: "strategies", label: "전략", written: 1, skipped: 0, failed: 0 },
    ]);
    expect((api.stored.get("watchlists/main")?.body as { lists: { id: string }[] }).lists[0]?.id).toBe("existing");
    expect((api.stored.get("drawings/005930")?.body as { items: Record<string, { tool: string }> }).items).toMatchObject({
      d1: { tool: "old" },
      d2: { tool: "hline" },
    });
    expect(api.stored.get("strategies/st1")?.version).toBe(5);
  });

  test("쓰기는 초당 5건 이하로 스로틀하고 429·503 retryAt을 기다린 뒤 같은 문서부터 이어 쓴다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);

    const api = new FakeDocumentApi();
    api.clock = () => Date.now();
    api.nextStatusQueue.push(
      { path: "/v1/documents/layouts/L2", status: 429, body: { code: "rate_limited", message: "요청이 많습니다", retryAt: Math.floor((NOW_MS + 1_200) / 1000) } },
      { path: "/v1/documents/layouts/L3", status: 503, body: { code: "unavailable", message: "잠시 바쁩니다" }, headers: { "retry-after": "2" } },
    );

    const bundle: SetupBundle = {
      version: 1,
      documents: [
        { kind: "layout", id: "L1", revision: 1, deleted: false, body: { id: "L1", name: "하나", sync: {}, windows: [], placement: {} } },
        { kind: "layout", id: "L2", revision: 1, deleted: false, body: { id: "L2", name: "둘", sync: {}, windows: [], placement: {} } },
        { kind: "layout", id: "L3", revision: 1, deleted: false, body: { id: "L3", name: "셋", sync: {}, windows: [], placement: {} } },
      ],
    };

    const preview = await inspectImport(parseBundleText(JSON.stringify(bundle)), { fetcher: api.fetch });
    const promise = executeImport(preview, defaultOverlapPolicies(), {
      fetcher: api.fetch,
      nowMs: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });

    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.failures).toEqual([]);
    expect(result.outcomes).toEqual([{ documentKind: "layouts", label: "레이아웃", written: 3, skipped: 0, failed: 0 }]);

    const puts = api.calls.filter((c) => c.method === "PUT");
    expect(puts.map((p) => p.path)).toEqual([
      "/v1/documents/layouts/L1",
      "/v1/documents/layouts/L2",
      "/v1/documents/layouts/L2",
      "/v1/documents/layouts/L3",
      "/v1/documents/layouts/L3",
    ]);
    expect(puts[1]!.at - puts[0]!.at).toBeGreaterThanOrEqual(200);
    expect(puts[2]!.at - puts[1]!.at).toBeGreaterThanOrEqual(800);
    expect(puts[4]!.at - puts[3]!.at).toBeGreaterThanOrEqual(2000);
  });

  test("대조 JSON의 SHA-256 해시는 키 순서와 무관하게 결정적이다", async () => {
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 4 }, b: 1 }));
    const first = await hashDocuments([
      { kind: "layouts", id: "L2", body: { name: "둘", id: "L2" } },
      { kind: "watchlists", id: "main", body: { revision: 1, lists: [] } },
    ]);
    const second = await hashDocuments([
      { kind: "watchlists", id: "main", body: { lists: [], revision: 1 } },
      { kind: "layouts", id: "L2", body: { id: "L2", name: "둘" } },
    ]);
    expect(first).toEqual(second);
    expect(first[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("F4: 내보내기에 updatedAt을 채우고 프로토타입 키·중복 (kind,id)·그리기 409 병합을 처리한다", async () => {
    const api = new FakeDocumentApi();
    api.seed("layouts", "L1", { id: "L1", name: "기본", sync: {}, windows: [], placement: {} }, 1);
    api.seed(
      "drawings",
      "005930",
      {
        items: {
          d1: { id: "d1", symbol: "005930", tool: "trendline", revision: 2 },
        },
      },
      2,
    );
    api.seed("strategies", "S1", { id: "S1", name: "전략", source: "pass" }, 1);
    api.seed("similar_patterns", "P1", { id: "P1", name: "패턴" }, 1);
    api.seed("custom_indicators", "C1", { id: "C1", name: "지표", source: "", look: { place: null, plots: [] } }, 1);

    const exported = await exportBundle({ fetcher: api.fetch });
    for (const kind of ["layout", "drawing", "strategy", "similar_pattern", "custom_indicator"]) {
      const doc = exported.bundle.documents.find((entry) => entry.kind === kind);
      expect(typeof (doc?.body as Record<string, unknown> | undefined)?.updatedAt).toBe("number");
    }

    const protoBundle: SetupBundle = {
      version: 1,
      documents: [
        { kind: "drawing", id: "toString", revision: 1, deleted: false, body: { id: "toString", symbol: "005930", tool: "hline" } },
      ],
    };
    const protoPreview = await inspectImport(parseBundleText(JSON.stringify(protoBundle)), { fetcher: api.fetch });
    expect(protoPreview.kinds[0]?.overlapCount).toBe(0);

    const dupBundle: SetupBundle = {
      version: 1,
      documents: [
        { kind: "layout", id: "L1", revision: 1, deleted: false, body: { id: "L1", name: "하나" } },
        { kind: "layout", id: "L1", revision: 2, deleted: false, body: { id: "L1", name: "둘" } },
      ],
    };
    expect(() => parseBundleText(JSON.stringify(dupBundle))).toThrow(BundleError);

    const conflictApi = new FakeDocumentApi();
    conflictApi.seed(
      "drawings",
      "005930",
      {
        items: { existing: { id: "existing", symbol: "005930", tool: "rect", revision: 1 } },
      },
      1,
    );
    const importBundle: SetupBundle = {
      version: 1,
      documents: [
        { kind: "drawing", id: "incoming", revision: 1, deleted: false, body: { id: "incoming", symbol: "005930", tool: "trendline" } },
      ],
    };
    const conflictPreview = await inspectImport(parseBundleText(JSON.stringify(importBundle)), { fetcher: conflictApi.fetch });
    conflictApi.seed(
      "drawings",
      "005930",
      {
        items: {
          existing: { id: "existing", symbol: "005930", tool: "rect", revision: 1 },
          concurrent: { id: "concurrent", symbol: "005930", tool: "fib", revision: 2 },
        },
      },
      2,
    );
    const conflictResult = await executeImport(conflictPreview, { ...defaultOverlapPolicies(), drawings: "overwrite" }, {
      fetcher: conflictApi.fetch,
      sleep: async () => {},
      writeIntervalMs: 0,
    });
    expect(conflictResult.failures).toEqual([]);
    expect(Object.keys((conflictApi.stored.get("drawings/005930")?.body as { items: Record<string, unknown> }).items).sort()).toEqual([
      "concurrent",
      "existing",
      "incoming",
    ]);
  });

  test("문서 일괄 읽기는 retryAt이 있는 429를 재시도하고 3번 연속이면 BundleError를 던지며 abort 시 중단한다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW_MS });
    vi.spyOn(Math, "random").mockReturnValue(0);
    useServerClock.setState({ serverTimeOrigin: null });
    try {
      const api = new FakeDocumentApi();
      api.seed("watchlists", "main", { lists: [], revision: 1 });
      let firstKindCalls = 0;
      const retryFetcher: typeof fetch = async (input, init) => {
        if (String(input).includes("/watchlists/")) {
          firstKindCalls += 1;
          if (firstKindCalls === 1) {
            return Response.json(
              { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 1 },
              { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
            );
          }
        }
        return api.fetch(input, init);
      };
      const pending = readAllAccountDocuments({ fetcher: retryFetcher });
      await vi.advanceTimersByTimeAsync(1_000);
      const snapshot = await pending;
      expect(snapshot.byKind.get("watchlists")?.has("main")).toBe(true);
      expect(firstKindCalls).toBe(2);

      let failCalls = 0;
      const failFetcher: typeof fetch = async (input, init) => {
        if (String(input).includes("/watchlists/")) {
          failCalls += 1;
          return Response.json(
            { code: "rate_limited", message: "한도 초과", retryAt: Math.floor(Date.now() / 1000) + 1 },
            { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
          );
        }
        return api.fetch(input, init);
      };
      const failing = readAllAccountDocuments({ fetcher: failFetcher });
      const caught = failing.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5_000);
      const err = await caught;
      expect(err).toBeInstanceOf(BundleError);
      expect(err).toMatchObject({ kind: "network", message: "한도 초과" });
      expect(failCalls).toBe(3);

      let abortCalls = 0;
      const controller = new AbortController();
      const abortFetcher: typeof fetch = async (input, init) => {
        if (String(input).includes("/watchlists/")) {
          abortCalls += 1;
          return Response.json(
            { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 10 },
            { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
          );
        }
        return api.fetch(input, init);
      };
      const aborting = readAllAccountDocuments({ fetcher: abortFetcher, signal: controller.signal });
      const abortCaught = aborting.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await expect(abortCaught).resolves.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(abortCalls).toBe(1);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      useServerClock.setState({ serverTimeOrigin: null });
    }
  });
});
