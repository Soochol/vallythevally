import { expect, test } from "vitest";
import type { ProgramTradePoint } from "../api/generated/ProgramTradePoint";
import { brokersAfter, freshPrints, programRowsAfter } from "./restFrames";

const DAY = Date.parse("2026-11-09T00:00:00+09:00") / 1000;

test("체결 기준은 날짜를 함께 갖고, 같은 초에 늘어난 체결만 새것으로 본다", () => {
  const print = (time: string, quantity: number) => ({ time, price: 1, quantity, exchange: null });
  const { mark } = freshPrints([print("09:00:02", 1), print("09:00:02", 2)], null, DAY, false);
  expect(mark).toEqual({ day: DAY, second: 32_402, count: 2 });
  const next = freshPrints([print("09:00:02", 3), print("09:00:02", 1), print("09:00:02", 2)], mark, DAY, false);
  expect(next.fresh.map((row) => row.quantity)).toEqual([3]);
  expect(freshPrints([print("09:00:02", 3), print("09:00:02", 1), print("09:00:02", 2)], mark, DAY, true).fresh.map((row) => row.quantity)).toEqual([3, 1, 2]);
});

const point = (time: string, netQuantity: number, netAmount: number): ProgramTradePoint => ({ time, price: 70_000, buyQuantity: 10, sellQuantity: 4, netQuantity, buyAmount: 3_000_000, sellAmount: 1_000_000, netAmount });

test("프로그램매매는 첫 조회로 기준만 잡고 이후 새 시점을 백만 원 단위 변화량과 함께 실시간 행으로 바꾼다", () => {
  const first = programRowsAfter([point("09:00:01", 5, 2_000_000), point("09:00:00", 3, 1_000_000)], null, DAY);
  expect(first.rows).toEqual([]);
  const next = programRowsAfter([point("09:00:02", 9, 5_000_000), point("09:00:01", 5, 2_000_000)], first.mark, DAY);
  expect(next.rows).toEqual([{ t: DAY + 32_402, price: 70_000, sellQty: 4, sellAmount: 1, buyQty: 10, buyAmount: 3, netQty: 9, netQtyChange: 4, netAmount: 5, netAmountChange: 3 }]);
  expect(programRowsAfter([point("09:00:02", 9, 5_000_000)], next.mark, DAY).rows).toEqual([]);
});

test("거래원은 전보다 새 스냅샷 하나만 넘긴다", () => {
  const snapshot = (t: number) => ({ t, sells: [], buys: [] });
  expect(brokersAfter([snapshot(1), snapshot(3), snapshot(2)], null)?.t).toBe(3);
  expect(brokersAfter([snapshot(3)], 3)).toBeNull();
});
