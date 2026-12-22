import { expect, test } from "vitest";
import { DENSITY_SCALE } from "../../persist/density";
import { minWindowSize } from "../canvas/geometry";
import { contentMinSize, DOCK_MIN_HEIGHT, DOCK_TABS_HEIGHT, dockWindowMinSize, isLadderKind, mergedHeadSaving, WINDOW_HEAD_HEIGHT, WINDOW_KIND_LIST, windowId, type WindowKind, type WindowRef } from "../kinds";
import type { DockNode, DockPlacement, Rect } from "../placement";
import { leadRange } from "./axis";
import { dockMinSize, drawDock, dropTarget, EDGE_ZONE_SHARE, heldMinSize, layoutDock, moveDivider, tabsMinSize, type DockSpace } from "./geometry";
import { listGroups } from "./tree";

const ref = (id: string, kind: WindowKind): WindowRef => ({ id: windowId(id), kind });
const group = (id: string, tabs: string[]): DockNode => ({ kind: "group", id, tabs: tabs.map(windowId), active: windowId(tabs[0] ?? "") });

const windows = [ref("c1", "chart"), ref("c2", "chart"), ref("w", "watchlist"), ref("s", "screener"), ref("o", "trades")];
const space: DockSpace = { area: { w: 1256, h: 684 }, gap: 6, windows };

const tree: DockNode = {
  kind: "split",
  dir: "row",
  ratio: 0.72,
  first: { kind: "split", dir: "column", ratio: 0.5, first: group("g1", ["c1"]), second: group("g2", ["c2"]) },
  second: { kind: "split", dir: "column", ratio: 0.6, first: group("g3", ["w", "s"]), second: group("g4", ["o"]) },
};
const dock: DockPlacement = { root: tree, floats: [] };

const undersized = (root: DockNode, at: DockSpace) =>
  layoutDock(root, at.area, at.gap).groups.filter(({ group: node, rect }) => {
    const least = tabsMinSize(at.windows, node.tabs);
    return rect.w < least.w || rect.h < least.h;
  });

const area = (rect: Rect) => rect.w * rect.h;
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("1256×684 영역에서 묶음과 경계가 빈틈도 겹침도 없이 영역을 채운다", () => {
  const layout = layoutDock(tree, space.area, space.gap);
  expect(layout.groups.map((box) => box.group.id)).toEqual(["g1", "g2", "g3", "g4"]);
  expect(layout.gutters).toHaveLength(3);
  expect(layout.gutters.every((gutter) => (gutter.node.dir === "row" ? gutter.rect.w : gutter.rect.h) === 6)).toBe(true);
  const rects = [...layout.groups.map((box) => box.rect), ...layout.gutters.map((gutter) => gutter.rect)];
  expect(rects.reduce((sum, rect) => sum + area(rect), 0)).toBe(1256 * 684);
  for (const rect of rects) {
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.w).toBeLessThanOrEqual(1256);
    expect(rect.y + rect.h).toBeLessThanOrEqual(684);
  }
  rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => expect(overlaps(a, b)).toBe(false)));
  expect(layout.groups[0]?.rect).toEqual({ x: 0, y: 0, w: 903, h: 339 });
  expect(layout.groups[3]?.rect).toEqual({ x: 909, y: 414, w: 347, h: 270 });
});

test("묶음의 최소 크기는 탭 최소 크기의 큰 값이고, 나눔은 간격과 함께 더한다", () => {
  expect(dockMinSize(group("g3", ["w", "s"]), space)).toEqual({ w: 280, h: 120 });
  expect(dockMinSize(tree, space)).toEqual({ w: 280 + 280 + 6, h: 120 + 120 + 6 });
});

test("도킹 최소 높이는 10호가·호가주문을 빼고 모두 120px이고, 캔버스·부유 최소 크기는 변하지 않는다", () => {
  const expectedLadderDockH = {
    book: { nano: 376, micro: 440, ultra: 480, compact: 540, normal: 600, spacious: 680 },
    order: { nano: 424, micro: 488, ultra: 528, compact: 596, normal: 656, spacious: 736 },
  } as const;
  for (const kind of WINDOW_KIND_LIST) {
    if (isLadderKind(kind)) {
      for (const { value: density } of DENSITY_SCALE) {
        const content = contentMinSize(kind, density);
        expect(dockWindowMinSize(kind, density)).toEqual({ w: content.w, h: expectedLadderDockH[kind][density] });
        expect(dockWindowMinSize(kind, density).h).toBe(content.h + DOCK_TABS_HEIGHT);
      }
    } else {
      expect(dockWindowMinSize(kind)).toEqual({ w: contentMinSize(kind).w, h: DOCK_MIN_HEIGHT });
    }
  }
  const expectedCanvasMin: Record<WindowKind, { w: number; h: number }> = {
    chart: { w: 280, h: 188 },
    watchlist: { w: 220, h: 208 },
    screener: { w: 280, h: 268 },
    trades: { w: 220, h: 228 },
    book: { w: 200, h: 516 },
    program: { w: 200, h: 268 },
    brokers: { w: 480, h: 348 },
    order: { w: 280, h: 576 },
    normal_order: { w: 280, h: 388 },
    ranking: { w: 320, h: 268 },
    premarket: { w: 420, h: 348 },
    themes: { w: 300, h: 268 },
    tape_matrix: { w: 360, h: 288 },
    whale: { w: 340, h: 268 },
    similar: { w: 300, h: 288 },
    index_intraday: { w: 300, h: 208 },
    investors: { w: 300, h: 268 },
    news: { w: 280, h: 248 },
  };
  for (const kind of WINDOW_KIND_LIST) {
    const content = contentMinSize(kind);
    expect(minWindowSize(kind)).toEqual({ w: content.w, h: content.h + WINDOW_HEAD_HEIGHT - mergedHeadSaving(kind) });
    expect(minWindowSize(kind)).toEqual(expectedCanvasMin[kind]);
  }
});

test("경계를 옮기면 비율이 바뀌고, 최소 크기에 닿으면 멈췄다고 알린다", () => {
  const moved = moveDivider(dock, [], 0.6, space);
  expect(moved.clamped).toBe(false);
  expect(moved.dock.root.kind === "split" && moved.dock.root.ratio).toBe(0.6);

  const pushed = moveDivider(dock, [], 0.95, space);
  expect(pushed.clamped).toBe(true);
  expect(layoutDock(pushed.dock.root, space.area, space.gap).groups[2]?.rect.w).toBe(280);

  const pulled = moveDivider(dock, ["first"], 0.01, space);
  expect(pulled.clamped).toBe(true);
  expect(layoutDock(pulled.dock.root, space.area, space.gap).groups[0]?.rect.h).toBe(120);
  expect(dock.root).toBe(tree);
});

test("이미 최소 크기 합보다 작은 자리의 경계는 바꾸지 않는다", () => {
  const small: DockSpace = { ...space, area: { w: 500, h: 684 } };
  const result = moveDivider(dock, [], 0.5, small);
  expect(result).toEqual({ dock, clamped: true });
  expect(result.dock).toBe(dock);
});

test("포인터가 가장자리에 가까우면 그쪽, 아니면 가운데를 가리킨다", () => {
  expect(EDGE_ZONE_SHARE).toBe(0.33);
  const rect = { x: 100, y: 100, w: 400, h: 200 };
  expect(dropTarget(rect, { x: 110, y: 200 })).toEqual({ zone: "left", preview: { x: 100, y: 100, w: 200, h: 200 } });
  expect(dropTarget(rect, { x: 490, y: 200 })).toEqual({ zone: "right", preview: { x: 300, y: 100, w: 200, h: 200 } });
  expect(dropTarget(rect, { x: 300, y: 110 })).toEqual({ zone: "top", preview: { x: 100, y: 100, w: 400, h: 100 } });
  expect(dropTarget(rect, { x: 300, y: 290 })).toEqual({ zone: "bottom", preview: { x: 100, y: 200, w: 400, h: 100 } });
  expect(dropTarget(rect, { x: 300, y: 200 })).toEqual({ zone: "center", preview: rect });
  expect(dropTarget(rect, { x: 231, y: 200 }).zone).toBe("left");
  expect(dropTarget(rect, { x: 233, y: 200 }).zone).toBe("center");
  expect(dropTarget(rect, { x: 369, y: 200 }).zone).toBe("right");
  expect(dropTarget(rect, { x: 367, y: 200 }).zone).toBe("center");
  expect(dropTarget(rect, { x: 300, y: 165 }).zone).toBe("top");
  expect(dropTarget(rect, { x: 300, y: 167 }).zone).toBe("center");
  expect(dropTarget(rect, { x: 300, y: 235 }).zone).toBe("bottom");
  expect(dropTarget(rect, { x: 300, y: 233 }).zone).toBe("center");
});

test("바깥 경계를 끝까지 옮겨도 안쪽 묶음은 최소 크기를 지킨다", () => {
  const nested: DockPlacement = { root: { kind: "split", dir: "row", ratio: 0.5, first: group("g1", ["c1"]), second: { kind: "split", dir: "row", ratio: 0.5, first: group("g2", ["w"]), second: group("g3", ["s"]) } }, floats: [] };
  const result = moveDivider(nested, [], 0.99, space);
  expect(result.clamped).toBe(true);
  expect(undersized(result.dock.root, space)).toEqual([]);
  expect(layoutDock(result.dock.root, space.area, space.gap).groups.map((box) => box.rect.w)).toEqual([1256 - 6 - 566, 280, 280]);
});

test("영역이 간격보다 작으면 비율을 바꾸지 않는다", () => {
  const result = moveDivider(dock, [], 5, { ...space, area: { w: 3, h: 3 } });
  expect(result).toEqual({ dock, clamped: true });
});

test("소수 px 영역과 간격에서도 멈춘 쪽이 최소 크기를 지킨다", () => {
  const pair: DockPlacement = { root: { kind: "split", dir: "row", ratio: 0.5, first: group("g1", ["w"]), second: group("g2", ["s"]) }, floats: [] };
  const fractional: DockSpace = { ...space, area: { w: 520.6, h: 400.4 }, gap: 6.5 };
  for (const ratio of [0.01, 0.99]) {
    const result = moveDivider(pair, [], ratio, fractional);
    expect(result.clamped).toBe(true);
    expect(undersized(result.dock.root, fractional)).toEqual([]);
  }
});

test("비율을 둔 최소 크기는 모든 묶음이 들어가는 가장 작은 폭과 같다", () => {
  const row = (ratio: number, first: DockNode, second: DockNode): DockNode => ({ kind: "split", dir: "row", ratio, first, second });
  const trees = [
    row(0.6445, group("g1", ["c1"]), group("g2", ["w"])),
    row(0.766568848490715, row(0.5433138398220763, group("g1", ["s"]), group("g2", ["c1"])), group("g3", ["o"])),
    row(0.72, group("g1", ["c1"]), row(1 / 3, group("g2", ["w"]), row(0.5, group("g3", ["s"]), group("g4", ["o"])))),
  ];
  for (const gap of [0, 6, 7]) {
    for (const node of trees) {
      const at: DockSpace = { ...space, gap, area: { w: 0, h: 684 } };
      const fits = (w: number) => undersized(node, { ...at, area: { w, h: 684 } }).length === 0;
      const least = heldMinSize(node, at).w;
      expect({ gap, least, fits: fits(least), below: fits(least - 1) }).toEqual({ gap, least, fits: true, below: false });
    }
  }
});

test("경계는 최소 크기가 허락하는 끝까지 간다", () => {
  const nested: DockPlacement = {
    root: { kind: "split", dir: "row", ratio: 706 / 931, first: { kind: "split", dir: "row", ratio: 0.6445, first: group("g1", ["c1"]), second: group("g2", ["w"]) }, second: group("g3", ["c2"]) },
    floats: [],
  };
  const narrow: DockSpace = { ...space, area: { w: 925, h: 567 } };
  const result = moveDivider(nested, [], 0.0001, narrow);
  expect(result.clamped).toBe(true);
  expect(layoutDock(result.dock.root, narrow.area, narrow.gap).groups.map((box) => box.rect.w)).toEqual([403, 220, 290]);
});

test("무한대 비율은 끝까지 밀고, 크기를 모르는 영역에서는 비율을 바꾸지 않는다", () => {
  const pushed = moveDivider(dock, [], Infinity, space);
  expect(pushed.clamped).toBe(true);
  expect(layoutDock(pushed.dock.root, space.area, space.gap).groups[2]?.rect.w).toBe(280);
  for (const w of [NaN, Infinity]) expect(moveDivider(dock, [], 0.5, { ...space, area: { w, h: 684 } })).toEqual({ dock, clamped: true });
});

const tradingWindows = [ref("c1", "chart"), ref("b", "brokers"), ref("o", "order"), ref("w", "watchlist")];
const rowOf = (ratio: number, first: DockNode, second: DockNode): DockNode => ({ kind: "split", dir: "row", ratio, first, second });
const at = (w: number, h = 790): DockSpace => ({ area: { w, h }, gap: 6, windows: tradingWindows });
const drawnBoxes = (saved: DockPlacement, room: DockSpace) => layoutDock(drawDock(saved, room).dock.root, room.area, room.gap).groups;

test("그릴 때 자리가 줄어도 호가주문 묶음은 최소 폭 280px을 지키고 저장된 비율은 그대로 둔다", () => {
  const saved: DockPlacement = { root: rowOf(0.6, group("g1", ["c1"]), group("g2", ["o"])), floats: [] };
  const wide = drawDock(saved, at(1392));
  expect(wide).toEqual({ dock: saved, folds: 0 });
  expect(wide.dock).toBe(saved);
  const narrow = drawDock(saved, at(640));
  expect(narrow.folds).toBe(0);
  expect(drawnBoxes(saved, at(640)).map((box) => [box.group.id, box.rect.w])).toEqual([["g1", 640 - 6 - 280], ["g2", 280]]);
  expect(saved.root.kind === "split" && saved.root.ratio).toBe(0.6);
  expect(undersized(narrow.dock.root, at(640))).toEqual([]);
  expect(drawDock(narrow.dock, at(640)).dock).toBe(narrow.dock);
});

test("최소 크기를 다 담을 수 없으면 뒤 묶음을 이웃 묶음의 탭으로 접어 그리고 넓히면 원래 묶음이 돌아온다", () => {
  const saved: DockPlacement = { root: rowOf(0.35, group("g1", ["c1"]), rowOf(0.55, group("g2", ["b"]), group("g3", ["o"]))), floats: [] };
  const narrow = drawDock(saved, at(900));
  expect(narrow.folds).toBe(1);
  expect(listGroups(narrow.dock.root).map((node) => [node.id, node.tabs, node.active])).toEqual([["g1", ["c1"], "c1"], ["g2", ["b", "o"], "b"]]);
  expect(undersized(narrow.dock.root, at(900))).toEqual([]);
  expect(listGroups(saved.root).map((node) => node.tabs)).toEqual([["c1"], ["b"], ["o"]]);
  expect(drawDock(saved, at(1392))).toEqual({ dock: saved, folds: 0 });
});

test("접힌 묶음에서 고른 탭만 그 묶음의 보이는 탭이 되고 접히지 않은 묶음은 고른 탭을 따르지 않는다", () => {
  const saved: DockPlacement = { root: rowOf(0.5, group("g1", ["c1", "w"]), rowOf(0.5, group("g2", ["b"]), group("g3", ["o"]))), floats: [] };
  const picked = drawDock(saved, at(900), windowId("o")).dock;
  expect(listGroups(picked.root).map((node) => node.active)).toEqual(["c1", "o"]);
  expect(listGroups(drawDock(saved, at(900), windowId("w")).dock.root).map((node) => node.active)).toEqual(["c1", "b"]);
});

test("높이가 모자란 세로 쌓기는 높이를 넘긴 묶음을 접고, 묶음 하나뿐이면 그대로 그린다", () => {
  const stacked: DockPlacement = { root: { kind: "split", dir: "column", ratio: 0.5, first: group("g1", ["c1"]), second: group("g2", ["o"]) }, floats: [] };
  const short = drawDock(stacked, at(1392, 560));
  expect(short.folds).toBe(1);
  expect(listGroups(short.dock.root).map((node) => node.tabs)).toEqual([["c1", "o"]]);
  const lone: DockPlacement = { root: group("g1", ["o"]), floats: [] };
  expect(drawDock(lone, at(300, 300))).toEqual({ dock: lone, folds: 0 });
  expect(drawDock(stacked, at(0, 0)).dock).toBe(stacked);
});

const columnOf = (ratio: number, first: DockNode, second: DockNode): DockNode => ({ kind: "split", dir: "column", ratio, first, second });

test("두 열이 똑같은 높이만큼 넘쳐도 넘치지 않을 때까지 묶음을 탭으로 접고 모든 경계의 leadRange가 열린다", () => {
  const refs = [
    ref("c1", "chart"),
    ref("s1", "screener"),
    ref("t1", "trades"),
    ref("b1", "book"),
    ref("s2", "screener"),
    ref("t2", "trades"),
    ref("b2", "book"),
  ];
  const saved: DockPlacement = {
    root: rowOf(
      0.34,
      group("g1", ["c1"]),
      rowOf(
        0.5,
        columnOf(0.33, group("g2", ["s1"]), columnOf(0.5, group("g3", ["t1"]), group("g4", ["b1"]))),
        columnOf(0.33, group("g5", ["s2"]), columnOf(0.5, group("g6", ["t2"]), group("g7", ["b2"]))),
      ),
    ),
    floats: [],
  };
  const tight: DockSpace = { area: { w: 1310, h: 720 }, gap: 8, windows: refs };
  const drawn = drawDock(saved, tight);
  expect(drawn.folds).toBeGreaterThan(0);
  expect(undersized(drawn.dock.root, tight)).toEqual([]);
  const layout = layoutDock(drawn.dock.root, tight.area, tight.gap);
  expect(layout.gutters.every((gutter) => leadRange(gutter, tight) !== null)).toBe(true);
  const wide: DockSpace = { area: { w: 1900, h: 1200 }, gap: 8, windows: refs };
  expect(listGroups(drawDock(saved, wide).dock.root)).toHaveLength(7);
});

test("두 행이 똑같은 폭만큼 넘쳐도 넘치지 않을 때까지 묶음을 탭으로 접고 모든 경계의 leadRange가 열린다", () => {
  const refs = [
    ref("c1", "chart"),
    ref("b1", "brokers"),
    ref("s1", "screener"),
    ref("t1", "trades"),
    ref("b2", "brokers"),
    ref("s2", "screener"),
    ref("t2", "trades"),
  ];
  const saved: DockPlacement = {
    root: columnOf(
      0.34,
      group("g1", ["c1"]),
      columnOf(
        0.5,
        rowOf(0.5, group("g2", ["b1"]), rowOf(0.5, group("g3", ["s1"]), group("g4", ["t1"]))),
        rowOf(0.5, group("g5", ["b2"]), rowOf(0.5, group("g6", ["s2"]), group("g7", ["t2"]))),
      ),
    ),
    floats: [],
  };
  const narrow: DockSpace = { area: { w: 860, h: 1000 }, gap: 8, windows: refs };
  const drawn = drawDock(saved, narrow);
  expect(drawn.folds).toBeGreaterThan(0);
  expect(undersized(drawn.dock.root, narrow)).toEqual([]);
  const layout = layoutDock(drawn.dock.root, narrow.area, narrow.gap);
  expect(layout.gutters.every((gutter) => leadRange(gutter, narrow) !== null)).toBe(true);
  const wide: DockSpace = { area: { w: 1400, h: 1000 }, gap: 8, windows: refs };
  expect(listGroups(drawDock(saved, wide).dock.root)).toHaveLength(7);
});

test("관심종목의 배열 최소 폭이 있으면 도킹 분할 최소 폭과 경계 이동이 그 폭을 지킨다", () => {
  const watchRefs: WindowRef[] = [ref("c1", "chart"), { id: windowId("w"), kind: "watchlist", minWidth: 516 }];
  const watchSpace: DockSpace = { area: { w: 1200, h: 700 }, gap: 6, windows: watchRefs };
  const pair: DockPlacement = { root: rowOf(0.5, group("g1", ["c1"]), group("g2", ["w"])), floats: [] };
  expect(dockMinSize(group("g2", ["w"]), watchSpace)).toEqual({ w: 516, h: DOCK_MIN_HEIGHT });
  const pushed = moveDivider(pair, [], 0.9, watchSpace);
  expect(pushed.clamped).toBe(true);
  expect(layoutDock(pushed.dock.root, watchSpace.area, watchSpace.gap).groups[1]?.rect.w).toBe(516);
});

test("2×2 격자가 높이로 넘쳐도 넘치지 않을 때까지 접고 모든 경계의 leadRange가 열린다", () => {
  const refs = [ref("c1", "chart"), ref("c2", "chart"), ref("w", "watchlist"), ref("s", "screener")];
  const grid: DockPlacement = {
    root: columnOf(
      0.5,
      rowOf(0.5, group("g1", ["c1"]), group("g2", ["c2"])),
      rowOf(0.5, group("g3", ["w"]), group("g4", ["s"])),
    ),
    floats: [],
  };
  const low: DockSpace = { area: { w: 1000, h: 200 }, gap: 8, windows: refs };
  const drawn = drawDock(grid, low);
  expect(drawn.folds).toBeGreaterThan(0);
  expect(undersized(drawn.dock.root, low)).toEqual([]);
  const layout = layoutDock(drawn.dock.root, low.area, low.gap);
  expect(layout.gutters.every((gutter) => leadRange(gutter, low) !== null)).toBe(true);
});
