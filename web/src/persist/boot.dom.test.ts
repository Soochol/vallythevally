// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_WATCHLISTS, FIRST_WATCHLIST_ID, WATCHLISTS_VERSION } from "../lib/watchlist";
import { stubFetch } from "../test/domHarness";
import { DEFAULT_LAYOUT } from "../stores/layout";
import { usePersistStore } from "../stores/persist";
import "./boot";

const DIRTY_LAYOUT = {
  id: DEFAULT_LAYOUT.id,
  name: DEFAULT_LAYOUT.name,
  sync: DEFAULT_LAYOUT.sync,
  windows: [
    { id: "cell-0", link: null, kind: "chart", symbol: "IDX:001", venue: null, period: "D", chartSettings: { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } },
    { id: "watchlist", link: null, kind: "watchlist" },
    { id: "screener", link: null, kind: "screener" },
  ],
  placement: {},
  updatedAt: 0,
  revision: 0,
};

const DIRTY_WATCHLISTS = {
  lists: [{ id: FIRST_WATCHLIST_ID, name: "기본", symbols: [], groups: [] }],
  revision: 0,
};

const CURRENT_WATCHLISTS = { lists: DEFAULT_WATCHLISTS, revision: 0, version: WATCHLISTS_VERSION };

function stubRestoreEndpoints(delayWatchlists?: Promise<void>, watchlists: object = DIRTY_WATCHLISTS) {
  return stubFetch(async ({ method, pathname }) => {
    if (method === "GET" && pathname === "/api/ui-state") {
      return { body: { lastLayoutId: DEFAULT_LAYOUT.id, theme: "dark", revision: 0 } };
    }
    if (method === "GET" && pathname === "/api/watchlists") {
      if (delayWatchlists) await delayWatchlists;
      return { body: watchlists };
    }
    if (method === "GET" && pathname === "/api/layouts") {
      return { body: [{ id: DEFAULT_LAYOUT.id, name: DEFAULT_LAYOUT.name, updatedAt: 0 }] };
    }
    if (method === "GET" && pathname === `/api/layouts/${DEFAULT_LAYOUT.id}`) {
      return { body: DIRTY_LAYOUT };
    }
    if (method === "PUT") return { body: { ok: true } };
    return { status: 404, body: {} };
  });
}

function hideDocument() {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  usePersistStore.setState({ phase: { kind: "restoring" } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("suspendSetup은 대기 중인 watchlist 즉시 저장과 hidden flush PUT을 모두 막는다", async () => {
  const fetch = stubRestoreEndpoints();
  const { boot, suspendSetup } = await import("./boot");

  await boot();
  suspendSetup();
  hideDocument();
  await vi.advanceTimersByTimeAsync(2_000);

  const puts = fetch.calls.filter((call) => call.method === "PUT");
  expect(puts).toEqual([]);
});

test("관심종목을 고치지 않으면 부팅한 뒤에도 관심종목 저장 요청을 보내지 않는다", async () => {
  const fetch = stubRestoreEndpoints(undefined, CURRENT_WATCHLISTS);
  const { boot, suspendSetup } = await import("./boot");
  const { usePersistStore: persistStore } = await import("../stores/persist");

  await boot();
  expect(persistStore.getState().phase).toEqual({ kind: "ready" });
  await vi.advanceTimersByTimeAsync(10_000);
  hideDocument();
  await vi.advanceTimersByTimeAsync(2_000);
  suspendSetup();

  expect(fetch.calls.filter((call) => call.method === "GET" && call.pathname === "/api/watchlists")).toHaveLength(1);
  expect(fetch.calls.filter((call) => call.method === "PUT" && call.pathname === "/api/watchlists")).toEqual([]);
});

test("복원 도중 suspendSetup이 불리면 복원이 끝난 뒤에도 autosave나 PUT을 시작하지 않는다", async () => {
  let resolveWatchlists!: () => void;
  const fetch = stubRestoreEndpoints(
    new Promise<void>((resolve) => {
      resolveWatchlists = resolve;
    }),
  );
  const { boot, suspendSetup } = await import("./boot");

  const booting = boot();
  await vi.advanceTimersByTimeAsync(0);
  suspendSetup();
  resolveWatchlists();
  await booting;
  hideDocument();
  await vi.advanceTimersByTimeAsync(2_000);

  expect(usePersistStore.getState().phase).toEqual({ kind: "restoring" });
  expect(fetch.calls.filter((call) => call.method === "PUT")).toEqual([]);
});

test("boot는 복원 GET이 retryAt이 있는 429를 받으면 오프라인 전환 없이 재시도해 성공한다", async () => {
  vi.setSystemTime(1_800_000_000_000);
  vi.spyOn(Math, "random").mockReturnValue(0);
  const nowSec = Math.floor(Date.now() / 1000);
  let uiCalls = 0;
  stubFetch(async ({ method, pathname }) => {
    if (method === "GET" && pathname === "/api/ui-state") {
      uiCalls += 1;
      if (uiCalls === 1) return { status: 429, body: { code: "rate_limited", message: "잠시 뒤", retryAt: nowSec + 1 } };
      return { body: { lastLayoutId: DEFAULT_LAYOUT.id, theme: "dark", revision: 0 } };
    }
    if (method === "GET" && pathname === "/api/watchlists") return { body: DIRTY_WATCHLISTS };
    if (method === "GET" && pathname === "/api/layouts") return { body: [{ id: DEFAULT_LAYOUT.id, name: DEFAULT_LAYOUT.name, updatedAt: 0 }] };
    if (method === "GET" && pathname === `/api/layouts/${DEFAULT_LAYOUT.id}`) return { body: DIRTY_LAYOUT };
    if (method === "PUT") return { body: { ok: true } };
    return { status: 404, body: {} };
  });
  const { boot, suspendSetup } = await import("./boot");
  const { usePersistStore: persistStore } = await import("../stores/persist");
  persistStore.setState({ phase: { kind: "restoring" } });

  const booting = boot();
  await vi.advanceTimersByTimeAsync(100);
  expect(uiCalls).toBe(1);
  expect(persistStore.getState().phase).toEqual({ kind: "restoring" });

  await vi.advanceTimersByTimeAsync(1_000);
  await booting;
  expect(uiCalls).toBe(2);
  expect(persistStore.getState().phase).toEqual({ kind: "ready" });
  suspendSetup();
});

test("boot는 3번 연속 429면 오프라인 상태로 전환한다", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let uiCalls = 0;
  stubFetch(async ({ method, pathname }) => {
    if (method === "GET" && pathname === "/api/ui-state") {
      uiCalls += 1;
      return { status: 429, body: { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 1 } };
    }
    if (method === "GET" && pathname === "/api/watchlists") return { body: DIRTY_WATCHLISTS };
    if (method === "GET" && pathname === "/api/layouts") return { body: [{ id: DEFAULT_LAYOUT.id, name: DEFAULT_LAYOUT.name, updatedAt: 0 }] };
    if (method === "GET" && pathname === `/api/layouts/${DEFAULT_LAYOUT.id}`) return { body: DIRTY_LAYOUT };
    return { status: 404, body: {} };
  });
  const { boot } = await import("./boot");
  const { usePersistStore: persistStore } = await import("../stores/persist");
  persistStore.setState({ phase: { kind: "restoring" } });

  const booting = boot();
  await vi.advanceTimersByTimeAsync(5_000);
  await booting;
  expect(uiCalls).toBe(3);
  expect(persistStore.getState().phase.kind).toBe("offline");
});

test("재시도 대기 중 suspendSetup이 불리면 대기를 중단하고 오프라인으로 바꾸지 않는다", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  let uiCalls = 0;
  stubFetch(async ({ method, pathname }) => {
    if (method === "GET" && pathname === "/api/ui-state") {
      uiCalls += 1;
      return { status: 429, body: { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 10 } };
    }
    if (method === "GET" && pathname === "/api/watchlists") return { body: DIRTY_WATCHLISTS };
    if (method === "GET" && pathname === "/api/layouts") return { body: [{ id: DEFAULT_LAYOUT.id, name: DEFAULT_LAYOUT.name, updatedAt: 0 }] };
    if (method === "GET" && pathname === `/api/layouts/${DEFAULT_LAYOUT.id}`) return { body: DIRTY_LAYOUT };
    return { status: 404, body: {} };
  });
  const { boot, suspendSetup } = await import("./boot");
  const { usePersistStore: persistStore } = await import("../stores/persist");
  persistStore.setState({ phase: { kind: "restoring" } });

  const booting = boot();
  await vi.advanceTimersByTimeAsync(100);
  expect(uiCalls).toBe(1);
  suspendSetup();
  await booting;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(uiCalls).toBe(1);
  expect(persistStore.getState().phase).toEqual({ kind: "restoring" });
});
