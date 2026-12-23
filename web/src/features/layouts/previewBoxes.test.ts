import { expect, test } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT } from "../../stores/layout";
import { previewBoxes } from "./previewBoxes";

test("캔버스·도킹 묶음(+N)·떠 있는 창의 이름표와 자리를 만든다", () => {
  const canvasBoxes = previewBoxes({
    windows: DEFAULT_LAYOUT.windows,
    placement: DEFAULT_LAYOUT.placement,
    mode: "canvas",
    canvasArea: workArea(1280, 720),
  });
  expect(canvasBoxes.map((box) => box.label)).toEqual(["차트", "스크리너", "관심종목"]);
  const [, screenerBox, watchlistBox] = canvasBoxes;
  expect(screenerBox!.x).toBe(watchlistBox!.x);
  expect(watchlistBox!.y + watchlistBox!.h).toBeLessThan(screenerBox!.y);

  const dockBoxes = previewBoxes({
    windows: [
      { id: windowId("cell-0"), kind: "chart" },
      { id: windowId("watchlist"), kind: "watchlist" },
      { id: windowId("screener"), kind: "screener" },
      { id: windowId("trades"), kind: "trades" },
    ],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.7,
          first: { kind: "group", id: "g1", tabs: [windowId("cell-0")], active: windowId("cell-0") },
          second: { kind: "group", id: "g2", tabs: [windowId("watchlist"), windowId("screener")], active: windowId("screener") },
        },
        floats: [{ id: "f1", tabs: [windowId("trades")], active: windowId("trades"), rect: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 } }],
      },
      canvas: null,
    },
    mode: "dock",
  });
  expect(dockBoxes.map((box) => box.label)).toEqual(["차트", "스크리너 +1", "체결"]);
});

test("캔버스 배치가 없으면 도킹 배치의 자리로 만든다", () => {
  const dockOnlyBoxes = previewBoxes({
    windows: [
      { id: windowId("cell-0"), kind: "chart" },
      { id: windowId("watchlist"), kind: "watchlist" },
    ],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.35,
          first: { kind: "group", id: "g1", tabs: [windowId("cell-0")], active: windowId("cell-0") },
          second: { kind: "group", id: "g2", tabs: [windowId("watchlist")], active: windowId("watchlist") },
        },
        floats: [],
      },
      canvas: null,
    },
    mode: "canvas",
    canvasArea: workArea(1280, 720),
  });
  const dockChart = dockOnlyBoxes.find((box) => box.label === "차트")!;
  const dockWatchlist = dockOnlyBoxes.find((box) => box.label === "관심종목")!;
  expect(dockChart.w).toBeCloseTo(35, 0);
  expect(dockWatchlist.x + dockWatchlist.w).toBeCloseTo(100, 1);
});

test("도킹 배치가 없는 차트 네 개는 두 묶음으로 만든다", () => {
  const fourChartBoxes = previewBoxes({
    windows: [
      { id: windowId("c1"), kind: "chart" },
      { id: windowId("c2"), kind: "chart" },
      { id: windowId("c3"), kind: "chart" },
      { id: windowId("c4"), kind: "chart" },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [windowId("c1")]: { x: 0, y: 0, w: 0.5, h: 0.5 },
          [windowId("c2")]: { x: 0.5, y: 0, w: 0.5, h: 0.5 },
          [windowId("c3")]: { x: 0, y: 0.5, w: 0.5, h: 0.5 },
          [windowId("c4")]: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
        },
        order: [windowId("c1"), windowId("c2"), windowId("c3"), windowId("c4")],
      },
    },
    mode: "dock",
  });
  expect(fourChartBoxes.map((box) => box.label)).toEqual(["차트", "차트 +2"]);
});
