import { describe, expect, test } from "vitest";
import { settleTodayOpen, type TodayOpen, type TodayOpenReading } from "./todayOpen";

const read = (quantity: number, balanceAt: number, fillsAt: number, scope = "a"): TodayOpenReading => ({ scope, quantity, balanceAt, fillsAt });
const settle = (...readings: TodayOpenReading[]): TodayOpen => readings.reduce<TodayOpen | null>(settleTodayOpen, null)!;

describe("오늘 장을 시작할 때의 보유 수량", () => {
  test("첫 값은 바로 쓴다", () => {
    expect(settle(read(10, 1, 1)).quantity).toBe(10);
  });

  test("잔고만 먼저 바뀌어 어긋난 값은 쓰지 않고 체결 목록이 따라오면 그대로 이어진다", () => {
    expect(settle(read(10, 1, 1), read(0, 5, 1)).quantity).toBe(10);
    expect(settle(read(10, 1, 1), read(0, 5, 1), read(10, 5, 6))).toEqual({ scope: "a", quantity: 10, contested: null });
  });

  test("체결 목록만 먼저 바뀌어 어긋난 값도 쓰지 않는다", () => {
    expect(settle(read(10, 1, 1), read(20, 1, 5), read(10, 6, 5)).quantity).toBe(10);
  });

  test("잔고와 체결 목록이 모두 새로 온 뒤에도 같으면 새 값으로 바꾼다", () => {
    expect(settle(read(10, 1, 1), read(7, 5, 1), read(7, 5, 6)).quantity).toBe(10);
    expect(settle(read(10, 1, 1), read(7, 5, 1), read(7, 5, 6), read(7, 20, 6)).quantity).toBe(7);
  });

  test("어긋난 값이 또 달라지면 처음부터 다시 센다", () => {
    expect(settle(read(10, 1, 1), read(7, 5, 1), read(4, 8, 9), read(4, 8, 10)).quantity).toBe(10);
  });

  test("계좌·종목·날짜가 바뀌면 새로 시작한다", () => {
    expect(settle(read(10, 1, 1), read(3, 1, 1, "b")).quantity).toBe(3);
  });
});
