import { describe, expect, test } from "vitest";
import { fitCanvas } from "./canvas/arrange";
import { countOverlaps, toPx, toRatio } from "./canvas/geometry";
import { area, expectRectClose, win } from "./canvas/testing";
import { carryMove, carryRatios } from "./dock/carry";
import { fitDock, type WindowList } from "./dock/fit";
import { listGroups } from "./dock/tree";
import { windowId, type WindowId, type WindowRef } from "./kinds";
import { parsePlacement, type DockNode, type DockPlacement, type Placement, type Rect } from "./placement";
import { fitTucked, tuckInDock, tuckOnCanvas, tuckRefusal, untuck, visibleDock, visibleWindows } from "./tucked";

const ROOM = area(1208, 608);
const id = windowId;
const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

function canvasOf(entries: Record<string, Rect>): { placement: Placement; windows: WindowRef[] } {
  const ids = Object.keys(entries);
  return {
    windows: ids.map((each) => win(each, "watchlist")),
    placement: {
      v: 1,
      dock: null,
      canvas: { rects: Object.fromEntries(ids.map((each) => [each, toRatio(entries[each]!, ROOM)])) as Record<WindowId, Rect>, order: ids.map(id) },
    },
  };
}

const columns = canvasOf({ a: rect(0, 0, 400, 608), b: rect(408, 0, 400, 608), c: rect(816, 0, 392, 608) });
const at = (placement: Placement, window: string) => toPx(placement.canvas!.rects[id(window)]!, ROOM);
const shownRects = (placement: Placement, windows: readonly WindowRef[]) => visibleWindows(windows, placement).map(({ id: each }) => toPx(placement.canvas!.rects[each]!, ROOM));

test("넣으면 옆 창이 자리를 메우고 넣은 창의 자리는 남는다", () => {
  const { placement, windows } = columns;
  const tucked = tuckOnCanvas(placement, id("a"), { windows, area: ROOM });
  expectRectClose(at(tucked, "b"), rect(0, 0, 808, 608));
  expectRectClose(at(tucked, "a"), rect(0, 0, 400, 608));
  expect(visibleWindows(windows, tucked).map((window) => window.id)).toEqual([id("b"), id("c")]);
});

test("꺼내면 배치가 넣기 전과 똑같고 꺼낸 창이 맨 앞이다", () => {
  const { placement, windows } = columns;
  const back = untuck(tuckOnCanvas(placement, id("a"), { windows, area: ROOM }), id("a"), { windows, area: ROOM });
  expect(back.canvas?.rects).toEqual(placement.canvas?.rects);
  expect(back.canvas?.order.at(-1)).toBe(id("a"));
  expect(back).not.toHaveProperty("tucked");
});

test("메운 옆 창을 그 뒤에 옮겼으면 옆 창은 두고 창만 돌아온다", () => {
  const { placement, windows } = columns;
  const tucked = tuckOnCanvas(placement, id("a"), { windows, area: ROOM });
  const moved = { ...tucked, canvas: { ...tucked.canvas!, rects: { ...tucked.canvas!.rects, [id("b")]: toRatio(rect(100, 0, 700, 608), ROOM) } } };
  const back = untuck(moved, id("a"), { windows, area: ROOM });
  expectRectClose(at(back, "b"), rect(100, 0, 700, 608));
  expectRectClose(at(back, "a"), rect(0, 0, 400, 608));
});

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

const grids = [
  { name: "세 열", source: columns },
  { name: "왼쪽 하나 오른쪽 둘", source: canvasOf({ a: rect(0, 0, 600, 608), b: rect(608, 0, 600, 300), c: rect(608, 308, 600, 300) }) },
  { name: "넷", source: canvasOf({ a: rect(0, 0, 600, 300), b: rect(608, 0, 600, 300), c: rect(0, 308, 600, 300), d: rect(608, 308, 600, 300) }) },
];

test.each(grids)("$name 배치는 어떤 순서로 넣고 꺼내도 보이는 창이 겹치지 않고 다 꺼내면 처음과 같다", ({ source }) => {
  const { placement, windows } = source;
  const ids = windows.map((window) => window.id);
  for (const tucking of permutations(ids).map((order) => order.slice(0, ids.length - 1))) {
    for (const returning of permutations(tucking)) {
      let next = placement;
      for (const each of tucking) {
        next = tuckOnCanvas(next, each, { windows, area: ROOM });
        expect(countOverlaps(shownRects(next, windows)), `넣기 ${tucking.join()} ${each}`).toBe(0);
      }
      expect(next.tucked?.map((entry) => entry.window)).toEqual(tucking);
      for (const each of returning) {
        next = untuck(next, each, { windows, area: ROOM });
        expect(countOverlaps(shownRects(next, windows)), `넣기 ${tucking.join()} 꺼내기 ${returning.join()} ${each}`).toBe(0);
      }
      for (const each of ids) expectRectClose(at(next, each), at(placement, each));
    }
  }
});

test("마지막 하나는 넣지 못한다", () => {
  const { placement, windows } = canvasOf({ a: rect(0, 0, 600, 608), b: rect(608, 0, 600, 608) });
  const one = tuckOnCanvas(placement, id("a"), { windows, area: ROOM });
  expect(tuckRefusal(one, windows, id("b"), "canvas")).toBe("last-visible");
  expect(tuckOnCanvas(one, id("b"), { windows, area: ROOM })).toBe(one);
});

test("tucked가 없는 옛 배치는 읽고 맞춘 뒤에도 똑같다", () => {
  const { placement, windows } = columns;
  const stored = JSON.parse(JSON.stringify(placement)) as unknown;
  const read = parsePlacement(stored);
  expect(read).toEqual(stored);
  expect(read).not.toHaveProperty("tucked");
  expect(fitTucked(read, windows, "canvas")).toBe(read);
  expect(fitCanvas(read.canvas, windows, ROOM)).toBe(read.canvas);
  expect(visibleWindows(windows, read)).toEqual(windows);
});

test("닫힌 창은 목록과 다른 창의 메움 기록에서 빠지고 겹친 항목은 하나만 남는다", () => {
  const { placement, windows } = columns;
  const tucked = tuckOnCanvas(placement, id("a"), { windows, area: ROOM });
  const doubled = { ...tucked, tucked: [...tucked.tucked!, ...tucked.tucked!, { window: id("gone"), filled: [] }] };
  expect(fitTucked(doubled, windows, "canvas").tucked).toEqual(tucked.tucked);
  expect(fitTucked(tucked, windows.filter((window) => window.id !== id("b")), "canvas").tucked).toEqual([{ window: id("a"), filled: [] }]);
});

test("보이던 창이 모두 닫히면 마지막에 넣은 창을 되돌린다", () => {
  const { placement, windows } = columns;
  const two = tuckOnCanvas(tuckOnCanvas(placement, id("a"), { windows, area: ROOM }), id("b"), { windows, area: ROOM });
  const left = windows.filter((window) => window.id !== id("c"));
  const fitted = fitTucked(two, left, "canvas");
  expect(fitted.tucked?.map((entry) => entry.window)).toEqual([id("a")]);
});

const group = (name: string, ...tabs: string[]): DockNode => ({ kind: "group", id: name, tabs: tabs.map(id), active: id(tabs[0]!) });
const row = (ratio: number, first: DockNode, second: DockNode): DockNode => ({ kind: "split", dir: "row", ratio, first, second });
const tabsOf = (dock: DockPlacement) => listGroups(dock.root).map((each) => each.tabs);

describe("도킹에서 넣은 창", () => {
  const windows: WindowList = [win("a", "chart"), win("b", "watchlist"), win("c", "trades")];
  const dock: DockPlacement = { root: row(0.5, group("g1", "a"), row(0.5, group("g2", "b"), group("g3", "c"))), floats: [] };
  const tucked = tuckInDock({ v: 1, dock, canvas: null }, id("b"), windows);

  test("그릴 때만 빠지고 저장된 자리는 그대로다", () => {
    expect(tucked.tucked).toEqual([{ window: id("b"), filled: [] }]);
    expect(tucked.dock).toBe(dock);
    expect(tabsOf(visibleDock(dock, tucked.tucked))).toEqual([["a"], ["c"]]);
    expect(visibleDock(dock, undefined)).toBe(dock);
    expect(fitDock(tucked.dock, windows)).toBe(dock);
  });

  test("다른 창을 옮기고 경계를 끌어도 넣은 창의 자리가 남는다", () => {
    const drawn = visibleDock(dock, tucked.tucked);
    const swapped: DockPlacement = { root: row(0.5, group("g3", "c"), group("g1", "a")), floats: [] };
    const moved = carryMove(dock, drawn, swapped, id("c"));
    expect(tabsOf(moved)).toContainEqual(["b"]);
    expect(tabsOf(visibleDock(moved, tucked.tucked))).toEqual([["c"], ["a"]]);
    const movedDrawn = visibleDock(moved, tucked.tucked);
    const dragged = carryRatios(moved, movedDrawn, { ...movedDrawn, root: { ...movedDrawn.root, ratio: 0.3 } as DockNode });
    expect(tabsOf(dragged)).toEqual(tabsOf(moved));
    expect(tabsOf(untuck({ ...tucked, dock: dragged }, id("b"), { windows, area: ROOM }).dock!)).toContainEqual(["b"]);
  });

  test("꺼내면 그 탭이 앞에 선다", () => {
    const tabbed: DockPlacement = { root: group("g1", "a", "b"), floats: [] };
    const back = untuck({ v: 1, dock: tabbed, canvas: null, tucked: [{ window: id("b"), filled: [] }] }, id("b"), { windows, area: ROOM });
    expect(back.dock?.root).toMatchObject({ active: id("b") });
    expect(back).not.toHaveProperty("tucked");
  });

  test("도킹 자리의 마지막 보이는 창은 넣지 못하지만 캔버스에서는 넣는다", () => {
    const floating: DockPlacement = { root: group("g1", "a"), floats: [{ id: "f1", tabs: [id("b")], active: id("b"), rect: rect(0.1, 0.1, 0.3, 0.3) }] };
    const placement: Placement = { v: 1, dock: floating, canvas: null };
    expect(tuckRefusal(placement, windows.slice(0, 2), id("a"), "dock")).toBe("last-docked");
    expect(tuckRefusal(placement, windows.slice(0, 2), id("a"), "canvas")).toBeNull();
  });

  test("도킹에 보이는 창이 남지 않는 자료는 맞출 때 하나를 되돌린다", () => {
    const floating: DockPlacement = { root: group("g1", "a"), floats: [{ id: "f1", tabs: [id("b")], active: id("b"), rect: rect(0.1, 0.1, 0.3, 0.3) }] };
    const placement: Placement = { v: 1, dock: floating, canvas: null, tucked: [{ window: id("a"), filled: [] }] };
    expect(fitTucked(placement, windows.slice(0, 2), "dock")).not.toHaveProperty("tucked");
    expect(tabsOf(visibleDock(floating, placement.tucked))).toEqual([["a"]]);
  });
});
