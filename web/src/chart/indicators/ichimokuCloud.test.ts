import { describe, expect, it } from "vitest";
import { normalizeHex, PALETTE_HEX } from "../../lib/colors";
import { contrastRatioHex, INDICATOR_MIN_CONTRAST } from "../../lib/colorContrast";
import { DEFAULT_ICHIMOKU_STYLE, type LineWidth } from "../settings";
import type { ThemeTokens } from "../theme";
import { IchimokuCloudView, ichimokuLineOpacities, ichimokuPalette, ichimokuSwatchColor } from "./ichimokuCloud";
import { ichimokuLineWidth } from "./lineLook";

const DARK_TOKENS: ThemeTokens = {
  chartBg: "#0B0B0B",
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
    "ind-1": "#E3BE76",
    "ind-2": "#B9A6FF",
    "ind-3": "#73D0BD",
    "ind-4": "#F49C73",
    "ind-5": "#A8B693",
    "ind-6": "#6EC7F2",
    "ind-7": "#F095C8",
    "ind-8": "#D8DFE8",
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
  },
  pal: PALETTE_HEX.dark,
  cmp: { 1: "#F2B866", 2: "#EE9DD0", 3: "#6EC7D8" },
};

const LIGHT_TOKENS: ThemeTokens = {
  ...DARK_TOKENS,
  chartBg: "#F8F7F4",
  up: "#B61E31",
  down: "#1453BD",
  pal: PALETTE_HEX.light,
  ind: {
    "ind-1": "#8C6214",
    "ind-2": "#463599",
    "ind-3": "#1A6E5C",
    "ind-4": "#A84A1E",
    "ind-5": "#4F613A",
    "ind-6": "#0D6494",
    "ind-7": "#A32D6D",
    "ind-8": "#424652",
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
  },
};

describe("ichimokuPalette", () => {
  it("양운(spanA)은 한국장 상승색(--up), 음운(spanB)은 하락색(--down)을 쓴다", () => {
    const palette = ichimokuPalette(DARK_TOKENS);
    expect(palette.spanA).toBe("#FF7272");
    expect(palette.spanB).toBe("#6FABFF");
    expect(palette.conversion).toBe("#73D0BD");
    expect(palette.base).toBe("#E3BE76");
    expect(palette.lagging).toBe("#B9A6FF");
  });

  it("라이트·다크 모드 모두 알파 합성 뒤 실효 대비비가 기준 이상이다", () => {
    for (const tokens of [DARK_TOKENS, LIGHT_TOKENS]) {
      const palette = ichimokuPalette(tokens);
      const opacities = ichimokuLineOpacities(tokens.chartBg);
      for (const key of ["conversion", "base", "spanA", "spanB", "lagging"] as const) {
        expect(contrastRatioHex(palette[key], tokens.chartBg, opacities[key])).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);
      }
    }
  });

  it("기본 구름 옵션도 한국장 빨강·파랑을 사용한다", () => {
    const opts = new IchimokuCloudView().defaultOptions();
    expect(opts.bullColor).toBe("#FF7272");
    expect(opts.bearColor).toBe("#6FABFF");
  });

  it("사용자 지정 테마 토큰·HEX 색상은 전환선·기준선·선행스팬·후행스팬에 반영되고 대비 기준을 유지한다", () => {
    const themed = ichimokuPalette(DARK_TOKENS, ["ind-4", "ind-5", "ind-6", "ind-7", "ind-8"]);
    expect(themed.conversion).toBe(DARK_TOKENS.ind["ind-4"]);
    expect(themed.base).toBe(DARK_TOKENS.ind["ind-5"]);
    expect(themed.spanA).toBe(DARK_TOKENS.ind["ind-6"]);
    expect(themed.spanB).toBe(DARK_TOKENS.ind["ind-7"]);
    expect(themed.lagging).toBe(DARK_TOKENS.ind["ind-8"]);

    const blue = normalizeHex("#4A7FE0")!;
    const customHex = ichimokuPalette(LIGHT_TOKENS, [blue]);
    expect(customHex.conversion).not.toBe(ichimokuPalette(LIGHT_TOKENS).conversion);
    expect(customHex.spanA).toBe(LIGHT_TOKENS.up);
    expect(customHex.spanB).toBe(LIGHT_TOKENS.down);
    const lightOpacities = ichimokuLineOpacities(LIGHT_TOKENS.chartBg);
    for (const key of ["conversion", "base", "spanA", "spanB", "lagging"] as const) {
      expect(contrastRatioHex(customHex[key], LIGHT_TOKENS.chartBg, lightOpacities[key])).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);
    }
  });

  it("사용자 지정 선행스팬 A(양운)·B(음운) 색상은 테마 토큰은 그대로, HEX는 라이트·다크 배경에서 대비 보정되어 반영된다", () => {
    const brightYellow = normalizeHex("#F6E3A0")!;
    const deepNavy = normalizeHex("#1B2A4A")!;
    const dark = ichimokuPalette(DARK_TOKENS, ["ind-1", "ind-2", brightYellow, deepNavy, "ind-5"]);
    expect(dark.spanA).toBe("#F6E3A0");
    expect(dark.spanB).not.toBe(DARK_TOKENS.down);
    const darkOpacities = ichimokuLineOpacities(DARK_TOKENS.chartBg);
    expect(contrastRatioHex(dark.spanA, DARK_TOKENS.chartBg, darkOpacities.spanA)).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);
    expect(contrastRatioHex(dark.spanB, DARK_TOKENS.chartBg, darkOpacities.spanB)).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);

    const light = ichimokuPalette(LIGHT_TOKENS, ["ind-1", "ind-2", brightYellow, deepNavy, "ind-5"]);
    expect(light.spanA).not.toBe("#F6E3A0");
    expect(light.spanA).not.toBe(LIGHT_TOKENS.up);
    expect(light.spanB).toBe("#1B2A4A");
    const lightOpacities = ichimokuLineOpacities(LIGHT_TOKENS.chartBg);
    expect(contrastRatioHex(light.spanA, LIGHT_TOKENS.chartBg, lightOpacities.spanA)).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);
    expect(contrastRatioHex(light.spanB, LIGHT_TOKENS.chartBg, lightOpacities.spanB)).toBeGreaterThanOrEqual(INDICATOR_MIN_CONTRAST);

    const semantic = ichimokuPalette(DARK_TOKENS, ["ind-1", "ind-2", "ind-9", "ind-10", "ind-5"]);
    expect(semantic.spanA).toBe(DARK_TOKENS.ind["ind-9"]);
    expect(semantic.spanB).toBe(DARK_TOKENS.ind["ind-10"]);
  });
});

describe("ichimokuSwatchColor", () => {
  it("전환선이 켜져 있으면 전환선 색을, 구름대만 보기에서는 양운 색을, 선행스팬 B만 켜지면 음운 색을 돌려준다", () => {
    const palette = ichimokuPalette(DARK_TOKENS, [
      "ind-1",
      "ind-2",
      normalizeHex("#F49C73")!,
      normalizeHex("#2AA89A")!,
      "ind-5",
    ]);
    expect(ichimokuSwatchColor(DEFAULT_ICHIMOKU_STYLE, palette)).toBe(palette.conversion);
    expect(ichimokuSwatchColor({ ...DEFAULT_ICHIMOKU_STYLE, showConversion: false, showBase: false, showLagging: false }, palette)).toBe(palette.spanA);
    expect(ichimokuSwatchColor({ ...DEFAULT_ICHIMOKU_STYLE, showCloud: false, showConversion: false, showBase: false, showSpanA: false, showSpanB: true, showLagging: false }, palette)).toBe(palette.spanB);
  });
});

describe("ichimokuLineWidth", () => {
  it("모든 5개 선이 굵기 1..5 변경에 따라 단조 증가하며 기본 1에서 계층을 유지한다", () => {
    expect(ichimokuLineWidth(1, "conversion")).toBe(1.6);
    expect(ichimokuLineWidth(1, "base")).toBe(2);
    expect(ichimokuLineWidth(1, "spanA")).toBe(1);
    expect(ichimokuLineWidth(1, "spanB")).toBe(1);
    expect(ichimokuLineWidth(1, "lagging")).toBe(1.2);
    const widths: readonly LineWidth[] = [1, 2, 3, 4, 5];
    for (const id of ["conversion", "base", "spanA", "spanB", "lagging"] as const) {
      for (let i = 0; i < widths.length - 1; i++) {
        expect(ichimokuLineWidth(widths[i + 1]!, id)).toBeGreaterThan(ichimokuLineWidth(widths[i]!, id));
      }
    }
  });
});

describe("IchimokuCloudView", () => {
  it("보이는 범위 밖에 남은 예전 좌표를 읽지 않고 보이는 구간만 칠한다", () => {
    const view = new IchimokuCloudView();
    const xs: number[] = [];
    let fills = 0;
    const context = {
      globalAlpha: 1,
      fillStyle: "",
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo(x: number) { xs.push(x); },
      lineTo(x: number) { xs.push(x); },
      fill() { fills += 1; },
    };
    const bars = [-999, 10, 30, 50, 999].map((x, i) => ({ x, time: i, originalData: { time: i, spanA: 120, spanB: 100, base: 110 }, barColor: "" }));
    view.update({ bars, barSpacing: 20, visibleRange: { from: 1, to: 4 } } as never, view.defaultOptions());
    view.renderer().draw(
      { useMediaCoordinateSpace: (run: (scope: { context: typeof context }) => void) => run({ context }) } as never,
      ((price: number) => price) as never,
      false,
      undefined,
    );
    expect(fills).toBe(2);
    expect([...new Set(xs)]).toEqual([10, 30, 50]);
  });
});
