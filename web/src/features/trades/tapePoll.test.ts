import { expect, test } from "vitest";
import type { TradePrint } from "../../api/generated/TradePrint";
import { feedTradesOf, freshPrints, kstDayStart, printMark } from "./tapePoll";

const print = (time: string, quantity: number): TradePrint => ({ time, price: 70_000, quantity, exchange: null });

test("되풀이 조회는 이미 받은 체결을 빼고 같은 초에 늘어난 체결과 더 새 체결만 오래된 순서로 넘긴다", () => {
  const history = [print("09:00:03", 1), print("09:00:02", 2), print("09:00:02", 3), print("09:00:01", 4)];
  const mark = printMark(history);
  expect(mark).toEqual({ second: 32_403, count: 1 });
  const polled = freshPrints([print("09:00:04", 6), print("09:00:03", 5), print("09:00:03", 1), print("09:00:02", 2)], mark);
  expect(polled.fresh.map((row) => row.quantity)).toEqual([6, 5]);
  expect(polled.mark).toEqual({ second: 32_404, count: 1 });
  expect(freshPrints([print("09:00:04", 6), print("09:00:03", 5)], polled.mark).fresh).toEqual([]);
  expect(freshPrints(history, null).fresh).toHaveLength(4);
  const dayStart = kstDayStart(Date.parse("2026-11-09T10:00:00+09:00"));
  expect(dayStart).toBe(Date.parse("2026-11-09T00:00:00+09:00") / 1000);
  expect(feedTradesOf(polled.fresh, dayStart).map((trade) => [trade.t - dayStart, trade.qty])).toEqual([[32_403, 5], [32_404, 6]]);
});
