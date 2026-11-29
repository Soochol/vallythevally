import { describe, expect, it } from "vitest";
import {
  activeMarketOf,
  applyMarketUrlPatch,
  parseMarketUrlState,
  periodOf,
  rrgModeOf,
  scopeOf,
  sectorCodeOf,
  stockTabOf,
} from "./marketUrlState";

describe("marketUrlState", () => {
  it("맞는 값·틀린 값·없는 값과 옛 market 인자를 해석한다", () => {
    expect(scopeOf("kospi", null)).toBe("kospi");
    expect(scopeOf("kosdaq", "kospi")).toBe("kosdaq");
    expect(scopeOf(null, "kosdaq")).toBe("kosdaq");
    expect(scopeOf("bogus", "kospi")).toBe("kospi");
    expect(scopeOf("bogus", "bogus")).toBe("all");
    expect(scopeOf(null, null)).toBe("all");

    expect(periodOf("5")).toBe("5");
    expect(periodOf("60")).toBe("60");
    expect(periodOf("20")).toBe("20");
    expect(periodOf("99")).toBe("20");
    expect(periodOf(null)).toBe("20");

    expect(stockTabOf("gainers")).toBe("gainers");
    expect(stockTabOf("vi")).toBe("vi");
    expect(stockTabOf("foreign")).toBe("foreign");
    expect(stockTabOf("invalid")).toBe("value");
    expect(stockTabOf(null)).toBe("value");

    expect(rrgModeOf("sectors")).toBe("sectors");
    expect(rrgModeOf("themes")).toBe("themes");
    expect(rrgModeOf("unknown")).toBe("themes");
    expect(rrgModeOf(null)).toBe("themes");

    expect(sectorCodeOf("013")).toBe("013");
    expect(sectorCodeOf("  ")).toBeNull();
    expect(sectorCodeOf(null)).toBeNull();

    expect(activeMarketOf("all")).toBe("kospi");
    expect(activeMarketOf("kospi")).toBe("kospi");
    expect(activeMarketOf("kosdaq")).toBe("kosdaq");
  });

  it("기본값인 tab·rrg와 빈 sector는 직렬화에서 빠진다", () => {
    const parsed = parseMarketUrlState(new URLSearchParams("market=kospi&tab=value&rrg=themes&sector="));
    expect(parsed).toEqual({
      scope: "kospi",
      period: "20",
      tab: "value",
      sector: null,
      rrg: "themes",
    });

    const next = applyMarketUrlPatch(new URLSearchParams("market=kospi&tab=value&rrg=themes&sector="), {});
    expect(next.get("market")).toBeNull();
    expect(next.get("scope")).toBe("kospi");
    expect(next.get("period")).toBe("20");
    expect(next.has("tab")).toBe(false);
    expect(next.has("rrg")).toBe(false);
    expect(next.has("sector")).toBe(false);
  });

  it("기본값이 아닌 tab·rrg·sector는 주소에 남고, 시장이 바뀌면 sector가 빠지고 같은 시장이면 남는다", () => {
    const withSector = applyMarketUrlPatch(new URLSearchParams("scope=all&period=20"), {
      sector: "013",
      tab: "gainers",
      rrg: "sectors",
    });
    expect(withSector.get("sector")).toBe("013");
    expect(withSector.get("tab")).toBe("gainers");
    expect(withSector.get("rrg")).toBe("sectors");

    const toKospi = applyMarketUrlPatch(withSector, { scope: "kospi" });
    expect(toKospi.get("scope")).toBe("kospi");
    expect(toKospi.get("sector")).toBe("013");

    const backToAll = applyMarketUrlPatch(toKospi, { scope: "all" });
    expect(backToAll.get("scope")).toBe("all");
    expect(backToAll.get("sector")).toBe("013");

    const toKosdaq = applyMarketUrlPatch(backToAll, { scope: "kosdaq" });
    expect(toKosdaq.get("scope")).toBe("kosdaq");
    expect(toKosdaq.has("sector")).toBe(false);
    expect(toKosdaq.get("tab")).toBe("gainers");
    expect(toKosdaq.get("rrg")).toBe("sectors");
  });
});
