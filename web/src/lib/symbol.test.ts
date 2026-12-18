import { describe, expect, test } from "vitest";
import { PERIOD_LABEL, periodBarLabel } from "./symbol";

describe("PERIOD_LABEL / periodBarLabel", () => {
  test("Y 주기의 단독 라벨은 '년'이고 봉 결합 라벨은 '연봉'을 유지한다", () => {
    expect(PERIOD_LABEL.Y).toBe("년");
    expect(periodBarLabel("Y")).toBe("연봉");
    expect(periodBarLabel("1m")).toBe("1분봉");
    expect(periodBarLabel("D")).toBe("일봉");
    expect(periodBarLabel("Q")).toBe("분기봉");
  });
});
