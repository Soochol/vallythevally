import { expect, test } from "vitest";
import type { Area } from "../../layout/canvas/geometry";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT } from "../../stores/layout";
import { coveredFraction, describeCanvasWindows, describeDockWindows, openWindowsLabel, statusLabel } from "./openWindows";

const area = { w: 1000, h: 600 } as Area;
const chart = windowId("cell-0");
const watchlist = windowId("watchlist");
const screener = windowId("screener");
const layout = { ...DEFAULT_LAYOUT, windows: DEFAULT_LAYOUT.windows.filter((w) => [chart, watchlist, screener].includes(w.id)) };

const rowOf = (view: ReturnType<typeof describeCanvasWindows>, id: string) => view.rows.find((row) => row.id === id)!;

test("겹치는 영역의 합집합 비율을 계산한다", () => {
  const rect = { x: 0, y: 0, w: 100, h: 100 };
  expect(coveredFraction(rect, [])).toBe(0);
  expect(coveredFraction(rect, [{ x: 50, y: 0, w: 100, h: 100 }])).toBeCloseTo(0.5);
  expect(coveredFraction(rect, [{ x: 0, y: 0, w: 60, h: 100 }, { x: 40, y: 0, w: 60, h: 100 }])).toBeCloseTo(1);
  expect(coveredFraction(rect, [{ x: 200, y: 0, w: 10, h: 10 }])).toBe(0);
});

test("캔버스에서 위 층 창이 덮은 비율과 맨 위 표시를 계산한다", () => {
  const placement = {
    rects: {
      [chart]: { x: 0, y: 0, w: 0.4, h: 0.5 },
      [watchlist]: { x: 0.2, y: 0, w: 0.4, h: 0.5 },
      [screener]: { x: 0.7, y: 0, w: 0.2, h: 0.5 },
    },
    order: [chart, watchlist, screener],
  };
  const view = describeCanvasWindows({ layout, placement, area, density: "normal" });
  expect(rowOf(view, chart).coveredFraction).toBeCloseTo(0.5, 1);
  expect(statusLabel(rowOf(view, chart))).toBe("일부 가려짐");
  expect(rowOf(view, watchlist).status).toBe("clear");
  expect(rowOf(view, screener).status).toBe("front");
  expect(view.warnedCount).toBe(1);
  expect(openWindowsLabel(view)).toBe("열린 창 3, 가려진 창 1");
});

test("완전히 가려진 창은 완전히 가려짐으로 표시하고 가려짐 50% 미만은 점을 켜지 않는다", () => {
  const full = { x: 0, y: 0, w: 0.5, h: 0.5 };
  const hidden = describeCanvasWindows({ layout, placement: { rects: { [chart]: full, [watchlist]: full, [screener]: { x: 0.8, y: 0.8, w: 0.1, h: 0.1 } }, order: [chart, watchlist, screener] }, area, density: "normal" });
  expect(statusLabel(rowOf(hidden, chart))).toBe("완전히 가려짐");
  const light = describeCanvasWindows({ layout, placement: { rects: { [chart]: full, [watchlist]: { x: 0.4, y: 0, w: 0.3, h: 0.5 }, [screener]: { x: 0.8, y: 0.8, w: 0.1, h: 0.1 } }, order: [chart, watchlist, screener] }, area, density: "normal" });
  expect(rowOf(light, chart).status).toBe("partial");
  expect(light.warnedCount).toBe(0);
  expect(openWindowsLabel(light)).toBe("열린 창 3");
});

test("핀 창은 핀 층에 있어 일반 창을 덮는다", () => {
  const rects = { [chart]: { x: 0, y: 0, w: 0.5, h: 0.5 }, [watchlist]: { x: 0, y: 0, w: 0.5, h: 0.5 }, [screener]: { x: 0.8, y: 0.8, w: 0.1, h: 0.1 } };
  const view = describeCanvasWindows({ layout, placement: { rects, order: [watchlist, chart, screener], alwaysOnTop: [watchlist] }, area, density: "normal" });
  expect(rowOf(view, watchlist).alwaysOnTop).toBe(true);
  expect(rowOf(view, chart).status).toBe("covered");
});

test("도킹에서는 선택되지 않은 탭을 탭에 숨음으로 표시한다", () => {
  const dock = { root: { kind: "group" as const, id: "g", tabs: [chart, watchlist, screener], active: chart }, floats: [] };
  const view = describeDockWindows(layout, dock);
  expect(view.mode).toBe("dock");
  expect(statusLabel(rowOf(view, watchlist))).toBe("탭에 숨음");
  expect(statusLabel(rowOf(view, chart))).toBeNull();
  expect(view.warnedCount).toBe(0);

  const floating = {
    root: { kind: "group" as const, id: "g", tabs: [chart], active: chart },
    floats: [{ id: "f1", tabs: [watchlist, screener], active: watchlist, rect: { x: 0.2, y: 0.2, w: 0.3, h: 0.4 } }],
  };
  const floatView = describeDockWindows(layout, floating);
  expect(rowOf(floatView, watchlist).status).toBe("tab-shown");
  expect(rowOf(floatView, screener).status).toBe("tab-hidden");
});
