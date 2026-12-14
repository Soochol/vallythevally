// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FIRST_WATCHLIST_ID } from "../lib/watchlist";
import { stubFetch } from "../test/domHarness";
import { DEFAULT_LAYOUT } from "../stores/layout";
import { usePersistStore } from "../stores/persist";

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

function stubRestoreEndpoints(delayWatchlists?: Promise<void>) {
  return stubFetch(async ({ method, pathname }) => {
    if (method === "GET" && pathname === "/api/ui-state") {
      return { body: { lastLayoutId: DEFAULT_LAYOUT.id, theme: "dark", revision: 0 } };
    }
    if (method === "GET" && pathname === "/api/watchlists") {
      if (delayWatchlists) await delayWatchlists;
      return { body: DIRTY_WATCHLISTS };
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
