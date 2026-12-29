import { beforeEach, expect, test } from "vitest";
import { CODE_DEFAULT_PERIOD_SETTINGS, defaultChartSettings, SAVED_CHART_BASE_SETTINGS, extractPeriodSettings } from "../chart/settings";
import { normalizeHex } from "../lib/colors";
import { detachWindow, moveFloat, putTabInFloat } from "../layout/dock/floats";
import { useUiStore } from "./ui";
import { orderEntryKey, type OrderEntry } from "../layout/windows/orderEntries";
import { DEFAULT_UI_PREFS } from "../persist/uiState";
import { layoutDock } from "../layout/dock/geometry";
import { groupOfWindow, listGroups } from "../layout/dock/tree";
import { MAX_WINDOWS, windowId, type WindowId, type WindowKind } from "../layout/kinds";
import type { CanvasPlacement, DockNode, DockPlacement, Placement } from "../layout/placement";
import { byteLength, PAYLOAD_LIMIT_BYTES } from "../persist/bytes";
import type { LinkColor } from "../api/generated/LinkColor";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { ARRANGEMENT_STEPS, type ChartWindowState, chartWindow, chartWindows, DEFAULT_LAYOUT, DEFAULT_LINK_COLOR, fittedDock, isWindowLocked, linkedWindowCount, linkedWindowSymbol, LOCKED_WINDOW_NOTICE, useLayoutStore, watchedSymbol, windowName, windowRefs, type WindowState } from "./layout";
import { freeChartId, freeWindowId, withOptional } from "./layoutModel";
import { resetActiveWindow, touchWindow } from "./activeWindow";

const state = () => useLayoutStore.getState();
const shownTab = (kind: string) => {
  const { windows, placement } = state().layout;
  const id = windows.find((w) => w.kind === kind)?.id;
  return id !== undefined && placement.dock !== null && groupOfWindow(placement.dock.root, id)?.active === id;
};

beforeEach(() => {
  resetActiveWindow();
  useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT), revision: 0, steps: [], redos: [], lastUsedLink: null, groupSymbols: {}, lockedWindows: [] });
});

const room = { area: { w: 1256, h: 684 }, gap: 6 };
const firstChart = () => chartWindows(state().layout)[0]!;
const arrangement = () => {
  const { windows, placement } = state().layout;
  return structuredClone({ windows, placement });
};

test("탭 고르기는 맞춘 배치에 고른 탭을 남기고 저장 순서를 올린다", () => {
  state().selectTab(windowId("screener"));
  expect(shownTab("screener")).toBe(true);
  expect(state().revision).toBe(1);
  state().selectTab(windowId("screener"));
  expect(state().revision).toBe(1);
});

test("창 보이기는 있는 창의 탭을 고르고, 없는 창은 더해 기본 자리의 탭으로 고른다", () => {
  state().showWindow("screener");
  expect(shownTab("screener")).toBe(true);
  const windows = state().layout.windows.length;
  state().showWindow("themes");
  expect(state().layout.windows).toHaveLength(windows + 1);
  expect(state().layout.windows.at(-1)).toEqual({ id: "themes", link: "a", kind: "themes" });
  expect(shownTab("themes")).toBe(true);
  const side = groupOfWindow(state().layout.placement.dock!.root, windowId("watchlist"))!;
  expect(side.tabs).toContain("themes");
  state().showWindow("themes");
  expect(state().layout.windows).toHaveLength(windows + 1);
});

test("새 창 id는 이미 쓰는 id를 피한다", () => {
  const layout = structuredClone(DEFAULT_LAYOUT);
  layout.windows = layout.windows.map((w) => (w.kind === "screener" ? { ...w, id: windowId("themes") } : w));
  useLayoutStore.setState({ layout });
  state().showWindow("themes");
  expect(state().layout.windows.filter((w) => w.kind === "themes")).toEqual([{ id: "themes-2", link: "a", kind: "themes" }]);
});

test("배치 반영은 같은 배치면 저장하지 않는다", () => {
  const dock = fittedDock(state().layout);
  state().setDock(dock);
  expect(state().revision).toBe(1);
  state().setDock(dock);
  expect(state().revision).toBe(1);
  expect(listGroups(state().layout.placement.dock!.root)).toHaveLength(2);
});

const chart = (id: string, link: LinkColor | null, symbol: SymbolCode, period: ChartWindowState["period"]): ChartWindowState =>
  ({ id: windowId(id), link, kind: "chart", symbol, period, chartSettings: SAVED_CHART_BASE_SETTINGS });

function linked(...extra: WindowState[]) {
  const layout = structuredClone(DEFAULT_LAYOUT);
  layout.windows = [
    chart("a1", "a", "005930", "D"),
    chart("a2", "a", "005930", "W"),
    chart("off", null, "000660", "D"),
    chart("b1", "b", "035420", "5m"),
    { id: windowId("watchlist"), link: null, kind: "watchlist" },
    { id: windowId("screener"), link: null, kind: "screener" },
    ...extra,
  ];
  useLayoutStore.setState({ layout, revision: 0 });
}

const shown = () => Object.fromEntries(chartWindows(state().layout).map((w) => [w.id, [w.symbol, w.period]]));
const SK = { code: "000660", name: "SK하이닉스" };
const SAMSUNG = { code: "005930", name: "삼성전자" };

test("같은 색의 차트 창 하나의 종목을 바꾸면 그 색의 차트가 모두 바뀌고 봉 주기는 각자 그대로다", () => {
  linked();
  const change = state().setSymbol(windowId("a2"), SK);
  expect(shown()).toEqual({
    a1: ["000660", "D"],
    a2: ["000660", "W"],
    off: ["000660", "D"],
    b1: ["035420", "5m"],
  });
  expect(change).toEqual({ changed: ["a1", "a2"], notice: null });
  expect(state().revision).toBe(1);
});

test("색이 다른 차트와 색이 꺼진 차트는 함께 바뀌지 않고, 알리지 않는다", () => {
  linked();
  expect(state().setSymbol(windowId("off"), SAMSUNG)).toEqual({ changed: ["off"], notice: null });
  expect(state().setSymbol(windowId("b1"), SK)).toEqual({ changed: ["b1"], notice: null });
  expect(shown()).toEqual({
    a1: ["005930", "D"],
    a2: ["005930", "W"],
    off: ["005930", "D"],
    b1: ["000660", "5m"],
  });
});

test("여러 차트가 함께 바뀌어도 알림을 돌려주지 않고, 이미 그 종목이면 바뀐 차트가 없다", () => {
  linked();
  expect(state().setSymbol(windowId("a1"), { code: "051910", name: "LG화학" })).toEqual({ changed: ["a1", "a2"], notice: null });
  expect(state().setSymbol(windowId("a1"), { code: "000270" })).toEqual({ changed: ["a1", "a2"], notice: null });
  expect(state().setSymbol(windowId("a1"), { code: "000270" })).toEqual({ changed: [], notice: null });
});

test("차트의 색을 이미 쓰는 색으로 바꾸면 그 색의 종목을 따르고, 쓰는 차트가 없는 색이면 종목을 그대로 둔다", () => {
  linked();
  state().setLink(windowId("off"), "a", firstChart().id);
  expect(state().layout.windows.find((w) => w.id === "off")).toMatchObject({ link: "a", symbol: "005930", period: "D" });
  state().setLink(windowId("b1"), "c", firstChart().id);
  expect(state().layout.windows.find((w) => w.id === "b1")).toMatchObject({ link: "c", symbol: "035420", period: "5m" });
  state().setLink(windowId("b1"), "a", firstChart().id);
  expect(shown().b1).toEqual(["005930", "5m"]);
  expect(state().revision).toBe(3);
});

test("같은 연동 그룹을 쓰는 다른 창만 센다", () => {
  const windows = [{ id: windowId("x"), link: "a" }, { id: windowId("y"), link: "a" }, { id: windowId("z"), link: "b" }, { id: windowId("w"), link: null }, { id: windowId("v"), link: "j" }] as WindowState[];
  expect([linkedWindowCount(windows, "a", windowId("x")), linkedWindowCount(windows, "b", windowId("x")), linkedWindowCount(windows, "c", windowId("x")), linkedWindowCount(windows, "j", windowId("x"))]).toEqual([1, 1, 0, 1]);
  linked();
  state().setLink(windowId("watchlist"), "b", firstChart().id);
  expect(state().layout.windows.filter((w) => w.kind !== "chart").map((w) => [w.id, w.link])).toEqual([
    ["watchlist", "b"], ["screener", null],
  ]);
  expect(state().revision).toBe(1);
});

test("색 A인 보내는 창이 종목을 보내면 A인 차트만 바뀌고, A인 차트가 없으면 아무것도 바꾸지 않고 알림도 없다", () => {
  linked();
  state().setLink(windowId("watchlist"), "a", firstChart().id);
  const revision = state().revision;
  expect(state().sendSymbol(windowId("watchlist"), windowId("off"), SK)).toEqual({ changed: ["a1", "a2"], notice: null });
  expect(shown()).toMatchObject({ a1: ["000660", "D"], a2: ["000660", "W"], off: ["000660", "D"], b1: ["035420", "5m"] });
  expect(state().sendSymbol(windowId("watchlist"), windowId("off"), SAMSUNG).changed).toEqual(["a1", "a2"]);
  expect(shown().off).toEqual(["000660", "D"]);

  state().setLink(windowId("screener"), "c", firstChart().id);
  const before = state().layout;
  const after = state().revision;
  expect(state().sendSymbol(windowId("screener"), windowId("off"), SK)).toEqual({ changed: [], notice: null });
  expect(state().layout).toBe(before);
  expect(state().revision).toBe(after);
  expect(after).toBeGreaterThan(revision);
});

test("페이지가 색 A로 보내면 A인 차트가 바뀌고, 그 색의 차트가 없거나 색이 꺼져 있으면 활성 칸의 차트가 바뀐다", () => {
  linked();
  expect(state().sendSymbolToLink("a", windowId("off"), SK)).toEqual({ changed: ["a1", "a2"], notice: null });
  expect(shown().off).toEqual(["000660", "D"]);
  expect(state().sendSymbolToLink("c", windowId("off"), SAMSUNG)).toEqual({ changed: ["off"], notice: null });
  expect(state().sendSymbolToLink(null, windowId("b1"), SAMSUNG)).toEqual({ changed: ["b1"], notice: null });
  expect(shown()).toMatchObject({ a1: ["000660", "D"], a2: ["000660", "W"], off: ["005930", "D"], b1: ["005930", "5m"] });
});

test("색이 꺼진 보내는 창은 외부 창을 바꾸지 않고, 휴대폰 목록(sender=null)만 활성 칸을 바꾼다", () => {
  linked();
  expect(state().sendSymbol(windowId("watchlist"), windowId("off"), SAMSUNG)).toEqual({ changed: [], notice: null });
  expect(state().sendSymbol(windowId("screener"), windowId("a2"), SK)).toEqual({ changed: [], notice: null });
  expect(shown()).toEqual({
    a1: ["005930", "D"],
    a2: ["005930", "W"],
    off: ["000660", "D"],
    b1: ["035420", "5m"],
  });
  expect(state().sendSymbol(null, windowId("b1"), SAMSUNG)).toEqual({ changed: ["b1"], notice: null });
  expect(shown().b1).toEqual(["005930", "5m"]);
});

test("종목을 바꾸면 그 색의 모든 차트의 종목이 바뀌고 봉 주기는 각자 그대로다", () => {
  linked();
  state().setSymbol(windowId("a1"), { code: "IDX:001" });
  expect([shown().a1, shown().a2]).toEqual([["IDX:001", "D"], ["IDX:001", "W"]]);
  state().setSymbol(windowId("a1"), SAMSUNG);
  expect([shown().a1, shown().a2]).toEqual([["005930", "D"], ["005930", "W"]]);
});

test("보내는 창이 보고 있는 종목은 자기 색의 차트 종목이고, 색이 꺼져 있으면 활성 칸의 종목, 그 색의 차트가 없으면 없다", () => {
  linked();
  const layout = () => state().layout;
  expect(watchedSymbol(layout(), windowId("watchlist"), windowId("b1"), state().groupSymbols)).toBe("035420");
  expect(watchedSymbol(layout(), null, windowId("off"), state().groupSymbols)).toBe("000660");
  state().setLink(windowId("watchlist"), "a", firstChart().id);
  expect(watchedSymbol(layout(), windowId("watchlist"), windowId("b1"), state().groupSymbols)).toBe("005930");
  state().setLink(windowId("watchlist"), "c", firstChart().id);
  expect(watchedSymbol(layout(), windowId("watchlist"), windowId("b1"), state().groupSymbols)).toBeNull();
});

test("색을 맞추면 앞선 차트의 종목을 따른다", () => {
  linked();
  state().setLink(windowId("off"), "a", firstChart().id);
  expect(shown().off).toEqual(["005930", "D"]);
});

test("차트 더하기는 원본 칸의 종목·봉 주기·연동 그룹만 물려받아 기본 설정으로 원본 옆 묶음에 놓고, 8개가 차면 더하지 않는다", () => {
  const source = { ...firstChart(), symbol: "005930", period: "W" as const, link: "b" as const, chartSettings: { ...SAVED_CHART_BASE_SETTINGS, style: "line" as const, visibleBars: 120, compare: ["000660"], showOhlcChange: true }, settingsByPeriod: { minute: { ...CODE_DEFAULT_PERIOD_SETTINGS.minute, style: "area" as const } } };
  useLayoutStore.setState({ layout: { ...state().layout, windows: state().layout.windows.map((w) => (w.id === source.id ? source : w)) } });
  const id = state().addChart(source.id, room);
  if (!id) throw new Error("차트 창을 더하지 못했습니다");
  expect(chartWindow(state().layout, id)).toEqual({ id, kind: "chart", link: "b", symbol: "005930", period: "W", chartSettings: defaultChartSettings("W") });
  state().setPeriod(id, "5m");
  expect(chartWindow(state().layout, id).chartSettings).toEqual(defaultChartSettings("5m"));
  state().setPeriod(id, "W");
  expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  const dock = state().layout.placement.dock!;
  const boxes = layoutDock(dock.root, room.area, room.gap).groups;
  const boxOf = (window: string) => boxes.find((box) => box.group.tabs.includes(windowId(window)))!.rect;
  expect(boxOf(id).x).toBeGreaterThan(boxOf(source.id).x + boxOf(source.id).w);
  expect(boxOf(id).y).toBe(boxOf(source.id).y);

  while (chartWindows(state().layout).length < 8) expect(state().addChart(source.id, room)).not.toBeNull();
  const full = state().layout;
  expect(state().addChart(source.id, room)).toBeNull();
  expect(state().layout).toBe(full);
  expect(full.windows.length).toBeLessThanOrEqual(MAX_WINDOWS);
  expect(new Set(full.windows.map((w) => w.id)).size).toBe(full.windows.length);
  expect(listGroups(full.placement.dock!.root).flatMap((group) => group.tabs).sort()).toEqual(full.windows.map((w) => w.id).sort());
});

test("이미 있는 종류를 다시 보이면 창 수가 그대로이고 기록하지 않는다", () => {
  state().showWindow("screener");
  expect(state().layout.windows).toHaveLength(DEFAULT_LAYOUT.windows.length);
  expect(shownTab("screener")).toBe(true);
  expect(state().steps).toHaveLength(0);
});

test("마지막 차트 창은 닫지 않는다", () => {
  const before = state().layout;
  expect(state().closeWindow(firstChart().id)).toBe(false);
  expect(state().layout).toBe(before);
});

test("묶음의 마지막 탭을 닫으면 묶음이 사라지고 이웃이 자리를 채운다", () => {
  for (const id of ["watchlist", "screener"]) expect(state().closeWindow(windowId(id))).toBe(true);
  expect(state().layout.windows.map((w) => w.kind)).toEqual(["chart"]);
  expect(state().layout.placement.dock!.root).toEqual({ kind: "group", id: "g1", tabs: [firstChart().id], active: firstChart().id });
});

test("더하기 → 닫기 → 되돌리기 → 되돌리기 뒤 처음 창 목록과 배치로 돌아온다", () => {
  const start = arrangement();
  const id = state().addChart(firstChart().id, room)!;
  expect(state().closeWindow(windowId("screener"))).toBe(true);
  expect(state().steps).toHaveLength(2);
  state().undoArrangement();
  expect(state().layout.windows.some((w) => w.id === "screener")).toBe(true);
  expect(state().layout.windows.some((w) => w.id === id)).toBe(true);
  state().undoArrangement();
  expect(arrangement()).toEqual(start);
  expect(state().steps).toHaveLength(0);
  const revision = state().revision;
  state().undoArrangement();
  expect(state().revision).toBe(revision);
});

test(`배치 기록은 최근 ${ARRANGEMENT_STEPS}단계만 남기고, 레이아웃을 통째로 열면 비운다`, () => {
  const start = arrangement();
  for (let n = 0; n < ARRANGEMENT_STEPS + 1; n += 1) {
    if (n % 2 === 0) state().showWindow("themes");
    else state().closeWindow(windowId("themes"));
  }
  expect(state().steps).toHaveLength(ARRANGEMENT_STEPS);
  for (let n = 0; n < ARRANGEMENT_STEPS; n += 1) state().undoArrangement();
  expect(state().layout.windows.some((w) => w.kind === "themes")).toBe(true);
  expect(arrangement()).not.toEqual(start);

  state().showWindow("themes");
  state().closeWindow(windowId("screener"));
  state().load(structuredClone(DEFAULT_LAYOUT));
  expect(state().steps).toHaveLength(0);
  state().undoArrangement();
  expect(state().layout.windows.some((w) => w.id === "screener")).toBe(true);
});

test("탭 고르기와 배치 맞추기는 기록하지 않고, 경계 옮기기는 한 단계로 기록한다", () => {
  state().selectTab(windowId("screener"));
  state().settleDock(fittedDock(state().layout));
  expect(state().steps).toHaveLength(0);
  const dock = fittedDock(state().layout);
  if (dock.root.kind !== "split") throw new Error("기본 배치가 나뉘어 있지 않습니다");
  state().setDock({ ...dock, root: { ...dock.root, ratio: 0.6 } });
  expect(state().steps).toHaveLength(1);
  state().undoArrangement();
  expect(state().layout.placement.dock).toBe(dock);
});

test("닫은 차트를 되돌리면 그 창의 종목·봉 주기·차트 설정이 돌아오고, 남은 창의 내용은 지금 값을 유지한다", () => {
  const id = state().addChart(firstChart().id, room)!;
  state().setSymbol(id, { code: "005930", name: "삼성전자" });
  state().setPeriod(id, "W");
  state().setStyle(id, "area");
  state().setVisibleBars(id, 90);
  const closed = chartWindow(state().layout, id);
  expect(state().closeWindow(id)).toBe(true);
  state().setPeriod(firstChart().id, "M");
  state().undoArrangement();
  expect(chartWindow(state().layout, id)).toEqual(closed);
  expect(firstChart().period).toBe("M");
  expect(windowRefs(state().layout.windows).map((w) => w.id)).toContain(id);
});

test("닫은 연동 차트를 되돌리면 지금 같은 색 차트의 종목을 따르고 봉 주기와 차트 설정은 닫을 때 값이다", () => {
  linked();
  const closed = chartWindows(state().layout).find((w) => w.id === "a2")!;
  expect(state().closeWindow(windowId("a2"))).toBe(true);
  state().setSymbol(windowId("a1"), SK);
  state().setLink(windowId("off"), "b", firstChart().id);
  state().undoArrangement();
  expect(shown().a2).toEqual(["000660", "W"]);
  expect(chartWindows(state().layout).find((w) => w.id === "a2")!.chartSettings).toBe(closed.chartSettings);
  expect(new Set(chartWindows(state().layout).filter((w) => w.link === "a").map((w) => w.symbol)).size).toBe(1);
  expect(new Set(chartWindows(state().layout).filter((w) => w.link === "b").map((w) => w.symbol)).size).toBe(1);
});

test("묶음 더하기는 기존 창 옮기기와 새 차트 더하기를 각각 한 번에 되돌린다", () => {
  state().settleDock(fittedDock(state().layout));
  const original = arrangement();
  state().showWindow("watchlist", "g1");
  expect(groupOfWindow(fittedDock(state().layout).root, windowId("watchlist"))?.id).toBe("g1");
  expect(state().steps).toHaveLength(1);
  state().showWindow("watchlist", "g1");
  expect(state().steps).toHaveLength(1);
  state().undoArrangement();
  expect(arrangement()).toEqual(original);
  const id = state().addChart(firstChart().id, room, "g2");
  expect(id).not.toBeNull();
  if (!id) throw new Error("차트를 더하지 못했습니다");
  expect(groupOfWindow(fittedDock(state().layout).root, id)?.id).toBe("g2");
  expect(state().steps).toHaveLength(1);
  state().undoArrangement();
  expect(arrangement()).toEqual(original);
});

test("사라진 묶음에는 창이나 기록을 더하지 않는다", () => {
  const before = arrangement();
  state().showWindow("themes", "missing");
  expect(state().addChart(firstChart().id, room, "missing")).toBeNull();
  expect(arrangement()).toEqual(before);
  expect(state().steps).toHaveLength(0);
});

test("settlePlacement(dirty: false)는 배치를 메모리에 반영하되 revision을 올리지 않는다", () => {
  const beforeRevision = state().revision;
  const settled = { ...state().layout.placement, dock: fittedDock(state().layout) };
  state().settlePlacement(settled, { dirty: false });
  expect(state().layout.placement).toEqual(settled);
  expect(state().revision).toBe(beforeRevision);
});


test("도킹 떠 있는 창의 한 동작을 한 단계로 기록하고 되돌리기는 원래 묶음 기억도 되살린다", () => {
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, placementMode: "dock" } }));
  state().load(structuredClone(DEFAULT_LAYOUT));
  const dock = fittedDock(state().layout);
  state().settleDock(dock);
  const id = windowId("screener");
  const origin = groupOfWindow(dock.root, id)!.id;
  const floated = detachWindow(dock, id, { x: .2, y: .2, w: .3, h: .4 });
  expect(state().commitDock({ session: state().session, expected: dock, next: floated })).toBe(true);
  expect(state().steps).toHaveLength(1);
  expect(state().dockOrigins.get(id)).toBe(origin);
  const moved = moveFloat(floated, "f1", { x: .3, y: .2, w: .3, h: .4 });
  state().commitDock({ session: state().session, expected: floated, next: moved });
  expect(state().steps).toHaveLength(2);
  state().attachFloat("f1");
  expect(state().steps).toHaveLength(3);
  expect(groupOfWindow(state().layout.placement.dock!.root, id)?.id).toBe(origin);
  expect(state().dockOrigins.has(id)).toBe(false);
  state().undoArrangement();
  expect(state().layout.placement.dock).toBe(moved);
  expect(state().dockOrigins.get(id)).toBe(origin);
  state().undoArrangement();
  expect(state().layout.placement.dock).toBe(floated);
  state().undoArrangement();
  expect(state().layout.placement.dock).toBe(dock);
});

test("다중 탭 떠 있는 창에서 비활성 탭을 고르면 활성 탭을 바꾸고 앞으로 가져온다", () => {
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, placementMode: "dock" } }));
  state().load(structuredClone(DEFAULT_LAYOUT));
  state().openWindow("trades");
  const base = fittedDock(state().layout);
  const f1 = detachWindow(base, windowId("screener"), { x: .1, y: .1, w: .3, h: .4 });
  const f2 = detachWindow(f1, windowId("trades"), { x: .5, y: .1, w: .3, h: .4 });
  const multi = {
    ...f2,
    floats: [
      { ...f2.floats[0]!, tabs: [windowId("screener"), windowId("watchlist")], active: windowId("screener") },
      f2.floats[1]!,
    ],
  };
  const pruned = {
    ...multi,
    root: { kind: "group" as const, id: "g1", tabs: [windowId("cell-0")], active: windowId("cell-0") },
  };
  state().setDock(pruned);
  state().markSaved();
  state().selectTab(windowId("watchlist"));
  expect(state().dirty).toBe(false);
  expect(state().layout.placement.dock?.floats.at(-1)).toMatchObject({
    id: "f1",
    active: windowId("watchlist"),
  });
});

test("오래된 도킹 세션·배치·방식의 커밋을 거절하고 같은 배치는 기록하지 않는다", () => {
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, placementMode: "dock" } }));
  state().load(structuredClone(DEFAULT_LAYOUT));
  const dock = fittedDock(state().layout);
  state().settleDock(dock);
  const session = state().session;
  const next = detachWindow(dock, windowId("screener"), { x: .1, y: .1, w: .3, h: .4 });
  expect(state().commitDock({ session, expected: dock, next: { ...dock } })).toBe(true);
  expect(state().steps).toHaveLength(0);
  expect(state().commitDock({ session: session - 1, expected: dock, next })).toBe(false);
  expect(state().commitDock({ session, expected: { ...dock }, next })).toBe(false);
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, placementMode: "canvas" } }));
  expect(state().commitDock({ session, expected: dock, next })).toBe(false);
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, placementMode: "dock" } }));
  state().commitDock({ session, expected: dock, next });
  state().load(state().layout);
  expect(state().dockOrigins.size).toBe(0);
  expect(state().commitDock({ session, expected: next, next: dock })).toBe(false);
  state().attachFloat("f1");
  expect(state().layout.placement.dock!.floats).toHaveLength(0);
});


test("저장하지 않은 기본 도킹의 커밋은 초기 저장 없이 원래 묶음을 기억하고 한 단계로 되돌린다", () => {
  useUiStore.getState().setPlacementMode("dock");
  state().load(structuredClone(DEFAULT_LAYOUT));
  const dock = fittedDock(state().layout);
  expect(state().commitDock({ session: state().session, expected: null, next: dock })).toBe(true);
  expect(state().layout.placement.dock).toBeNull();
  expect(state().steps).toHaveLength(0);
  const floated = detachWindow(dock, windowId("screener"), { x: .2, y: .2, w: .3, h: .4 });
  expect(state().commitDock({ session: state().session, expected: null, next: floated })).toBe(true);
  expect(state().dockOrigins.get(windowId("screener"))).toBe("g2");
  expect(state().steps).toHaveLength(1);
  state().undoArrangement();
  expect(state().layout.placement.dock).toBeNull();
});

const fillWithTrades = () => {
  while (state().layout.windows.length < MAX_WINDOWS) expect(state().openWindow("trades")).not.toBeNull();
};

test("창이 상한 50개이면 새 창과 복제는 아무것도 바꾸지 않고 열려 있는 종류는 첫 창을 고른다", () => {
  state().showWindow("themes");
  fillWithTrades();
  const before = arrangement();
  expect(state().addChart(firstChart().id, room)).toBeNull();
  expect(state().openWindow("book")).toBeNull();
  expect(state().openWindow("trades")).toBeNull();
  expect(state().duplicateWindow(windowId("trades"))).toBeNull();
  expect(arrangement()).toEqual(before);
  state().showWindow("trades");
  expect(state().layout.windows).toHaveLength(MAX_WINDOWS);
  expect(shownTab("trades")).toBe(true);
});

test("같은 종류 창 더하기는 kind-2 id로 둘째 창을 만들고 그 탭을 고른다", () => {
  state().openWindow("trades");
  expect(state().openWindow("trades")).toBe("trades-2");
  expect(state().layout.windows.filter((w) => w.kind === "trades")).toEqual([{ id: "trades", link: "a", kind: "trades" }, { id: "trades-2", link: "a", kind: "trades" }]);
  expect(groupOfWindow(state().layout.placement.dock!.root, windowId("trades-2"))?.active).toBe("trades-2");
  expect(state().openWindow("watchlist")).toBe("watchlist-2");
  expect(state().layout.windows.filter((w) => w.kind === "watchlist")).toHaveLength(2);
});

test("창 보이기는 같은 종류가 여럿이면 창 목록 순서의 첫 창을 고른다", () => {
  state().openWindow("trades");
  state().openWindow("trades");
  expect(shownTab("trades")).toBe(false);
  expect(groupOfWindow(state().layout.placement.dock!.root, windowId("trades-2"))?.active).toBe("trades-2");
  state().showWindow("trades");
  expect(groupOfWindow(state().layout.placement.dock!.root, windowId("trades"))?.active).toBe("trades");
  const windows = state().layout.windows.length;
  state().showWindow("trades");
  expect(state().layout.windows).toHaveLength(windows);
});

test("복제는 연동 그룹을 옮긴 새 창을 같은 묶음의 그 탭 바로 오른쪽에 놓고 고른다", () => {
  state().openWindow("order");
  state().setLink(windowId("order"), "a", firstChart().id);
  const group = () => groupOfWindow(state().layout.placement.dock!.root, windowId("order"))!;
  state().openWindow("trades", group().id);
  expect(group().tabs.slice(-2)).toEqual(["order", "trades"]);
  const copy = state().duplicateWindow(windowId("order"));
  expect(copy).toBe("order-2");
  expect(state().layout.windows.find((w) => w.id === copy)).toEqual({ id: "order-2", link: "a", kind: "order", venue: "krx" });
  expect(group().tabs.slice(-3)).toEqual(["order", "order-2", "trades"]);
  expect(group().active).toBe("order-2");
  expect(state().steps.at(-1)?.before.windows.some((w) => w.id === "order-2")).toBe(false);
  state().undoArrangement();
  expect(state().layout.windows.some((w) => w.id === "order-2")).toBe(false);
});

test("새 순위 창은 앱 전체 거래소와 상관없이 통합·거래대금·시장 전체·ETF·ETN 빼기 켬으로 시작하고 복제는 설정까지 옮긴다", () => {
  try {
    useUiStore.getState().setVenue("nxt");
    const id = state().openWindow("ranking");
    expect(id).toBe("ranking");
    const expected = { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false };
    expect(state().layout.windows.find((w) => w.id === id)).toEqual({ id: "ranking", link: "a", kind: "ranking", ranking: expected });
    expect(state().openWindow("ranking")).toBe("ranking-2");
    state().setLink(windowId("ranking"), "b", firstChart().id);
    const copy = state().duplicateWindow(windowId("ranking"));
    expect(copy).toBe("ranking-3");
    expect(state().layout.windows.find((w) => w.id === copy)).toEqual({ id: "ranking-3", link: "b", kind: "ranking", ranking: expected });
    useUiStore.getState().setVenue("combined");
    state().openWindow("ranking");
    expect(state().layout.windows.find((w) => w.id === "ranking-4")).toMatchObject({ ranking: { venue: "combined" } });
  } finally {
    useUiStore.getState().setVenue("combined");
  }
});

test("창별 상태 setter 둘은 그 종류의 창에만 값을 쓰고 null이면 값을 지운다", () => {
  state().openWindow("watchlist");
  state().openWindow("trades");
  state().openWindow("order");
  const find = (id: string) => state().layout.windows.find((w) => w.id === id)!;
  state().setWindowScreen(windowId("screener"), "S-고가");
  state().pinSymbol(windowId("trades"), "005930");
  state().pinSymbol(windowId("order"), "000660");
  expect(find("watchlist-2")).toEqual({ id: "watchlist-2", link: "a", kind: "watchlist" });
  expect(find("watchlist")).toEqual({ id: "watchlist", link: "a", kind: "watchlist" });
  expect(find("screener")).toEqual({ id: "screener", link: "a", kind: "screener", screen: "S-고가" });
  expect(find("trades")).toEqual({ id: "trades", link: "a", kind: "trades", symbol: "005930" });
  expect(find("order")).toEqual({ id: "order", link: "a", kind: "order", venue: "krx", symbol: "000660" });
  const revision = state().revision;
  expect(state().revision).toBe(revision);
  state().setWindowScreen(windowId("screener"), null);
  state().pinSymbol(windowId("trades"), null);
  expect(find("watchlist-2")).toEqual({ id: "watchlist-2", link: "a", kind: "watchlist" });
  expect(find("screener")).toEqual({ id: "screener", link: "a", kind: "screener" });
  expect(find("trades")).toEqual({ id: "trades", link: "a", kind: "trades" });
});

test("창별 상태 setter는 다른 종류의 창 id와 없는 id에는 아무것도 바꾸지 않고, 고정 종목은 지수를 받지 않는다", () => {
  state().openWindow("trades");
  state().showWindow("themes");
  const before = arrangement();
  const revision = state().revision;
  state().setWindowScreen(windowId("watchlist"), "S1");
  state().pinSymbol(windowId("watchlist"), "005930");
  state().pinSymbol(windowId("screener"), "005930");
  state().pinSymbol(windowId("themes"), "005930");
  state().pinSymbol(firstChart().id, "005930");
  state().pinSymbol(windowId("trades"), "IDX:001");
  expect(arrangement()).toEqual(before);
  expect(state().revision).toBe(revision);
});

test("복제는 창별 상태(관심종목 배열, 고정 종목)도 옮기고 복제본을 바꿔도 원본은 그대로다", () => {
  state().openWindow("order");
  state().pinSymbol(windowId("order"), "005930");
  state().setWindowWatchGrid(windowId("watchlist"), { cols: 1, rows: 1, cells: [], hidden: ["g1"] });
  const orderCopy = state().duplicateWindow(windowId("order"));
  const listCopy = state().duplicateWindow(windowId("watchlist"));
  const find = (id: string | null) => state().layout.windows.find((w) => w.id === id);
  expect(find(orderCopy)).toMatchObject({ kind: "order", venue: "krx", symbol: "005930" });
  expect(find(listCopy)).toMatchObject({ kind: "watchlist", grid: { hidden: ["g1"] } });
  state().pinSymbol(windowId(orderCopy!), null);
  state().setWindowWatchGrid(windowId(listCopy!), null);
  expect(find("order")).toMatchObject({ symbol: "005930" });
  expect(find("watchlist")).toMatchObject({ grid: { hidden: ["g1"] } });
});

test("복제는 없는 창과 떠 있는 창에서는 아무것도 하지 않는다", () => {
  const before = arrangement();
  expect(state().duplicateWindow(windowId("nope"))).toBeNull();
  expect(arrangement()).toEqual(before);
  const dock = fittedDock(state().layout);
  state().setDock(detachWindow(dock, windowId("watchlist"), { x: 10, y: 10, w: 300, h: 300 }));
  expect(state().duplicateWindow(windowId("watchlist"))).toBeNull();
});

const tabsOfChartGroup = (id: WindowId) => groupOfWindow(state().layout.placement.dock!.root, id)!;

test("차트 복제는 종목·봉 주기·차트 설정·연동 그룹을 옮긴 새 차트를 그 탭 바로 오른쪽에 놓고 고르며 한 번 되돌리면 사라진다", () => {
  const settings = { ...SAVED_CHART_BASE_SETTINGS, style: "line" as const };
  const source = { ...chart("src", "b", "000660", "W"), chartSettings: settings, settingsByPeriod: { W: extractPeriodSettings(settings) } } satisfies ChartWindowState;
  const layout = structuredClone(DEFAULT_LAYOUT);
  layout.windows = [source, ...layout.windows.filter((w) => w.kind !== "chart")];
  layout.placement = { v: 1, dock: null, canvas: null };
  useLayoutStore.setState({ layout });
  state().openWindow("trades", groupOfWindow(fittedDock(state().layout).root, windowId("src"))!.id);
  const group = () => tabsOfChartGroup(windowId("src"));
  const stepsBefore = state().steps.length;
  const copyId = state().duplicateWindow(windowId("src"))!;
  const copy = chartWindow(state().layout, copyId);
  expect(copyId).not.toBe("src");
  expect(copy).toEqual({ ...source, id: copyId });
  expect(copy.chartSettings).toEqual(settings);
  expect(group().tabs.slice(group().tabs.indexOf(windowId("src")), group().tabs.indexOf(windowId("src")) + 2)).toEqual(["src", copyId]);
  expect(group().active).toBe(copyId);
  expect(state().steps).toHaveLength(stepsBefore + 1);
  state().undoArrangement();
  expect(state().layout.windows.some((w) => w.id === copyId)).toBe(false);
  expect(group().tabs).not.toContain(copyId);
});

test("잠긴 차트의 복제본은 잠기고 잠기지 않은 차트의 복제본은 잠기지 않는다", () => {
  const source = firstChart().id;
  expect(state().duplicateWindow(source)).not.toBeNull();
  expect(state().lockedWindows).toEqual([]);
  useLayoutStore.setState({ lockedWindows: [source] });
  const locked = state().duplicateWindow(source)!;
  expect(state().lockedWindows).toEqual([source, locked]);
});

test("차트가 8개이면 복제는 거절하고 아무것도 바꾸지 않는다", () => {
  while (chartWindows(state().layout).length < 8) expect(state().addChart(firstChart().id, room)).not.toBeNull();
  const before = arrangement();
  expect(state().duplicateWindow(firstChart().id)).toBeNull();
  expect(arrangement()).toEqual(before);
});

test("창이 50개이면 차트 복제는 거절하고 아무것도 바꾸지 않는다", () => {
  fillWithTrades();
  const before = arrangement();
  expect(state().duplicateWindow(firstChart().id)).toBeNull();
  expect(arrangement()).toEqual(before);
});

test("같은 종류가 둘 이상인 창 이름에는 차트를 포함해 창 목록 순서의 번호가 붙는다", () => {
  const refs = (...ids: [string, WindowKind][]) => ids.map(([id, kind]) => ({ id: windowId(id), kind }));
  const windows = refs(["cell-0", "chart"], ["cell-1", "chart"], ["trades-2", "trades"], ["book", "book"], ["trades", "trades"]);
  expect(windows.map((w) => windowName(windows, w))).toEqual(["차트 1", "차트 2", "체결 1", "10호가", "체결 2"]);
  expect(windowName(windows.slice(0, 1), windows[0]!)).toBe("차트");
  expect(windowName(windows.slice(0, 4), windows[2]!)).toBe("체결");
});

test("창 50개를 모두 따로 묶은 도킹 배치, 일부를 띄운 도킹 배치, 캔버스 배치를 함께 담아도 64KB보다 작다", () => {
  const ids = Array.from({ length: MAX_WINDOWS }, (_, n) => windowId(`trades-${n + 1}-with-a-long-window-identifier`));
  const rect = (n: number) => ({ x: 123.45678901234567 + n, y: 234.56789012345678 + n, w: 345.6789012345678, h: 456.789012345678 });
  const tree = (docked: readonly WindowId[], from: number, to: number): DockNode => {
    const middle = from + Math.ceil((to - from) / 2);
    return to - from === 1
      ? { kind: "group", id: `g${from}`, tabs: [docked[from]!], active: docked[from]! }
      : { kind: "split", dir: from % 2 === 0 ? "row" : "column", ratio: 0.5123456789012345, first: tree(docked, from, middle), second: tree(docked, middle, to) };
  };
  const separate: DockPlacement = { root: tree(ids, 0, ids.length), floats: [] };
  const mixed: DockPlacement = { root: tree(ids.slice(0, 26), 0, 26), floats: ids.slice(26).map((window, n) => ({ id: `f${n + 1}`, tabs: [window], active: window, rect: rect(n) })) };
  const canvas: CanvasPlacement = { rects: Object.fromEntries(ids.map((id, n) => [id, rect(n)])), order: ids };
  for (const dock of [separate, mixed]) {
    const placement: Placement = { v: 1, dock, canvas };
    expect(byteLength(JSON.stringify(placement))).toBeLessThan(PAYLOAD_LIMIT_BYTES);
  }
});

test("시세 창이 보이는 종목은 고정 종목이 연동 그룹과 활성 칸보다 먼저이고, 고정이 없으면 지금 규칙과 같다", () => {
  linked();
  state().openWindow("trades", undefined, { link: null });
  state().openWindow("book", undefined, { link: null });
  const layout = () => state().layout;
  const shownIn = (id: string, active: string) => linkedWindowSymbol(layout(), windowId(id), windowId(active), state().groupSymbols);
  expect([shownIn("trades", "off"), shownIn("trades", "b1")]).toEqual(["000660", "035420"]);
  state().setLink(windowId("book"), "a", firstChart().id);
  expect(shownIn("book", "b1")).toBe(watchedSymbol(layout(), windowId("book"), windowId("b1"), state().groupSymbols));
  state().pinSymbol(windowId("trades"), "005930");
  state().pinSymbol(windowId("book"), "005930");
  expect([shownIn("trades", "off"), shownIn("trades", "b1"), shownIn("book", "b1")]).toEqual(["005930", "005930", "005930"]);
  state().setSymbol(windowId("a1"), SK);
  expect(shownIn("book", "b1")).toBe("005930");
  state().pinSymbol(windowId("trades"), null);
  expect(shownIn("trades", "b1")).toBe("035420");
});

test("고정된 창에 연동 그룹을 고르면 고정이 풀리고 그 색을 따르며, 끔을 고르면 고정이 남는다", () => {
  linked();
  state().openWindow("trades", undefined, { link: null });
  state().pinSymbol(windowId("trades"), "005930");
  state().setLink(windowId("trades"), null, firstChart().id);
  expect(state().layout.windows.find((w) => w.id === "trades")).toMatchObject({ symbol: "005930" });
  state().setLink(windowId("trades"), "b", firstChart().id);
  const trades = state().layout.windows.find((w) => w.id === "trades")!;
  expect(trades).toEqual({ id: "trades", link: "b", kind: "trades" });
  expect(linkedWindowSymbol(state().layout, windowId("trades"), windowId("off"), state().groupSymbols)).toBe("035420");
});

test("관심종목·조건검색의 보이는 종목은 창 종목이 아니라 보내는 규칙으로만 정해진다", () => {
  linked();
  state().openWindow("trades", undefined, { link: null });
  state().pinSymbol(windowId("trades"), "005930");
  const layout = () => state().layout;
  expect(watchedSymbol(layout(), windowId("watchlist"), windowId("b1"), state().groupSymbols)).toBe("035420");
  expect(watchedSymbol(layout(), windowId("trades"), windowId("b1"), state().groupSymbols)).toBe("035420");
  expect(watchedSymbol(layout(), null, windowId("off"), state().groupSymbols)).toBe("000660");
});

test("새 창은 활성 창의 연동 그룹을 상속하고, 활성 창이 무그룹이거나 없으면 마지막 사용 연동 그룹, 그것도 없으면 A로 만든다", () => {
  linked();
  touchWindow(windowId("b1"));
  const bookId = state().openWindow("book")!;
  expect(state().layout.windows.find((w) => w.id === bookId)?.link).toBe("b");
  expect(linkedWindowSymbol(state().layout, bookId, windowId("a1"), state().groupSymbols)).toBe("035420");

  touchWindow(windowId("off"));
  const tradesId = state().openWindow("trades")!;
  expect(state().layout.windows.find((w) => w.id === tradesId)?.link).toBe("b");
  expect(linkedWindowSymbol(state().layout, tradesId, windowId("a1"), state().groupSymbols)).toBe("035420");

  state().setLink(tradesId, "c", firstChart().id);
  state().setLink(tradesId, null, firstChart().id);
  touchWindow(tradesId);
  const orderId = state().openWindow("order")!;
  expect(state().layout.windows.find((w) => w.id === orderId)?.link).toBe("b");
  expect(linkedWindowSymbol(state().layout, orderId, windowId("a1"), state().groupSymbols)).toBe("035420");

  resetActiveWindow();
  const unlinked = structuredClone(DEFAULT_LAYOUT);
  unlinked.windows = unlinked.windows.map((w) => ({ ...w, link: null }));
  useLayoutStore.setState({ layout: unlinked, lastUsedLink: null, groupSymbols: {} });
  const fallbackId = state().openWindow("premarket")!;
  expect(state().layout.windows.find((w) => w.id === fallbackId)?.link).toBeNull();
  const senderFallbackId = state().openWindow("ranking")!;
  expect(state().layout.windows.find((w) => w.id === senderFallbackId)?.link).toBe(DEFAULT_LINK_COLOR);
});

test("새 차트는 활성 창의 연동 그룹을 상속해 그 그룹의 현재 종목을 따르고, 명시적 null은 무그룹을 유지한다", () => {
  linked();
  state().openWindow("trades", undefined, { link: "b" });
  touchWindow(windowId("trades"));
  const chartId = state().addChart(windowId("a1"), room)!;
  expect(chartWindow(state().layout, chartId)).toMatchObject({ id: chartId, link: "b", symbol: "035420", period: "D" });

  const explicitTrades = state().openWindow("trades", undefined, { link: null })!;
  expect(state().layout.windows.find((w) => w.id === explicitTrades)?.link).toBeNull();
  expect(state().lastUsedLink).toBe("b");

  const explicitChart = state().addChart(windowId("a1"), room, undefined, { link: null })!;
  expect(chartWindow(state().layout, explicitChart)).toMatchObject({ id: explicitChart, link: null, symbol: "005930" });
});

test("배치를 두 번 바꾸고 되돌리기 두 번, 다시 하기 두 번이면 그때마다 창 목록·배치·dockOrigins가 같다", () => {
  state().showWindow("themes");
  const first = { ...arrangement(), origins: state().dockOrigins };
  expect(state().closeWindow(windowId("screener"))).toBe(true);
  const second = { ...arrangement(), origins: state().dockOrigins };
  state().undoArrangement();
  state().undoArrangement();
  expect(state().redos).toHaveLength(2);
  state().redoArrangement();
  expect({ ...arrangement(), origins: state().dockOrigins }).toEqual(first);
  state().redoArrangement();
  expect({ ...arrangement(), origins: state().dockOrigins }).toEqual(second);
  expect(state().redos).toHaveLength(0);
  expect(state().steps).toHaveLength(2);
  const revision = state().revision;
  state().redoArrangement();
  expect(state().revision).toBe(revision);
});

test("되돌린 뒤 새 배치 변경이나 load는 다시 하기를 비우고, 탭 고르기와 settleDock은 비우지 않는다", () => {
  state().showWindow("themes");
  state().undoArrangement();
  expect(state().redos).toHaveLength(1);
  state().selectTab(windowId("screener"));
  state().settleDock(fittedDock(state().layout));
  expect(state().redos).toHaveLength(1);
  state().closeWindow(windowId("screener"));
  expect(state().redos).toHaveLength(0);
  state().undoArrangement();
  expect(state().redos).toHaveLength(1);
  state().load(structuredClone(DEFAULT_LAYOUT));
  expect(state().redos).toHaveLength(0);
});

test("창 닫기를 되돌린 뒤 다시 하면 그 창이 다시 닫힌다", () => {
  expect(state().closeWindow(windowId("screener"))).toBe(true);
  state().undoArrangement();
  expect(state().layout.windows.some((w) => w.id === "screener")).toBe(true);
  state().redoArrangement();
  expect(state().layout.windows.some((w) => w.id === "screener")).toBe(false);
  expect(groupOfWindow(state().layout.placement.dock!.root, windowId("screener"))).toBeNull();
});

test("닫기를 되돌린 뒤 남은 차트의 종목을 바꾸고 다시 하면 남은 차트는 바꾼 종목을 유지한다", () => {
  linked();
  expect(state().closeWindow(windowId("a2"))).toBe(true);
  state().undoArrangement();
  state().setSymbol(windowId("a1"), SK);
  state().redoArrangement();
  expect(state().layout.windows.some((w) => w.id === "a2")).toBe(false);
  expect(chartWindows(state().layout).find((w) => w.id === "a1")?.symbol).toBe(SK.code);
});

test("다시 하기로 돌아오는 연동 차트는 지금 같은 색인 차트의 종목을 따른다", () => {
  linked();
  const added = state().addChart(windowId("a1"), room)!;
  state().undoArrangement();
  state().setSymbol(windowId("a1"), SK);
  state().redoArrangement();
  expect(chartWindows(state().layout).find((w) => w.id === added)?.symbol).toBe(SK.code);
  expect(chartWindows(state().layout).find((w) => w.id === "off")?.symbol).toBe("000660");
});

test("빈 배치에서 시작한 기록을 되돌린 뒤 settlePlacement로 처음 배치를 만들고 다시 하면 빈 배치로 돌아가지 않는다", () => {
  useUiStore.getState().setPlacementMode("dock");
  state().load(structuredClone(DEFAULT_LAYOUT));
  const dock = fittedDock(state().layout);
  const floated = detachWindow(dock, windowId("screener"), { x: .2, y: .2, w: .3, h: .4 });
  state().commitDock({ session: state().session, expected: null, next: floated });
  state().undoArrangement();
  expect(state().layout.placement.dock).toBeNull();
  expect(state().redos).toHaveLength(1);
  const settled = { ...state().layout.placement, dock };
  state().settlePlacement(settled);
  state().redoArrangement();
  expect(state().layout.placement.dock).toEqual(floated);
  state().undoArrangement();
  expect(state().layout.placement.dock).toEqual(dock);
});

test(`다시 하기 기록도 최근 ${ARRANGEMENT_STEPS}단계만 남긴다`, () => {
  for (let n = 0; n < ARRANGEMENT_STEPS + 3; n += 1) {
    const dock = fittedDock(state().layout);
    if (dock.root.kind !== "split") throw new Error("기본 배치가 나뉘어 있지 않습니다");
    state().setDock({ ...dock, root: { ...dock.root, ratio: 0.3 + n * 0.01 } });
  }
  for (let n = 0; n < ARRANGEMENT_STEPS + 3; n += 1) state().undoArrangement();
  expect(state().redos).toHaveLength(ARRANGEMENT_STEPS);
});

const rememberedEntry: OrderEntry = { quantity: 37, usedAt: 1 };
const rememberedKeys = () => Object.keys(useUiStore.getState().prefs.orderEntries).sort();
const rememberOrders = (layoutId: string, windowIds: readonly string[]) => {
  for (const id of windowIds) for (const code of ["005930", "000660"]) useUiStore.getState().rememberOrderEntry(orderEntryKey(layoutId, id, code), rememberedEntry);
};
const otherLayoutId = "other-layout";

const reuseOrderTwo = (reuse: () => WindowId | null) => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const layoutId = state().layout.id;
  state().openWindow("order");
  expect(state().duplicateWindow(windowId("order"))).toBe("order-2");
  expect(state().closeWindow(windowId("order-2"))).toBe(true);
  rememberOrders(layoutId, ["order", "order-2"]);
  rememberOrders(otherLayoutId, ["order-2"]);
  expect(rememberedKeys()).toHaveLength(6);
  expect(reuse()).toBe("order-2");
  expect(rememberedKeys()).toEqual([orderEntryKey(layoutId, "order", "000660"), orderEntryKey(layoutId, "order", "005930"), orderEntryKey(otherLayoutId, "order-2", "000660"), orderEntryKey(otherLayoutId, "order-2", "005930")].sort());
};

test("닫은 호가주문창의 id를 복제가 다시 받으면 그 창의 기억만 지운다", () => reuseOrderTwo(() => state().duplicateWindow(windowId("order"))));

test("닫은 호가주문창의 id를 새 창이 다시 받으면 그 창의 기억만 지운다", () => reuseOrderTwo(() => state().openWindow("order")));

test("호가주문창을 닫기만 하면 그 창의 기억은 남는다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  state().openWindow("order");
  state().duplicateWindow(windowId("order"));
  rememberOrders(state().layout.id, ["order-2"]);
  expect(state().closeWindow(windowId("order-2"))).toBe(true);
  expect(rememberedKeys()).toHaveLength(2);
});

test("지울 기억이 없으면 창을 열어도 ui 상태를 바꾸지 않는다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const before = useUiStore.getState();
  state().openWindow("order");
  state().duplicateWindow(windowId("order"));
  expect(useUiStore.getState()).toBe(before);
});

test("되돌린 호가주문창의 기억은 다시 하기로 새 창이 받을 때 다시 비고 다시 되돌리면 되돌아온다", () => {
  const key = orderEntryKey(state().layout.id, "order-2", "005930");
  const closedEntry = { quantity: 37, usedAt: 1 } as const;
  state().openWindow("order");
  state().duplicateWindow(windowId("order"));
  useUiStore.getState().rememberOrderEntry(key, closedEntry);
  state().closeWindow(windowId("order-2"));
  state().openWindow("order");
  state().undoArrangement();
  state().undoArrangement();
  expect(useUiStore.getState().prefs.orderEntries[key]).toEqual(closedEntry);
  state().redoArrangement();
  state().redoArrangement();
  expect(useUiStore.getState().prefs.orderEntries[key]).toBeUndefined();
  state().undoArrangement();
  state().undoArrangement();
  expect(useUiStore.getState().prefs.orderEntries[key]).toEqual(closedEntry);
});

test("종목 원천이 없는 그룹에서는 새 추종 창에 고아 연동 그룹을 부여하지 않고 활성 칸을 따르게 한다", () => {
  const layout = structuredClone(DEFAULT_LAYOUT);
  layout.windows = layout.windows.map((w) => (w.kind === "chart" ? { ...w, link: null, symbol: "005930" } : { ...w, link: null }));
  useLayoutStore.setState({ layout, lastUsedLink: null, groupSymbols: {} });

  const programId = state().openWindow("program")!;
  expect(state().layout.windows.find((w) => w.id === programId)).toEqual({ id: programId, link: null, kind: "program" });
  expect(linkedWindowSymbol(state().layout, programId, firstChart().id, state().groupSymbols)).toBe("005930");
  expect(state().lastUsedLink).toBeNull();

  const rankingId = state().openWindow("ranking")!;
  expect(state().layout.windows.find((w) => w.id === rankingId)?.link).toBe(DEFAULT_LINK_COLOR);
  touchWindow(rankingId);
  const tradesId = state().openWindow("trades")!;
  expect(state().layout.windows.find((w) => w.id === tradesId)?.link).toBeNull();
  expect(linkedWindowSymbol(state().layout, tradesId, firstChart().id, state().groupSymbols)).toBe("005930");

  state().setLink(tradesId, "c", firstChart().id);
  state().sendSymbolToLink("c", firstChart().id, SK);
  touchWindow(tradesId);
  const bookId = state().openWindow("book")!;
  expect(state().layout.windows.find((w) => w.id === bookId)?.link).toBe("c");
  expect(linkedWindowSymbol(state().layout, bookId, firstChart().id, state().groupSymbols)).toBe("000660");
});

test("연동 그룹의 마지막 추종 창이 해제되거나 닫히면 남은 groupSymbols를 정리해 새 추종 창이 고아 색을 받지 않는다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", "a", "005930", "D"),
      { id: windowId("watchlist"), link: null, kind: "watchlist" },
    ],
  });
  state().setLink(windowId("cell-0"), null, windowId("cell-0"));
  state().setSymbol(windowId("cell-0"), SK);
  const afterUnlink = state().openWindow("program")!;
  expect(state().layout.windows.find((w) => w.id === afterUnlink)?.link).toBeNull();
  expect(linkedWindowSymbol(state().layout, afterUnlink, windowId("cell-0"), state().groupSymbols)).toBe("000660");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930", "D"),
      chart("cell-1", "b", "000660", "D"),
    ],
  });
  touchWindow(windowId("cell-1"));
  expect(state().closeWindow(windowId("cell-1"))).toBe(true);
  const afterCloseChart = state().openWindow("program")!;
  expect(state().layout.windows.find((w) => w.id === afterCloseChart)?.link).toBeNull();
  expect(linkedWindowSymbol(state().layout, afterCloseChart, windowId("cell-0"), state().groupSymbols)).toBe("005930");

  const addedChart = state().addChart(windowId("cell-0"), room)!;
  state().setSymbol(addedChart, SK);
  expect(state().closeWindow(addedChart)).toBe(true);
  const afterCloseAdded = state().openWindow("trades")!;
  expect(state().layout.windows.find((w) => w.id === afterCloseAdded)?.link).toBeNull();
  expect(linkedWindowSymbol(state().layout, afterCloseAdded, windowId("cell-0"), state().groupSymbols)).toBe("005930");

  const tempTrades = state().openWindow("trades", undefined, { link: "c" })!;
  state().sendSymbolToLink("c", windowId("cell-0"), SK);
  expect(state().closeWindow(tempTrades)).toBe(true);
  const afterCloseChartless = state().openWindow("book")!;
  expect(state().layout.windows.find((w) => w.id === afterCloseChartless)?.link).toBeNull();
  expect(linkedWindowSymbol(state().layout, afterCloseChartless, windowId("cell-0"), state().groupSymbols)).toBe("005930");
});

test("차트 없는 연동 그룹의 추종 창을 닫거나 되돌린 뒤 복원하면 groupSymbols와 연동 상속이 함께 돌아온다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [chart("cell-0", null, "005930", "D")],
  });
  const tradesId = state().openWindow("trades", undefined, { link: "c" })!;
  state().sendSymbolToLink("c", windowId("cell-0"), SK);
  expect(state().closeWindow(tradesId)).toBe(true);
  expect(state().groupSymbols.c).toBeUndefined();

  state().undoArrangement();
  expect(linkedWindowSymbol(state().layout, tradesId, windowId("cell-0"), state().groupSymbols)).toBe("000660");
  touchWindow(tradesId);
  const bookId = state().openWindow("book")!;
  expect(state().layout.windows.find((w) => w.id === bookId)?.link).toBe("c");
  expect(linkedWindowSymbol(state().layout, bookId, windowId("cell-0"), state().groupSymbols)).toBe("000660");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [chart("cell-0", null, "005930", "D")],
  });
  const reopened = state().openWindow("trades", undefined, { link: "c" })!;
  state().sendSymbolToLink("c", windowId("cell-0"), SK);
  state().undoArrangement();
  expect(state().groupSymbols.c).toBeUndefined();
  state().redoArrangement();
  expect(linkedWindowSymbol(state().layout, reopened, windowId("cell-0"), state().groupSymbols)).toBe("000660");
  touchWindow(reopened);
  const programId = state().openWindow("program")!;
  expect(state().layout.windows.find((w) => w.id === programId)?.link).toBe("c");
  expect(linkedWindowSymbol(state().layout, programId, windowId("cell-0"), state().groupSymbols)).toBe("000660");
});

test("되돌리기·다시 하기는 라이브 차트 그룹이나 비운 그룹에 과거 groupSymbols를 덮어쓰지 않는다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", "a", "005930", "D"),
      chart("cell-1", null, "035420", "D"),
    ],
  });
  expect(state().closeWindow(windowId("cell-0"))).toBe(true);
  state().setLink(windowId("cell-1"), "a", windowId("cell-1"));
  state().undoArrangement();
  touchWindow(windowId("cell-1"));
  const afterRelinkUndo = state().openWindow("program")!;
  expect(linkedWindowSymbol(state().layout, afterRelinkUndo, windowId("cell-1"), state().groupSymbols)).toBe("035420");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [chart("cell-0", null, "005930", "D")],
  });
  const tradesId = state().openWindow("trades", undefined, { link: "c" })!;
  state().sendSymbolToLink("c", windowId("cell-0"), SK);
  expect(state().closeWindow(tradesId)).toBe(true);
  state().setLink(windowId("cell-0"), "c", windowId("cell-0"));
  state().undoArrangement();
  expect(linkedWindowSymbol(state().layout, tradesId, windowId("cell-0"), state().groupSymbols)).toBe("005930");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [chart("cell-0", null, "005930", "D")],
  });
  const redoTrades = state().openWindow("trades", undefined, { link: "c" })!;
  state().sendSymbolToLink("c", windowId("cell-0"), SK);
  state().undoArrangement();
  state().setLink(windowId("cell-0"), "c", windowId("cell-0"));
  state().redoArrangement();
  expect(linkedWindowSymbol(state().layout, redoTrades, windowId("cell-0"), state().groupSymbols)).toBe("005930");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [chart("cell-0", "a", "000660", "D")],
  });
  state().openWindow("themes");
  state().setLink(windowId("cell-0"), null, windowId("cell-0"));
  state().setSymbol(windowId("cell-0"), SAMSUNG);
  state().setLink(windowId("cell-0"), "a", windowId("cell-0"));
  state().undoArrangement();
  touchWindow(windowId("cell-0"));
  const afterUnrelatedUndo = state().openWindow("program")!;
  expect(linkedWindowSymbol(state().layout, afterUnrelatedUndo, windowId("cell-0"), state().groupSymbols)).toBe("005930");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930", "D"),
      { id: windowId("book"), link: null, kind: "book" },
      { id: windowId("orphan"), link: "d", kind: "trades" },
    ],
  });
  useLayoutStore.setState({ groupSymbols: {} });
  const chartlessTrades = state().openWindow("trades", undefined, { link: "c" })!;
  state().sendSymbolToLink("c", windowId("cell-0"), SK);
  state().openWindow("themes");
  state().setLink(chartlessTrades, null, windowId("cell-0"));
  state().setLink(windowId("book"), "c", windowId("cell-0"));
  state().undoArrangement();
  expect(state().groupSymbols.c).toBe("005930");
  expect(linkedWindowSymbol(state().layout, windowId("book"), windowId("cell-0"), state().groupSymbols)).toBe("005930");

  state().setLink(windowId("book"), null, windowId("cell-0"));
  state().setLink(windowId("orphan"), "c", windowId("cell-0"));
  expect(state().groupSymbols.c).toBeUndefined();
  expect(linkedWindowSymbol(state().layout, windowId("orphan"), windowId("cell-0"), state().groupSymbols)).toBeNull();
  touchWindow(windowId("orphan"));
  const afterEmptyUndo = state().openWindow("program")!;
  expect(state().layout.windows.find((w) => w.id === afterEmptyUndo)?.link).toBeNull();
});

test("차트 복원·잠금 차트 복원·재연동 시 groupSymbols가 손실되지 않고 다중 창 arrange 되돌리기도 보존한다", () => {
  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930", "D"),
      { id: windowId("trades"), link: "c", kind: "trades" },
    ],
  });
  state().sendSymbolToLink("c", windowId("cell-0"), SK);
  state().arrange({
    windows: [
      chart("cell-0", null, "005930", "D"),
      chart("cell-1", "c", "035420", "D"),
    ],
    placement: { v: 1, dock: null, canvas: null },
  });
  useLayoutStore.setState({ groupSymbols: {} });
  state().undoArrangement();
  expect(state().groupSymbols.c).toBe("000660");
  expect(linkedWindowSymbol(state().layout, windowId("trades"), windowId("cell-0"), state().groupSymbols)).toBe("000660");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930", "D"),
      chart("cell-1", "a", "000660", "D"),
    ],
  });
  expect(state().closeWindow(windowId("cell-1"))).toBe(true);
  state().undoArrangement();
  touchWindow(windowId("cell-1"));
  const programId = state().openWindow("program")!;
  expect(state().closeWindow(windowId("cell-1"))).toBe(true);
  expect(linkedWindowSymbol(state().layout, programId, windowId("cell-0"), state().groupSymbols)).toBe("000660");
  touchWindow(programId);
  const bookId = state().openWindow("book")!;
  expect(state().layout.windows.find((w) => w.id === bookId)?.link).toBe("a");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930", "D"),
      chart("cell-1", "a", "000660", "D"),
    ],
  });
  state().setWindowSymbol(windowId("cell-1"), SAMSUNG);
  expect(state().closeWindow(windowId("cell-1"))).toBe(true);
  state().undoArrangement();
  touchWindow(windowId("cell-1"));
  const lockedGroupProgram = state().openWindow("program")!;
  expect(linkedWindowSymbol(state().layout, lockedGroupProgram, windowId("cell-0"), state().groupSymbols)).toBe("000660");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930", "D"),
      chart("cell-1", "a", "000660", "D"),
    ],
  });
  state().setLink(windowId("cell-1"), null, windowId("cell-0"));
  state().setLink(windowId("cell-1"), "a", windowId("cell-0"));
  touchWindow(windowId("cell-1"));
  const relinkedProgram = state().openWindow("program")!;
  expect(state().closeWindow(windowId("cell-1"))).toBe(true);
  expect(linkedWindowSymbol(state().layout, relinkedProgram, windowId("cell-0"), state().groupSymbols)).toBe("000660");

  state().load({
    ...structuredClone(DEFAULT_LAYOUT),
    windows: [
      chart("cell-0", null, "005930", "D"),
      chart("cell-1", "a", "000660", "D"),
    ],
  });
  state().setLink(windowId("cell-1"), null, windowId("cell-0"));
  const added = state().addChart(windowId("cell-1"), room)!;
  touchWindow(added);
  const addedProgram = state().openWindow("program")!;
  expect(state().closeWindow(added)).toBe(true);
  expect(linkedWindowSymbol(state().layout, addedProgram, windowId("cell-0"), state().groupSymbols)).toBe("000660");
  touchWindow(addedProgram);
  const addedBook = state().openWindow("book")!;
  expect(state().layout.windows.find((w) => w.id === addedBook)?.link).toBe("a");
});

test("정규장만 보기 설정은 값이 바뀔 때만 차트 설정과 저장 순서를 바꾼다", () => {
  const id = firstChart().id;
  const startRevision = state().revision;
  expect(chartWindow(state().layout, id).chartSettings.regularHoursOnly).toBe(false);
  state().setRegularHoursOnly(id, false);
  expect(state().revision).toBe(startRevision);
  state().setRegularHoursOnly(id, true);
  expect(chartWindow(state().layout, id).chartSettings.regularHoursOnly).toBe(true);
  expect(state().revision).toBe(startRevision + 1);
  state().setRegularHoursOnly(id, true);
  expect(state().revision).toBe(startRevision + 1);
  state().setRegularHoursOnly(id, false);
  expect(chartWindow(state().layout, id).chartSettings.regularHoursOnly).toBe(false);
  expect(state().revision).toBe(startRevision + 2);
});

test("캔들을 지표 위에·가격만 축에 맞춤 설정은 값이 바뀔 때만 차트 설정과 저장 순서를 바꾼다", () => {
  const id = firstChart().id;
  const startRevision = state().revision;
  expect(chartWindow(state().layout, id).chartSettings.candlesOnTop).toBe(false);
  expect(chartWindow(state().layout, id).chartSettings.scalePriceOnly).toBe(true);
  state().setCandlesOnTop(id, false);
  state().setScalePriceOnly(id, true);
  expect(state().revision).toBe(startRevision);
  state().setCandlesOnTop(id, true);
  expect(chartWindow(state().layout, id).chartSettings.candlesOnTop).toBe(true);
  expect(state().revision).toBe(startRevision + 1);
  state().setCandlesOnTop(id, true);
  expect(state().revision).toBe(startRevision + 1);
  state().setScalePriceOnly(id, false);
  expect(chartWindow(state().layout, id).chartSettings.scalePriceOnly).toBe(false);
  expect(state().revision).toBe(startRevision + 2);
  state().setScalePriceOnly(id, false);
  expect(state().revision).toBe(startRevision + 2);
  state().setCandlesOnTop(id, false);
  state().setScalePriceOnly(id, true);
  expect(chartWindow(state().layout, id).chartSettings.candlesOnTop).toBe(false);
  expect(chartWindow(state().layout, id).chartSettings.scalePriceOnly).toBe(true);
  expect(state().revision).toBe(startRevision + 4);
});

test("주기 프로필 전환은 표시·축·시간·지표를 프로필별로 독립 보관하고 비교 종목과 봉 값 등락률은 유지한다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const id = firstChart().id;
  state().setStyle(id, "line");
  state().setVisibleBars(id, 240);
  state().setShowOhlcChange(id, true);
  state().addCompare(id, "000660");
  const maId = state().addIndicator(id, { kind: "ma", method: "sma", period: 20 }, { colors: ["ind-2"], width: 2 });
  expect(maId).not.toBeNull();

  state().setPeriod(id, "5m");
  const onFiveMin = chartWindow(state().layout, id);
  expect(onFiveMin.period).toBe("5m");
  expect(onFiveMin.chartSettings.style).toBe("candle");
  expect(onFiveMin.chartSettings.visibleBars).toBeNull();
  expect(onFiveMin.chartSettings.showOhlcChange).toBe(true);
  expect(onFiveMin.chartSettings.indicators.some((i) => i.id === maId)).toBe(false);
  expect(onFiveMin.chartSettings.compare).toEqual(["000660"]);

  state().setShowDaySeparators(id, false);
  state().setRegularHoursOnly(id, true);
  const rsiId = state().addIndicator(id, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-3"], width: 1 });

  state().setPeriod(id, "15m");
  const onFifteenMin = chartWindow(state().layout, id);
  expect(onFifteenMin.period).toBe("15m");
  expect(onFifteenMin.chartSettings.showDaySeparators).toBe(false);
  expect(onFifteenMin.chartSettings.regularHoursOnly).toBe(true);
  expect(onFifteenMin.chartSettings.showOhlcChange).toBe(true);
  expect(onFifteenMin.chartSettings.indicators.some((i) => i.id === rsiId)).toBe(true);
  expect(onFifteenMin.chartSettings.compare).toEqual(["000660"]);

  for (const period of ["W", "M", "Q", "Y"] as const) {
    state().setPeriod(id, period);
    expect(chartWindow(state().layout, id).chartSettings.showOhlcChange).toBe(true);
  }

  state().setPeriod(id, "D");
  const backDaily = chartWindow(state().layout, id);
  expect(backDaily.chartSettings.style).toBe("line");
  expect(backDaily.chartSettings.visibleBars).toBe(240);
  expect(backDaily.chartSettings.showOhlcChange).toBe(true);
  expect(backDaily.chartSettings.showDaySeparators).toBe(true);
  expect(backDaily.chartSettings.regularHoursOnly).toBe(false);
  expect(backDaily.chartSettings.indicators.some((i) => i.id === maId)).toBe(true);
  expect(backDaily.chartSettings.indicators.some((i) => i.id === rsiId)).toBe(false);
  expect(backDaily.chartSettings.compare).toEqual(["000660"]);
});

test("차트 A와 차트 B는 같은 주기 프로필에서도 서로 다른 설정을 독립 보관한다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const a = firstChart().id;
  const b = state().addChart(a, room)!;
  state().setStyle(a, "line");
  state().setStyle(b, "bar");
  expect(chartWindow(state().layout, a).chartSettings.style).toBe("line");
  expect(chartWindow(state().layout, b).chartSettings.style).toBe("bar");
  state().setPeriod(a, "W");
  state().setPeriod(a, "D");
  expect(chartWindow(state().layout, a).chartSettings.style).toBe("line");
  expect(chartWindow(state().layout, b).chartSettings.style).toBe("bar");
});

test("같은 주기에 모두 적용은 연동 그룹과 무관하게 모든 차트와 기본 템플릿에 반영하고 되돌리기로 완전 복구한다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const c1 = firstChart().id;
  const c2 = state().addChart(c1, room, undefined, { link: "b" })!;
  const c3 = state().addChart(c1, room, undefined, { link: null })!;

  state().setPeriod(c1, "3m");
  state().setPeriod(c2, "15m");
  state().setPeriod(c3, "D");

  state().addCompare(c1, "000660");
  state().addCompare(c2, "035420");
  state().addCompare(c3, "051910");

  state().setStyle(c1, "line");
  state().setShowDaySeparators(c1, false);
  state().addIndicator(c1, { kind: "ma", method: "ema", period: 10 }, { colors: ["ind-2"], width: 2 });
  state().setStyle(c2, "bar");

  const result = state().applyPeriodSettingsToAll(c1)!;
  expect(result.profile).toBe("minute");
  expect(result.appliedCount).toBe(3);

  const expectedMinute = extractPeriodSettings(chartWindow(state().layout, c1).chartSettings);
  expect(extractPeriodSettings(chartWindow(state().layout, c2).chartSettings)).toEqual(expectedMinute);
  expect(chartWindow(state().layout, c2).chartSettings.compare).toEqual(["035420"]);
  expect(chartWindow(state().layout, c3).period).toBe("D");
  expect(chartWindow(state().layout, c3).settingsByPeriod?.minute).toEqual(expectedMinute);
  expect(useUiStore.getState().prefs.chartPeriodTemplates.minute).toEqual(expectedMinute);

  const c4 = state().addChart(c3, room)!;
  state().setPeriod(c4, "5m");
  expect(extractPeriodSettings(chartWindow(state().layout, c4).chartSettings)).toEqual(expectedMinute);

  state().setPeriod(c3, "10m");
  expect(extractPeriodSettings(chartWindow(state().layout, c3).chartSettings)).toEqual(expectedMinute);

  state().restorePeriodSettingsBatch(result.snapshot);
  expect(chartWindow(state().layout, c2).chartSettings.style).toBe("bar");
  expect(chartWindow(state().layout, c2).chartSettings.showDaySeparators).toBe(true);
  expect(chartWindow(state().layout, c2).chartSettings.compare).toEqual(["035420"]);
  expect(chartWindow(state().layout, c3).chartSettings.style).toBe("candle");
  expect(chartWindow(state().layout, c3).chartSettings.showDaySeparators).toBe(true);
  expect(useUiStore.getState().prefs.chartPeriodTemplates.minute).toBeUndefined();
});

test.each([
  ["기본 템플릿이 있으면 템플릿", { ...CODE_DEFAULT_PERIOD_SETTINGS.D, showVertGrid: false }],
  ["기본 템플릿이 없으면 코드 기본값", undefined],
])("저장 칸이 없는 칸의 지표만 적용과 되돌리기는 %s을 바탕으로 한다", (_, template) => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, chartPeriodTemplates: template ? { D: template } : {} }, {});
  const base = template ?? CODE_DEFAULT_PERIOD_SETTINGS.D;
  const source = firstChart().id;
  const other = state().addChart(source, room)!;
  state().setPeriod(other, "5m");
  state().addIndicator(source, { kind: "rsi", period: 14, signal: null }, { colors: ["ind-3"], width: 1 });

  const result = state().applyPeriodSettingsToAll(source, "indicators")!;
  const applied = extractPeriodSettings(chartWindow(state().layout, source).chartSettings);
  const merged = { ...base, indicators: applied.indicators, panels: applied.panels };
  expect(chartWindow(state().layout, other).settingsByPeriod?.D).toEqual(merged);
  expect(useUiStore.getState().prefs.chartPeriodTemplates.D).toEqual(merged);

  state().setPeriod(other, "D");
  state().restorePeriodSettingsBatch(result.snapshot);
  expect(extractPeriodSettings(chartWindow(state().layout, other).chartSettings)).toEqual(base);
});

test("모두 적용으로 전역 템플릿과 같아진 칸이 다른 주기로 전환해도 이후 전역 템플릿 변경에 덮이지 않는다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const c1 = firstChart().id;
  const c2 = state().addChart(c1, room)!;
  state().setPeriod(c2, "5m");
  state().setStyle(c1, "line");
  state().applyPeriodSettingsToAll(c1);

  state().setPeriod(c1, "5m");
  expect(chartWindow(state().layout, c1).settingsByPeriod?.D?.style).toBe("line");
  expect(chartWindow(state().layout, c2).settingsByPeriod?.D?.style).toBe("line");

  useUiStore.getState().setChartPeriodTemplate("D", extractPeriodSettings({ ...SAVED_CHART_BASE_SETTINGS, style: "area" }));
  state().setPeriod(c1, "D");
  state().setPeriod(c2, "D");
  expect(chartWindow(state().layout, c1).chartSettings.style).toBe("line");
  expect(chartWindow(state().layout, c2).chartSettings.style).toBe("line");
});

test("지표만 같은 주기에 모두 적용은 연동 그룹과 무관하게 모든 차트와 기본 템플릿의 지표·패널만 교체하고 표시·축·시간 설정과 비교 종목은 보존하며 되돌리기로 완전 복구한다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const c1 = firstChart().id;
  const c2 = state().addChart(c1, room, undefined, { link: "b" })!;
  const c3 = state().addChart(c1, room, undefined, { link: null })!;
  const c4 = state().addChart(c1, room, undefined, { link: "a" })!;

  state().setPeriod(c1, "3m");
  state().setPeriod(c2, "15m");
  state().setPeriod(c3, "D");
  state().setPeriod(c4, "5m");

  state().setStyle(c4, "area");
  state().setVisibleBars(c4, 120);
  state().setPeriod(c4, "W");

  state().addCompare(c1, "000660");
  state().addCompare(c2, "035420");
  state().addCompare(c3, "051910");

  state().setStyle(c1, "line");
  state().setShowDaySeparators(c1, false);
  state().setRegularHoursOnly(c1, true);
  const maId = state().addIndicator(c1, { kind: "ma", method: "ema", period: 10 }, { colors: [normalizeHex("#8B5CF6")!], width: 3 })!;
  const rsiId = state().addIndicator(c1, { kind: "rsi", period: 7, signal: 3 }, { colors: ["ind-4"], width: 2 })!;
  state().updateIndicator(c1, maId, { visible: false });
  state().setIndicatorAxis(c1, rsiId, "left");
  const rsiPanelId = chartWindow(state().layout, c1).chartSettings.indicators.find((i) => i.id === rsiId)!.panel;
  state().setPanelStretches(c1, [0.2, 0.45]);
  state().togglePanel(c1, rsiPanelId);

  state().setStyle(c2, "bar");
  state().setScale(c2, "log");
  state().setVisibleBars(c2, 240);
  state().setShowDaySeparators(c2, false);
  state().setRegularHoursOnly(c2, false);
  const c2BeforeIndicators = structuredClone(chartWindow(state().layout, c2).chartSettings.indicators);
  const c2BeforePanels = structuredClone(chartWindow(state().layout, c2).chartSettings.panels);
  const c4BeforeMinuteSlot = structuredClone(chartWindow(state().layout, c4).settingsByPeriod!.minute);

  const result = state().applyPeriodSettingsToAll(c1, "indicators")!;
  expect(result.profile).toBe("minute");
  expect(result.scope).toBe("indicators");
  expect(result.appliedCount).toBe(4);

  const sourceSettings = chartWindow(state().layout, c1).chartSettings;
  const c2After = chartWindow(state().layout, c2).chartSettings;
  expect(c2After.indicators).toEqual(sourceSettings.indicators);
  expect(c2After.panels).toEqual(sourceSettings.panels);
  expect(c2After.style).toBe("bar");
  expect(c2After.scale).toBe("log");
  expect(c2After.visibleBars).toBe(240);
  expect(c2After.showDaySeparators).toBe(false);
  expect(c2After.regularHoursOnly).toBe(false);
  expect(c2After.compare).toEqual(["035420"]);

  const c3Minute = chartWindow(state().layout, c3).settingsByPeriod?.minute;
  expect(c3Minute?.indicators).toEqual(sourceSettings.indicators);
  expect(c3Minute?.panels).toEqual(sourceSettings.panels);
  expect(c3Minute?.style).toBe("candle");
  expect(c3Minute?.showDaySeparators).toBe(true);

  const c4Minute = chartWindow(state().layout, c4).settingsByPeriod?.minute;
  expect(c4Minute?.indicators).toEqual(sourceSettings.indicators);
  expect(c4Minute?.panels).toEqual(sourceSettings.panels);
  expect(c4Minute?.style).toBe("area");
  expect(c4Minute?.visibleBars).toBe(120);

  const templateMinute = useUiStore.getState().prefs.chartPeriodTemplates.minute;
  expect(templateMinute?.indicators).toEqual(sourceSettings.indicators);
  expect(templateMinute?.panels).toEqual(sourceSettings.panels);
  expect(templateMinute?.style).toBe("candle");
  expect(templateMinute?.showDaySeparators).toBe(true);

  const c5 = state().addChart(c3, room)!;
  state().setPeriod(c5, "5m");
  expect(chartWindow(state().layout, c5).chartSettings.indicators).toEqual(sourceSettings.indicators);
  expect(chartWindow(state().layout, c5).chartSettings.panels).toEqual(sourceSettings.panels);
  expect(chartWindow(state().layout, c5).chartSettings.style).toBe("candle");

  state().restorePeriodSettingsBatch(result.snapshot);
  expect(chartWindow(state().layout, c2).chartSettings.indicators).toEqual(c2BeforeIndicators);
  expect(chartWindow(state().layout, c2).chartSettings.panels).toEqual(c2BeforePanels);
  expect(chartWindow(state().layout, c2).chartSettings.style).toBe("bar");
  expect(chartWindow(state().layout, c2).chartSettings.compare).toEqual(["035420"]);
  expect(chartWindow(state().layout, c3).settingsByPeriod?.minute).toBeUndefined();
  expect(chartWindow(state().layout, c4).settingsByPeriod?.minute).toEqual(c4BeforeMinuteSlot);
  expect(useUiStore.getState().prefs.chartPeriodTemplates.minute).toBeUndefined();
});

test("지표만 같은 주기에 모두 적용은 기존 기본 템플릿의 표시 설정을 유지하고 지표 0개 상태도 적용·복구한다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const existingTemplate = extractPeriodSettings({
    ...SAVED_CHART_BASE_SETTINGS,
    style: "area",
    scale: "log",
    showDaySeparators: true,
  });
  useUiStore.getState().setChartPeriodTemplate("minute", existingTemplate);

  const c1 = firstChart().id;
  const c2 = state().addChart(c1, room)!;
  state().setPeriod(c1, "3m");
  state().setPeriod(c2, "D");

  for (const ind of [...chartWindow(state().layout, c1).chartSettings.indicators]) {
    state().removeIndicator(c1, ind.id);
  }
  state().setStyle(c1, "line");

  const result = state().applyPeriodSettingsToAll(c1, "indicators")!;
  expect(result.scope).toBe("indicators");

  const updatedTemplate = useUiStore.getState().prefs.chartPeriodTemplates.minute;
  expect(updatedTemplate?.style).toBe("area");
  expect(updatedTemplate?.scale).toBe("log");
  expect(updatedTemplate?.showDaySeparators).toBe(true);
  expect(updatedTemplate?.indicators).toEqual([]);
  expect(updatedTemplate?.panels).toEqual([]);

  const c2Minute = chartWindow(state().layout, c2).settingsByPeriod?.minute;
  expect(c2Minute?.style).toBe("area");
  expect(c2Minute?.scale).toBe("log");
  expect(c2Minute?.indicators).toEqual([]);
  expect(c2Minute?.panels).toEqual([]);

  state().restorePeriodSettingsBatch(result.snapshot);
  expect(useUiStore.getState().prefs.chartPeriodTemplates.minute).toEqual(existingTemplate);
  expect(chartWindow(state().layout, c2).settingsByPeriod?.minute).toBeUndefined();
});

test("링크된 고정 가능 창에서 unlock: true로 변경하면 고정이 풀리고 링크 그룹 종목과 함께 바뀐다", () => {
  linked();
  state().openWindow("book", undefined, { link: "a" });
  state().pinSymbol(windowId("book"), "035420");
  const findBook = () => state().layout.windows.find((w) => w.id === "book")!;

  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(true);
  const blocked = state().setWindowSymbol(windowId("book"), SK);
  expect(blocked.changed).toEqual([]);
  expect(blocked.notice).toContain("고정");
  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(true);

  const unlocked = state().setWindowSymbol(windowId("book"), SK, { unlock: true });
  expect(unlocked.notice).toBeNull();
  const afterBook = findBook();
  expect(afterBook.kind === "book" ? afterBook.symbol : "wrong").toBeUndefined();
  expect(isWindowLocked(afterBook, state().lockedWindows)).toBe(false);
  expect(chartWindow(state().layout, windowId("a1")).symbol).toBe("000660");
  expect(state().groupSymbols.a).toBe("000660");
  expect(linkedWindowSymbol(state().layout, windowId("book"), windowId("a1"), state().groupSymbols)).toBe("000660");

  state().pinSymbol(windowId("book"), "035420");
  const sameAsGroup = state().setWindowSymbol(windowId("book"), SK, { unlock: true });
  expect(sameAsGroup.changed).toContain(windowId("book"));
  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(false);
});

test("링크된 차트를 unlock: true로 변경하면 잠금이 해제되고 링크 그룹과 종목이 일치하며, unlock 없이 현재 창만 변경하면 잠금으로 분리된다", () => {
  linked();
  state().toggleWindowLock(windowId("a2"), windowId("a1"));
  state().sendSymbolToLink("a", windowId("a1"), SK);
  expect(chartWindow(state().layout, windowId("a1")).symbol).toBe("000660");
  expect(chartWindow(state().layout, windowId("a2")).symbol).toBe("005930");
  expect(isWindowLocked(chartWindow(state().layout, windowId("a2")), state().lockedWindows)).toBe(true);

  state().setWindowSymbol(windowId("a2"), { code: "035420", name: "NAVER" }, { unlock: true });
  expect(isWindowLocked(chartWindow(state().layout, windowId("a2")), state().lockedWindows)).toBe(false);
  expect(chartWindow(state().layout, windowId("a1")).symbol).toBe("035420");
  expect(chartWindow(state().layout, windowId("a2")).symbol).toBe("035420");
  expect(state().groupSymbols.a).toBe("035420");

  state().setWindowSymbol(windowId("a2"), SK);
  expect(chartWindow(state().layout, windowId("a2")).symbol).toBe("000660");
  expect(chartWindow(state().layout, windowId("a1")).symbol).toBe("035420");
  expect(isWindowLocked(chartWindow(state().layout, windowId("a2")), state().lockedWindows)).toBe(true);
});

test("잠금은 연동된 창에서만 허용되고 미연동 창의 독립 종목은 잠금 없이 드롭·새로고침·창 닫기 후 재오픈을 일관되게 처리한다", () => {
  linked();
  state().openWindow("book", undefined, { link: null });
  const findBook = () => state().layout.windows.find((w) => w.id === "book")!;

  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(false);
  state().commitInlineSymbol(windowId("book"), { code: "035420", name: "NAVER" });
  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(false);
  state().toggleWindowLock(windowId("book"), windowId("a1"));
  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(false);

  state().load(structuredClone(state().layout));
  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(false);
  expect(state().dropSymbolOnWindow(windowId("book"), SK).notice).toBeNull();
  const dropped = findBook();
  expect(dropped.kind === "book" ? dropped.symbol : undefined).toBe("000660");

  state().setLink(windowId("book"), "a", windowId("a1"));
  state().toggleWindowLock(windowId("book"), windowId("a1"));
  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(true);
  state().load(structuredClone(state().layout));
  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(true);

  state().closeWindow(windowId("book"));
  expect(state().lockedWindows).not.toContain(windowId("book"));
  state().openWindow("book", undefined, { link: "a" });
  expect(isWindowLocked(findBook(), state().lockedWindows)).toBe(false);
});

test("commitInlineSymbol은 연동·고정·미연동과 지수 차단 규칙을 모두 지킨다", () => {
  linked();
  state().openWindow("book", undefined, { link: "a" });
  state().openWindow("order", undefined, { link: null });
  const naver = { code: "035420", name: "NAVER" } as const;
  const kakao = { code: "035720", name: "카카오" } as const;
  const kospi = { code: "IDX:001", name: "코스피" } as const;

  const groupResult = state().commitInlineSymbol(windowId("book"), SK);
  expect(groupResult.notice).toBeNull();
  expect(chartWindow(state().layout, windowId("a1")).symbol).toBe("000660");
  expect(chartWindow(state().layout, windowId("a2")).symbol).toBe("000660");
  expect(chartWindow(state().layout, windowId("b1")).symbol).toBe("035420");
  expect(state().groupSymbols.a).toBe("000660");

  state().toggleWindowLock(windowId("a2"), windowId("a1"));
  const lockedChartResult = state().commitInlineSymbol(windowId("a2"), naver);
  expect(lockedChartResult.notice).toBeNull();
  expect(isWindowLocked(chartWindow(state().layout, windowId("a2")), state().lockedWindows)).toBe(true);
  expect(chartWindow(state().layout, windowId("a2")).symbol).toBe("035420");
  expect(chartWindow(state().layout, windowId("a1")).symbol).toBe("000660");
  expect(state().groupSymbols.a).toBe("000660");

  state().toggleWindowLock(windowId("book"), windowId("a1"));
  const lockedBookResult = state().commitInlineSymbol(windowId("book"), kakao);
  expect(lockedBookResult.notice).toBeNull();
  const lockedBook = state().layout.windows.find((w) => w.id === "book")!;
  expect(isWindowLocked(lockedBook, state().lockedWindows)).toBe(true);
  expect(lockedBook.kind === "book" ? lockedBook.symbol : undefined).toBe("035720");
  expect(state().groupSymbols.a).toBe("000660");

  const unlinkedOrderResult = state().commitInlineSymbol(windowId("order"), naver);
  expect(unlinkedOrderResult.changed).toEqual([windowId("order")]);
  const unlinkedOrder = state().layout.windows.find((w) => w.id === "order")!;
  expect(unlinkedOrder.kind === "order" ? unlinkedOrder.symbol : undefined).toBe("035420");
  expect(isWindowLocked(unlinkedOrder, state().lockedWindows)).toBe(false);
  expect(chartWindow(state().layout, windowId("a1")).symbol).toBe("000660");
  const droppedOnUnlinked = state().dropSymbolOnWindow(windowId("order"), kakao);
  expect(droppedOnUnlinked.notice).toBeNull();
  const droppedOrder = state().layout.windows.find((w) => w.id === "order")!;
  expect(droppedOrder.kind === "order" ? droppedOrder.symbol : undefined).toBe("035720");

  const blockedIndex = state().commitInlineSymbol(windowId("book"), kospi);
  expect(blockedIndex.changed).toEqual([]);
  expect(blockedIndex.notice).toBe("이 창은 주식만 볼 수 있습니다");
  expect(state().groupSymbols.a).toBe("000660");

  const chartIndex = state().commitInlineSymbol(windowId("a1"), kospi);
  expect(chartIndex.notice).toBeNull();
  expect(chartWindow(state().layout, windowId("a1")).symbol).toBe("IDX:001");
  expect(chartWindow(state().layout, windowId("a2")).symbol).toBe("035420");
});

test("setWindowWatchGrid는 창별 배열을 저장하고 1×1 기본값·null이면 grid 필드를 생략한다", () => {
  state().openWindow("watchlist");
  const find = (id: string) => state().layout.windows.find((w) => w.id === id)!;
  const plain = { id: "watchlist", link: "a", kind: "watchlist" };

  const initialRevision = state().revision;
  state().setWindowWatchGrid(windowId("watchlist"), { cols: 1, rows: 1, cells: [] });
  state().setWindowWatchGrid(windowId("watchlist"), null);
  expect(state().revision).toBe(initialRevision);
  expect(find("watchlist")).toEqual(plain);
  expect("grid" in find("watchlist")).toBe(false);

  state().setWindowWatchGrid(windowId("watchlist"), { cols: 2, rows: 2, cells: [["g1"], ["g2", "g1"], [], []] });
  expect(state().revision).toBe(initialRevision + 1);
  expect(find("watchlist")).toEqual({ ...plain, grid: { cols: 2, rows: 2, cells: [["g1"], ["g2"]] } });
  expect(find("watchlist-2")).toEqual({ id: "watchlist-2", link: "a", kind: "watchlist" });

  state().setWindowWatchGrid(windowId("watchlist"), { cols: 2, rows: 2, cells: [["g1"], ["g2"]] });
  expect(state().revision).toBe(initialRevision + 1);

  const copiedId = state().duplicateWindow(windowId("watchlist"))!;
  expect(find(copiedId)).toMatchObject({ kind: "watchlist", grid: { cols: 2, rows: 2, cells: [["g1"], ["g2"]] } });
  state().setWindowWatchGrid(copiedId, { cols: 3, rows: 1, cells: [["g2"]] });
  expect(find("watchlist")).toMatchObject({ grid: { cols: 2, rows: 2, cells: [["g1"], ["g2"]] } });

  state().setWindowWatchGrid(windowId("watchlist"), { cols: 1, rows: 1, cells: [[]] });
  expect("grid" in find("watchlist")).toBe(false);

  const beforeNoop = state().revision;
  state().setWindowWatchGrid(windowId("screener"), { cols: 3, rows: 1, cells: [] });
  state().setWindowWatchGrid(windowId("missing"), { cols: 3, rows: 1, cells: [] });
  expect(state().revision).toBe(beforeNoop);
});

test("F9: openSymbolFromSearch는 활성 창·연동 그룹·잠금 해제·폴백 라우팅을 단일 스토어 액션으로 처리한다", () => {
  linked();
  expect(state().openSymbolFromSearch(windowId("off"), windowId("a1"), SAMSUNG)).toEqual({
    changed: ["off"],
    notice: null,
  });
  expect(shown().off).toEqual(["005930", "D"]);
  expect(shown().a1).toEqual(["005930", "D"]);

  useLayoutStore.setState({ lockedWindows: [windowId("a1")], groupSymbols: { a: "005930" } });
  expect(state().openSymbolFromSearch(windowId("a1"), windowId("a1"), SK)).toEqual({
    changed: ["a2"],
    notice: null,
  });
  expect(shown().a1).toEqual(["005930", "D"]);
  expect(shown().a2).toEqual(["000660", "W"]);

  expect(state().openSymbolFromSearch(windowId("a1"), windowId("a1"), SAMSUNG, { unlock: true })).toEqual({
    changed: ["a2"],
    notice: null,
  });
  expect(isWindowLocked(chartWindow(state().layout, windowId("a1")), state().lockedWindows)).toBe(false);
  expect(shown().a1).toEqual(["005930", "D"]);
  expect(shown().a2).toEqual(["005930", "W"]);

  useLayoutStore.setState({ lockedWindows: [windowId("a1"), windowId("a2")], groupSymbols: { a: "005930" } });
  expect(state().openSymbolFromSearch(windowId("a1"), windowId("a1"), SK)).toEqual({
    changed: [],
    notice: LOCKED_WINDOW_NOTICE,
  });
  expect(state().groupSymbols.a).toBe("005930");

  expect(state().openSymbolFromSearch(windowId("watchlist"), windowId("a1"), SK)).toEqual({
    changed: ["b1"],
    notice: null,
  });
  expect(shown().b1).toEqual(["000660", "5m"]);
});

test("F10: layoutModel에서 순수 헬퍼 freeWindowId·freeChartId·withOptional을 독립 사용한다", () => {
  const windows = DEFAULT_LAYOUT.windows;
  expect(freeWindowId(windows, "watchlist")).toBe(windowId("watchlist-2"));
  expect(freeWindowId(windows, "themes")).toBe(windowId("themes"));
  const chartId = freeChartId(windows);
  expect(chartId.startsWith("chart-")).toBe(true);
  const base: { id: string; screen?: string } = { id: "s1" };
  expect(withOptional(base, "screen", null)).toBe(base);
  const withVal = withOptional(base, "screen", "sc-1");
  expect(withVal).toEqual({ id: "s1", screen: "sc-1" });
  expect(withOptional(withVal, "screen", null)).toEqual({ id: "s1" });
});

test("새 차트는 활성 차트 대신 그 주기의 사용자 기본값으로 뜬다", () => {
  const minute = { ...CODE_DEFAULT_PERIOD_SETTINGS.minute, style: "bar" as const };
  const daily = { ...CODE_DEFAULT_PERIOD_SETTINGS.D, style: "area" as const };
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, chartPeriodTemplates: { minute, D: daily } }, {});
  const source = firstChart().id;
  state().setStyle(source, "line");
  state().setShowOhlcChange(source, true);
  state().addCompare(source, "000660");
  const added = state().addChart(source, room)!;
  expect(chartWindow(state().layout, added)).not.toHaveProperty("settingsByPeriod");
  expect(chartWindow(state().layout, added).chartSettings).toEqual({ ...daily, v: 2, compare: [], showOhlcChange: false });
  state().setPeriod(added, "5m");
  expect(chartWindow(state().layout, added).chartSettings.style).toBe("bar");
});

test("저장 칸이 없는 주기로 바꾸면 그 주기의 코드 기본값으로 연다", () => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  const id = firstChart().id;
  state().setPeriod(id, "5m");
  expect(extractPeriodSettings(firstChart().chartSettings)).toEqual(CODE_DEFAULT_PERIOD_SETTINGS.minute);
  expect(firstChart()).not.toHaveProperty("settingsByPeriod");
  state().setPeriod(id, "Y");
  expect(extractPeriodSettings(firstChart().chartSettings)).toEqual(CODE_DEFAULT_PERIOD_SETTINGS.D);
  expect(firstChart()).not.toHaveProperty("settingsByPeriod");
});

test("종목·봉 주기·탭 포커스는 조용한 편집(hasDraft만 켜짐)이고 배치·연동·차트 설정은 변경됨(dirty)을 켠다", () => {
  const id = firstChart().id;
  state().load(structuredClone(DEFAULT_LAYOUT));
  expect(state().dirty).toBe(false);
  expect(state().hasDraft).toBe(false);

  state().setSymbol(id, SK);
  expect(state().dirty).toBe(false);
  expect(state().hasDraft).toBe(true);

  state().setPeriod(id, "W");
  expect(state().dirty).toBe(false);
  expect(state().hasDraft).toBe(true);

  state().selectTab(windowId("screener"));
  expect(state().dirty).toBe(false);
  expect(state().hasDraft).toBe(true);

  state().setStyle(id, "line");
  expect(state().dirty).toBe(true);
  expect(state().hasDraft).toBe(true);

  state().setPeriod(id, "M");
  expect(state().dirty).toBe(true);
});

test("revert는 savedLayout으로 되돌리고 dirty·hasDraft·steps를 비운다", () => {
  const id = firstChart().id;
  state().load(structuredClone(DEFAULT_LAYOUT));
  const savedBefore = state().savedLayout;
  state().setLink(id, "b", id);
  state().openWindow("trades");
  expect(state().dirty).toBe(true);
  expect(state().layout.windows.some((w) => w.kind === "trades")).toBe(true);

  const restored = state().revert();
  expect(restored).toBe(savedBefore);
  expect(state().layout).toBe(savedBefore);
  expect(state().dirty).toBe(false);
  expect(state().hasDraft).toBe(false);
  expect(state().steps).toEqual([]);
  expect(state().redos).toEqual([]);
});

test("applyServerRename은 layout과 savedLayout의 이름만 바꾸고 dirty와 초안을 유지한다", () => {
  const id = firstChart().id;
  state().load(structuredClone(DEFAULT_LAYOUT));
  state().setStyle(id, "line");
  const revisionBefore = state().revision;
  state().applyServerRename("새 이름");
  expect(state().layout.name).toBe("새 이름");
  expect(state().savedLayout.name).toBe("새 이름");
  expect(state().dirty).toBe(true);
  expect(state().hasDraft).toBe(true);
  expect(state().revision).toBe(revisionBefore);
  expect(firstChart().chartSettings.style).toBe("line");
});

test("맨 앞 다중 탭 떠 있는 창의 탭 전환은 되돌리기 단계를 쌓지 않고, 뒤 떠 있는 창 선택은 앞으로 가져온다", () => {
  state().openWindow("trades");
  const base = fittedDock(state().layout);
  const f1Dock = putTabInFloat(detachWindow(base, windowId("screener"), { x: 0.1, y: 0.1, w: 0.3, h: 0.4 }), windowId("trades"), "f1");
  const twoFloats = detachWindow(f1Dock, windowId("watchlist"), { x: 0.5, y: 0.1, w: 0.3, h: 0.4 });
  state().setDock(twoFloats);
  expect(state().layout.placement.dock?.floats.map((float) => float.id)).toEqual(["f1", "f2"]);

  const stepsBeforeFront = state().steps.length;
  state().selectTab(windowId("screener"));
  expect(state().layout.placement.dock?.floats.map((float) => float.id)).toEqual(["f2", "f1"]);
  expect(state().layout.placement.dock?.floats.at(-1)?.active).toBe(windowId("screener"));
  expect(state().steps).toHaveLength(stepsBeforeFront + 1);

  const stepsBeforeSwitch = state().steps.length;
  state().selectTab(windowId("trades"));
  expect(state().layout.placement.dock?.floats.at(-1)?.active).toBe(windowId("trades"));
  expect(state().steps).toHaveLength(stepsBeforeSwitch);

  const revisionBeforeRepeat = state().revision;
  state().selectTab(windowId("trades"));
  expect(state().revision).toBe(revisionBeforeRepeat);
  expect(state().steps).toHaveLength(stepsBeforeSwitch);
});

test("setRightOffset은 칸과 주기 프로필별로 독립 보관하고 모두 적용과 되돌리기에 포함된다", () => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, chartPeriodTemplates: {} }, {});
  state().load(structuredClone(DEFAULT_LAYOUT));
  const cellA = firstChart().id;
  const cellB = state().addChart(cellA, room)!;

  state().setRightOffset(cellA, 24);
  expect(chartWindow(state().layout, cellA).chartSettings.rightOffset).toBe(24);
  expect(chartWindow(state().layout, cellB).chartSettings.rightOffset).toBe(6);

  state().setPeriod(cellA, "W");
  expect(chartWindow(state().layout, cellA).chartSettings.rightOffset).toBe(6);
  state().setRightOffset(cellA, 12);
  state().setPeriod(cellA, "D");
  expect(chartWindow(state().layout, cellA).chartSettings.rightOffset).toBe(24);
  state().setPeriod(cellA, "W");
  expect(chartWindow(state().layout, cellA).chartSettings.rightOffset).toBe(12);
  state().setPeriod(cellA, "D");

  const applied = state().applyPeriodSettingsToAll(cellA, "all")!;
  expect(chartWindow(state().layout, cellB).chartSettings.rightOffset).toBe(24);
  expect(useUiStore.getState().prefs.chartPeriodTemplates.D?.rightOffset).toBe(24);

  state().restorePeriodSettingsBatch(applied.snapshot);
  expect(chartWindow(state().layout, cellB).chartSettings.rightOffset).toBe(6);
  expect(useUiStore.getState().prefs.chartPeriodTemplates.D).toBeUndefined();
});
