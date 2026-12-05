import { describe, expect, it } from "vitest";
import { statusOfFill } from "./statusText";

const report = { orderNo: "1", code: "005930", side: "buy", price: 70_100, filledQuantity: 10, remaining: 0 } as const;

describe("statusOfFill", () => {
  it("완전 체결은 방향·누적 수량·가격만 보인다", () => {
    expect(statusOfFill(report)).toEqual({ tone: "ok", text: "체결 · 매수 10 · 70,100원" });
  });

  it("부분 체결은 남은 수량을 덧붙인다", () => {
    expect(statusOfFill({ ...report, side: "sell", filledQuantity: 1_500, remaining: 500 }).text).toBe("체결 · 매도 1,500 · 70,100원 · 남음 500");
  });
});
