import { expect, test } from "vitest";
import { daysInARow, recentWonOf, whaleFlowOf } from "./whaleFlow";

test("이어진 날은 오늘부터 거꾸로 같은 쪽이 끊길 때까지 세고 거래가 없던 날에도 끊긴다", () => {
  expect(daysInARow([5, -1, 3, 2], 1, "buy")).toBe(3);
  expect(daysInARow([5, 0, 3, 2], 1, "buy")).toBe(3);
  expect(daysInARow([5, 4, 3, 2], 1, "buy")).toBe(5);
  expect(daysInARow([5, 4], -1, "buy")).toBe(0);
  expect(daysInARow([5, -4], -1, "sell")).toBe(2);
});

test("서버 자료에 없는 종목은 최근 금액이 0이다", () => {
  const flow = whaleFlowOf({ earlierDays: ["2026-12-29"], stocks: [{ symbol: "005930", earlierNetWon: [1], hourNetWon: 7, tenMinutesNetWon: -3 }] });
  expect([recentWonOf(flow, "hour", "005930"), recentWonOf(flow, "tenMinutes", "005930"), recentWonOf(flow, "hour", "000660")]).toEqual([7, -3, 0]);
});
