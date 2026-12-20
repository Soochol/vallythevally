import { describe, expect, it, vi } from "vitest";
import { isPaletteColorToken, PALETTE_HEX, PALETTE_TOKENS, type HexColor } from "../lib/colors";
import { contrastRatioHex, INDICATOR_MIN_CONTRAST } from "../lib/colorContrast";
import { indicatorColorValue, mixOpaqueHex, readThemeTokens, resolvePartColor, type ThemeTokens } from "./theme";
import { KINDS } from "./indicators/kinds";

function makeTokens(
  chartBg: string,
  ind1: string,
  ind6: string,
  extra: Pick<
    ThemeTokens["ind"],
    | "ind-9" | "ind-10" | "ind-11" | "ind-12"
    | "ind-13" | "ind-14" | "ind-15" | "ind-16" | "ind-17" | "ind-18"
    | "ind-19" | "ind-20" | "ind-21" | "ind-22" | "ind-23" | "ind-24"
  >,
  pal: ThemeTokens["pal"],
): ThemeTokens {
  return {
    chartBg,
    dayBand: "rgba(255,255,255,0.07)",
    text: "#F3F1EC",
    text2: "#B6B3AB",
    text3: "#8E8B84",
    line: "rgba(255,255,255,0.11)",
    paneLine: "rgba(255,255,255,0.14)",
    grid: "rgba(255,255,255,0.04)",
    gridH: "rgba(255,255,255,0.06)",
    daySep: "rgba(255,255,255,0.06)",
    raised: "#242424",
    onData: "#0B0B0B",
    accent: "#F3F1EC",
    accentInk: "#08090B",
    warning: "#EBC470",
    warningSoft: "rgba(235,196,112,0.14)",
    crosshair: "#85827A",
    up: "#FF7272",
    down: "#6FABFF",
    upVol: "rgba(255,114,114,0.3)",
    downVol: "rgba(111,171,255,0.3)",
    candleUp: "#FF7272",
    candleDown: "#6FABFF",
    candleUpDim: "#5B3336",
    candleDownDim: "#304460",
    candleUpVol: "rgba(255,114,114,0.3)",
    candleDownVol: "rgba(111,171,255,0.3)",
    candleUpVolDim: "#362528",
    candleDownVolDim: "#222D3C",
    seriesLine: "#F3F1EC",
    seriesFill: "rgba(243,241,236,0.08)",
    fontFamily: "sans-serif",
    fontSize: 11,
    ind: {
      "ind-1": ind1,
      "ind-2": "#B9A6FF",
      "ind-3": "#73D0BD",
      "ind-4": "#F49C73",
      "ind-5": "#A8B693",
      "ind-6": ind6,
      "ind-7": "#F095C8",
      "ind-8": "#D8DFE8",
      ...extra,
    },
    pal,
    cmp: { 1: "#F2B866", 2: "#EE9DD0", 3: "#6EC7D8" },
  };
}

describe("indicatorColorValue", () => {
  const dark = makeTokens("#0B0B0B", "#E3BE76", "#6EC7F2", {
    "ind-9": "#00A3B4",
    "ind-10": "#DC62F2",
    "ind-11": "#7EE048",
    "ind-12": "#4D8EFF",
    "ind-13": "#987949",
    "ind-14": "#E24701",
    "ind-15": "#7D77AA",
    "ind-16": "#AD7280",
    "ind-17": "#E6229C",
    "ind-18": "#518C00",
    "ind-19": "#058E6D",
    "ind-20": "#FFBCBC",
    "ind-21": "#F2D1FF",
    "ind-22": "#8661FF",
    "ind-23": "#FF1F6C",
    "ind-24": "#FE0132",
  }, PALETTE_HEX.dark);
  const light = makeTokens("#FFFFFF", "#8C6214", "#0D6494", {
    "ind-9": "#047B8B",
    "ind-10": "#AD14D6",
    "ind-11": "#1C7E12",
    "ind-12": "#3452F9",
    "ind-13": "#4A3E13",
    "ind-14": "#642B00",
    "ind-15": "#7A6597",
    "ind-16": "#6B3638",
    "ind-17": "#553156",
    "ind-18": "#727400",
    "ind-19": "#00461A",
    "ind-20": "#985C64",
    "ind-21": "#7F0086",
    "ind-22": "#0000FD",
    "ind-23": "#DB005F",
    "ind-24": "#7E0007",
  }, PALETTE_HEX.light);

  it("테마 토큰은 현재 테마의 시맨틱 팔레트 값을 그대로 반환한다", () => {
    expect(indicatorColorValue(dark, "ind-1")).toBe("#E3BE76");
    expect(indicatorColorValue(light, "ind-1")).toBe("#8C6214");
    expect(indicatorColorValue(dark, "ind-6")).toBe("#6EC7F2");
    expect(indicatorColorValue(light, "ind-6")).toBe("#0D6494");
    expect(indicatorColorValue(dark, "ind-9")).toBe("#00A3B4");
    expect(indicatorColorValue(light, "ind-9")).toBe("#047B8B");
    expect(indicatorColorValue(dark, "ind-10")).toBe("#DC62F2");
    expect(indicatorColorValue(light, "ind-10")).toBe("#AD14D6");
    expect(indicatorColorValue(dark, "ind-11")).toBe("#7EE048");
    expect(indicatorColorValue(light, "ind-11")).toBe("#1C7E12");
    expect(indicatorColorValue(dark, "ind-12")).toBe("#4D8EFF");
    expect(indicatorColorValue(light, "ind-12")).toBe("#3452F9");
    expect(indicatorColorValue(dark, "ind-13")).toBe("#987949");
    expect(indicatorColorValue(light, "ind-13")).toBe("#4A3E13");
    expect(indicatorColorValue(dark, "ind-24")).toBe("#FE0132");
    expect(indicatorColorValue(light, "ind-24")).toBe("#7E0007");
    expect(indicatorColorValue(dark, "up")).toBe(dark.up);
    expect(indicatorColorValue(dark, "down")).toBe(dark.down);
    expect(indicatorColorValue(light, "up")).toBe(light.up);
    expect(indicatorColorValue(light, "down")).toBe(light.down);
  });

  it("resolvePartColor는 일목 구름·스팬과 호가 깊이의 기본·커스텀 색을 일관되게 해석한다", () => {
    const ichi = { spec: KINDS.ichimoku.defaults, style: { colors: [] as const } };
    expect(resolvePartColor(ichi, "conversion", dark)).toBe(dark.ind["ind-3"]);
    expect(resolvePartColor(ichi, "cloudBull", dark)).toBe(dark.up);
    expect(resolvePartColor(ichi, "cloudBear", dark)).toBe(dark.down);
    const themedIchi = { spec: KINDS.ichimoku.defaults, style: { colors: ["ind-4", "ind-5", "ind-6", "ind-7", "ind-8"] as const } };
    expect(resolvePartColor(themedIchi, "spanA", dark)).toBe(dark.ind["ind-6"]);
    expect(resolvePartColor(themedIchi, "cloudBull", dark)).toBe(dark.ind["ind-6"]);
    expect(resolvePartColor(themedIchi, "cloudBear", dark)).toBe(dark.ind["ind-7"]);

    const depth = { spec: KINDS.quoteDepth.defaults, style: { colors: ["ind-9", "up"] as const } };
    expect(resolvePartColor(depth, "ask", dark)).toBe(dark.ind["ind-9"]);
    expect(resolvePartColor(depth, "bid", dark)).toBe(dark.up);
  });

  it("커스텀 HEX는 대비비가 충분한 테마에서는 원본을 유지하고 부족한 테마에서는 렌더링 시점에만 보정한다", () => {
    const brightYellow = "#FACC15" as HexColor;
    expect(indicatorColorValue(dark, brightYellow)).toBe("#FACC15");
    const adaptedYellow = indicatorColorValue(light, brightYellow);
    expect(adaptedYellow).not.toBe("#FACC15");
    expect(contrastRatioHex(adaptedYellow, light.chartBg)).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);

    const deepNavy = "#1E293B" as HexColor;
    expect(indicatorColorValue(light, deepNavy)).toBe("#1E293B");
    const adaptedNavy = indicatorColorValue(dark, deepNavy);
    expect(adaptedNavy).not.toBe("#1E293B");
    expect(contrastRatioHex(adaptedNavy, dark.chartBg)).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);
  });

  it("readThemeTokens는 --chart-day-band와 40개 --pal-* 토큰을 모두 읽는다", () => {
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: (name: string) => {
        if (name === "--chart-day-band") return " rgba(255, 255, 255, 0.07) ";
        const palKey = name.startsWith("--") ? name.slice(2) : "";
        if (isPaletteColorToken(palKey)) return ` ${PALETTE_HEX.dark[palKey]} `;
        return "";
      },
    }));
    try {
      const tokens = readThemeTokens({} as HTMLElement);
      expect(tokens.dayBand).toBe("rgba(255, 255, 255, 0.07)");
      for (const palToken of PALETTE_TOKENS) {
        expect(tokens.pal[palToken]).toBe(PALETTE_HEX.dark[palToken]);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("indicatorColorValue는 모든 pal-* 토큰을 보정 없이 다크·라이트 테마의 정확한 HEX로 반환한다", () => {
    for (const palToken of PALETTE_TOKENS) {
      expect(indicatorColorValue(dark, palToken)).toBe(PALETTE_HEX.dark[palToken]);
      expect(indicatorColorValue(light, palToken)).toBe(PALETTE_HEX.light[palToken]);
    }
  });

  it("mixOpaqueHex는 전경과 배경을 sRGB 비율로 섞은 불투명 hex를 돌려준다", () => {
    expect(mixOpaqueHex("#FF7272", "#15181C", 0.3)).toBe("#5B3336");
    expect(mixOpaqueHex("#6FABFF", "#15181C", 0.14)).toBe("#222D3C");
    expect(mixOpaqueHex("#F84B54", "#FFFFFF", 0.3)).toBe("#FDC9CC");
    expect(mixOpaqueHex("#3689F7", "#FFFFFF", 0.14)).toBe("#E3EEFE");
  });
});
