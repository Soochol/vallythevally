import { describe, expect, it } from "vitest";
import { initialTopSelection, shownToggleLines, withLineToggled, withMarket } from "./topSelection";

describe("topSelection", () => {
  it("처음에는 세부 선이 모두 꺼져 있다", () => {
    const state = initialTopSelection("kosdaq");
    expect(state.market).toBe("kosdaq");
    expect(shownToggleLines(state)).toEqual([]);
  });

  it("선을 켜고 끄며 시장을 바꿔도 켠 선은 남는다", () => {
    const on = withLineToggled(withLineToggled(initialTopSelection("kospi"), "state"), "financialInvestment");
    expect(shownToggleLines(on)).toEqual(["financialInvestment", "state"]);
    const other = withMarket(on, "kosdaq");
    expect(other.market).toBe("kosdaq");
    expect(shownToggleLines(other)).toEqual(["financialInvestment", "state"]);
    expect(shownToggleLines(withLineToggled(other, "state"))).toEqual(["financialInvestment"]);
  });
});
