import { expect, test } from "vitest";
import type { BarFillCluster } from "./journalChartOverlay";
import { type FillPill, pillLabel, settlePill } from "./studioOverlay";

const cluster = (over: Partial<BarFillCluster>): BarFillCluster => ({ barIdx: 0, side: "buy", vwap: 20_500, count: 1, fills: [], ...over }) as unknown as BarFillCluster;
const pill = (x: number, y: number): FillPill => ({ cluster: cluster({}), x, y, width: 80, height: 20 });

test("알약에는 방향과 가격을 적고 여러 건이면 건수를 더한다", () => {
  expect(pillLabel(cluster({}), "1")).toBe("매수 20,500");
  expect(pillLabel(cluster({ side: "sell", vwap: 19_830, count: 3 }), "1")).toBe("매도 19,830 · 3건");
});

test("일봉에서는 가격 대신 산 날과 판 날을 적는다", () => {
  const fills = [{ day: "2026-12-23" }] as unknown as BarFillCluster["fills"];
  expect(pillLabel(cluster({ fills, count: 2 }), "D")).toBe("매수 12.23 · 2건");
});

test("겹치는 알약은 제 방향으로 비켜 놓고 그림 밖으로 나가지 않는다", () => {
  expect(settlePill(pill(10, 100), [pill(200, 100)], 1, 400).y).toBe(100);
  expect(settlePill(pill(10, 100), [pill(20, 100)], 1, 400).y).toBe(124);
  expect(settlePill(pill(10, 100), [pill(20, 100)], -1, 400).y).toBe(76);
  expect(settlePill(pill(10, 390), [], 1, 400).y).toBe(376);
  expect(settlePill(pill(10, 370), [pill(20, 370)], 1, 400).y).toBe(346);
});
