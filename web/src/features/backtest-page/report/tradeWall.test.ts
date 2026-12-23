import { expect, test } from "vitest";
import type { BacktestTradeColumns } from "../../../api/generated/BacktestTradeColumns";
import { candlesOf, dayText, WALL_CAP, wallOf, wallScale, wallTitle } from "./tradeWall";

function columns(rows: Array<{ ret: number; reason: number; day: number; bars: number }>): BacktestTradeColumns {
  return {
    reasons: ["signal", "stop_loss", "take_profit", "trailing_stop", "time_stop", "rebalance"],
    returnPct: rows.map((r) => r.ret),
    profit: rows.map((r) => r.ret * 1_000),
    barsHeld: rows.map((r) => r.bars),
    mfePct: rows.map((r) => Math.max(r.ret, 0) + 1),
    maePct: rows.map((r) => Math.min(r.ret, 0) - 1),
    reason: rows.map((r) => r.reason),
    regime: rows.map(() => 0),
    codes: ["005930"],
    code: rows.map(() => 0),
    entryDay: rows.map((r) => r.day),
    entryMinute: rows.map(() => 0),
    stopLossPct: null,
    closed: rows.length,
  };
}

const sample = columns([
  { ret: 10, reason: 2, day: 20240105, bars: 2 },
  { ret: 20, reason: 2, day: 20240805, bars: 40 },
  { ret: -8, reason: 1, day: 20240301, bars: 5 },
]);

test("판 이유로 묶고 좋은 것부터 늘어놓는다", () => {
  const wall = wallOf(sample, "reason", "일");
  expect(wall.groups.map((g) => [g.key, g.count, g.wins, g.losses])).toEqual([["stop_loss", 1, 0, 1], ["take_profit", 2, 2, 0]]);
  expect(wall.groups[1]!.candles.map((c) => c.ret)).toEqual([20, 10]);
  expect(wallTitle(wall)).toBe("익절로 판 2건이 가장 많이 벌었고, 손절로 판 1건이 가장 많이 잃었습니다");
});

test("보유 기간과 산 때로도 묶는다", () => {
  expect(wallOf(sample, "hold", "일").groups.map((g) => g.label)).toEqual(["3일까지", "4~7일", "31일 넘게"]);
  expect(wallOf(sample, "date", "일").groups.map((g) => g.label)).toEqual(["2024년 상반기", "2024년 하반기"]);
});

test("달을 고르면 그 달에 산 것만 남긴다", () => {
  expect(wallOf(sample, "reason", "일", "2024-03").total).toBe(1);
});

test("거래가 없으면 비었다고 말한다", () => {
  expect(wallTitle(wallOf(columns([]), "reason", "일"))).toBe("아직 판 거래가 없습니다");
});

test("많으면 최근 것만 그리되 합계는 전부로 센다", () => {
  const many = columns(Array.from({ length: WALL_CAP + 50 }, (_, i) => ({ ret: 1, reason: 0, day: 20200101 + i, bars: 1 })));
  const wall = wallOf(many, "reason", "일");
  expect([wall.shown, wall.total, candlesOf(wall).length, wall.groups[0]!.count]).toEqual([WALL_CAP, WALL_CAP + 50, WALL_CAP, WALL_CAP + 50]);
  expect(candlesOf(wall).every((c) => c.day >= 20200151)).toBe(true);
});

test("판 이름이 있으면 매도 신호 대신 그 이름으로 묶는다", () => {
  const wall = wallOf(columns([{ ret: 3, reason: 0, day: 20240105, bars: 2 }]), "reason", "일", null, () => "5일선 이탈");
  expect(wall.groups.map((g) => g.label)).toEqual(["5일선 이탈"]);
  expect(wallTitle(wall)).toBe("5일선 이탈로 판 1건이 벌었습니다");
});

test("눈금은 가장 높은 꼬리와 낮은 꼬리를 담는다", () => {
  const scale = wallScale(candlesOf(wallOf(sample, "reason", "일")));
  expect([scale.top, scale.bottom, scale.at(scale.top), scale.at(scale.bottom)]).toEqual([21, -9, 0, 1]);
  expect(dayText(20240105)).toBe("2024-01-05");
});
