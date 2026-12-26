import { afterEach, expect, test, vi } from "vitest";
import type { Layout } from "../api/generated/Layout";
import type { LayoutWindow } from "../api/generated/LayoutWindow";
import { ApiRequestError } from "../api/http";
import { CODE_DEFAULT_PERIOD_SETTINGS, defaultChartSettings, SAVED_CHART_BASE_SETTINGS, extractPeriodSettings } from "../chart/settings";
import { windowId } from "../layout/kinds";
import { clearGrid, patchTapeMatrixFields } from "../layout/windows/tapeMatrixConfig";
import { toWireWindow } from "./windowStates";
import { chartWindows } from "../stores/layout";
import type { SaveTarget } from "../stores/persist";
import { assertGrouped, MAX_WATCH_GROUPS, WATCHLISTS_VERSION } from "../lib/watchlist";
import { readDraftWindows, restore, restoreLayout, type RestoreSources } from "./restore";
import type { Unsaved } from "./saver";

const SERVER_LISTS = [
  { id: "W1", name: "기본", symbols: ["005930", "IDX:001"], groups: [{ id: "G1", name: "기본", symbols: ["005930", "IDX:001"] }] },
];
const LOCAL_LISTS = [{ id: "W1", name: "기본", symbols: ["000660"], groups: [{ id: "G1", name: "기본", symbols: ["000660"] }] }];

afterEach(() => vi.restoreAllMocks());

type ChartWindow = Extract<LayoutWindow, { kind: "chart" }>;
const cell = (over: Partial<ChartWindow>): ChartWindow => ({
  id: "cell-0",
  link: null,
  kind: "chart",
  symbol: "005930",
  venue: "combined",
  period: "D",
  chartSettings: SAVED_CHART_BASE_SETTINGS,
  ...over,
});
const SIDE_WINDOWS: LayoutWindow[] = [
  { id: "watchlist", link: null, kind: "watchlist" },
  { id: "screener", link: null, kind: "screener" },
];
const SYNC = { crosshair: true, scroll: true, crosshairScope: "all" } as const;
const layout = (id: string, ...cells: ChartWindow[]): Layout => ({ id, name: id, sync: SYNC, windows: [...cells, ...SIDE_WINDOWS], placement: {}, updatedAt: 1, revision: 10 });

function sources(
  opts: { lastLayoutId?: string | null; layouts?: Layout[]; unsaved?: Partial<Record<SaveTarget, Unsaved>> } = {},
): RestoreSources {
  const layouts = opts.layouts ?? [layout("L1", cell({}))];
  return {
    uiState: async () => ({ lastLayoutId: opts.lastLayoutId === undefined ? "L1" : opts.lastLayoutId, theme: "light", crosshairSync: { enabled: true, scope: "all" }, extraKey: 1, revision: 20 }),
    layouts: async () => layouts.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
    layout: async (id) => {
      const l = layouts.find((x) => x.id === id);
      if (!l) throw new ApiRequestError("not_found", "없음");
      return l;
    },
    watchlists: async () => ({ lists: SERVER_LISTS, revision: 30, version: WATCHLISTS_VERSION }),
    unsaved: (target) => opts.unsaved?.[target] ?? null,
  };
}

test("저장된 값을 그대로 열면 아무것도 저장하지 않는다", async () => {
  const r = await restore(sources({ layouts: [layout("L1", cell({}))] }));
  expect(chartWindows(r.layout)[0]).toMatchObject({ symbol: "005930", chartSettings: SAVED_CHART_BASE_SETTINGS });
  expect(r.layoutDirty).toBe(false);
  expect(r.uiDirty).toBe(false);
  expect(r.ui.prefs.theme).toBe("dark");
  expect(r.ui.extra).toEqual({ extraKey: 1 });
  expect(r.watchlists).toEqual(SERVER_LISTS);
  expect(r.revisions).toEqual({ layout: 10, ui: 20, watchlist: 30 });
  expect(r.ui.extra).not.toHaveProperty("revision");
});

const unsaved = (path: string, revision: number, value: object): Unsaved => ({ path, revision, body: JSON.stringify({ ...value, revision }) });

test("R2: 지난 페이지가 남긴 미저장 본문이 서버 것보다 새로우면 그것을 열고 다시 저장한다", async () => {
  const stored = layout("L1", cell({ period: "D" }));
  const { updatedAt: _, revision: _r, ...input } = { ...stored, windows: [cell({ period: "M" }), ...SIDE_WINDOWS] };
  const r = await restore(
    sources({
      layouts: [stored],
      unsaved: {
        layout: unsaved("/api/layouts/L1", 11, input),
        ui: unsaved("/api/ui-state", 21, { lastLayoutId: "L1", theme: "dark", extraKey: 2 }),
        watchlist: unsaved("/api/watchlists", 31, { lists: LOCAL_LISTS, version: WATCHLISTS_VERSION }),
      },
    }),
  );
  expect(chartWindows(r.layout)[0]!.period).toBe("M");
  expect(r.ui.prefs.theme).toBe("dark");
  expect(r.ui.extra).toEqual({ extraKey: 2 });
  expect(r.watchlists).toEqual(LOCAL_LISTS);
  expect([r.layoutDirty, r.uiDirty, r.watchlistDirty]).toEqual([true, true, true]);
  expect(r.revisions).toEqual({ layout: 11, ui: 21, watchlist: 31 });
  expect(r.serverRevisions).toEqual({ layout: 10, ui: 20, watchlist: 30 });
});

test("칸 배치 모양(arrangement·cells)으로 남은 미저장 본문은 버리고 서버 레이아웃을 연다", async () => {
  const old = { id: "L1", name: "L1", arrangement: "1", sync: SYNC, cells: [{ slot: 0, symbol: "005930", venue: "combined", period: "M", symbolLink: false, chartSettings: SAVED_CHART_BASE_SETTINGS }] };
  const r = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, old) } }));
  expect(chartWindows(r.layout).map((w) => w.period)).toEqual(["D"]);
  expect(r.layout).not.toHaveProperty("cells");
  expect(r.layoutDirty).toBe(false);
  expect(r.revisions.layout).toBe(10);
});

test("창 목록이 있어도 placement가 객체가 아닌 미저장 본문은 열지 않는다", async () => {
  const { updatedAt: _, revision: _r, ...input } = { ...layout("L1", cell({ period: "M" })), placement: [] };
  const r = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, input) } }));
  expect(chartWindows(r.layout)[0]!.period).toBe("D");
  expect(r.layoutDirty).toBe(false);
});

test.each([
  ["차트 창이 없다", [{ id: "watchlist", link: null, kind: "watchlist" }]],
  ["창이 없다", []],
  ["창 id가 형식에 맞지 않는다", [{ id: "칸 1", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "M", chartSettings: {} }]],
  ["창 id가 겹친다", [{ id: "a", link: null, kind: "watchlist" }, { id: "a", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "M", chartSettings: {} }]],
  ["모르는 종류가 있다", [{ id: "c", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "M", chartSettings: {} }, { id: "x", link: null, kind: "nope" }]],
  ["차트 창에 종목이 없다", [{ id: "c", link: null, kind: "chart", venue: "combined", period: "M", chartSettings: {} }]],
  ["연동 그룹이 틀렸다", [{ id: "c", link: "k", kind: "chart", symbol: "005930", venue: "combined", period: "M", chartSettings: {} }]],
])("%s면 미저장 본문을 버리고 서버 레이아웃을 연다", async (_, windows) => {
  const draft = { id: "L1", name: "L1", sync: SYNC, windows, placement: {} };
  const r = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draft) } }));
  expect(chartWindows(r.layout).map((w) => w.period)).toEqual(["D"]);
  expect(r.layoutDirty).toBe(false);
});

test("십자선 연동 범위가 없는 옛 미저장 본문은 서버 레이아웃의 범위를 이어받는다", async () => {
  const draft = { id: "L1", name: "L1", sync: { crosshair: false, scroll: true }, windows: [{ id: "cell-0", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "W", chartSettings: {} }], placement: {} };
  const base = sources({ layouts: [{ ...layout("L1"), sync: { ...SYNC, crosshairScope: "symbol" } }], unsaved: { layout: unsaved("/api/layouts/L1", 11, draft) } });
  const r = await restore({
    ...base,
    uiState: async () => ({ lastLayoutId: "L1", theme: "light", extraKey: 1, revision: 20 }),
  });
  expect(r.layout.sync).toEqual({ crosshair: false, scroll: true, crosshairScope: "symbol" });
  expect(r.ui.prefs.crosshairSync).toEqual({ enabled: false, scope: "symbol" });
  expect(r.uiDirty).toBe(true);
});

test("UiState에 전역 crosshairSync가 이미 있으면 레이아웃 sync보다 전역 설정을 우선한다", async () => {
  const base = sources({ layouts: [{ ...layout("L1", cell({})), sync: { crosshair: false, scroll: true, crosshairScope: "symbol" } }] });
  const r = await restore({
    ...base,
    uiState: async () => ({ lastLayoutId: "L1", theme: "dark", crosshairSync: { enabled: true, scope: "link" }, revision: 20 }),
  });
  expect(r.ui.prefs.crosshairSync).toEqual({ enabled: true, scope: "link" });
  expect(r.uiDirty).toBe(false);
});

test("옛 미저장 본문의 없앤 종류 창은 그 창만 빼고 열고 다시 저장한다", async () => {
  const chart = { id: "cell-0", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "W", chartSettings: {} };
  const draft = { id: "L1", name: "L1", sync: SYNC, windows: [chart, { id: "watchlist", link: null, kind: "watchlist" }, ...["objects", "indicators", "portfolio", "scanner"].map((kind) => ({ id: kind, link: null, kind }))], placement: {} };
  const r = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draft) } }));
  expect(r.layout.windows.map((w) => w.kind)).toEqual(["chart", "watchlist"]);
  expect(chartWindows(r.layout)[0]).toMatchObject({ symbol: "000660", period: "W" });
  expect([r.layoutDirty, r.revisions.layout]).toEqual([true, 11]);
});

test("없앤 종류 창을 빼도 모르는 다른 종류가 남아 있으면 미저장 본문을 버린다", async () => {
  const chart = { id: "cell-0", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "W", chartSettings: {} };
  const draft = { id: "L1", name: "L1", sync: SYNC, windows: [chart, { id: "objects", link: null, kind: "objects" }, { id: "x", link: null, kind: "nope" }], placement: {} };
  const r = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draft) } }));
  expect(chartWindows(r.layout).map((w) => w.period)).toEqual(["D"]);
  expect(r.layoutDirty).toBe(false);
});

const draftWith = (...windows: unknown[]) => ({ id: "L1", name: "L1", sync: SYNC, windows: [{ id: "cell-0", link: null, kind: "chart", symbol: "000660", venue: "combined", period: "W", chartSettings: {} }, ...windows], placement: {} });

test("같은 종류 창 둘이 든 미저장 본문은 그대로 열고 연동 그룹을 각자 지킨다", async () => {
  const draft = draftWith({ id: "trades", link: "a", kind: "trades" }, { id: "trades-2", link: "b", kind: "trades" }, { id: "order", link: null, kind: "order", venue: "krx" }, { id: "order-2", link: "a", kind: "order", venue: "nxt" }, { id: "watchlist", link: null, kind: "watchlist" }, { id: "watchlist-2", link: null, kind: "watchlist" });
  const r = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draft) } }));
  expect(r.layout.windows.map((w) => [w.id, w.link])).toEqual([["cell-0", null], ["trades", "a"], ["trades-2", "b"], ["order", null], ["order-2", "a"], ["watchlist", null], ["watchlist-2", null]]);
  expect(r.layout.windows.find((w) => w.id === "order-2")).toMatchObject({ venue: "nxt" });
  expect([r.layoutDirty, r.revisions.layout]).toEqual([true, 11]);
});

test("창별 상태 셋은 서버 레이아웃과 미저장 본문에서 읽고 비어 있으면 필드를 두지 않는다", async () => {
  const stored: Layout = { ...layout("L1", cell({})), windows: [cell({}), { id: "watchlist", link: null, kind: "watchlist", list: "W2", view: { arrange: "flow", columns: 4 } }, { id: "screener", link: null, kind: "screener" }, { id: "book", link: "a", kind: "book", symbol: "000660" }, { id: "order", link: null, kind: "order", venue: "nxt", symbol: "0000D0" }, { id: "trades", link: null, kind: "trades" }] };
  const server = await restore(sources({ layouts: [stored] }));
  expect(server.layout.windows.slice(1)).toEqual([
    { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 4, rows: 1, slots: ["W1"] } },
    { id: "screener", link: null, kind: "screener" },
    { id: "book", link: "a", kind: "book", symbol: "000660" },
    { id: "order", link: null, kind: "order", venue: "nxt", symbol: "0000D0" },
    { id: "trades", link: null, kind: "trades" },
  ]);
  const draft = draftWith({ id: "watchlist", link: null, kind: "watchlist", list: null, view: { arrange: "flow", columns: 1 } }, { id: "screener", link: null, kind: "screener", screen: "S2" }, { id: "program", link: null, kind: "program", symbol: "005930", unit: "amount" }, { id: "brokers", link: null, kind: "brokers", symbol: null, view: "list", cards: "numbers", boardScope: "all" }, { id: "trades", link: null, kind: "trades", figure: "cumulative" });
  const local = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draft) } }));
  expect(local.layout.windows.slice(1)).toEqual([
    { id: "watchlist", link: null, kind: "watchlist" },
    { id: "screener", link: null, kind: "screener", screen: "S2" },
    { id: "program", link: null, kind: "program", symbol: "005930", unit: "amount" },
    { id: "brokers", link: null, kind: "brokers", view: "list", cards: "numbers", boardScope: "all" },
    { id: "trades", link: null, kind: "trades", figure: "cumulative" },
  ]);
  expect(local.layoutDirty).toBe(true);
});

test.each([
  ["지수 종목", { id: "trades", link: null, kind: "trades", symbol: "IDX:001" }],
  ["여섯 자리가 아닌 종목", { id: "book", link: null, kind: "book", symbol: "5930" }],
  ["문자열이 아닌 종목", { id: "program", link: null, kind: "program", symbol: 5930 }],
  ["호가주문의 지수 종목", { id: "order", link: null, kind: "order", venue: "krx", symbol: "IDX:101" }],
  ["문자열이 아닌 list", { id: "watchlist", link: null, kind: "watchlist", list: 7 }],
  ["빈 list", { id: "watchlist", link: null, kind: "watchlist", list: "" }],
  ["모르는 관심종목 배치", { id: "watchlist", link: null, kind: "watchlist", view: { arrange: "grid", columns: 2 } }],
  ["범위 밖 관심종목 열 수", { id: "watchlist", link: null, kind: "watchlist", view: { arrange: "flow", columns: 5 } }],
  ["문자열 숫자인 관심종목 열 수", { id: "watchlist", link: null, kind: "watchlist", view: { arrange: "flow", columns: "2" } }],
  ["범위 밖 관심종목 배열", { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 13, rows: 1, cells: [] } }],
  ["행이 빠진 관심종목 배열", { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 2, cells: [] } }],
  ["문자열이 아닌 그룹이 든 관심종목 배열", { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 2, rows: 1, cells: [[7]] } }],
  ["순위 설정이 없는 순위 창", { id: "ranking", link: null, kind: "ranking" }],
  ["모르는 순위 종류", { id: "ranking", link: null, kind: "ranking", ranking: { kind: "nope" } }],
  ["객체가 아닌 순위 설정", { id: "ranking", link: null, kind: "ranking", ranking: "tradeAmount" }],
  ["필드가 빠진 순위 설정", { id: "ranking", link: null, kind: "ranking", ranking: { kind: "tradeAmount" } }],
  ["모르는 시장의 순위 설정", { id: "ranking", link: null, kind: "ranking", ranking: { kind: "tradeAmount", market: "zzz", venue: "krx", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } }],
  ["시장이 전체인 프로그램 순위", { id: "ranking", link: null, kind: "ranking", ranking: { kind: "program", market: "all", venue: "krx", direction: "netBuy", excludes: { etfEtn: true, preferred: false } } }],
  ["문자열이 아닌 screen", { id: "screener", link: null, kind: "screener", screen: ["S1"] }],
  ["64바이트를 넘는 screen", { id: "screener", link: null, kind: "screener", screen: "x".repeat(65) }],
  ["모르는 거래원 보기", { id: "brokers", link: null, kind: "brokers", view: "grid" }],
  ["모르는 거래원 카드 모양", { id: "brokers", link: null, kind: "brokers", cards: "pie" }],
  ["모르는 거래원 입체 범위", { id: "brokers", link: null, kind: "brokers", boardScope: "top5" }],
  ["모르는 체결창 요약 수치", { id: "trades", link: null, kind: "trades", figure: "ratio" }],
  ["모르는 프로그램 순매수 단위", { id: "program", link: null, kind: "program", unit: "won" }],
])("%s가 든 미저장 본문은 열지 않고 서버 레이아웃을 연다", async (_, bad) => {
  const r = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draftWith(bad)) } }));
  expect(chartWindows(r.layout).map((w) => w.period)).toEqual(["D"]);
  expect(r.layoutDirty).toBe(false);
});

test("순위 창 둘이 든 서버 레이아웃과 미저장 본문은 순위 설정을 그대로 연다", async () => {
  const excludes = { etfEtn: true, preferred: false };
  const first = { id: "ranking", link: "a", kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "krx", excludes, excludeManaged: false } } as const;
  const second = { id: "ranking-2", link: null, kind: "ranking", ranking: { kind: "program", market: "kospi", venue: "nxt", direction: "netSell", excludes } } as const;
  const stored: Layout = { ...layout("L1", cell({})), windows: [cell({}), first, second] };
  const server = await restore(sources({ layouts: [stored] }));
  expect(server.layout.windows.slice(1)).toEqual([first, second]);
  const local = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draftWith(first, second)) } }));
  expect(local.layout.windows.slice(1)).toEqual([first, second]);
  expect([local.layoutDirty, local.revisions.layout]).toEqual([true, 11]);
});

test("창이 50개인 미저장 본문은 열고 51개는 열지 않는다", async () => {
  const trades = (count: number) => Array.from({ length: count }, (_, n) => ({ id: `trades-${n}`, link: null, kind: "trades" }));
  const full = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draftWith(...trades(49))) } }));
  expect(full.layout.windows).toHaveLength(50);
  expect(full.layoutDirty).toBe(true);
  const over = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, draftWith(...trades(50))) } }));
  expect(over.layout.windows).toHaveLength(3);
  expect(over.layoutDirty).toBe(false);
});

test("차트가 아닌 창과 배치를 순서·연동 그룹 그대로 열고, 마이그레이션이 남긴 빈 배치는 경고 없이 읽는다", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const windows: LayoutWindow[] = [cell({ id: "cell-0", link: "a" }), { id: "watchlist", link: "j", kind: "watchlist" }, cell({ id: "cell-1", symbol: "IDX:001", venue: null }), ...SIDE_WINDOWS.slice(1)];
  const stored: Layout = { ...layout("L1"), windows };
  const r = await restore(sources({ layouts: [stored] }));
  expect(r.layout.windows.map((w) => [w.id, w.kind, w.link])).toEqual([
    ["cell-0", "chart", "a"],
    ["watchlist", "watchlist", "j"],
    ["cell-1", "chart", null],
    ["screener", "screener", null],
  ]);
  expect(r.layout.placement).toEqual({ v: 1, dock: null, canvas: null });
  expect(warn).not.toHaveBeenCalled();
  expect(r.layoutDirty).toBe(false);
});

test("같은 연동 그룹인데 종목이 다른 차트 창은 창 목록에서 앞선 창의 종목으로 맞춰 연다", async () => {
  const windows: LayoutWindow[] = [
    cell({ id: "cell-0", link: "b", symbol: "IDX:001", venue: null }),
    cell({ id: "cell-1", link: "a", symbol: "005930", venue: "krx", period: "W" }),
    cell({ id: "cell-2", link: "a", symbol: "005935", venue: "combined", period: "D" }),
    cell({ id: "cell-3", link: "b", symbol: "005935", venue: "combined" }),
    cell({ id: "cell-4", link: null, symbol: "005935", venue: "combined" }),
    cell({ id: "cell-5", link: "a", symbol: "000660", venue: "nxt" }),
    ...SIDE_WINDOWS,
  ];
  const r = await restore(sources({ layouts: [{ ...layout("L1"), windows }] }));
  expect(chartWindows(r.layout).map((w) => [w.id, w.symbol, w.period])).toEqual([
    ["cell-0", "IDX:001", "D"],
    ["cell-1", "005930", "W"],
    ["cell-2", "005930", "D"],
    ["cell-3", "IDX:001", "D"],
    ["cell-4", "005935", "D"],
    ["cell-5", "005930", "D"],
  ]);
  expect(r.layoutDirty).toBe(false);
});

test("배치는 읽어 둔 모양으로 연다", async () => {
  const canvas = { rects: { "cell-0": { x: 0, y: 0, w: 0.7, h: 1 }, watchlist: { x: 0.7, y: 0, w: 0.3, h: 1 } }, order: ["cell-0", "watchlist"] };
  const r = await restore(sources({ layouts: [{ ...layout("L1", cell({})), placement: { v: 1, dock: null, canvas } }] }));
  expect(r.layout.placement).toEqual({ v: 1, dock: null, canvas });
});

test("배포 전 경로(/api/watchlist)의 미저장 본문이나 목록 모양이 아닌 본문은 열지 않는다", async () => {
  for (const u of [unsaved("/api/watchlist", 99, { symbols: ["000660"] }), unsaved("/api/watchlists", 99, { lists: [] })]) {
    const r = await restore(sources({ unsaved: { watchlist: u } }));
    expect([r.watchlists, r.watchlistDirty, r.revisions.watchlist]).toEqual([SERVER_LISTS, false, 30]);
  }
});

test("R2: 서버가 이미 가진 것(같거나 큰 revision)이나 다른 레이아웃의 미저장 본문은 열지 않는다", async () => {
  const r = await restore(
    sources({
      unsaved: {
        layout: unsaved("/api/layouts/OTHER", 99, { id: "OTHER" }),
        ui: unsaved("/api/ui-state", 20, { lastLayoutId: "L1", theme: "dark" }),
        watchlist: unsaved("/api/watchlists", 5, { lists: LOCAL_LISTS }),
      },
    }),
  );
  expect(r.ui.prefs.theme).toBe("dark");
  expect(r.watchlists).toEqual(SERVER_LISTS);
  expect([r.layoutDirty, r.uiDirty, r.watchlistDirty]).toEqual([false, false, false]);
  expect(r.revisions).toEqual({ layout: 10, ui: 20, watchlist: 30 });
});

test("칸마다 저장돼 있던 거래소는 읽지 않는다", async () => {
  const r = await restore(sources({ layouts: [layout("L1", cell({ symbol: "005935", venue: "nxt" }), cell({ id: "cell-1", symbol: "IDX:001", venue: null }))] }));
  for (const w of chartWindows(r.layout)) expect(w).not.toHaveProperty("venue");
  expect(r.layoutDirty).toBe(false);
});

test("종목 정보를 받지 않고 연다", async () => {
  const r = await restore(sources({ layouts: [layout("L1", cell({ symbol: "999999", venue: "nxt" }))] }));
  expect(chartWindows(r.layout)[0]).toMatchObject({ symbol: "999999" });
  expect(r.layoutDirty).toBe(false);
});

test("chartSettings 모양이 틀리면 기본 설정으로 연다", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const r = await restore(sources({ layouts: [layout("L1", cell({ chartSettings: { style: "nope" } }))] }));
  expect(chartWindows(r.layout)[0]!.chartSettings).toEqual(defaultChartSettings("D"));
});

test.each([
  ["없는 id", "gone"],
  ["null", null],
])("lastLayoutId가 %s면 목록의 첫 레이아웃을 열고 lastLayoutId를 고친다", async (_, lastLayoutId) => {
  const r = await restore(sources({ lastLayoutId, layouts: [layout("L2", cell({})), layout("L3", cell({}))] }));
  expect(r.layout.id).toBe("L2");
  expect(r.uiDirty).toBe(true);
  expect(r.ui.prefs.lastLayoutId).toBe("L2");
});

test("레이아웃이 하나도 없으면 기본 레이아웃을 초기 생성 대상으로 연다", async () => {
  const r = await restore(sources({ layouts: [] }));
  expect(r.layout.windows.map((w) => [w.kind, w.link])).toEqual([["chart", "a"], ["order", "a"], ["trades", "a"], ["program", "a"], ["watchlist", "a"]]);
  expect(r.bootstrapLayout).toBe(true);
  expect(r.layoutDirty).toBe(false);
});

test("사용자 자료를 읽지 못하면 던진다", async () => {
  const src = sources();
  src.uiState = async () => Promise.reject(new ApiRequestError("network", "서버에 연결하지 못했습니다"));
  await expect(restore(src)).rejects.toMatchObject({ code: "network" });
});

test("byPeriod가 담긴 차트 설정을 복원하고 toWireWindow로 손실 없이 직렬화한다", async () => {
  const minuteSlot = extractPeriodSettings({ ...SAVED_CHART_BASE_SETTINGS, showDaySeparators: true, regularHoursOnly: true });
  const dailySettings = { ...SAVED_CHART_BASE_SETTINGS, style: "line" as const, compare: ["000660"] };
  const storedCell = cell({ period: "D", chartSettings: { ...dailySettings, byPeriod: { minute: minuteSlot } } });
  const r = await restore(sources({ layouts: [layout("L1", storedCell)] }));
  const restored = chartWindows(r.layout)[0]!;
  expect(restored.chartSettings).toEqual(dailySettings);
  expect(restored.settingsByPeriod).toEqual({ minute: minuteSlot });
  expect(r.layoutDirty).toBe(false);
  const wire = toWireWindow(restored);
  expect(wire).not.toHaveProperty("settingsByPeriod");
  expect(wire.kind === "chart" ? wire.chartSettings : null).toEqual({ ...dailySettings, byPeriod: { minute: minuteSlot } });
});

test("similar 창의 미저장 초안에 달력에 없는 날짜나 잘못된 filters가 있으면 서버 레이아웃으로 되돌린다", async () => {
  const validFilters = {
    align: true,
    pos: false,
    dtw: false,
    vol: "off",
    slope: "off",
    slope60: false,
    barPosition: false,
    dir: "all",
    period: "5y",
    scope: "all",
  };
  const validDraft = {
    ...layout("L1", cell({})),
    windows: [
      cell({}),
      {
        id: "similar",
        link: null,
        kind: "similar",
        lastRef: { code: "005930", start: "2024-02-26", end: "2024-02-29" },
        filters: validFilters,
      },
    ],
  };
  const accepted = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, validDraft) } }));
  expect(accepted.layoutDirty).toBe(true);
  expect(accepted.layout.windows.some((w) => w.kind === "similar")).toBe(true);

  const invalidCases = [
    { id: "similar", link: null, kind: "similar", lastRef: { code: "005930", start: "2024-02-26", end: "2024-02-30" }, filters: validFilters },
    { id: "similar", link: null, kind: "similar", lastRef: { code: "005930", start: "2024-03-05", end: "2024-03-01" }, filters: validFilters },
    { id: "similar", link: null, kind: "similar", filters: {} },
    { id: "similar", link: null, kind: "similar", filters: { ...validFilters, vol: "invalid" } },
    { id: "similar", link: null, kind: "similar", filters: { ...validFilters, align: "yes" } },
  ];
  for (const badWindow of invalidCases) {
    const badDraft = { ...layout("L1", cell({})), windows: [cell({}), badWindow] };
    const rejected = await restore(sources({ unsaved: { layout: unsaved("/api/layouts/L1", 11, badDraft) } }));
    expect(rejected.layoutDirty).toBe(false);
    expect(rejected.layout.windows.some((w) => w.kind === "similar")).toBe(false);
  }
});

test("UiState에 crosshairSync가 없으면 활성 레이아웃이 기본값이어도 1회 마이그레이션해 uiDirty로 저장한다", async () => {
  const base = sources({ layouts: [layout("L1", cell({}))] });
  const r = await restore({
    ...base,
    uiState: async () => ({ lastLayoutId: "L1", theme: "dark", revision: 20 }),
  });
  expect(r.ui.prefs.crosshairSync).toEqual({ enabled: true, scope: "all" });
  expect(r.uiDirty).toBe(true);
});

test("관심종목 창의 옛 열 수는 같은 열의 배열로 옮기고, 자동과 1열은 기본 배열이 된다", async () => {
  const stored: Layout = {
    ...layout("L1", cell({})),
    windows: [
      cell({}),
      { id: "watchlist", link: null, kind: "watchlist", list: "W2", view: { arrange: "flow", columns: 4 } },
      { id: "watchlist-2", link: null, kind: "watchlist", view: { arrange: "flow", columns: "auto" } },
      { id: "watchlist-3", link: null, kind: "watchlist", view: { arrange: "flow", columns: 1 } },
      { id: "watchlist-4", link: null, kind: "watchlist", view: { arrange: "flow", columns: 2 }, grid: { cols: 2, rows: 2, cells: [["g1"], [], ["g2"]] } },
    ],
  };
  const r = await restore(sources({ layouts: [stored] }));
  expect(r.layout.windows.slice(1).map(toWireWindow)).toEqual([
    { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 4, rows: 1, slots: ["W1"] } },
    { id: "watchlist-2", link: null, kind: "watchlist" },
    { id: "watchlist-3", link: null, kind: "watchlist" },
    { id: "watchlist-4", link: null, kind: "watchlist", grid: { cols: 2, rows: 2, slots: ["W1"] } },
  ]);
});

test("저장된 레이아웃도 화면 상태 문서도 없을 때 공개 모드에서만 coach를 pending으로 적는다", async () => {
  const base = sources({ layouts: [] });
  const freshPublic = await restore({
    ...base,
    publicMode: true,
    uiState: async () => ({ theme: "dark", revision: 0 }),
  });
  expect(freshPublic.ui.extra.coach).toBe("pending");
  expect(freshPublic.uiDirty).toBe(true);

  const freshLocal = await restore({
    ...base,
    publicMode: false,
    uiState: async () => ({ theme: "dark", revision: 0 }),
  });
  expect(freshLocal.ui.extra.coach).toBeUndefined();

  const layoutOnlyMissing = await restore({
    ...base,
    publicMode: true,
    uiState: async () => ({ lastLayoutId: "L1", theme: "dark", revision: 0 }),
  });
  expect(layoutOnlyMissing.ui.extra.coach).toBeUndefined();

  const existingAccount = await restore({
    ...sources({ layouts: [layout("L1", cell({}))] }),
    publicMode: true,
    uiState: async () => ({ lastLayoutId: "L1", theme: "dark", revision: 5, future: "ok" }),
  });
  expect(existingAccount.ui.extra).toEqual({ future: "ok" });
});

test("서버 관심종목에 그룹 없음 종목이 있으면 restore가 정규화하고 watchlistDirty를 true로 둔다", async () => {
  const base = sources();
  const legacy = await restore({
    ...base,
    watchlists: async () => ({
      lists: [
        { id: "W1", name: "기본", symbols: ["005930", "000660"], groups: [] },
      ],
      revision: 30,
      version: WATCHLISTS_VERSION,
    }),
  });
  expect(legacy.watchlistDirty).toBe(true);
  expect(legacy.watchlistNotices).toEqual([]);
  expect(legacy.watchlists[0]!.groups).toMatchObject([{ name: "", symbols: ["005930", "000660"] }]);
  legacy.watchlists.forEach(assertGrouped);

  const clean = await restore(base);
  expect(clean.watchlistDirty).toBe(false);
  expect(clean.watchlistNotices).toEqual([]);
  expect(clean.watchlists).toBe(SERVER_LISTS);
});

test("서버 관심종목이 그룹 100개 한도이고 미분류 종목이 있으면 마지막 그룹 끝에 붙이고 알림을 남긴다", async () => {
  const base = sources();
  const fullGroups = Array.from({ length: MAX_WATCH_GROUPS }, (_, i) => ({
    id: `G${i}`,
    name: `그룹 ${i + 1}`,
    symbols: i === 0 ? ["005930"] : [],
  }));
  const r = await restore({
    ...base,
    watchlists: async () => ({
      lists: [{ id: "W1", name: "한도", symbols: ["005930", "000660"], groups: fullGroups }],
      revision: 30,
      version: WATCHLISTS_VERSION,
    }),
  });
  expect(r.watchlistDirty).toBe(true);
  expect(r.watchlists[0]!.groups).toHaveLength(MAX_WATCH_GROUPS);
  expect(r.watchlists[0]!.groups.at(-1)!.symbols).toEqual(["000660"]);
  expect(r.watchlistNotices).toEqual([{ listName: "한도", groupName: "그룹 100", count: 1 }]);
  r.watchlists.forEach(assertGrouped);
});

test("호가 미니 그리드 창의 옛 설정은 restore에서 grid로 한 번 바뀌고 toWireWindow는 옛 필드를 내보내지 않는다", async () => {
  const stored: Layout = {
    ...layout("L1", cell({})),
    windows: [
      cell({}),
      {
        id: "tm-custom",
        link: "a",
        kind: "tape_matrix",
        symbols: ["005930", "000660"],
        cols: "3",
        depth: "10",
        show: { rate: false, bars: true, totals: false, vi: true, skip: true, divider: true },
      },
      {
        id: "tm-default",
        link: null,
        kind: "tape_matrix",
        cols: "auto",
        depth: "fit",
        show: { rate: true, bars: true, totals: true, vi: true, skip: false, divider: true },
      },
      { id: "tm-empty", link: null, kind: "tape_matrix", symbols: [] },
      { id: "tm-legacy", link: null, kind: "tape_matrix" },
      { id: "tm-auto", link: null, kind: "tape_matrix", symbols: ["005930", "000660", "035420", "005380", "012450"] },
      { id: "tm-two-cols-twelve", link: null, kind: "tape_matrix", cols: "2", symbols: Array.from({ length: 12 }, (_, index) => String(100000 + index)) },
    ],
  };
  const r = await restore(sources({ layouts: [stored] }));
  const wires = r.layout.windows.slice(1).map(toWireWindow);
  expect(wires).toEqual([
    {
      id: "tm-custom",
      link: "a",
      kind: "tape_matrix",
      grid: { cols: 3, rows: 1, cells: [{ symbol: "005930" }, { symbol: "000660" }] },
      show: { rate: false, bars: true, totals: false, vi: true, skip: true, divider: true },
    },
    { id: "tm-default", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 2, cells: [] } },
    { id: "tm-empty", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 2, cells: [] } },
    { id: "tm-legacy", link: null, kind: "tape_matrix" },
    {
      id: "tm-auto",
      link: null,
      kind: "tape_matrix",
      grid: { cols: 3, rows: 2, cells: ["005930", "000660", "035420", "005380", "012450"].map((symbol) => ({ symbol })) },
    },
    {
      id: "tm-two-cols-twelve",
      link: null,
      kind: "tape_matrix",
      grid: { cols: 3, rows: 4, cells: Array.from({ length: 12 }, (_, index) => ({ symbol: String(100000 + index) })) },
    },
  ]);
});

test("호가 미니 그리드 창의 grid는 빈 칸·중복·칸별 거래소·가려진 칸까지 restore·toWireWindow 왕복에서 유지되고 명시한 기본 배열도 생략되지 않는다", async () => {
  const grid = {
    cols: 1,
    rows: 2,
    cells: [{ symbol: "005930", venue: "nxt" as const }, null, { symbol: "005930" }, { symbol: "000660", venue: "krx" as const }],
  };
  const stored: Layout = {
    ...layout("L1", cell({})),
    windows: [
      cell({}),
      { id: "tm-grid", link: "b", kind: "tape_matrix", grid, show: { rate: true, bars: false, totals: true, vi: true, skip: false, divider: true } },
      { id: "tm-default-grid", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 2, cells: [] } },
      { id: "tm-padded", link: null, kind: "tape_matrix", grid: { cols: 3, rows: 2, cells: [{ symbol: "005930" }, null, null] } },
    ],
  };
  const r = await restore(sources({ layouts: [stored] }));
  expect(r.layout.windows.slice(1).map(toWireWindow)).toEqual([
    { id: "tm-grid", link: "b", kind: "tape_matrix", grid, show: { rate: true, bars: false, totals: true, vi: true, skip: false, divider: true } },
    { id: "tm-default-grid", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 2, cells: [] } },
    { id: "tm-padded", link: null, kind: "tape_matrix", grid: { cols: 3, rows: 2, cells: [{ symbol: "005930" }] } },
  ]);
});

test("구분선 항목이 없던 때 저장한 호가 미니 그리드의 표시 설정은 그대로 살고 구분선은 켜진다", async () => {
  const savedBeforeDivider = { rate: false, bars: true, totals: true, vi: true, skip: false };
  const grid = { cols: 1, rows: 1, cells: [{ symbol: "000660" }] };
  const stored = { ...layout("L1", cell({})), windows: [cell({}), { id: "tm-old", link: null, kind: "tape_matrix", grid, show: savedBeforeDivider }] } as unknown as Layout;
  const r = await restore(sources({ layouts: [stored] }));
  expect(r.layout.windows.slice(1).map(toWireWindow)).toEqual([{ id: "tm-old", link: null, kind: "tape_matrix", grid, show: { ...savedBeforeDivider, divider: true } }]);
});

test("호가 미니 그리드 창의 grid와 옛 필드가 함께 있으면 grid를 따른다", async () => {
  const stored: Layout = {
    ...layout("L1", cell({})),
    windows: [cell({}), { id: "tm-both", link: null, kind: "tape_matrix", grid: { cols: 1, rows: 1, cells: [{ symbol: "000660" }] }, symbols: ["005930"], cols: "4" }],
  };
  const r = await restore(sources({ layouts: [stored] }));
  expect(r.layout.windows.slice(1).map(toWireWindow)).toEqual([
    { id: "tm-both", link: null, kind: "tape_matrix", grid: { cols: 1, rows: 1, cells: [{ symbol: "000660" }] } },
  ]);
});

test("호가 미니 그리드 초안은 옛 형식과 grid 형식을 받아들이고 잘못된 값은 거부한다", () => {
  const tm = (fields: Record<string, unknown>) => readDraftWindows([cell({}), { id: "tm1", link: null, kind: "tape_matrix", ...fields }]);
  expect(tm({ symbols: ["005930"], cols: "2", depth: "5" })).not.toBeNull();
  expect(tm({})).not.toBeNull();
  const thirteen = Array.from({ length: 13 }, (_, index) => String(100000 + index));
  expect(tm({ symbols: thirteen })).toBeNull();
  expect(tm({ symbols: ["IDX:001"] })).toBeNull();
  expect(tm({ symbols: ["005930", "005930"] })).toBeNull();
  expect(tm({ cols: "9" })).toBeNull();
  expect(tm({ depth: "7" })).toBeNull();

  expect(tm({ grid: { cols: 1, rows: 1, cells: [] } })).not.toBeNull();
  expect(tm({ grid: { cols: 10, rows: 5, cells: Array.from({ length: 50 }, (_, index) => ({ symbol: String(100000 + index % 3) })) } })).not.toBeNull();
  expect(tm({ grid: { cols: 3, rows: 2, cells: [{ symbol: "005930", venue: "nxt" }, null, { symbol: "005930" }] } })).not.toBeNull();
  expect(tm({ grid: { cols: 0, rows: 2, cells: [] } })).toBeNull();
  expect(tm({ grid: { cols: 11, rows: 2, cells: [] } })).toBeNull();
  expect(tm({ grid: { cols: 2, rows: 6, cells: [] } })).toBeNull();
  expect(tm({ grid: { cols: 2, rows: 1.5, cells: [] } })).toBeNull();
  expect(tm({ grid: { cols: 10, rows: 5, cells: Array.from({ length: 51 }, () => null) } })).toBeNull();
  expect(tm({ grid: { cols: 2, rows: 2, cells: "none" } })).toBeNull();
  expect(tm({ grid: { cols: 2, rows: 2, cells: [{ symbol: "IDX:001" }] } })).toBeNull();
  expect(tm({ grid: { cols: 2, rows: 2, cells: [{ symbol: "005930", venue: "bogus" }] } })).toBeNull();
  expect(tm({ grid: { cols: 2, rows: 2, cells: [undefined] } })).toBeNull();
});

function stubLocalStorage(initial: Record<string, string>): Map<string, string> {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  return store;
}

test("F1: 설정이 없는 tape_matrix 창은 옛 localStorage 값으로 복원하고 옛 키는 남긴다", async () => {
  const store = stubLocalStorage({ "vally:tape-matrix:tm1": JSON.stringify({ cols: "3", symbols: ["000660", "005930", "000660"] }) });
  const stored = { ...layout("L1", cell({})), windows: [cell({}), { id: "tm1", link: null, kind: "tape_matrix" } as LayoutWindow, ...SIDE_WINDOWS] };
  const r = await restore(sources({ layouts: [stored] }));
  expect(r.layout.windows.find((w) => w.id === "tm1")).toEqual({
    id: "tm1",
    link: null,
    kind: "tape_matrix",
    grid: { cols: 3, rows: 1, cells: [{ symbol: "000660" }, { symbol: "005930" }, { symbol: "000660" }] },
  });
  expect(r.layoutDirty).toBe(false);
  expect(store.has("vally:tape-matrix:tm1")).toBe(true);
  vi.unstubAllGlobals();
});

test("F1: 모두 비워 2×2 빈 칸이 된 창은 grid를 저장하므로 남은 옛 키의 종목이 되살아나지 않는다", async () => {
  const store = stubLocalStorage({ "vally:tape-matrix:tm1": JSON.stringify({ cols: "3", symbols: ["000660", "005930"] }) });
  const filled = { grid: { cols: 2, rows: 2, cells: [{ symbol: "035420" }] } };
  const cleared = patchTapeMatrixFields(filled, { grid: clearGrid(filled.grid) });
  const wire = toWireWindow({ id: windowId("tm1"), link: null, kind: "tape_matrix", ...(cleared.grid ? { grid: cleared.grid } : {}) });
  expect(wire).toEqual({ id: "tm1", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 2, cells: [] } });
  const r = await restore(sources({ layouts: [{ ...layout("L1", cell({})), windows: [cell({}), wire, ...SIDE_WINDOWS] }] }));
  expect(r.layout.windows.find((w) => w.id === "tm1")).toEqual({ id: "tm1", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 2, cells: [] } });
  expect(r.layoutDirty).toBe(false);
  expect(store.has("vally:tape-matrix:tm1")).toBe(true);
  vi.unstubAllGlobals();
});

test("F1: 이미 설정이 저장된 tape_matrix 창은 옛 키를 읽지 않는다", async () => {
  const store = stubLocalStorage({ "vally:tape-matrix:tm1": JSON.stringify({ cols: "3", symbols: ["000660"] }) });
  const stored = { ...layout("L1", cell({})), windows: [cell({}), { id: "tm1", link: null, kind: "tape_matrix", symbols: ["005930"] } as LayoutWindow, ...SIDE_WINDOWS] };
  const r = await restore(sources({ layouts: [stored] }));
  expect(r.layout.windows.find((w) => w.id === "tm1")).toEqual({ id: "tm1", link: null, kind: "tape_matrix", grid: { cols: 1, rows: 1, cells: [{ symbol: "005930" }] } });
  expect(r.layoutDirty).toBe(false);
  expect(store.has("vally:tape-matrix:tm1")).toBe(true);
  vi.unstubAllGlobals();
});

test("F1: grid가 저장된 tape_matrix 창도 옛 키를 읽지 않는다", async () => {
  const store = stubLocalStorage({ "vally:tape-matrix:tm1": JSON.stringify({ cols: "3", symbols: ["000660"] }) });
  const grid = { cols: 2, rows: 1, cells: [null, { symbol: "005930" }] };
  const stored = { ...layout("L1", cell({})), windows: [cell({}), { id: "tm1", link: null, kind: "tape_matrix", grid } as LayoutWindow, ...SIDE_WINDOWS] };
  const r = await restore(sources({ layouts: [stored] }));
  expect(r.layout.windows.find((w) => w.id === "tm1")).toEqual({ id: "tm1", link: null, kind: "tape_matrix", grid });
  expect(r.layoutDirty).toBe(false);
  expect(store.has("vally:tape-matrix:tm1")).toBe(true);
  vi.unstubAllGlobals();
});

test("레이아웃이 없는 첫 실행은 사용자 기본값이 있으면 그것으로 차트를 연다", async () => {
  const daily = { ...CODE_DEFAULT_PERIOD_SETTINGS.D, style: "line" as const };
  const base = sources({ layouts: [] });
  const r = await restore({ ...base, uiState: async () => ({ revision: 1, chartPeriodTemplates: { D: daily } }) });
  expect(chartWindows(r.layout)[0]!.chartSettings).toEqual({ ...daily, v: 2, compare: [], showOhlcChange: false });
});

test("version이 없는 단일 목록은 한 번만 칸별 목록으로 옮기고, version 3으로 다시 열면 바꾸지 않는다", async () => {
  const single = [{
    id: "W1",
    name: "기본",
    symbols: ["005930", "000660"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930"] },
      { id: "g2", name: "단타", symbols: ["000660"] },
    ],
  }];
  const stored: Layout = {
    ...layout("L1", cell({})),
    windows: [cell({}), { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 2, rows: 1, cells: [["g1"], ["g2"]] } }],
  };
  const first = await restore({ ...sources({ layouts: [stored] }), watchlists: async () => ({ lists: single, revision: 30 }) });
  expect(first.watchlists.map((l) => [l.id, l.name])).toEqual([["W1", "반도체"], ["W1:cell-1", "단타"]]);
  expect([first.watchlistDirty, first.layoutDirty]).toEqual([true, false]);
  expect(first.layout.windows[1]).toEqual({ id: "watchlist", link: null, kind: "watchlist", grid: { cols: 2, rows: 1, slots: ["W1", "W1:cell-1"] } });

  const savedLayout: Layout = { ...stored, windows: first.layout.windows.map(toWireWindow) };
  const second = await restore({
    ...sources({ layouts: [savedLayout] }),
    watchlists: async () => ({ lists: [...first.watchlists], revision: 31, version: WATCHLISTS_VERSION }),
  });
  expect([second.watchlistDirty, second.layoutDirty]).toEqual([false, false]);
  expect(second.watchlists).toEqual(first.watchlists);

  const otherLayout: Layout = {
    ...layout("L2", cell({})),
    windows: [cell({}), { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 2, rows: 1, cells: [["g2"], ["g1"]] } }],
  };
  const later = await restoreLayout(otherLayout, { unsaved: () => null }, first.watchlists);
  expect(later.dirty).toBe(false);
  expect(later.layout.windows[1]).toEqual({ id: "watchlist", link: null, kind: "watchlist", grid: { cols: 2, rows: 1, slots: ["W1:cell-1", "W1"] } });
});

test("여러 목록은 합치지 않고 유지하며 옛 list 창은 해당 목록 slots로 옮긴다", async () => {
  const lists = [
    { id: "W1", name: "기본", symbols: ["005930"], groups: [{ id: "g1", name: "g1", symbols: ["005930"] }] },
    { id: "W2", name: "단타", symbols: ["000660", "035420"], groups: [{ id: "g2", name: "g2", symbols: ["000660"] }, { id: "g3", name: "g3", symbols: ["035420"] }] },
  ];
  const windows: LayoutWindow[] = [cell({}), { id: "watchlist", link: null, kind: "watchlist", list: "W2" }, { id: "watchlist-2", link: null, kind: "watchlist" }];
  const stored: Layout = { ...layout("L1", cell({})), windows };
  const first = await restore({ ...sources({ layouts: [stored] }), watchlists: async () => ({ lists, revision: 30 }) });
  expect(first.watchlists).toHaveLength(2);
  expect([first.watchlistDirty, first.layoutDirty]).toEqual([true, false]);
  expect(first.layout.windows.slice(1)).toEqual([
    { id: "watchlist", link: null, kind: "watchlist", grid: { cols: 1, rows: 1, slots: ["W2"] } },
    { id: "watchlist-2", link: null, kind: "watchlist" },
  ]);
});

test("레이아웃별 초안은 dirty/조용한 초안을 구분해 복원하고 서버 판이 더 새로운 조용한 초안은 버린다", async () => {
  const stored = layout("L1", cell({ symbol: "005930", period: "D" }));
  const draftBody = JSON.stringify({ ...stored, windows: [cell({ symbol: "000660", period: "W" }), ...SIDE_WINDOWS] });

  const quietCurrent = await restore({
    ...sources({ layouts: [stored] }),
    layoutDraft: () => ({ layoutId: "L1", baseRevision: 10, body: draftBody, dirty: false, updatedAt: 100 }),
  });
  expect(chartWindows(quietCurrent.layout)[0]).toMatchObject({ symbol: "000660", period: "W" });
  expect(chartWindows(quietCurrent.savedLayout)[0]).toMatchObject({ symbol: "005930", period: "D" });
  expect([quietCurrent.layoutDirty, quietCurrent.layoutHasDraft, quietCurrent.discardedLayoutDraft]).toEqual([false, true, false]);
  expect(quietCurrent.baseRevision).toBe(10);

  const staleQuiet = await restore({
    ...sources({ layouts: [{ ...stored, revision: 20 }] }),
    layoutDraft: () => ({ layoutId: "L1", baseRevision: 10, body: draftBody, dirty: false, updatedAt: 100 }),
  });
  expect(chartWindows(staleQuiet.layout)[0]).toMatchObject({ symbol: "005930", period: "D" });
  expect([staleQuiet.layoutDirty, staleQuiet.layoutHasDraft, staleQuiet.discardedLayoutDraft]).toEqual([false, false, true]);
  expect(staleQuiet.baseRevision).toBe(20);

  const dirtyOlderBase = await restore({
    ...sources({ layouts: [{ ...stored, revision: 20 }] }),
    layoutDraft: () => ({ layoutId: "L1", baseRevision: 10, body: draftBody, dirty: true, updatedAt: 100 }),
  });
  expect(chartWindows(dirtyOlderBase.layout)[0]).toMatchObject({ symbol: "000660", period: "W" });
  expect(chartWindows(dirtyOlderBase.savedLayout)[0]).toMatchObject({ symbol: "005930", period: "D" });
  expect([dirtyOlderBase.layoutDirty, dirtyOlderBase.layoutHasDraft, dirtyOlderBase.discardedLayoutDraft]).toEqual([true, true, false]);
  expect(dirtyOlderBase.baseRevision).toBe(10);
});

test("관심종목 응답이 늦어도 레이아웃은 UI 상태를 받자마자 요청한다", async () => {
  const base = sources();
  const asked: string[] = [];
  let answerWatchlists: () => void = () => {};
  const restoring = restore({
    ...base,
    layout: (id) => {
      asked.push(id);
      return base.layout(id);
    },
    watchlists: async () => {
      await new Promise<void>((resolve) => {
        answerWatchlists = resolve;
      });
      return base.watchlists();
    },
  });
  await vi.waitFor(() => expect(asked).toEqual(["L1"]));
  answerWatchlists();
  expect((await restoring).watchlists).toEqual(SERVER_LISTS);
});
