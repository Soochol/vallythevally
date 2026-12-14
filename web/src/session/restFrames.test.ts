import { expect, test } from "vitest";
import type { ProgramTradePoint } from "../api/generated/ProgramTradePoint";
import { nextProgramRows, nextTrades, tradesOf } from "./restFrames";

const DAY = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
const NEXT_DAY = DAY + 86_400;
const print = (time: string, quantity: number) => ({ time, price: 1, quantity, exchange: null });

test("체결 기준은 날짜가 바뀌면 스스로 새로 잡고, 첫 묶음 뒤에는 같은 초에 늘어난 체결만 새것으로 본다", () => {
  const first = nextTrades([print("09:00:02", 1), print("09:00:02", 2)], null, DAY);
  expect(first.fresh).toEqual([]);
  const sameSecond = nextTrades([print("09:00:02", 3), print("09:00:02", 1), print("09:00:02", 2)], first.cursor, DAY);
  expect(sameSecond.fresh).toEqual([]);
  const later = nextTrades([print("09:00:03", 4), print("09:00:02", 3)], sameSecond.cursor, DAY);
  expect(later.fresh.map((row) => row.quantity)).toEqual([4]);
  const more = nextTrades([print("09:00:03", 5), print("09:00:03", 4)], later.cursor, DAY);
  expect(more.fresh.map((row) => row.quantity)).toEqual([5]);
  const nextDay = nextTrades([print("09:00:00", 9)], more.cursor, NEXT_DAY);
  expect([nextDay.fresh, nextDay.cursor.day]).toEqual([[], NEXT_DAY]);
});

const point = (time: string, netQuantity: number, netAmount: number): ProgramTradePoint => ({ time, price: 70_000, buyQuantity: 10, sellQuantity: 4, netQuantity, buyAmount: 3_000_000, sellAmount: 1_000_000, netAmount });

test("프로그램매매는 첫 조회로 기준만 잡고, 날짜가 바뀌면 스스로 새로 잡으며, 새 시점을 백만 원 단위 변화량과 함께 바꾼다", () => {
  const first = nextProgramRows([point("09:00:01", 5, 2_000_000), point("09:00:00", 3, 1_000_000)], true, null, DAY);
  expect(first.rows).toEqual([]);
  const next = nextProgramRows([point("09:00:02", 9, 5_000_000), point("09:00:01", 5, 2_000_000)], true, first.cursor, DAY);
  expect(next.rows).toEqual([{ t: DAY + 32_402, price: 70_000, sellQty: 4, sellAmount: 1, buyQty: 10, buyAmount: 3, netQty: 9, netQtyChange: 4, netAmount: 5, netAmountChange: 3 }]);
  expect(nextProgramRows([point("09:00:02", 9, 5_000_000)], true, next.cursor, DAY).rows).toEqual([]);
  expect(nextProgramRows([point("09:00:03", 1, 0)], true, next.cursor, NEXT_DAY)).toEqual({ rows: [], cursor: { day: NEXT_DAY, second: 32_403, point: point("09:00:03", 1, 0) } });
});

test("REST 체결 변환은 체결강도를 옮기고 없으면 null로 둔다", () => {
  const rows = [
    { time: "09:00:02", price: 70_100, quantity: 5, exchange: "krx" as const, strength: 112.34 },
    { time: "09:00:01", price: 70_000, quantity: -2, exchange: null },
  ];
  expect(tradesOf(rows, DAY, "combined")).toEqual([
    { t: DAY + 32_401, price: 70_000, qty: -2, venue: null, strength: null },
    { t: DAY + 32_402, price: 70_100, qty: 5, venue: "krx", strength: 112.34 },
  ]);
});
