import { expect, test } from "vitest";
import { monthlyTitle, spanText } from "./headline";

test("기간과 월별 제목", () => {
  expect(spanText("2024-01-02", "2024-04-30")).toBe("4개월");
  expect(spanText("2024-01-02", "2024-01-12")).toBe("10일");
  expect(spanText("2023-01-02", "2025-12-30")).toBe("3년");
  expect(spanText(null, "2024-01-12")).toBeNull();
  expect(monthlyTitle([{ value: 0.1 }, { value: -0.1 }, { value: null }])).toBe("2달 가운데 1달을 벌었습니다");
});
