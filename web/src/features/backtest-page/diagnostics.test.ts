import { expect, test } from "vitest";
import type { BacktestTradeColumns } from "../../api/generated/BacktestTradeColumns";
import { dotsOf, findings, histogramOf, holdByReason, tenThousands, tradeAt, wholePercent, yearByRegime } from "./diagnostics";

const COLUMNS: BacktestTradeColumns = {
  reasons: ["signal", "stop_loss", "take_profit", "trailing_stop", "time_stop", "rebalance"],
  returnPct: [10, -8, 3, 1, -2],
  profit: [10_000, -8_000, 3_000, 1_000, -2_000],
  barsHeld: [1, 4, 12, 70, 3],
  mfePct: [12, 1, 9, 2, 0],
  maePct: [-7, -8, -1, -0.5, -3],
  reason: [0, 1, 0, 4, 1],
  regime: [1, -1, 1, 0, -1],
  codes: ["005930", "000660"],
  code: [0, 1, 0, 1, 0],
  entryDay: [20230105, 20230210, 20240301, 20240401, 20240502],
  entryMinute: [0, 0, 0, 0, 601],
  stopLossPct: 8,
  closed: 5,
};

test("산점도 점은 MAE·수익률·청산 사유를 담는다", () => {
  expect(dotsOf(COLUMNS)[1]).toEqual({ index: 1, mae: -8, ret: -8, mfe: 1, bars: 4, reason: "stop_loss" });
  expect(tradeAt(COLUMNS, 3)).toEqual({ code: "000660", entryDate: "2024-04-01" });
  expect(tradeAt(COLUMNS, 4)).toEqual({ code: "005930", entryDate: "2024-05-02 10:01" });
});

test("손절선 가까이 밀렸다가 수익으로 끝난 거래와 번 것을 크게 돌려준 거래를 문장으로 센다", () => {
  expect(findings(COLUMNS).map((f) => [f.key, f.count])).toEqual([
    ["stop", 1],
    ["giveback", 1],
  ]);
  expect(findings(COLUMNS)[0]!.text).toBe("손절선(−8.0%)의 80% 넘게 밀렸다가 수익으로 끝난 거래 20.0%(1건)");
  expect(findings({ ...COLUMNS, stopLossPct: null }).map((f) => f.key)).toEqual(["giveback"]);
});

test("수익률 분포는 고른 간격의 칸에 모두 담고 평균·중앙값·상위 5%를 뺀 총수익을 낸다", () => {
  const h = histogramOf(COLUMNS)!;
  expect(h.bins.reduce((sum, b) => sum + b.count, 0)).toBe(5);
  expect(h.mean).toBeCloseTo(0.8);
  expect(h.median).toBe(1);
  expect([h.total, h.topCount, h.withoutTop]).toEqual([4_000, 1, -6_000]);
  expect(histogramOf({ ...COLUMNS, returnPct: [], profit: [] })).toBeNull();
});

test("보유 기간 × 청산 사유와 연도 × 장세 격자는 손익 합과 건수를 칸에 담는다", () => {
  const hold = holdByReason(COLUMNS);
  expect(hold.cols).toEqual(["신호", "손절", "시간"]);
  expect(hold.cells[0]![0]).toEqual({ profit: 10_000, count: 1 });
  expect(hold.cells[1]![1]).toEqual({ profit: -10_000, count: 2 });
  expect(hold.cells[5]![2]).toEqual({ profit: 1_000, count: 1 });
  const regime = yearByRegime(COLUMNS);
  expect([regime.rows, regime.cols]).toEqual([["2023", "2024"], ["지수 120일선 위", "지수 120일선 아래", "판단 못 함"]]);
  expect(regime.cells[1]![1]).toEqual({ profit: -2_000, count: 1 });
});

test("만원·퍼센트 표시는 반올림해 0이 되면 −0이 아니라 0으로 쓴다", () => {
  expect([tenThousands(-4_999), tenThousands(-1), tenThousands(-15_000), tenThousands(25_000)]).toEqual(["0", "0", "-1", "3"]);
  expect([wholePercent(-0.4), wholePercent(-0.6), wholePercent(8.5)]).toEqual(["0%", "-1%", "9%"]);
});
