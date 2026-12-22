import { expect, test } from "vitest";
import { toPx, workArea } from "./canvas/geometry";
import { layoutDock } from "./dock/geometry";
import { windowId, type WindowKind, type WindowRef } from "./kinds";
import type { LayoutMode, PlacementRoom } from "./modes";
import type { CanvasPlacement, DockNode, DockPlacement, Placement, Rect } from "./placement";
import { growForWatchWidth, type WatchWidthChange } from "./watchWidth";

const area = workArea(1440, 850)!;
const dockArea = workArea(1440, 900)!;
const room: PlacementRoom = { dock: { area: { w: 1440, h: 900 }, gap: 6 }, canvas: area };

const ref = (id: string, kind: WindowKind, minWidth?: number): WindowRef => ({
  id: windowId(id),
  kind,
  ...(minWidth !== undefined ? { minWidth } : {}),
});

const canvasOf = (rects: Record<string, Rect>): CanvasPlacement => ({ rects, order: Object.keys(rects).map(windowId) });
const placementOf = (dock: DockPlacement | null, canvas: CanvasPlacement | null): Placement => ({ v: 1, dock, canvas });
const group = (id: string, tabs: string[]): DockNode => ({ kind: "group", id, tabs: tabs.map(windowId), active: windowId(tabs[0] ?? "") });

const changeFor = (
  windows: [WindowRef, ...WindowRef[]],
  mode: LayoutMode = "canvas",
  customRoom: PlacementRoom = room,
  targetIds?: ReadonlySet<ReturnType<typeof windowId>>,
): WatchWidthChange => ({
  windows,
  targetIds,
  mode,
  room: customRoom,
});

test("자유 배치에서 좁은 다열 관심종목 창을 최소 폭으로 넓히고 오른쪽 끝이면 왼쪽으로 당긴다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [
    ref("chart", "chart"),
    ref("w1", "watchlist", 516),
    ref("w2", "watchlist", 516),
    ref("w3", "watchlist"),
  ];
  const canvas = canvasOf({
    chart: { x: 0.01, y: 0.05, w: 0.3, h: 0.4 },
    w1: { x: 0.1, y: 0.05, w: 320 / 1440, h: 0.5 },
    w2: { x: 1100 / 1440, y: 0.1, w: 300 / 1440, h: 0.5 },
    w3: { x: 0.5, y: 0.1, w: 240 / 1440, h: 0.5 },
  });
  const result = growForWatchWidth(placementOf(null, canvas), changeFor(windows));
  expect(result.undersized).toBe(0);
  const next = result.placement.canvas!;
  expect(next.rects[windowId("chart")]).toBe(canvas.rects[windowId("chart")]);
  expect(next.rects[windowId("w3")]).toBe(canvas.rects[windowId("w3")]);

  const w1 = toPx(next.rects[windowId("w1")]!, area);
  expect(w1.x).toBeCloseTo(0.1 * 1440, 6);
  expect(w1.w).toBeCloseTo(516, 6);

  const w2 = toPx(next.rects[windowId("w2")]!, area);
  expect(w2.w).toBeCloseTo(516, 6);
  expect(w2.x).toBeCloseTo(1440 - 516, 6);
});

test("자유 배치 영역 폭이 필요한 최소 폭보다 작으면 영역 폭에 맞추고 부족한 창 수를 센다", () => {
  const tightArea = workArea(420, 700)!;
  const tightRoom: PlacementRoom = { dock: { area: { w: 420, h: 700 }, gap: 6 }, canvas: tightArea };
  const windows: [WindowRef, ...WindowRef[]] = [ref("w", "watchlist", 516)];
  const canvas = canvasOf({ w: { x: 60 / 420, y: 0.1, w: 300 / 420, h: 0.5 } });
  const result = growForWatchWidth(placementOf(null, canvas), changeFor(windows, "canvas", tightRoom));
  expect(result.undersized).toBe(1);
  const px = toPx(result.placement.canvas!.rects[windowId("w")]!, tightArea);
  expect(px.x).toBeCloseTo(0, 6);
  expect(px.w).toBeCloseTo(420, 6);
});

test("부유 관심종목 창도 최소 폭으로 넓히고 오른쪽 자리가 모자라면 왼쪽으로 옮기며 영역보다 크면 센다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [ref("chart", "chart"), ref("w", "watchlist", 516)];
  const dock: DockPlacement = {
    root: group("g1", ["chart"]),
    floats: [{ id: "f1", tabs: [windowId("w")], active: windowId("w"), rect: { x: 1100 / 1440, y: 0.1, w: 300 / 1440, h: 0.4 } }],
  };
  const result = growForWatchWidth(placementOf(dock, null), changeFor(windows, "dock"));
  expect(result.undersized).toBe(0);
  const px = toPx(result.placement.dock!.floats[0]!.rect, dockArea);
  expect(px.w).toBeCloseTo(516, 6);
  expect(px.x).toBeCloseTo(1440 - 516, 6);

  const tightDock: PlacementRoom = { dock: { area: { w: 450, h: 700 }, gap: 6 }, canvas: workArea(450, 700)! };
  const tightResult = growForWatchWidth(placementOf(dock, null), changeFor(windows, "dock", tightDock));
  expect(tightResult.undersized).toBe(1);
});

test("도킹 가로 분할은 관심종목 쪽을 최소 폭으로 넓히고 이웃을 줄이며 중첩 분할도 유지한다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [
    ref("chart", "chart"),
    ref("trades", "trades"),
    ref("w", "watchlist", 516),
  ];
  const nested: DockPlacement = {
    root: {
      kind: "split",
      dir: "row",
      ratio: 0.72,
      first: group("g1", ["chart"]),
      second: { kind: "split", dir: "column", ratio: 0.5, first: group("g2", ["w"]), second: group("g3", ["trades"]) },
    },
    floats: [],
  };
  const result = growForWatchWidth(placementOf(nested, null), changeFor(windows, "dock"));
  expect(result.undersized).toBe(0);
  const boxes = layoutDock(result.placement.dock!.root, room.dock.area, room.dock.gap).groups;
  expect(boxes.find(({ group: g }) => g.id === "g2")?.rect.w).toBe(516);
  expect(boxes.find(({ group: g }) => g.id === "g1")?.rect.w).toBe(1440 - 6 - 516);

  const innerRow: DockPlacement = {
    root: {
      kind: "split",
      dir: "row",
      ratio: 0.5,
      first: group("g1", ["chart"]),
      second: { kind: "split", dir: "row", ratio: 0.6, first: group("g2", ["trades"]), second: group("g3", ["w"]) },
    },
    floats: [],
  };
  const innerResult = growForWatchWidth(placementOf(innerRow, null), changeFor(windows, "dock"));
  expect(innerResult.undersized).toBe(0);
  const innerBoxes = layoutDock(innerResult.placement.dock!.root, room.dock.area, room.dock.gap).groups;
  expect(innerBoxes.find(({ group: g }) => g.id === "g3")?.rect.w).toBe(516);
});

test("도킹 영역 전체 폭이 관심종목 최소 폭보다 작으면 저장 트리를 바꾸지 않고 부족한 창으로 센다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [ref("chart", "chart"), ref("w", "watchlist", 760)];
  const tightRoom: PlacementRoom = { dock: { area: { w: 680, h: 700 }, gap: 6 }, canvas: workArea(680, 700)! };
  const dock: DockPlacement = {
    root: { kind: "split", dir: "row", ratio: 0.5, first: group("g1", ["chart"]), second: group("g2", ["w"]) },
    floats: [],
  };
  const placement = placementOf(dock, null);
  const result = growForWatchWidth(placement, changeFor(windows, "dock", tightRoom));
  expect(result.placement).toBe(placement);
  expect(result.undersized).toBe(1);
});

test("1×1 관심종목이나 targetIds에 없는 창은 건드리지 않는다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [
    ref("w1", "watchlist", 516),
    ref("w2", "watchlist"),
  ];
  const canvas = canvasOf({
    w1: { x: 0.1, y: 0.1, w: 300 / 1440, h: 0.5 },
    w2: { x: 0.5, y: 0.1, w: 220 / 1440, h: 0.5 },
  });
  const placement = placementOf(null, canvas);
  expect(growForWatchWidth(placement, changeFor(windows, "canvas", room, new Set([windowId("w2")])))).toEqual({
    placement,
    undersized: 0,
  });
});
