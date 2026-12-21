import { describe, expect, it } from "vitest";
import { BACKTEST_MINUTE_PERIODS, isBacktestMinutePeriod, kstStartSeconds, kstToday, MAX_STOCKS, parseCodes, planMinute } from "./limits";

const TODAY = "2026-12-01";
const codes = (n: number) => Array.from({ length: n }, (_, i) => String(100_000 + i));

describe("분봉 받기 한도", () => {
  it("일봉 이상 전략과 120분·240분에는 계획이 없고 기존 7개 분봉만 허용한다", () => {
    expect(BACKTEST_MINUTE_PERIODS).toEqual(["1m", "3m", "5m", "10m", "15m", "30m", "60m"]);
    expect(isBacktestMinutePeriod("60m")).toBe(true);
    expect(isBacktestMinutePeriod("120m")).toBe(false);
    expect(isBacktestMinutePeriod("240m")).toBe(false);
    expect(planMinute("1D", ["005930"], null, null, TODAY)).toBeNull();
    expect(planMinute("120m", ["005930"], null, null, TODAY)).toBeNull();
    expect(planMinute("240m", ["005930"], null, null, TODAY)).toBeNull();
  });

  it("기간을 적지 않으면 오늘까지 1년이고 종목당 예상 조회 수를 낸다", () => {
    const plan = planMinute("60m", ["005930", "000660"], null, null, TODAY)!;
    expect(plan.range).toEqual({ from: "2025-12-01", to: TODAY });
    expect(plan.problems).toEqual([]);
    expect(plan.pagesPerStock).toBe(2);
    expect(plan.pages).toBe(4);
    expect(planMinute("1m", ["005930"], null, null, TODAY)!.pagesPerStock).toBe(96);
  });

  it(`${MAX_STOCKS}종목·1년을 넘거나 1년보다 오래된 시작, 빈 목록, 틀린 코드를 이유와 함께 막는다`, () => {
    expect(planMinute("5m", codes(21), null, null, TODAY)!.problems).toEqual(["종목은 20개까지입니다. 지금 21개입니다."]);
    expect(planMinute("5m", codes(20), null, null, TODAY)!.problems).toEqual([]);
    expect(planMinute("5m", ["005930"], "2025-06-01", null, TODAY)!.problems).toEqual([
      "분봉은 오늘부터 1년 전(2025-12-01)까지만 받을 수 있습니다. strategy의 start를 2025-12-01 이후로 고치세요.",
      "기간은 1년(365일)까지입니다. 지금 548일입니다.",
    ]);
    expect(planMinute("5m", [], null, null, TODAY)!.problems).toEqual(["종목을 하나 이상 적으세요."]);
    expect(planMinute("5m", ["5930"], null, null, TODAY)!.problems).toEqual(["종목코드는 여섯 자리입니다: 5930"]);
    expect(planMinute("5m", ["005930"], "2026-11-02", "2026-11-01", TODAY)!.problems).toEqual(["시작일 2026-11-02이 끝날 2026-11-01보다 뒤입니다."]);
  });

  it("오늘보다 늦은 끝날은 오늘로 자르고 코드는 대문자·중복 없이 읽는다", () => {
    expect(planMinute("5m", ["005930"], "2026-11-01", "2027-01-01", TODAY)!.range).toEqual({ from: "2026-11-01", to: TODAY });
    expect(parseCodes("005930, 000660\n005930  0126z0")).toEqual(["005930", "000660", "0126Z0"]);
  });

  it("KST 날짜와 그날 0시의 유닉스 초를 맞춘다", () => {
    expect(kstToday(Date.parse("2026-11-30T15:00:00Z"))).toBe("2026-12-01");
    expect(kstToday(Date.parse("2026-11-30T14:59:59Z"))).toBe("2026-11-30");
    expect(kstStartSeconds("2026-12-01")).toBe(Date.parse("2026-12-01T00:00:00+09:00") / 1000);
  });
});
