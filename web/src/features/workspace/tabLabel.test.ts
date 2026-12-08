import { expect, test } from "vitest";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import type { WindowState } from "../../stores/layout";
import { windowTabLabel } from "./tabLabel";

const chartId = "cell-0" as WindowId;
const chart2Id = "cell-1" as WindowId;
const watchId = "watchlist" as WindowId;
const trades1Id = "trades-1" as WindowId;
const trades2Id = "trades-2" as WindowId;
const missingId = "missing" as WindowId;

const WINDOWS: readonly WindowState[] = [
  { id: chartId, kind: "chart", link: "a", symbol: "005930", period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
  { id: watchId, kind: "watchlist", link: "a" },
  { id: trades1Id, kind: "trades", link: "a" },
  { id: trades2Id, kind: "trades", link: "b" },
];

test("windowTabLabel은 차트도 다른 창과 같은 창 이름 규칙으로 라벨을 만든다", () => {
  expect(windowTabLabel(WINDOWS, chartId)).toBe("차트");
  const twoCharts: readonly WindowState[] = [
    ...WINDOWS,
    { id: chart2Id, kind: "chart", link: "a", symbol: "000660", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
  ];
  expect(windowTabLabel(twoCharts, chartId)).toBe("차트 1");
  expect(windowTabLabel(twoCharts, chart2Id)).toBe("차트 2");
  expect(windowTabLabel(WINDOWS, watchId)).toBe("관심종목");
  expect(windowTabLabel(WINDOWS, trades1Id)).toBe("체결 1");
  expect(windowTabLabel(WINDOWS, trades2Id)).toBe("체결 2");
  expect(windowTabLabel(WINDOWS, missingId)).toBe("");
});
