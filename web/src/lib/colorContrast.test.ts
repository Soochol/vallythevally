import { describe, expect, it } from "vitest";
import { COLOR_TABLE, type HexColor } from "./colors";
import { adaptColorForBackground, adaptHexForBackground, contrastRatioHex, INDICATOR_MIN_CONTRAST, isLightHex } from "./colorContrast";

const BACKGROUNDS = ["#0B0B0B", "#F8F7F4", "#0B0E14", "#FFFFFF"] as const;

describe("colorContrast", () => {
  it("배경과 대비비가 이미 충분하면 원본 HEX를 그대로 반환한다", () => {
    expect(adaptHexForBackground("#FACC15" as HexColor, "#0B0B0B")).toBe("#FACC15");
    expect(adaptHexForBackground("#1E293B" as HexColor, "#FFFFFF")).toBe("#1E293B");
    expect(adaptHexForBackground("#4A7FE0" as HexColor, "#0B0B0B")).toBe("#4A7FE0");
  });

  it("다크용 밝은 색은 라이트 배경에서, 라이트용 어두운 색은 다크 배경에서 목표 대비비를 만족하도록 보정한다", () => {
    const yellowOnLight = adaptHexForBackground("#FACC15" as HexColor, "#FFFFFF");
    expect(yellowOnLight).not.toBe("#FACC15");
    expect(contrastRatioHex(yellowOnLight, "#FFFFFF")).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);

    const mintOnLight = adaptHexForBackground("#5EEAD4" as HexColor, "#F8F7F4");
    expect(mintOnLight).not.toBe("#5EEAD4");
    expect(contrastRatioHex(mintOnLight, "#F8F7F4")).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);

    const navyOnDark = adaptHexForBackground("#1E293B" as HexColor, "#0B0B0B");
    expect(navyOnDark).not.toBe("#1E293B");
    expect(contrastRatioHex(navyOnDark, "#0B0B0B")).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);

    const whiteOnLight = adaptHexForBackground("#FFFFFF" as HexColor, "#FFFFFF");
    expect(contrastRatioHex(whiteOnLight, "#FFFFFF")).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);

    const blackOnDark = adaptHexForBackground("#000000" as HexColor, "#0B0B0B");
    expect(contrastRatioHex(blackOnDark, "#0B0B0B")).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);
  });

  it("색상표 40색 전체가 4개 대표 차트 배경에서 목표 대비비를 충족한다", () => {
    const swatches = COLOR_TABLE.flatMap((row) => row.swatches.map((swatch) => swatch.color));
    for (const bg of BACKGROUNDS) {
      for (const hex of swatches) {
        const adapted = adaptHexForBackground(hex, bg, INDICATOR_MIN_CONTRAST);
        expect(contrastRatioHex(adapted, bg), `${hex} on ${bg}`).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST - 0.02);
      }
    }
  });

  it("알파 합성된 선 색도 배경 위 실효 대비비를 만족하도록 보정한다", () => {
    const adapted = adaptHexForBackground("#FFA3AB" as HexColor, "#FFFFFF", INDICATOR_MIN_CONTRAST, 0.85);
    expect(contrastRatioHex(adapted, "#FFFFFF", 0.85)).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);
  });

  it("빌드가 세 자리로 줄인 hex 배경에서도 여섯 자리와 같게 보정한다", () => {
    const yellow = "#FACC15" as HexColor;
    expect(adaptHexForBackground(yellow, " #fff ")).toBe(adaptHexForBackground(yellow, "#FFFFFF"));
    expect(adaptHexForBackground(yellow, "#fff")).not.toBe(yellow);
    expect(contrastRatioHex("#000", "#fff")).toBe(contrastRatioHex("#000000", "#FFFFFF"));
    expect(isLightHex("#fff")).toBe(true);
    expect(adaptHexForBackground(yellow, "fff")).toBe(yellow);
  });

  it("배경이 비었거나 유효하지 않으면 원본을 유지한다", () => {
    expect(adaptHexForBackground("#FACC15" as HexColor, "")).toBe("#FACC15");
    expect(adaptHexForBackground("#FACC15" as HexColor, undefined)).toBe("#FACC15");
    expect(adaptColorForBackground("var(--ind-1)", "#FFFFFF")).toBe("var(--ind-1)");
    expect(isLightHex("#FFFFFF")).toBe(true);
    expect(isLightHex("#F8F7F4")).toBe(true);
    expect(isLightHex("#0B0B0B")).toBe(false);
    expect(isLightHex(undefined)).toBe(false);
  });
});
