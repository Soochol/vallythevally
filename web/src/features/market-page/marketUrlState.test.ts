import { describe, expect, it } from "vitest";
import {
  applyMarketUrlPatch,
  marketsOf,
  parseMarketUrlState,
  periodOf,
  rrgModeOf,
  scopeOf,
  sectorCodeOf,
  unitOf,
} from "./marketUrlState";

describe("marketUrlState", () => {
  it("맞는 값·틀린 값·없는 값과 옛 market 인자를 해석한다", () => {
    expect(scopeOf("kospi", null)).toBe("kospi");
    expect(scopeOf("kosdaq", "kospi")).toBe("kosdaq");
    expect(scopeOf(null, "kosdaq")).toBe("kosdaq");
    expect(scopeOf("bogus", "kospi")).toBe("kospi");
    expect(scopeOf("bogus", "bogus")).toBe("all");
    expect(scopeOf(null, null)).toBe("all");

    expect(periodOf("60")).toBe("60");
    expect(periodOf("20")).toBe("20");
    expect(periodOf("5")).toBe("today");
    expect(periodOf(null)).toBe("today");

    expect(unitOf("week", "60")).toBe("week");
    expect(unitOf("week", "20")).toBe("day");
    expect(unitOf(null, "60")).toBe("day");
    expect(periodOf("5y")).toBe("5y");
    expect(unitOf("day", "5y")).toBe("week");
    expect(unitOf("month", "1y")).toBe("month");

    expect(rrgModeOf("sectors")).toBe("sectors");
    expect(rrgModeOf("themes")).toBe("themes");
    expect(rrgModeOf("unknown")).toBe("themes");
    expect(rrgModeOf(null)).toBe("themes");

    expect(sectorCodeOf("013")).toBe("013");
    expect(sectorCodeOf("  ")).toBeNull();
    expect(sectorCodeOf(null)).toBeNull();

    expect(marketsOf("all")).toEqual(["kospi", "kosdaq"]);
    expect(marketsOf("kospi")).toEqual(["kospi"]);
    expect(marketsOf("kosdaq")).toEqual(["kosdaq"]);
  });

  it("기본값인 rrg와 빈 sector, 쓰지 않는 tab은 직렬화에서 빠진다", () => {
    const parsed = parseMarketUrlState(new URLSearchParams("market=kospi&tab=value&rrg=themes&sector="));
    expect(parsed).toEqual({
      view: "pulse",
      scope: "kospi",
      period: "today",
      unit: "day",
      sector: null,
      rrg: "themes",
    });

    const next = applyMarketUrlPatch(new URLSearchParams("market=kospi&tab=gainers&rrg=themes&sector="), {});
    expect(next.get("market")).toBeNull();
    expect(next.get("scope")).toBe("kospi");
    expect(next.has("period")).toBe(false);
    expect(next.has("unit")).toBe(false);
    expect(next.has("tab")).toBe(false);
    expect(next.has("rrg")).toBe(false);
    expect(next.has("sector")).toBe(false);
  });

  it("기본값이 아닌 rrg·sector는 주소에 남고, 시장이 바뀌면 sector가 빠지고 같은 시장이면 남는다", () => {
    const withSector = applyMarketUrlPatch(new URLSearchParams("scope=all&period=20"), {
      sector: "013",
      rrg: "sectors",
    });
    expect(withSector.get("sector")).toBe("013");
    expect(withSector.get("rrg")).toBe("sectors");

    const toKospi = applyMarketUrlPatch(withSector, { scope: "kospi" });
    expect(toKospi.get("scope")).toBe("kospi");
    expect(toKospi.get("sector")).toBe("013");

    const backToAll = applyMarketUrlPatch(toKospi, { scope: "all" });
    expect(backToAll.get("scope")).toBe("all");
    expect(backToAll.get("sector")).toBe("013");

    expect(applyMarketUrlPatch(backToAll, { scope: "kosdaq" }).get("sector")).toBe("013");

    const toKosdaq = applyMarketUrlPatch(toKospi, { scope: "kosdaq" });
    expect(toKosdaq.get("scope")).toBe("kosdaq");
    expect(toKosdaq.has("sector")).toBe(false);
    expect(toKosdaq.get("rrg")).toBe("sectors");
  });

  it("주 단위는 60일에서 주소에 남고 기간을 줄이면 빠진다", () => {
    const weekly = applyMarketUrlPatch(new URLSearchParams("scope=all&period=60"), { unit: "week" });
    expect(weekly.get("unit")).toBe("week");
    const shorter = applyMarketUrlPatch(weekly, { period: "20" });
    expect(shorter.get("period")).toBe("20");
    expect(shorter.has("unit")).toBe(false);
    const yearly = applyMarketUrlPatch(shorter, { period: "5y" });
    expect(yearly.get("period")).toBe("5y");
    expect(yearly.has("unit")).toBe(false);
    expect(applyMarketUrlPatch(yearly, { unit: "month" }).get("unit")).toBe("month");
  });

  it("보기는 요약이면 주소에서 빠지고, 다른 보기는 남는다", () => {
    expect(parseMarketUrlState(new URLSearchParams("view=breadth")).view).toBe("breadth");
    const toFlow = applyMarketUrlPatch(new URLSearchParams("scope=all"), { view: "flow" });
    expect(toFlow.get("view")).toBe("flow");
    expect(applyMarketUrlPatch(toFlow, { scope: "kospi" }).get("view")).toBe("flow");
    expect(applyMarketUrlPatch(toFlow, { view: "pulse" }).has("view")).toBe(false);
  });
});
