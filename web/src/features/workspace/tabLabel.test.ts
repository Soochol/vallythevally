import { expect, test } from "vitest";
import { DEFAULT_CHART_SETTINGS } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import type { WindowState } from "../../stores/layout";
import { windowTabLabel } from "./tabLabel";

const chartId = "cell-0" as WindowId;
const watchId = "watchlist" as WindowId;
const trades1Id = "trades-1" as WindowId;
const trades2Id = "trades-2" as WindowId;
const missingId = "missing" as WindowId;

const WINDOWS: readonly WindowState[] = [
  { id: chartId, kind: "chart", link: "a", symbol: "005930", period: "5m", chartSettings: DEFAULT_CHART_SETTINGS },
  { id: watchId, kind: "watchlist", link: "a" },
  { id: trades1Id, kind: "trades", link: "a" },
  { id: trades2Id, kind: "trades", link: "b" },
];

test("windowTabLabel은 DOM 없이 스토어와 종목 이름 조회로 탭 라벨을 만든다", () => {
  expect(windowTabLabel(WINDOWS, chartId, (code) => (code === "005930" ? "삼성전자" : undefined))).toBe("삼성전자 5분");
  expect(windowTabLabel(WINDOWS, chartId)).toBe("005930 5분");
  expect(windowTabLabel(WINDOWS, watchId)).toBe("관심종목");
  expect(windowTabLabel(WINDOWS, trades1Id)).toBe("체결 1");
  expect(windowTabLabel(WINDOWS, trades2Id)).toBe("체결 2");
  expect(windowTabLabel(WINDOWS, missingId)).toBe("");
});
