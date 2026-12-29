import { expect, test } from "vitest";
import { dayRangeText } from "./etfText";

test("기간은 달이 바뀔 때만 끝 날짜에 달을 적는다", () => {
  expect(dayRangeText("2026-12-22", "2026-12-28")).toBe("12월 22일~28일");
  expect(dayRangeText("2026-11-28", "2026-12-03")).toBe("11월 28일~12월 3일");
  expect(dayRangeText("2026-12-28", "2027-01-05")).toBe("12월 28일~1월 5일");
});
