import { describe, expect, it } from "vitest";
import {
  initialTopSelection,
  shownToggleLines,
  withFuturesPeriod,
  withLineToggled,
  withMarket,
  withTarget,
} from "./topSelection";

describe("topSelection", () => {
  it("처음에는 세부 선이 모두 꺼져 있고 현물 시장을 가리킨다", () => {
    const state = initialTopSelection("kosdaq");
    expect(state.target).toBe("kosdaq");
    expect(state.market).toBe("kosdaq");
    expect(state.futuresPeriod).toBe("today");
    expect(shownToggleLines(state)).toEqual([]);
  });

  it("선을 켜고 끄며 시장을 바꿔도 켠 선은 남는다", () => {
    const on = withLineToggled(withLineToggled(initialTopSelection("kospi"), "state"), "financialInvestment");
    expect(shownToggleLines(on)).toEqual(["financialInvestment", "state"]);
    const other = withMarket(on, "kosdaq");
    expect(other.target).toBe("kosdaq");
    expect(other.market).toBe("kosdaq");
    expect(shownToggleLines(other)).toEqual(["financialInvestment", "state"]);
    expect(shownToggleLines(withLineToggled(other, "state"))).toEqual(["financialInvestment"]);
  });

  it("선물을 골라도 마지막 현물 시장과 켠 세부 선이 유지되며 선물 기간을 따로 고른다", () => {
    const spot = withLineToggled(initialTopSelection("kosdaq"), "bank");
    const futures = withFuturesPeriod(withTarget(spot, "futures"), "20");
    expect(futures.target).toBe("futures");
    expect(futures.market).toBe("kosdaq");
    expect(futures.futuresPeriod).toBe("20");
    expect(shownToggleLines(futures)).toEqual(["bank"]);

    const backToKospi = withTarget(futures, "kospi");
    expect(backToKospi.target).toBe("kospi");
    expect(backToKospi.market).toBe("kospi");
    expect(backToKospi.futuresPeriod).toBe("20");
    expect(shownToggleLines(backToKospi)).toEqual(["bank"]);
  });
});
