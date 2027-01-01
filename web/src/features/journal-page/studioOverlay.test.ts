import { expect, test } from "vitest";
import type { BarFillCluster } from "./journalChartOverlay";
import { markText, spreadLabels } from "./studioOverlay";

const cluster = (over: Partial<BarFillCluster>): BarFillCluster => ({ barIdx: 0, side: "buy", vwap: 20_500, totalQty: 30, count: 1, fills: [], ...over });

test("세모에 올리면 방향과 가격, 수량을 보이고 여러 건이면 건수를 더한다", () => {
  expect(markText(cluster({}))).toBe("매수 20,500 · 30주");
  expect(markText(cluster({ side: "sell", vwap: 19_830, totalQty: 1_200, count: 3 }))).toBe("매도 19,830 · 1,200주 · 3건");
});

test("산 값과 판 값의 축 표시가 겹치면 위아래로 벌리고 떨어져 있으면 그대로 둔다", () => {
  expect(spreadLabels(100, 60)).toEqual([100, 60]);
  expect(spreadLabels(100, 96)).toEqual([108, 88]);
  expect(spreadLabels(96, 100)).toEqual([88, 108]);
});
