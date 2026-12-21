import { expect, test } from "vitest";
import { windowId, type WindowKind, type WindowRef } from "../kinds";
import type { DockNode, DockPlacement } from "../placement";
import { defaultDock } from "./fit";
import { drawDock, layoutDock, tabsMinSize, type DockSpace } from "./geometry";
import { placeBeside, splitArea, splitGroup, type SplitResult } from "./split";

const ref = (id: string, kind: WindowKind): WindowRef => ({ id: windowId(id), kind });
const group = (id: string, tabs: string[], active = tabs[0] ?? ""): DockNode => ({ kind: "group", id, tabs: tabs.map(windowId), active: windowId(active) });
const split = (dir: "row" | "column", ratio: number, first: DockNode, second: DockNode): DockNode => ({ kind: "split", dir, ratio, first, second });

const c1 = ref("c1", "chart");
const c2 = ref("c2", "chart");
const w = ref("w", "watchlist");
const s = ref("s", "screener");
const o = ref("o", "trades");
const windows = [c1, c2, w, s, o];
const space: DockSpace = { area: { w: 1256, h: 684 }, gap: 6, windows };
const dock = defaultDock([c1, w, s, o]);
const undersized = (root: DockNode, at: DockSpace) =>
  layoutDock(root, at.area, at.gap).groups.filter(({ group: node, rect }) => {
    const least = tabsMinSize(at.windows, node.tabs);
    return rect.w < least.w || rect.h < least.h;
  });
const sideRest = group("g2", ["w", "o"]);

test.each([
  ["left", split("row", 454 / 909, group("g3", ["s"]), group("g1", ["c1"]))],
  ["right", split("row", 455 / 909, group("g1", ["c1"]), group("g3", ["s"]))],
  ["top", split("column", 0.5, group("g3", ["s"]), group("g1", ["c1"]))],
  ["bottom", split("column", 0.5, group("g1", ["c1"]), group("g3", ["s"]))],
] as const)("묶음의 %s 가장자리에 놓으면 반으로 나눠 새 묶음을 둔다", (edge, expected) => {
  expect(splitGroup(dock, windowId("s"), "g1", edge, space)).toEqual({ ok: true, dock: { root: split("row", 0.72, expected, sideRest), floats: [] } });
});

test("반으로 나누면 최소 크기를 못 지킬 때 비율을 옮겨 양쪽을 지킨다", () => {
  const book = ref("b", "book");
  const bookDock = defaultDock([c1, book, s]);
  const bookSpace: DockSpace = { area: { w: 1256, h: 700 }, gap: 6, windows: [c1, book, s] };
  const result = splitGroup(bookDock, windowId("b"), "g1", "bottom", bookSpace);
  if (!result.ok) throw new Error(result.reason);
  const boxes = layoutDock(result.dock.root, bookSpace.area, bookSpace.gap).groups;
  expect(boxes.map((box) => [box.group.id, box.rect.h])).toEqual([["g1", 700 - 6 - 540], ["g3", 540], ["g2", 700]]);
});

test("어떤 비율로도 최소 크기를 못 지키면 나누지 않고 부족한 폭·높이를 알린다", () => {
  const charts = defaultDock([c1, c2, w, s, o]);
  expect(splitGroup(charts, windowId("s"), "g3", "left", { ...space, area: { w: 780, h: 684 } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 12, h: 0 } });
  expect(splitGroup(charts, windowId("s"), "g1", "bottom", { ...space, area: { w: 1256, h: 360 } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 0, h: 12 } });
  expect(splitGroup(dock, windowId("s"), "g1", "right", { ...space, area: { w: 1256, h: 110 } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 0, h: 10 } });
  expect(splitGroup(dock, windowId("o"), "g1", "right", { ...space, area: { w: 1256, h: 110 } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 0, h: 10 } });
  expect(splitGroup(charts, windowId("s"), "g3", "left", { ...space, area: { w: 780, h: 230 } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 12, h: 16 } });
});

test("하나뿐인 탭을 자기 묶음에 나눠 놓으면 아무것도 바꾸지 않는다", () => {
  for (const edge of ["left", "right", "top", "bottom"] as const) {
    const result = splitGroup(dock, windowId("c1"), "g1", edge, space);
    expect(result.ok && result.dock).toBe(dock);
  }
  const lone: DockPlacement = { root: group("g1", ["c1"]), floats: [] };
  const result = splitArea(lone, windowId("c1"), "right", space);
  expect(result.ok && result.dock).toBe(lone);
});

test("하나뿐인 탭을 다른 묶음에 나눠 놓으면 빈 묶음은 사라진다", () => {
  const charts = defaultDock([c1, c2, w]);
  expect(splitGroup(charts, windowId("c2"), "g3", "bottom", space)).toEqual({
    ok: true,
    dock: { root: split("row", 0.72, group("g1", ["c1"]), split("column", 0.5, group("g3", ["w"]), group("g2", ["c2"]))), floats: [] },
  });
});

test("작업 영역의 가장자리에 놓으면 트리 전체 옆에 새 묶음을 둔다", () => {
  const rest = split("row", 0.72, group("g1", ["c1"]), sideRest);
  expect(splitArea(dock, windowId("s"), "bottom", space)).toEqual({ ok: true, dock: { root: split("column", 0.5, rest, group("g3", ["s"])), floats: [] } });
  expect(splitArea(dock, windowId("s"), "left", space)).toEqual({ ok: true, dock: { root: split("row", 456 / 1262, group("g3", ["s"]), rest), floats: [] } });
  expect(splitArea(dock, windowId("s"), "right", { ...space, area: { w: 600, h: 684 } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 192, h: 0 } });
});

test("떠 있는 창을 가장자리에 놓으면 떠 있는 항목이 사라진다", () => {
  const floating: DockPlacement = { root: group("g1", ["c1"]), floats: [{ id: "f1", tabs: [windowId("w")], active: windowId("w"), rect: { x: 0.6, y: 0.1, w: 0.3, h: 0.4 } }] };
  expect(splitGroup(floating, windowId("w"), "g1", "right", space)).toEqual({ ok: true, dock: { root: split("row", 0.5, group("g1", ["c1"]), group("g2", ["w"])), floats: [] } });
});

test("화면 가장자리에 놓을 때 전체 최소 크기가 영역에 맞으면 안쪽 묶음을 줄여 나누고, 넘치면 거절한다", () => {
  const floating: DockPlacement = { root: split("row", 0.72, group("g1", ["c1"]), group("g2", ["w", "s", "o"])), floats: [{ id: "f1", tabs: [windowId("c2")], active: windowId("c2"), rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } }] };
  const fitted = splitArea(floating, windowId("c2"), "left", space);
  expect(fitted.ok).toBe(true);
  if (fitted.ok) expect(undersized(fitted.dock.root, space)).toEqual([]);
  expect(splitArea(floating, windowId("c2"), "left", { ...space, area: { w: 840, h: 684 } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 12, h: 0 } });
});

test("대상 칸이 좁아도 전체 최소 폭이 맞으면 형제 폭을 줄여 나누기를 허용한다", () => {
  const result = splitGroup(dock, windowId("s"), "g2", "left", space);
  if (!result.ok) throw new Error(result.reason);
  const boxes = layoutDock(result.dock.root, space.area, space.gap).groups;
  expect(boxes.map((box) => [box.group.id, box.rect.w])).toEqual([["g1", 744], ["g3", 280], ["g2", 220]]);
  expect(undersized(result.dock.root, space)).toEqual([]);
});

test("대상 칸이 낮아도 전체 최소 높이가 맞으면 형제 높이를 줄여 나누기를 허용한다", () => {
  const tallTop: DockPlacement = { root: split("column", 0.8, group("g1", ["c1"]), group("g2", ["w", "s"])), floats: [] };
  const short: DockSpace = { ...space, area: { w: 1256, h: 400 } };
  const result = splitGroup(tallTop, windowId("s"), "g2", "bottom", short);
  if (!result.ok) throw new Error(result.reason);
  const boxes = layoutDock(result.dock.root, short.area, short.gap).groups;
  expect(boxes.map((box) => [box.group.id, box.rect.h])).toEqual([["g1", 148], ["g2", 120], ["g3", 120]]);
  expect(undersized(result.dock.root, short)).toEqual([]);
});

test("대상 칸이 이미 충분하면 다른 묶음의 크기를 건드리지 않는다", () => {
  const before = layoutDock(dock.root, space.area, space.gap).groups;
  const result = splitGroup(dock, windowId("s"), "g1", "bottom", space);
  if (!result.ok) throw new Error(result.reason);
  const after = layoutDock(result.dock.root, space.area, space.gap).groups;
  expect(result.dock.root.kind === "split" && result.dock.root.ratio).toBe(0.72);
  expect(after.find((box) => box.group.id === "g2")?.rect).toEqual(before.find((box) => box.group.id === "g2")?.rect);
});

test("1440×900 작업 영역(1310×808, 간격 8)에서 호가 창 아래 나누기와 세로 3단 쌓기는 허용하고 10호가+호가주문 세로 쌓기는 거절한다", () => {
  const book = ref("book", "book");
  const order = ref("order", "order");
  const scr = ref("scr", "screener");
  const tr = ref("tr", "trades");
  const work: DockSpace = { area: { w: 1310, h: 808 }, gap: 8, windows: [c1, book, order, scr, tr] };

  const bookBase: DockPlacement = { root: split("row", 0.72, group("g1", ["c1"]), group("g2", ["book", "scr", "tr"])), floats: [] };
  const scrBelowBook = splitGroup(bookBase, windowId("scr"), "g2", "bottom", work);
  expect(scrBelowBook.ok).toBe(true);
  if (scrBelowBook.ok) {
    expect(undersized(scrBelowBook.dock.root, work)).toEqual([]);
    const thirdBelow = splitGroup(scrBelowBook.dock, windowId("tr"), "g3", "bottom", work);
    expect(thirdBelow.ok).toBe(true);
    if (thirdBelow.ok) expect(undersized(thirdBelow.dock.root, work)).toEqual([]);
  }

  const orderBase: DockPlacement = { root: split("row", 0.72, group("g1", ["c1"]), group("g2", ["order", "tr"])), floats: [] };
  const trBelowOrder = splitGroup(orderBase, windowId("tr"), "g2", "bottom", work);
  expect(trBelowOrder.ok).toBe(true);
  if (trBelowOrder.ok) expect(undersized(trBelowOrder.dock.root, work)).toEqual([]);

  const bothLadders: DockPlacement = { root: split("row", 0.72, group("g1", ["c1"]), group("g2", ["book", "order"])), floats: [] };
  expect(splitGroup(bothLadders, windowId("order"), "g2", "bottom", work)).toEqual({ ok: false, reason: "too-small", shortage: { w: 0, h: 336 } });
  expect(splitGroup(bothLadders, windowId("book"), "g2", "bottom", work)).toEqual({ ok: false, reason: "too-small", shortage: { w: 0, h: 336 } });
});

test("부족한 픽셀에서 1px 덜 늘리면 1px 부족으로 남고 딱 그만큼 늘리면 나누기에 성공한다", () => {
  const book = ref("book", "book");
  const order = ref("order", "order");
  const ladderSpace: DockSpace = { area: { w: 1310, h: 808 }, gap: 8, windows: [c1, book, order] };
  const bothLadders: DockPlacement = { root: split("row", 0.72, group("g1", ["c1"]), group("g2", ["book", "order"])), floats: [] };
  const charts = defaultDock([c1, c2, w, s, o]);
  const pressed = drawDock(charts, { ...space, area: { w: 780, h: 684 } }).dock;

  const cases: { run: (at: DockSpace) => SplitResult; base: DockSpace }[] = [
    { base: ladderSpace, run: (at) => splitGroup(bothLadders, windowId("book"), "g2", "bottom", at) },
    { base: { ...space, area: { w: 780, h: 684 } }, run: (at) => splitGroup(pressed, windowId("s"), "g3", "left", at) },
    { base: { ...space, area: { w: 600, h: 684 } }, run: (at) => splitArea(dock, windowId("s"), "right", at) },
    { base: { ...space, area: { w: 780, h: 230 } }, run: (at) => splitGroup(charts, windowId("s"), "g3", "left", at) },
  ];

  for (const { base, run } of cases) {
    const blocked = run(base);
    if (blocked.ok) throw new Error("막혀야 하는 자리가 허용되었습니다");
    const { w: sw, h: sh } = blocked.shortage;
    expect(sw > 0 || sh > 0).toBe(true);
    if (sw > 0) {
      expect(run({ ...base, area: { w: base.area.w + sw - 1, h: base.area.h + sh } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 1, h: 0 } });
    }
    if (sh > 0) {
      expect(run({ ...base, area: { w: base.area.w + sw, h: base.area.h + sh - 1 } })).toEqual({ ok: false, reason: "too-small", shortage: { w: 0, h: 1 } });
    }
    const fit = run({ ...base, area: { w: base.area.w + sw, h: base.area.h + sh } });
    expect(fit.ok).toBe(true);
    if (fit.ok) expect(undersized(fit.dock.root, { ...base, area: { w: base.area.w + sw, h: base.area.h + sh } })).toEqual([]);
  }
});

test("나누기에 성공하면 모든 묶음이 최소 크기를 지킨다", () => {
  const charts = defaultDock([c1, c2, w, s, o]);
  const fractional: DockSpace = { ...space, area: { w: 1000.7, h: 500.2 }, gap: 6.5 };
  const outcomes: [ReturnType<typeof splitGroup>, DockSpace][] = [
    [splitArea(dock, windowId("s"), "left", space), space],
    [splitArea(charts, windowId("o"), "bottom", space), space],
    [splitGroup(charts, windowId("w"), "g1", "right", space), space],
    [splitGroup(dock, windowId("s"), "g1", "left", fractional), fractional],
  ];
  for (const [outcome, at] of outcomes) {
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(undersized(outcome.dock.root, at)).toEqual([]);
  }
});

const fullSide = group("g2", ["w", "s", "o"]);

test("옆에 놓기는 가로로 긴 묶음을 오른쪽으로, 세로로 긴 묶음을 아래로 나눈다", () => {
  const wide = placeBeside(dock, windowId("c2"), windowId("c1"), space);
  expect(wide.root).toMatchObject({ kind: "split", first: { kind: "split", dir: "row", first: group("g1", ["c1"]), second: group("g3", ["c2"]) }, second: fullSide });
  const tall = placeBeside(dock, windowId("c2"), windowId("c1"), { ...space, area: { w: 700, h: 900 } });
  expect(tall.root).toMatchObject({ kind: "split", first: { kind: "split", dir: "column", first: group("g1", ["c1"]), second: group("g3", ["c2"]) }, second: fullSide });
});

test("옆에 놓을 자리가 최소 크기보다 작으면 그 묶음의 탭으로 넣는다", () => {
  const small: DockSpace = { ...space, area: { w: 700, h: 400 } };
  expect(placeBeside(dock, windowId("c2"), windowId("c1"), small)).toEqual({ root: split("row", 0.72, group("g1", ["c1", "c2"], "c2"), fullSide), floats: [] });
});

test("옆에 둘 창이 묶음에 없으면 배치를 그대로 둔다", () => {
  expect(placeBeside(dock, windowId("c2"), windowId("missing"), space)).toBe(dock);
});
