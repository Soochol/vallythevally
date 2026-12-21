import { describe, expect, it } from "vitest";
import {
  effectiveFuturesSession,
  initialTopSelection,
  shownToggleLines,
  withFuturesSession,
  withLineToggled,
} from "./topSelection";

describe("topSelection", () => {
  it("처음에는 세부 선이 모두 꺼져 있고 선물 세션 오버라이드가 없다", () => {
    const state = initialTopSelection();
    expect(shownToggleLines(state)).toEqual([]);
    expect(state.futuresSessionOverride).toBeNull();
  });

  it("선을 켜고 끄며 정해진 표시 순서를 유지한다", () => {
    const on = withLineToggled(withLineToggled(initialTopSelection(), "state"), "financialInvestment");
    expect(shownToggleLines(on)).toEqual(["financialInvestment", "state"]);
    expect(shownToggleLines(withLineToggled(on, "state"))).toEqual(["financialInvestment"]);
  });

  it("직접 고른 주간·야간 세션은 같은 자동 앵커 동안 유지되고 다음 자동 전환에서 풀린다", () => {
    const nightDay1 = { kind: "night", anchor: "night:2026-11-09" } as const;
    const dayDay2 = { kind: "day", anchor: "day:2026-11-10" } as const;
    const nightDay2 = { kind: "night", anchor: "night:2026-11-10" } as const;

    const initial = initialTopSelection();
    expect(effectiveFuturesSession(initial.futuresSessionOverride, nightDay1)).toBe("night");

    const pickedDay = withFuturesSession(initial, "day", nightDay1.anchor);
    expect(effectiveFuturesSession(pickedDay.futuresSessionOverride, nightDay1)).toBe("day");
    expect(effectiveFuturesSession(pickedDay.futuresSessionOverride, dayDay2)).toBe("day");
    expect(effectiveFuturesSession(pickedDay.futuresSessionOverride, nightDay2)).toBe("night");
  });
});
