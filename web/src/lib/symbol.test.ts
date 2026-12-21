import { describe, expect, test } from "vitest";
import { MINUTE_PERIODS, MINUTE_PERIOD_MINUTES, minutePeriodMinutes, PERIODS, PERIOD_LABEL, periodBarLabel } from "./symbol";

describe("PERIOD_LABEL / periodBarLabel", () => {
  test("Y 주기의 단독 라벨은 '년'이고 봉 결합 라벨은 '연봉'을 유지한다", () => {
    expect(PERIOD_LABEL.Y).toBe("년");
    expect(periodBarLabel("Y")).toBe("연봉");
    expect(periodBarLabel("1m")).toBe("1분봉");
    expect(periodBarLabel("120m")).toBe("120분봉");
    expect(periodBarLabel("240m")).toBe("240분봉");
    expect(periodBarLabel("D")).toBe("일봉");
    expect(periodBarLabel("Q")).toBe("분기봉");
  });

  test("120분·240분 주기가 PERIODS·MINUTE_PERIODS·MINUTE_PERIOD_MINUTES에 순서대로 포함된다", () => {
    expect(PERIODS).toEqual(["1m", "3m", "5m", "10m", "15m", "30m", "60m", "120m", "240m", "D", "W", "M", "Q", "Y"]);
    expect(MINUTE_PERIODS).toEqual(["1m", "3m", "5m", "10m", "15m", "30m", "60m", "120m", "240m"]);
    expect(MINUTE_PERIOD_MINUTES["120m"]).toBe(120);
    expect(MINUTE_PERIOD_MINUTES["240m"]).toBe(240);
    expect(minutePeriodMinutes("120m")).toBe(120);
    expect(minutePeriodMinutes("240m")).toBe(240);
    expect(minutePeriodMinutes("D")).toBeNull();
    expect(PERIOD_LABEL["120m"]).toBe("120분");
    expect(PERIOD_LABEL["240m"]).toBe("240분");
  });
});
