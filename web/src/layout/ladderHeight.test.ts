import { expect, test } from "vitest";
import { toPx, workArea } from "./canvas/geometry";
import { layoutDock } from "./dock/geometry";
import { isLadderKind, windowId, type WindowKind, type WindowRef } from "./kinds";
import { growForLadderDensity, type LadderHeightChange } from "./ladderHeight";
import type { LayoutMode, PlacementRoom } from "./modes";
import type { CanvasPlacement, DockNode, DockPlacement, Placement, Rect } from "./placement";
import type { Density } from "../persist/density";

const area = workArea(1440, 850)!;
const room: PlacementRoom = { dock: { area: { w: 1440, h: 900 }, gap: 6 }, canvas: area };
const dockArea = workArea(1440, 900)!;

const ref = (id: string, kind: WindowKind, ladderDensity?: Density): WindowRef => ({
  id: windowId(id),
  kind,
  ladderDensity: isLadderKind(kind) ? ladderDensity : undefined,
});

const canvasOf = (rects: Record<string, Rect>): CanvasPlacement => ({ rects, order: Object.keys(rects).map(windowId) });
const placementOf = (dock: DockPlacement | null, canvas: CanvasPlacement | null): Placement => ({ v: 1, dock, canvas });
const group = (id: string, tabs: string[]): DockNode => ({ kind: "group", id, tabs: tabs.map(windowId), active: windowId(tabs[0] ?? "") });

const changeFor = (windows: [WindowRef, ...WindowRef[]], mode: LayoutMode = "canvas", customRoom: PlacementRoom = room): LadderHeightChange => ({
  windows,
  mode,
  room: customRoom,
});

test("자유 배치에서 호가 간격이 넓어지면 부족한 호가창만 새 최소 높이로 키우고 x·폭·충분한 창·다른 창은 그대로 둔다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [
    ref("chart", "chart"),
    ref("book", "book", "spacious"),
    ref("order", "order", "spacious"),
  ];
  const canvas = canvasOf({
    chart: { x: 0.01, y: 0.05, w: 0.3, h: 0.4 },
    book: { x: 0.35, y: 0.05, w: 0.25, h: 516 / 850 },
    order: { x: 0.65, y: 0.02, w: 0.3, h: 780 / 850 },
  });
  const next = growForLadderDensity(placementOf(null, canvas), changeFor(windows)).canvas!;
  expect(next.rects[windowId("chart")]).toBe(canvas.rects[windowId("chart")]);
  expect(next.rects[windowId("order")]).toBe(canvas.rects[windowId("order")]);
  const grownBook = toPx(next.rects[windowId("book")]!, area);
  expect(next.rects[windowId("book")]!.x).toBe(canvas.rects[windowId("book")]!.x);
  expect(next.rects[windowId("book")]!.w).toBe(canvas.rects[windowId("book")]!.w);
  expect(grownBook.y).toBeCloseTo(0.05 * 850, 6);
  expect(grownBook.h).toBeCloseTo(656, 6);
});

test("아래 공간이 부족한 자유 배치 호가창은 새 최소 높이만큼 커지면서 위로 올라온다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [ref("book", "book", "spacious")];
  const canvas = canvasOf({ book: { x: 0.2, y: 300 / 850, w: 0.25, h: 516 / 850 } });
  const next = growForLadderDensity(placementOf(null, canvas), changeFor(windows)).canvas!;
  const px = toPx(next.rects[windowId("book")]!, area);
  expect(px.h).toBeCloseTo(656, 6);
  expect(px.y).toBeCloseTo(850 - 656, 6);
  expect(px.y + px.h).toBeCloseTo(850, 6);
});

test("작업 영역 높이가 새 최소 높이보다 작으면 영역 높이에 맞추고 y는 0으로 올린다", () => {
  const shortArea = workArea(1200, 420)!;
  const shortRoom: PlacementRoom = { dock: { area: { w: 1200, h: 420 }, gap: 6 }, canvas: shortArea };
  const windows: [WindowRef, ...WindowRef[]] = [ref("book", "book", "spacious")];
  const canvas = canvasOf({ book: { x: 0.1, y: 50 / 420, w: 0.25, h: 320 / 420 } });
  const next = growForLadderDensity(placementOf(null, canvas), changeFor(windows, "canvas", shortRoom)).canvas!;
  const px = toPx(next.rects[windowId("book")]!, shortArea);
  expect(px.y).toBeCloseTo(0, 6);
  expect(px.h).toBeCloseTo(420, 6);
});

test("도킹의 떠 있는 호가창도 높이를 키우고 아래 자리가 모자라면 위로 올린다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [ref("chart", "chart"), ref("book", "book", "spacious")];
  const dock: DockPlacement = {
    root: group("g1", ["chart"]),
    floats: [{ id: "f1", tabs: [windowId("book")], active: windowId("book"), rect: { x: 0.4, y: 350 / 900, w: 0.25, h: 516 / 900 } }],
  };
  const next = growForLadderDensity(placementOf(dock, null), changeFor(windows, "dock")).dock!;
  const px = toPx(next.floats[0]!.rect, dockArea);
  expect(px.h).toBeCloseTo(656, 6);
  expect(px.y).toBeCloseTo(900 - 656, 6);
});

test("도킹 세로 분할은 호가창 쪽을 새 최소 높이로 키우고 같은 열 이웃을 줄인다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [ref("chart", "chart"), ref("watch", "watchlist"), ref("book", "book", "spacious")];
  const bottomBook: DockPlacement = {
    root: {
      kind: "split",
      dir: "row",
      ratio: 0.6,
      first: group("g1", ["chart"]),
      second: { kind: "split", dir: "column", ratio: 0.4, first: group("g2", ["watch"]), second: group("g3", ["book"]) },
    },
    floats: [],
  };
  const nextBottom = growForLadderDensity(placementOf(bottomBook, null), changeFor(windows, "dock")).dock!;
  const boxesBottom = layoutDock(nextBottom.root, room.dock.area, room.dock.gap).groups;
  expect(boxesBottom.find(({ group: g }) => g.id === "g3")?.rect.h).toBe(648 + 32);
  expect(boxesBottom.find(({ group: g }) => g.id === "g2")?.rect.h).toBe(900 - 6 - 680);

  const topBook: DockPlacement = {
    root: { kind: "split", dir: "column", ratio: 0.6, first: group("g1", ["book"]), second: group("g2", ["chart"]) },
    floats: [],
  };
  const nextTop = growForLadderDensity(placementOf(topBook, null), changeFor([ref("book", "book", "spacious"), ref("chart", "chart")], "dock")).dock!;
  const boxesTop = layoutDock(nextTop.root, room.dock.area, room.dock.gap).groups;
  expect(boxesTop.find(({ group: g }) => g.id === "g1")?.rect.h).toBe(648 + 32);
  expect(boxesTop.find(({ group: g }) => g.id === "g2")?.rect.h).toBe(900 - 6 - 680);
});

test("도킹 세로 분할의 최소 높이 합이 영역 높이를 넘으면 저장 트리를 접거나 바꾸지 않는다", () => {
  const windows: [WindowRef, ...WindowRef[]] = [ref("trades", "trades"), ref("book", "book", "spacious")];
  const tightRoom: PlacementRoom = { dock: { area: { w: 1440, h: 700 }, gap: 6 }, canvas: workArea(1440, 700)! };
  const dock: DockPlacement = {
    root: { kind: "split", dir: "column", ratio: 0.35, first: group("g1", ["trades"]), second: group("g2", ["book"]) },
    floats: [],
  };
  const placement = placementOf(dock, null);
  expect(growForLadderDensity(placement, changeFor(windows, "dock", tightRoom))).toBe(placement);
});

test("호가창이 없는 배치는 바꾸지 않는다", () => {
  const placement = placementOf(null, canvasOf({ chart: { x: 0, y: 0, w: 0.5, h: 0.5 } }));
  expect(growForLadderDensity(placement, changeFor([ref("chart", "chart")]))).toBe(placement);
});
