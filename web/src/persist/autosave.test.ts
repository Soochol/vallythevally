import type { Layout } from "../api/generated/Layout";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { windowId, type WindowId } from "../layout/kinds";
import type { Rect } from "../layout/placement";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../stores/layout";
import { usePersistStore } from "../stores/persist";
import { useUiStore } from "../stores/ui";
import { useWatchlistStore } from "../stores/watchlist";
import { type Autosave, commitWatchlist, RECENT_CLEARED, startAutosave } from "./autosave";
import { createLayoutReceipt, type LayoutReceiptRecorder, type ReceiptChange } from "./layoutReceipt";
import { PAYLOAD_LIMIT_BYTES } from "./bytes";
import { ApiRequestError } from "../api/http";
import { restore } from "./restore";
import { DEFAULT_UI_PREFS, toUiState } from "./uiState";
import { FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID, MAX_WATCHLIST_NAME } from "../lib/watchlist";
import { toWireWindow } from "./windowStates";

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const [CHART, ...OTHER_WINDOWS] = DEFAULT_LAYOUT.windows;
const firstList = (symbols: string[]) => ({
  id: FIRST_WATCHLIST_ID,
  name: "기본",
  symbols,
  groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: [...symbols] }],
});

let autosave: Autosave;
let puts: { path: string; body: unknown; keepalive: boolean }[];
let toasts: string[];
let receipt: LayoutReceiptRecorder;
const holds = (id: string) => receipt.holds(DEFAULT_LAYOUT.id, id);

beforeEach(() => {
  vi.useFakeTimers();
  puts = [];
  toasts = [];
  receipt = createLayoutReceipt();
  usePersistStore.setState({ phase: { kind: "ready" }, saves: { layout: { kind: "idle" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } } });
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, lastLayoutId: DEFAULT_LAYOUT.id, recentSymbols: ["005930"] }, { phone: 1 });
  useWatchlistStore.getState().load([firstList(["005930"])]);
  autosave = startAutosave({
    put: async (path, json, { keepalive }) => {
      puts.push({ path, body: JSON.parse(json), keepalive });
    },
    toast: (t) => toasts.push(t),
    revisions: { layout: 0, ui: 0, watchlist: 0 },
    unsaved: () => undefined,
    receipt,
  });
});

afterEach(() => {
  autosave.stop();
  vi.useRealTimers();
});

test("복원한 값을 싣기만 하면 아무것도 보내지 않는다", async () => {
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  useUiStore.getState().pushRecent("005930");
  useLayoutStore.getState().setPeriod(CELL, "D");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(puts).toEqual([]);
});

test("레이아웃 편집은 시간이 지나거나 flush해도 자동 저장하지 않고 명시 save() 한 번에 PUT한다", async () => {
  useLayoutStore.getState().setPeriod(CELL, "W");
  useLayoutStore.getState().setStyle(CELL, "line");
  await vi.advanceTimersByTimeAsync(60_000);
  autosave.flush();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(puts).toEqual([]);
  expect(useLayoutStore.getState().dirty).toBe(true);

  const saved = await autosave.savers.layout.save();
  expect(saved.kind).toBe("saved");
  expect(puts).toHaveLength(1);
  expect(puts[0]!.path).toBe(`/api/layouts/${DEFAULT_LAYOUT.id}`);
  expect(puts[0]!.body).toEqual({
    id: DEFAULT_LAYOUT.id,
    name: DEFAULT_LAYOUT.name,
    sync: DEFAULT_LAYOUT.sync,
    windows: [{ ...CHART, venue: "combined", period: "W", chartSettings: { ...chartWindows(DEFAULT_LAYOUT)[0]!.chartSettings, style: "line" } }, ...OTHER_WINDOWS],
    placement: { v: 1, dock: null, canvas: null },
    revision: expect.any(Number),
  });
  expect(puts[0]!.body).not.toHaveProperty("updatedAt");
  expect(usePersistStore.getState().saves.layout.kind).toBe("saved");
  expect(useLayoutStore.getState().dirty).toBe(false);

  const second = await autosave.savers.layout.save();
  expect(second).toEqual({ kind: "noop" });
  expect(puts).toHaveLength(1);
});

test("차트 창을 더하거나 닫아도 자동 저장하지 않고 save()할 때 보낸다", async () => {
  useLayoutStore.getState().showWindow("themes");
  useLayoutStore.getState().closeWindow(windowId("screener"));
  const id = useLayoutStore.getState().addChart(CELL, null)!;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(puts).toEqual([]);

  const result = await autosave.savers.layout.save();
  expect(result.kind).toBe("saved");
  expect(puts).toHaveLength(1);
  expect((puts[0]!.body as { windows: { id: string }[] }).windows.map((w) => w.id)).toContain(id);
});

test("서버가 더 새 판이면 save()가 conflict를 돌려주고 force: true면 최신 revision 다음으로 덮어쓴다", async () => {
  autosave.stop();
  const serverVersion: Layout = {
    ...DEFAULT_LAYOUT,
    windows: DEFAULT_LAYOUT.windows.map(toWireWindow),
    name: "서버 판",
    revision: 50,
    updatedAt: 500,
  };
  autosave = startAutosave({
    put: async (path, json, { keepalive }) => {
      puts.push({ path, body: JSON.parse(json), keepalive });
    },
    getLayout: async () => serverVersion,
    toast: (t) => toasts.push(t),
    revisions: { layout: 10, ui: 0, watchlist: 0 },
    layoutMeta: { baseRevision: 10, serverRevision: 10, savedAt: 1000, serverCharts: [CELL] },
    unsaved: () => undefined,
    receipt,
  });

  useLayoutStore.getState().setStyle(CELL, "line");
  const conflict = await autosave.savers.layout.save();
  expect(conflict).toEqual({ kind: "conflict", server: serverVersion });
  expect(puts).toEqual([]);
  expect(useLayoutStore.getState().dirty).toBe(true);
  expect(usePersistStore.getState().saves.layout).toEqual({ kind: "idle" });

  const forced = await autosave.savers.layout.save({ force: true });
  expect(forced.kind).toBe("saved");
  expect(puts).toHaveLength(1);
  expect((puts[0]!.body as { revision: number }).revision).toBeGreaterThan(50);
  expect(useLayoutStore.getState().dirty).toBe(false);
});

test("getLayout을 기다리는 동안 들어온 편집은 PUT이 끝나도 dirty와 새 초안을 유지한다", async () => {
  autosave.stop();
  let resolveGet!: (layout: Layout) => void;
  const serverVersion: Layout = {
    ...DEFAULT_LAYOUT,
    windows: DEFAULT_LAYOUT.windows.map(toWireWindow),
    revision: 10,
    updatedAt: 100,
  };
  const drafts = new Map<string, { layoutId: string; baseRevision: number; body: string; dirty: boolean; updatedAt: number }>();
  autosave = startAutosave({
    put: async (path, json, { keepalive }) => {
      puts.push({ path, body: JSON.parse(json), keepalive });
    },
    getLayout: () => new Promise<Layout>((resolve) => { resolveGet = resolve; }),
    toast: () => {},
    revisions: { layout: 10, ui: 0, watchlist: 0 },
    layoutMeta: { baseRevision: 10, serverRevision: 10, savedAt: 1000, serverCharts: [CELL] },
    layoutDraft: {
      write: (draft) => { drafts.set(draft.layoutId, draft); return true; },
      clear: (layoutId) => drafts.delete(layoutId),
    },
    receipt,
  });

  useLayoutStore.getState().setStyle(CELL, "line");
  const saving = autosave.savers.layout.save();
  await vi.advanceTimersByTimeAsync(0);
  expect(puts).toEqual([]);

  useLayoutStore.getState().setStyle(CELL, "bar");
  resolveGet(serverVersion);
  const result = await saving;

  expect(result.kind).toBe("saved");
  expect(puts).toHaveLength(1);
  expect((puts[0]!.body as { windows: { chartSettings: { style: string } }[] }).windows[0]!.chartSettings.style).toBe("line");
  const state = useLayoutStore.getState();
  expect(state.dirty).toBe(true);
  expect(state.hasDraft).toBe(true);
  expect(chartWindows(state.savedLayout)[0]!.chartSettings.style).toBe("line");
  expect(chartWindows(state.layout)[0]!.chartSettings.style).toBe("bar");
  const keptDraft = drafts.get(DEFAULT_LAYOUT.id);
  expect(keptDraft).toBeDefined();
  expect(keptDraft!.dirty).toBe(true);
  expect(keptDraft!.baseRevision).toBe((puts[0]!.body as { revision: number }).revision);
  expect((JSON.parse(keptDraft!.body) as { windows: { chartSettings: { style: string } }[] }).windows[0]!.chartSettings.style).toBe("bar");
});

test("PUT이 stale_revision으로 거절되면 서버 판을 읽어 conflict를 돌려준다", async () => {
  autosave.stop();
  let getCount = 0;
  const oldServer: Layout = { ...DEFAULT_LAYOUT, windows: DEFAULT_LAYOUT.windows.map(toWireWindow), revision: 10, updatedAt: 100 };
  const newerServer: Layout = { ...oldServer, name: "다른 기기", revision: 99, updatedAt: 999 };
  autosave = startAutosave({
    put: async () => { throw new ApiRequestError("stale_revision", "더 새 판"); },
    getLayout: async () => (++getCount === 1 ? oldServer : newerServer),
    toast: () => {},
    revisions: { layout: 10, ui: 0, watchlist: 0 },
    layoutMeta: { baseRevision: 10, serverRevision: 10, savedAt: null, serverCharts: [CELL] },
    unsaved: () => undefined,
    receipt,
  });

  useLayoutStore.getState().setStyle(CELL, "line");
  const result = await autosave.savers.layout.save();
  expect(result).toEqual({ kind: "conflict", server: newerServer });
  expect(useLayoutStore.getState().dirty).toBe(true);
});

test("서버가 가진 차트 창은 보낸 레이아웃이 성공한 뒤에 바뀌고, 보내는 중인 본문에 없는 창은 서버에 없을 수 있다", async () => {
  autosave.stop();
  let finish = () => {};
  autosave = startAutosave({
    put: (path, json, { keepalive }) => { puts.push({ path, body: JSON.parse(json), keepalive }); return new Promise<void>((resolve) => { finish = resolve; }); },
    toast: (t) => toasts.push(t),
    revisions: { layout: 0, ui: 0, watchlist: 0 },
    serverCharts: [CELL],
    unsaved: () => undefined,
    receipt,
  });
  expect(holds(CELL)).toBe(false);
  const id = useLayoutStore.getState().addChart(CELL, null)!;
  expect(holds(id)).toBe(true);
  const firstSave = autosave.savers.layout.save();
  expect(puts).toHaveLength(1);
  expect(holds(id)).toBe(true);
  finish();
  await firstSave;
  expect(holds(id)).toBe(false);
  useLayoutStore.getState().closeWindow(id);
  const secondSave = autosave.savers.layout.save();
  finish();
  await secondSave;
  expect(puts).toHaveLength(2);
  expect(holds(id)).toBe(true);
  expect(holds(CELL)).toBe(false);
});

test("결과를 모르는 레이아웃 저장 뒤에는 보낸 본문에 없던 차트 창도 서버에 없을 수 있고, stale이면 모두 모른다", async () => {
  autosave.stop();
  const second = windowId("second");
  const layout = useLayoutStore.getState().layout;
  useLayoutStore.getState().load({ ...layout, windows: [...layout.windows, { ...chartWindows(layout)[0]!, id: second }] });
  let reply: () => Promise<void> = async () => { throw new TypeError("connection reset"); };
  autosave = startAutosave({
    put: (path, json, { keepalive }) => { puts.push({ path, body: JSON.parse(json), keepalive }); return reply(); },
    toast: (t) => toasts.push(t),
    revisions: { layout: 0, ui: 0, watchlist: 0 },
    serverCharts: [CELL, second],
    unsaved: () => undefined,
    receipt,
  });
  expect(holds(second)).toBe(false);
  useLayoutStore.getState().closeWindow(second);
  await autosave.savers.layout.save();
  expect(puts).toHaveLength(1);
  useLayoutStore.getState().load({ ...layout, windows: [...layout.windows, { ...chartWindows(layout)[0]!, id: second }] });
  expect(holds(second)).toBe(true);
  expect(holds(CELL)).toBe(false);
  reply = async () => { throw new ApiRequestError("stale_revision", "더 새 편집"); };
  useLayoutStore.getState().setStyle(CELL, "line");
  await autosave.savers.layout.save();
  expect(holds(CELL)).toBe(true);
});

test("표시 뒤에 보낸 레이아웃 본문에 차트 창이 빠졌는지 알려 준다", async () => {
  const id = useLayoutStore.getState().addChart(CELL, null)!;
  await autosave.savers.layout.save();
  const mark = receipt.mark();
  expect(receipt.droppedSince(id, mark)).toBe(false);
  useLayoutStore.getState().closeWindow(id);
  await autosave.savers.layout.save();
  expect(receipt.droppedSince(id, mark)).toBe(true);
  expect(receipt.droppedSince(CELL, mark)).toBe(false);
  expect(receipt.droppedSince(id, receipt.mark())).toBe(false);
});

test("레이아웃 저장이 실패하면 자동 재시도하지 않고 확인 port가 실패를 알리며 다시 저장되면 풀린다", async () => {
  autosave.stop();
  let reply: () => Promise<void> = async () => { throw new ApiRequestError("bad_request", "거절"); };
  autosave = startAutosave({
    put: (path, json, { keepalive }) => { puts.push({ path, body: JSON.parse(json), keepalive }); return reply(); },
    toast: (t) => toasts.push(t),
    revisions: { layout: 0, ui: 0, watchlist: 0 },
    serverCharts: [CELL],
    unsaved: () => undefined,
    receipt,
  });
  const changes: ReceiptChange[] = [];
  receipt.subscribe((change) => changes.push(change));
  useLayoutStore.getState().setStyle(CELL, "line");
  const failed = await autosave.savers.layout.save();
  expect(failed.kind).toBe("failed");
  expect(usePersistStore.getState().saves.layout.kind).toBe("failed");
  expect(receipt.failed()).toBe(true);
  expect(changes).toContain("changed");
  await vi.advanceTimersByTimeAsync(120_000);
  autosave.retry();
  await vi.advanceTimersByTimeAsync(0);
  expect(puts).toHaveLength(1);
  reply = async () => {};
  const recovered = await autosave.savers.layout.save();
  expect(recovered.kind).toBe("saved");
  expect(receipt.failed()).toBe(false);
  expect(changes.at(-1)).toBe("saved");
});

test("확인 port는 지금 레이아웃의 차트 창을 알려 주고 다른 레이아웃의 칸은 기다리게 하지 않는다", () => {
  expect(receipt.current()).toEqual({ id: DEFAULT_LAYOUT.id, charts: new Set([CELL]) });
  expect(receipt.holds("other", "anything")).toBe(false);
});

test("자동 저장이 멈추면 확인 port는 모든 칸 드로잉을 기다리게 한다", () => {
  const changes: ReceiptChange[] = [];
  receipt.subscribe((change) => changes.push(change));
  autosave.stop();
  expect(receipt.current()).toBeNull();
  expect(receipt.holds("other", CELL)).toBe(true);
  expect(changes).toEqual(["changed"]);
});

test("UI 설정을 바꾸면 모르는 키와 함께 UiState를 보낸다", async () => {
  useUiStore.getState().setBookReplay(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(puts).toEqual([
    {
      path: "/api/ui-state",
      body: {
        phone: 1,
        lastLayoutId: DEFAULT_LAYOUT.id,
        theme: "dark",
        recentSymbols: ["005930"],
        watchColumns: ["price", "changeRate"],
        drawing: DEFAULT_UI_PREFS.drawing,
        lastMinute: "3m",
        placementMode: "canvas",
        venue: "combined",
        orderSettings: DEFAULT_UI_PREFS.orderSettings,
        orderEntries: {},
        hotkeys: {},
        bookReplay: true,
        replayFutureBars: "dim",
        brokers: DEFAULT_UI_PREFS.brokers,
        chartPeriodTemplates: {},
        tradeHighlight: DEFAULT_UI_PREFS.tradeHighlight,
        tradesMinWon: 0,
        whaleMinWon: 50_000_000,
        keepDateOnPeriodChange: false,
        crosshairSync: DEFAULT_UI_PREFS.crosshairSync,
        helpTips: true, releaseNews: true, journalRules: [], journalTags: null,
        sounds: DEFAULT_UI_PREFS.sounds,
        revision: expect.any(Number),
      },
      keepalive: false,
    },
  ]);
});

test("관심종목은 바꾸자마자 보낸다", async () => {
  useWatchlistStore.getState().addAll(FIRST_WATCHLIST_ID, ["000660"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(puts).toEqual([
    { path: "/api/watchlists", body: { lists: [firstList(["005930", "000660"])], version: 3, revision: expect.any(Number) }, keepalive: false },
  ]);
});

test("조건부 저장 승인은 자동 저장을 유발하지 않고 다음 로컬 편집은 승인 revision보다 새 값으로 보낸다", async () => {
  const latest = Date.now() + 100_000;
  const lists = [firstList(["005930", "086520"])];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({ lists, revision: latest })));
  try {
    expect(await commitWatchlist({ next: (server) => ({ lists: [...server.lists] }), still: () => true })).toBe("committed");
  } finally {
    vi.unstubAllGlobals();
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(puts).toEqual([{ path: "/api/watchlists", body: { lists, version: 3, revision: latest + 1 }, keepalive: false }]);
  expect(useWatchlistStore.getState().revision).toBe(latest + 1);
  expect(usePersistStore.getState().saves.watchlist.kind).toBe("saved");
  useWatchlistStore.getState().addAll(FIRST_WATCHLIST_ID, ["000660"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(puts).toHaveLength(2);
  expect(puts[1]!.body).toMatchObject({ revision: latest + 2, lists: [firstList(["005930", "086520", "000660"])] });
});

test("조건부 저장은 관심종목 조회가 retryAt이 있는 429면 재시도해 커밋하고 3번 연속이면 실패한다", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const latest = Date.now() + 100_000;
  const lists = [firstList(["005930", "086520"])];
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) {
        return Response.json(
          { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 1 },
          { status: 429 },
        );
      }
      return Response.json({ lists, revision: latest });
    }),
  );
  try {
    const pending = commitWatchlist({ next: (server) => ({ lists: [...server.lists] }), still: () => true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toBe("committed");
    expect(calls).toBe(2);

    let failCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        failCalls += 1;
        return Response.json(
          { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 1 },
          { status: 429 },
        );
      }),
    );
    const failing = commitWatchlist({ next: (server) => ({ lists: [...server.lists] }), still: () => true });
    const caught = failing.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await caught).toBeInstanceOf(ApiRequestError);
    expect(failCalls).toBe(3);
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

test("자동 저장이 멈춘 뒤의 관심종목 조건부 저장은 보내지 않고 reject한다", async () => {
  autosave.stop();
  await expect(commitWatchlist({ next: (server) => server, still: () => true })).rejects.toThrow();
  expect(puts).toEqual([]);
});

test("메모를 만들고 종목을 옮기면 관심종목 전체를 한 본문으로 보낸다", async () => {
  const store = useWatchlistStore.getState();
  store.setDraftMemo("G2");
  store.moveToNewMemo(FIRST_WATCHLIST_ID, { code: "005930", groupId: FIRST_WATCH_GROUP_ID }, "G2");
  store.editMemo(FIRST_WATCHLIST_ID, "G2", { name: "반도체", icon: "star", color: "#6D4EBF", opacity: 45, effect: "fade" });
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(puts.at(-1)!.body).toEqual({
    lists: [
      { ...firstList(["005930"]), groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: [] }, { id: "G2", name: "반도체", icon: "star", color: "#6D4EBF", opacity: 45, effect: "fade", symbols: ["005930"] }] },
    ],
    revision: expect.any(Number),
    version: 3,
  });
});

test("옛 한 목록 한도(64KB)에 들던 종목을 가장 긴 감싸개로 감싸도 순서 변경을 보낸다", async () => {
  const legacyBytes = (symbols: string[]) => JSON.stringify({ symbols, revision: Number.MAX_SAFE_INTEGER }).length;
  const listOf = (length: number) => Array.from({ length }, (_, index) => String(100_000 + index));
  const bytesPerCode = legacyBytes(listOf(2)) - legacyBytes(listOf(1));
  const codes = listOf(1 + Math.floor((PAYLOAD_LIMIT_BYTES - legacyBytes(listOf(1))) / bytesPerCode));
  expect(legacyBytes(codes)).toBeLessThanOrEqual(PAYLOAD_LIMIT_BYTES);
  expect(legacyBytes(listOf(codes.length + 1))).toBeGreaterThan(PAYLOAD_LIMIT_BYTES);
  expect(codes.length).toBeGreaterThanOrEqual(7_274);
  const list = { id: "0".repeat(64), name: "𝄞".repeat(MAX_WATCHLIST_NAME), symbols: codes, groups: [{ id: "g-0", name: "기본", symbols: [...codes] }] };
  useWatchlistStore.getState().load([list]);
  useWatchlistStore.getState().move(list.id, { code: codes[1]!, groupId: "g-0" }, 0);
  await vi.advanceTimersByTimeAsync(0);
  expect(usePersistStore.getState().saves.watchlist).not.toEqual({ kind: "failed", reason: "too_large" });
  expect(puts.at(-1)!.body).toEqual({
    lists: [{ ...list, groups: [{ id: "g-0", name: "기본", symbols: [codes[1], codes[0], ...codes.slice(2)] }] }],
    revision: expect.any(Number),
    version: 3,
  });
});

test("UiState가 64KB를 넘으면 최근 본 종목을 지우고 한 번 다시 보낸다", async () => {
  const prefs = { ...DEFAULT_UI_PREFS, lastLayoutId: DEFAULT_LAYOUT.id };
  const base = JSON.stringify({ ...toUiState({ ...prefs, bookReplay: true }, { blob: "" }), revision: Number.MAX_SAFE_INTEGER }).length;
  const blob = "x".repeat(PAYLOAD_LIMIT_BYTES - base);
  useUiStore.getState().load({ ...prefs, recentSymbols: ["005930", "000660"] }, { blob });
  useUiStore.getState().setBookReplay(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(toasts).toEqual([RECENT_CLEARED]);
  expect(puts).toHaveLength(1);
  expect(puts[0]!.body).toMatchObject({ recentSymbols: [], bookReplay: true });
  expect(useUiStore.getState().prefs.recentSymbols).toEqual([]);
});

test("줄여도 64KB를 넘으면 보내지 않고 실패로 남는다", async () => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, recentSymbols: ["005930"] }, { blob: "x".repeat(PAYLOAD_LIMIT_BYTES) });
  useUiStore.getState().setBookReplay(true);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(puts).toEqual([]);
  expect(usePersistStore.getState().saves.ui).toEqual({ kind: "failed", reason: "too_large" });
});

test("chartSettings가 64KB를 넘으면 레이아웃을 보내지 않는다", async () => {
  const chart = chartWindows(DEFAULT_LAYOUT)[0]!;
  const big = { ...chart.chartSettings, compare: Array.from({ length: 8000 }, (_, i) => String(i).padStart(6, "0")) };
  useLayoutStore.getState().load({ ...DEFAULT_LAYOUT, windows: [{ ...chart, chartSettings: big }, ...OTHER_WINDOWS] });
  useLayoutStore.getState().setStyle(CELL, "line");
  const result = await autosave.savers.layout.save();
  expect(result.kind).toBe("failed");
  expect(puts).toEqual([]);
  expect(usePersistStore.getState().saves.layout).toEqual({ kind: "failed", reason: "too_large" });
});

test("placement가 64KB를 넘으면 레이아웃을 보내지 않는다", async () => {
  const order = Array.from({ length: 3000 }, (_, i) => windowId(`window-${i}`));
  const rects = Object.fromEntries(order.map((id) => [id, { x: 0.125, y: 0.25, w: 0.5, h: 0.5 }])) as Record<WindowId, Rect>;
  useLayoutStore.getState().load({ ...DEFAULT_LAYOUT, placement: { v: 1, dock: null, canvas: { rects, order } } });
  useLayoutStore.getState().setStyle(CELL, "line");
  const result = await autosave.savers.layout.save();
  expect(result.kind).toBe("failed");
  expect(puts).toEqual([]);
  expect(usePersistStore.getState().saves.layout).toEqual({ kind: "failed", reason: "too_large" });
});

test("탭이 숨어도 flush()는 UI 설정만 keepalive로 보내고 레이아웃은 보내지 않는다", async () => {
  useLayoutStore.getState().setStyle(CELL, "line");
  useUiStore.getState().setBookReplay(true);
  autosave.flush();
  await vi.advanceTimersByTimeAsync(0);
  expect(puts.map((p) => [p.path, p.keepalive])).toEqual([["/api/ui-state", true]]);
});

test("칸마다 저장돼 있던 거래소는 저장할 때 주식 창에 combined, 지수 창에 null로 바뀐다", async () => {
  const first = chartWindows(DEFAULT_LAYOUT)[0]!;
  const stored = {
    ...DEFAULT_LAYOUT,
    windows: [{ ...first, symbol: "005930", venue: "nxt" as const }, { ...first, id: "cell-1", link: null, symbol: "IDX:001", venue: "krx" as const }, ...OTHER_WINDOWS],
    updatedAt: 1,
    revision: 1,
  };
  const r = await restore({
    uiState: async () => ({ lastLayoutId: DEFAULT_LAYOUT.id, theme: "dark" }),
    layouts: async () => [],
    layout: async () => stored as unknown as Layout,
    watchlists: async () => ({ lists: [firstList([])], revision: 0 }),
    unsaved: () => null,
  });
  useLayoutStore.getState().load(r.layout);
  useLayoutStore.getState().setStyle(CELL, "line");
  await autosave.savers.layout.save();
  expect(puts).toHaveLength(1);
  expect(puts[0]!.body).toMatchObject({ windows: [{ symbol: "005930", venue: "combined" }, { symbol: "IDX:001", venue: null }, ...OTHER_WINDOWS] });
});

const stubLocalStorage = () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
};

test("옛 tape-matrix 키는 레이아웃 저장이 성공한 뒤에만 지운다", async () => {
  const key = "vally:tape-matrix:tm-old";
  const id = windowId("tm-old");
  stubLocalStorage();
  localStorage.setItem(key, JSON.stringify({ cols: "3", symbols: ["000660"] }));
  useLayoutStore.getState().load({ ...DEFAULT_LAYOUT, windows: [...DEFAULT_LAYOUT.windows, { id, link: null, kind: "tape_matrix", grid: { cols: 1, rows: 1, cells: [{ symbol: "000660" }] } }] });
  expect(localStorage.getItem(key)).not.toBeNull();
  await autosave.savers.layout.save({ allowClean: true });
  expect(puts).toHaveLength(1);
  expect(localStorage.getItem(key)).toBeNull();
  vi.unstubAllGlobals();
});

describe("옛 tape-matrix 키를 같은 창 id의 다른 레이아웃이 아직 쓰는 경우", () => {
  const key = "vally:tape-matrix:tm-shared";
  const id = windowId("tm-shared");

  const saveSharedWindow = async (otherLayoutWindows: (excludeId: string) => Promise<readonly Layout["windows"][number][]>) => {
    autosave.stop();
    autosave = startAutosave({
      put: async () => {},
      toast: () => {},
      revisions: { layout: 0, ui: 0, watchlist: 0 },
      unsaved: () => undefined,
      receipt,
      otherLayoutWindows,
    });
    stubLocalStorage();
    localStorage.setItem(key, JSON.stringify({ cols: "3", symbols: ["000660"] }));
    useLayoutStore.getState().load({ ...DEFAULT_LAYOUT, windows: [...DEFAULT_LAYOUT.windows, { id, link: null, kind: "tape_matrix", grid: { cols: 1, rows: 1, cells: [{ symbol: "000660" }] } }] });
    await autosave.savers.layout.save({ allowClean: true });
    await Promise.resolve();
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("설정 없이 같은 창 id를 가진 다른 레이아웃이 있으면 지우지 않는다", async () => {
    await saveSharedWindow(async () => [{ id, link: null, kind: "tape_matrix" } as Layout["windows"][number]]);
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  test("다른 레이아웃을 읽지 못하면 지우지 않는다", async () => {
    await saveSharedWindow(async () => { throw new Error("offline"); });
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  test("다른 레이아웃이 아직 쓰는 동안 저장을 거듭해도 다른 레이아웃은 한 번만 읽는다", async () => {
    const others = vi.fn(async () => [{ id, link: null, kind: "tape_matrix" } as Layout["windows"][number]]);
    await saveSharedWindow(others);
    for (let n = 0; n < 3; n += 1) {
      useLayoutStore.getState().rename(`이름 ${n}`);
      await autosave.savers.layout.save();
    }
    expect(others).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  test("다른 레이아웃을 읽지 못한 저장은 다음 저장에서 다시 읽어 본다", async () => {
    const others = vi.fn(async () => { throw new Error("offline"); });
    await saveSharedWindow(others);
    useLayoutStore.getState().rename("다시");
    await autosave.savers.layout.save();
    expect(others).toHaveBeenCalledTimes(2);
  });

  test("다른 레이아웃이 옛 형식 설정을 이미 저장했으면 지운다", async () => {
    await saveSharedWindow(async () => [{ id, link: null, kind: "tape_matrix", cols: "3", symbols: ["000660"] } as Layout["windows"][number]]);
    expect(localStorage.getItem(key)).toBeNull();
  });

  test("다른 레이아웃이 grid 설정을 이미 저장했으면 지운다", async () => {
    await saveSharedWindow(async () => [{ id, link: null, kind: "tape_matrix", grid: { cols: 3, rows: 1, cells: [{ symbol: "000660" }] } }]);
    expect(localStorage.getItem(key)).toBeNull();
  });
});
