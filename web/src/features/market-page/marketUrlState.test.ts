import { describe, expect, it } from "vitest";
import { applyMarketUrlPatch, initialMarketOf, parseMarketUrlState, periodOf, rrgModeOf, unitOf } from "./marketUrlState";

describe("marketUrlState", () => {
  it("scope는 맨 위 칸이 처음 고를 시장으로만 쓴다", () => {
    expect(initialMarketOf("kosdaq", null)).toBe("kosdaq");
    expect(initialMarketOf("kospi", "kosdaq")).toBe("kospi");
    expect(initialMarketOf("all", null)).toBe("kospi");
    expect(initialMarketOf(null, "kosdaq")).toBe("kosdaq");
    expect(initialMarketOf("bogus", "kosdaq")).toBe("kospi");
    expect(initialMarketOf(null, null)).toBe("kospi");
  });

  it("기간·단위·순환 지도 값을 해석한다", () => {
    expect(periodOf("60")).toBe("60");
    expect(periodOf("5")).toBe("today");
    expect(periodOf(null)).toBe("today");
    expect(unitOf("week", "60")).toBe("week");
    expect(unitOf("week", "20")).toBe("day");
    expect(unitOf(null, "60")).toBe("day");
    expect(unitOf("day", "5y")).toBe("week");
    expect(unitOf("month", "1y")).toBe("month");
    expect(rrgModeOf("sectors")).toBe("sectors");
    expect(rrgModeOf("unknown")).toBe("themes");
    expect(rrgModeOf(null)).toBe("themes");
  });

  it("옛 market·tab·sector 인자는 직렬화에서 빠지고 기본값은 남지 않는다", () => {
    const parsed = parseMarketUrlState(new URLSearchParams("market=kosdaq&tab=value&rrg=themes&sector=013"));
    expect(parsed).toEqual({ view: null, initialMarket: "kosdaq", period: "today", unit: "day", rrg: "themes" });

    const next = applyMarketUrlPatch(new URLSearchParams("market=kospi&tab=gainers&rrg=themes&sector=013"), {});
    for (const key of ["market", "tab", "sector", "period", "unit", "rrg", "view"]) expect(next.has(key)).toBe(false);
  });

  it("기본값이 아닌 rrg는 주소에 남는다", () => {
    expect(applyMarketUrlPatch(new URLSearchParams("period=20"), { rrg: "sectors" }).get("rrg")).toBe("sectors");
  });

  it("주 단위는 60일에서 주소에 남고 기간을 줄이면 빠진다", () => {
    const weekly = applyMarketUrlPatch(new URLSearchParams("period=60"), { unit: "week" });
    expect(weekly.get("unit")).toBe("week");
    const shorter = applyMarketUrlPatch(weekly, { period: "20" });
    expect(shorter.get("period")).toBe("20");
    expect(shorter.has("unit")).toBe(false);
    const yearly = applyMarketUrlPatch(shorter, { period: "5y" });
    expect(yearly.get("unit")).toBeNull();
    expect(applyMarketUrlPatch(yearly, { unit: "month" }).get("unit")).toBe("month");
  });

  it("view는 flow·rotation·breadth만 주소에 오르고 null이면 빠진다", () => {
    expect(parseMarketUrlState(new URLSearchParams("view=breadth")).view).toBe("breadth");
    expect(parseMarketUrlState(new URLSearchParams("view=pulse")).view).toBeNull();
    const toFlow = applyMarketUrlPatch(new URLSearchParams(""), { view: "flow" });
    expect(toFlow.get("view")).toBe("flow");
    expect(applyMarketUrlPatch(toFlow, { period: "20" }).get("view")).toBe("flow");
    expect(applyMarketUrlPatch(toFlow, { view: null }).has("view")).toBe(false);
  });
});
