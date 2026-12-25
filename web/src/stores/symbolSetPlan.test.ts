import { beforeEach, expect, test } from "vitest";
import type { LinkColor } from "../api/generated/LinkColor";
import { workArea } from "../layout/canvas/geometry";
import { windowId, type WindowId } from "../layout/kinds";
import type { DockNode, Placement } from "../layout/placement";
import { DEFAULT_UI_PREFS } from "../persist/uiState";
import { DEFAULT_LAYOUT, linkedWindowSymbol, useLayoutStore, type EditableLayout, type WindowState } from "./layout";
import { canStartSymbolSet } from "./symbolDrag";
import { useUiStore } from "./ui";

const AREA = workArea(1600, 900)!;
const state = () => useLayoutStore.getState();
const chartSettings = DEFAULT_LAYOUT.windows.flatMap((w) => (w.kind === "chart" ? [w.chartSettings] : []))[0]!;
const chart = (id: string, link: LinkColor | null): WindowState => ({ id: windowId(id), link, kind: "chart", symbol: "005930", period: "D", chartSettings });
const panel = (id: string, link: LinkColor | null, kind: "trades" | "news" | "investors" | "normal_order" | "watchlist" | "themes"): WindowState => ({ id: windowId(id), link, kind });
const book = (id: string, link: LinkColor): WindowState => ({ id: windowId(id), link, kind: "book" });
const target = { code: "000660", name: "SK하이닉스" };

function open(windows: WindowState[], extra: Partial<Placement> = {}): void {
  const rects = Object.fromEntries(windows.map((w, i) => [w.id, { x: (i % 8) * 0.12, y: Math.floor(i / 8) * 0.12, w: 0.12, h: 0.12 }]));
  const layout: EditableLayout = { ...structuredClone(DEFAULT_LAYOUT), windows, placement: { v: 1, dock: null, canvas: { rects, order: windows.map((w) => w.id) }, ...extra } };
  useLayoutStore.setState({ layout, steps: [], redos: [], revision: 0, session: 1, dirty: false, lastUsedLink: null, groupSymbols: {}, lockedWindows: [], canvasArea: AREA, workspaceArea: AREA });
}

const add = (source: string, activeCell: string) => state().addSymbolSet({ side: "left", target, source: windowId(source), activeCell: windowId(activeCell) });
const kindsOf = (ids: readonly WindowId[]) => ids.map((id) => state().layout.windows.find((w) => w.id === id)!.kind).sort();
const addedKinds = (result: ReturnType<typeof add>) => (result.kind === "added" ? kindsOf(result.added) : result.reason.kind);

beforeEach(() => {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useUiStore.getState().setPlacementMode("canvas");
});

const THREE_SETS = [chart("cell-a", "a"), chart("cell-b", "b"), panel("trades-b", "b", "trades"), chart("cell-c", "c"), panel("news-c", "c", "news")];

test.each([
  { title: "끌어 온 목록 창의 색에 종목 창이 있으면 그 색", sourceLink: "b", lastUsed: "c", active: "cell-a", expected: ["chart", "trades"] },
  { title: "목록 창의 색에 종목 창이 없으면 마지막으로 쓴 색", sourceLink: "d", lastUsed: "c", active: "cell-a", expected: ["chart", "news"] },
  { title: "둘 다 없으면 활성 차트의 색", sourceLink: null, lastUsed: null, active: "cell-b", expected: ["chart", "trades"] },
] as const)("$title 을 한 벌로 복사한다", ({ sourceLink, lastUsed, active, expected }) => {
  open([...THREE_SETS, panel("watchlist", sourceLink, "watchlist")]);
  useLayoutStore.setState({ lastUsedLink: lastUsed });
  expect(addedKinds(add("watchlist", active))).toEqual(expected);
});

test("고정하거나 잠근 창의 사본은 고정 없이 놓은 종목을 따르고 원본은 고정을 지킨다", () => {
  open([chart("cell-a", "a"), { id: windowId("book"), link: "a", kind: "book", symbol: "005930" }, panel("watchlist", "a", "watchlist")]);
  useLayoutStore.setState({ lockedWindows: [windowId("cell-a")] });
  const result = add("watchlist", "cell-a");
  const added = result.kind === "added" ? result.added : [];
  const copies = state().layout.windows.filter((w) => added.includes(w.id));
  expect(copies.find((w) => w.kind === "book")).not.toHaveProperty("symbol");
  expect(copies.find((w) => w.kind === "chart")).toMatchObject({ symbol: "000660", period: "D", chartSettings });
  expect(state().groupSymbols[copies[0]!.link!]).toBe("000660");
  expect(state().layout.windows.find((w) => w.id === "book")).toHaveProperty("symbol", "005930");
  expect(state().lockedWindows).toEqual(["cell-a"]);
});

test.each([
  { title: "원래 차트를 넣어 둔", windows: [chart("cell-a", "a"), chart("cell-b", "b"), book("book-b", "b"), panel("watchlist", "b", "watchlist")], tucked: ["cell-b"] },
  { title: "원래 차트가 없는", windows: [chart("cell-a", "a"), book("book-b", "b"), panel("watchlist", "b", "watchlist")], tucked: [] },
])("$title 한 벌은 저장한 배치만으로 열어도 새 창이 놓은 종목을 본다", ({ windows, tucked }) => {
  open(windows, tucked.length > 0 ? { tucked: tucked.map((id) => ({ window: windowId(id), filled: [] })) } : {});
  const result = add("watchlist", "cell-a");
  const added = result.kind === "added" ? result.added : [];
  expect(kindsOf(added)).toEqual(["book"]);
  state().load(structuredClone(state().layout));
  expect(linkedWindowSymbol(state().layout, added[0]!, windowId("cell-a"), state().groupSymbols)).toBe("000660");
  expect(linkedWindowSymbol(state().layout, windowId("book-b"), windowId("cell-a"), state().groupSymbols)).toBe("005930");
});

const UNSAVABLE_KINDS = ["normal_order", "investors", "news"] as const;
const withUnsavable = (kind: (typeof UNSAVABLE_KINDS)[number]) => [chart("cell-a", "a"), chart("cell-b", "b"), book("book-b", "b"), panel("unsavable-b", "b", kind), panel("watchlist", "b", "watchlist")];

test.each(UNSAVABLE_KINDS)("차트가 없는 한 벌에 놓은 종목을 저장할 수 없는 %s 창이 있으면 아무 창도 더하지 않는다", (kind) => {
  open(withUnsavable(kind), { tucked: [{ window: windowId("cell-b"), filled: [] }] });
  const { layout, groupSymbols } = state();
  expect(add("watchlist", "cell-a")).toEqual({ kind: "refused", reason: { kind: "symbol-not-saved", windowKind: kind } });
  expect(state().layout).toBe(layout);
  expect(state().groupSymbols).toBe(groupSymbols);
  expect(state().steps).toHaveLength(0);
});

test.each(UNSAVABLE_KINDS)("같은 색 차트가 보이면 %s 창까지 한 벌 더하고 저장한 배치만으로 놓은 종목을 본다", (kind) => {
  open(withUnsavable(kind));
  const result = add("watchlist", "cell-a");
  const added = result.kind === "added" ? result.added : [];
  expect(kindsOf(added)).toEqual(["book", "chart", kind].sort());
  state().load(structuredClone(state().layout));
  expect(added.map((id) => linkedWindowSymbol(state().layout, id, windowId("cell-a"), state().groupSymbols))).toEqual(["000660", "000660", "000660"]);
});

test("창·배치·연동 종목이 한 단계로 늘고 되돌리기와 다시 하기 한 번으로 오간다", () => {
  open([chart("cell-a", "a"), panel("trades", "a", "trades"), panel("watchlist", "a", "watchlist")]);
  const { windows, placement } = state().layout;
  const groupSymbols = state().groupSymbols;
  add("watchlist", "cell-a");
  expect(state().steps).toHaveLength(1);
  const after = { windows: state().layout.windows, placement: state().layout.placement, groupSymbols: state().groupSymbols };
  state().undoArrangement();
  expect({ windows: state().layout.windows, placement: state().layout.placement, groupSymbols: state().groupSymbols }).toEqual({ windows, placement, groupSymbols });
  state().redoArrangement();
  expect({ windows: state().layout.windows, placement: state().layout.placement, groupSymbols: state().groupSymbols }).toEqual(after);
});

test("창이 50개를 넘게 되면 하나도 더하지 않는다", () => {
  const filler = Array.from({ length: 46 }, (_, i) => panel(`themes-${i}`, null, "themes"));
  open([chart("cell-a", "a"), panel("trades", "a", "trades"), panel("watchlist", "a", "watchlist"), ...filler]);
  const { layout, groupSymbols } = state();
  expect(layout.windows).toHaveLength(49);
  expect(add("watchlist", "cell-a")).toEqual({ kind: "refused", reason: { kind: "window-limit" } });
  expect(state().layout).toBe(layout);
  expect(state().groupSymbols).toBe(groupSymbols);
  expect(state().steps).toHaveLength(0);
});

test("도킹 나눔이 깊이 한도에 닿아 있으면 하나도 더하지 않는다", () => {
  const leaves = Array.from({ length: 33 }, (_, i) => panel(`themes-${i}`, null, "themes"));
  const windows = [chart("cell-a", "a"), ...leaves.slice(1), panel("watchlist", "a", "watchlist")];
  const deep = windows.slice(1).reduce<DockNode>((second, w, i) => ({ kind: "split", dir: "row", ratio: 0.5, first: { kind: "group", id: `g${i + 2}`, tabs: [w.id], active: w.id }, second }), { kind: "group", id: "g1", tabs: [windowId("cell-a")], active: windowId("cell-a") });
  open(windows.slice(0, 33), { dock: { root: deep, floats: [] }, canvas: null });
  useUiStore.getState().setPlacementMode("dock");
  const { layout } = state();
  expect(add("watchlist", "cell-a")).toEqual({ kind: "refused", reason: { kind: "too-deep" } });
  expect(state().layout).toBe(layout);
});

test("한 벌 닫기는 같은 색의 넣어 둔 창까지 닫고 되돌리기 한 번에 넣어 둔 채로 돌아온다", () => {
  const windows = [chart("cell-a", "a"), panel("trades", "a", "trades"), chart("cell-b", "b"), panel("watchlist", "a", "watchlist")];
  open(windows, { tucked: [{ window: windowId("trades"), filled: [] }] });
  expect(state().closeSymbolSet(windowId("cell-a"), windowId("cell-a"))).toEqual({ kind: "closed", replacement: "cell-b" });
  expect(state().layout.windows.map((w) => w.id)).toEqual(["cell-b", "watchlist"]);
  expect(state().layout.placement).not.toHaveProperty("tucked");
  state().undoArrangement();
  expect(state().layout.windows.map((w) => w.id)).toEqual(["cell-a", "trades", "cell-b", "watchlist"]);
  expect(state().layout.placement.tucked).toEqual([{ window: "trades", filled: [] }]);
});

test("목록 창과 연동을 끈 창의 Shift+닫기는 한 벌로 다루지 않는다", () => {
  open([chart("cell-a", "a"), chart("cell-b", null), panel("watchlist", "a", "watchlist")]);
  expect(state().closeSymbolSet(windowId("watchlist"), windowId("cell-a"))).toEqual({ kind: "not-a-set" });
  expect(state().closeSymbolSet(windowId("cell-b"), windowId("cell-a"))).toEqual({ kind: "not-a-set" });
});

test("한 벌은 관심종목·순위·스크리너 창에서 끈 주식 종목으로만 놓는다", () => {
  const windows = [
    { id: windowId("watchlist"), kind: "watchlist" as const },
    { id: windowId("ranking"), kind: "ranking" as const },
    { id: windowId("screener"), kind: "screener" as const },
    { id: windowId("themes"), kind: "themes" as const },
  ];
  const offers = (sourceWindow: WindowId | null, code = "005930") => canStartSymbolSet({ code, name: "삼성전자", sourceWindow }, windows);
  expect(windows.map((w) => offers(w.id))).toEqual([true, true, true, false]);
  expect(offers(null)).toBe(false);
  expect(offers(windowId("watchlist"), "001")).toBe(false);
  expect(canStartSymbolSet({ code: "005930", name: "삼성전자", sourceWindow: windowId("watchlist"), cell: { index: 0 } }, windows)).toBe(false);
});
