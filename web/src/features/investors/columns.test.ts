import { describe, expect, test } from "vitest";
import { minWindowSize } from "../../layout/canvas/geometry";
import { MINUS } from "../../lib/format";
import {
  ALL_INVESTOR_COLUMNS,
  apiUnitOf,
  columnsForPreset,
  formatChangeRateBp,
  formatCloseWon,
  formatDayShort,
  formatInvestorValue,
  presetMinWidth,
  resolvePreset,
} from "./columns";

describe("columns width budget and preset resolution", () => {
  test("억 단위 프리셋 최소 폭은 296 / 386 / 618 / 966 경계와 일치한다(양 끝 칸의 바깥 여백 포함, 가장 좁은 구성은 칸 안쪽 여백과 값 폭을 줄인 값)", () => {
    expect(ALL_INVESTOR_COLUMNS).toHaveLength(16);
    expect(columnsForPreset("summary-narrow")).toHaveLength(5);
    expect(columnsForPreset("summary")).toHaveLength(6);
    expect(columnsForPreset("major")).toHaveLength(10);
    expect(columnsForPreset("all")).toHaveLength(16);

    expect(presetMinWidth("summary-narrow", "eok")).toBe(296);
    expect(presetMinWidth("summary", "eok")).toBe(386);
    expect(presetMinWidth("major", "eok")).toBe(618);
    expect(presetMinWidth("all", "eok")).toBe(966);
  });

  test("단위별 최소 폭은 백만(+8px×3)과 주(+20px×3)를 반영한다(가장 좁은 구성은 같은 값에서 값 폭 6px×3과 칸 여백 2px×5를 뺀 값)", () => {
    expect(presetMinWidth("summary-narrow", "million")).toBe(320);
    expect(presetMinWidth("summary", "million")).toBe(410);
    expect(presetMinWidth("major", "million")).toBe(642);
    expect(presetMinWidth("all", "million")).toBe(990);

    expect(presetMinWidth("summary-narrow", "shares")).toBe(356);
    expect(presetMinWidth("summary", "shares")).toBe(446);
    expect(presetMinWidth("major", "shares")).toBe(678);
    expect(presetMinWidth("all", "shares")).toBe(1026);
  });

  test("가장 좁은 열 구성(억)은 창 최소 폭 안쪽에 들어간다", () => {
    const windowFramePx = 2;
    expect(presetMinWidth("summary-narrow", "eok")).toBeLessThanOrEqual(minWindowSize("investors").w - windowFramePx);
  });

  test("자동 프리셋은 가용 폭 경계에서 정확히 전환되고 수동 프리셋은 그대로 따른다", () => {
    expect(resolvePreset("auto", 296, "eok")).toBe("summary-narrow");
    expect(resolvePreset("auto", 340, "eok")).toBe("summary-narrow");
    expect(resolvePreset("auto", 385, "eok")).toBe("summary-narrow");
    expect(resolvePreset("auto", 386, "eok")).toBe("summary");
    expect(resolvePreset("auto", 617, "eok")).toBe("summary");
    expect(resolvePreset("auto", 618, "eok")).toBe("major");
    expect(resolvePreset("auto", 965, "eok")).toBe("major");
    expect(resolvePreset("auto", 966, "eok")).toBe("all");
    expect(resolvePreset("auto", 1200, "eok")).toBe("all");

    expect(resolvePreset("summary", 1200, "eok")).toBe("summary");
    expect(resolvePreset("major", 320, "eok")).toBe("major");
    expect(resolvePreset("all", 320, "eok")).toBe("all");
  });

  test("억과 백만은 amount, 주는 shares API 단위로 매핑된다", () => {
    expect(apiUnitOf("eok")).toBe("amount");
    expect(apiUnitOf("million")).toBe("amount");
    expect(apiUnitOf("shares")).toBe("shares");
  });
});

describe("investor value formatting", () => {
  test("억 단위는 10 미만 소수 1자리, 10 이상 정수로 부호와 함께 표시한다", () => {
    expect(formatInvestorValue(0, "eok")).toBe("0");
    expect(formatInvestorValue(50, "eok")).toBe("+0.5");
    expect(formatInvestorValue(-950, "eok")).toBe(`${MINUS}9.5`);
    expect(formatInvestorValue(999, "eok")).toBe("+10");
    expect(formatInvestorValue(1000, "eok")).toBe("+10");
    expect(formatInvestorValue(-123400, "eok")).toBe(`${MINUS}1,234`);
  });

  test("백만과 주 단위는 천 단위 구분 정수로 표시한다", () => {
    expect(formatInvestorValue(0, "million")).toBe("0");
    expect(formatInvestorValue(1250, "million")).toBe("+1,250");
    expect(formatInvestorValue(-42000, "shares")).toBe(`${MINUS}42,000`);
  });

  test("일자·종가·등락률 형식을 맞춘다", () => {
    expect(formatDayShort("2026-11-09")).toBe("11/09");
    expect(formatCloseWon(61300)).toBe("61,300");
    expect(formatCloseWon(0)).toBe("—");
    expect(formatChangeRateBp(698, 61300)).toBe("+6.98%");
    expect(formatChangeRateBp(-125, 61300)).toBe(`${MINUS}1.25%`);
    expect(formatChangeRateBp(0, 61300)).toBe("0.00%");
    expect(formatChangeRateBp(0, 0)).toBe("—");
  });
});
