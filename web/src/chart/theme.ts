import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { partColor, type ColorPartId, type IndicatorColor, type IndicatorSpec, type IndicatorToken } from "./indicators/kinds";
import type { CandleColors, SignLook } from "./indicators/signLook";
import { isHexColor, isPaletteColorToken, normalizeHex, PALETTE_TOKENS, type PaletteColorToken } from "../lib/colors";
import { adaptHexForBackground, INDICATOR_MIN_CONTRAST } from "../lib/colorContrast";

/** 차트가 쓰는 토큰 값. CSS 변수에서 읽는다(테마를 바꾸면 다시 읽어 setTheme). */
export interface ThemeTokens {
  chartBg: string;
  dayBand: string;
  text: string;
  text2: string;
  text3: string;
  line: string;
  paneLine: string;
  grid: string;
  gridH: string;
  daySep: string;
  raised: string;
  onData: string;
  accent: string;
  accentInk: string;
  warning: string;
  warningSoft: string;
  crosshair: string;
  up: string;
  down: string;
  upVol: string;
  downVol: string;
  candleUp: string;
  candleDown: string;
  candleUpDim: string;
  candleDownDim: string;
  candleUpVol: string;
  candleDownVol: string;
  candleUpVolDim: string;
  candleDownVolDim: string;
  seriesLine: string;
  seriesFill: string;
  fontFamily: string;
  fontSize: number;
  ind: Record<IndicatorToken, string>;
  pal: Record<PaletteColorToken, string>;
  cmp: Record<1 | 2 | 3, string>;
}

function readPaletteTokens(read: (name: string) => string): Record<PaletteColorToken, string> {
  return Object.fromEntries(PALETTE_TOKENS.map((token) => [token, read(`--${token}`)])) as Record<PaletteColorToken, string>;
}

export function readThemeTokens(root: HTMLElement = document.documentElement): ThemeTokens {
  const s = getComputedStyle(root);
  const v = (name: string) => s.getPropertyValue(name).trim();
  return {
    chartBg: v("--chart-bg"),
    dayBand: v("--chart-day-band"),
    text: v("--text"),
    text2: v("--text-2"),
    text3: v("--text-3"),
    line: v("--line"),
    paneLine: v("--pane-line"),
    grid: v("--grid"),
    gridH: v("--grid-h"),
    daySep: v("--day-sep"),
    raised: v("--raised"),
    onData: v("--on-data"),
    accent: v("--accent"),
    accentInk: v("--accent-ink"),
    warning: v("--warning"),
    warningSoft: v("--warning-soft"),
    crosshair: v("--crosshair"),
    up: v("--up"),
    down: v("--down"),
    upVol: v("--up-vol"),
    downVol: v("--down-vol"),
    candleUp: v("--candle-up"),
    candleDown: v("--candle-down"),
    candleUpDim: v("--candle-up-dim"),
    candleDownDim: v("--candle-down-dim"),
    candleUpVol: v("--candle-up-vol"),
    candleDownVol: v("--candle-down-vol"),
    candleUpVolDim: v("--candle-up-vol-dim"),
    candleDownVolDim: v("--candle-down-vol-dim"),
    seriesLine: v("--series-line"),
    seriesFill: v("--series-fill"),
    fontFamily: v("--font-sans"),
    fontSize: Number.parseFloat(v("--fs-xs")) || 12,
    ind: {
      "ind-1": v("--ind-1"),
      "ind-2": v("--ind-2"),
      "ind-3": v("--ind-3"),
      "ind-4": v("--ind-4"),
      "ind-5": v("--ind-5"),
      "ind-6": v("--ind-6"),
      "ind-7": v("--ind-7"),
      "ind-8": v("--ind-8"),
      "ind-9": v("--ind-9"),
      "ind-10": v("--ind-10"),
      "ind-11": v("--ind-11"),
      "ind-12": v("--ind-12"),
      "ind-13": v("--ind-13"),
      "ind-14": v("--ind-14"),
      "ind-15": v("--ind-15"),
      "ind-16": v("--ind-16"),
      "ind-17": v("--ind-17"),
      "ind-18": v("--ind-18"),
      "ind-19": v("--ind-19"),
      "ind-20": v("--ind-20"),
      "ind-21": v("--ind-21"),
      "ind-22": v("--ind-22"),
      "ind-23": v("--ind-23"),
      "ind-24": v("--ind-24"),
    },
    pal: readPaletteTokens(v),
    cmp: { 1: v("--cmp-1"), 2: v("--cmp-2"), 3: v("--cmp-3") },
  };
}

export function readChartBackgroundHex(root: HTMLElement | undefined = typeof document === "undefined" ? undefined : document.documentElement): string {
  if (!root || typeof getComputedStyle !== "function") return "";
  return getComputedStyle(root).getPropertyValue("--chart-bg").trim();
}

export const indicatorColorValue = (tokens: ThemeTokens, color: IndicatorColor, alpha = 1): string => {
  if (isHexColor(color)) return adaptHexForBackground(color, tokens.chartBg, INDICATOR_MIN_CONTRAST, alpha);
  if (isPaletteColorToken(color)) return tokens.pal[color];
  if (color === "up") return tokens.up;
  if (color === "down") return tokens.down;
  return color === "line" ? tokens.line : tokens.ind[color];
};

export function withAlpha(color: string, alpha: number): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    const channel = (i: number) => Number.parseInt(color.slice(i, i + 2), 16);
    return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${alpha})`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(color.trim());
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
  return color;
}

export const resolvePartColor = (
  config: { readonly spec: IndicatorSpec; readonly style: { readonly colors: readonly IndicatorColor[] } },
  partId: ColorPartId,
  tokens: ThemeTokens,
  alpha = 1,
): string => indicatorColorValue(tokens, partColor(config.spec, config.style.colors, partId), alpha);

const HISTOGRAM_OPACITY = 0.32;
const VOLUME_DIM_MIX = 0.14;

function candleTokens(tokens: ThemeTokens, look: CandleColors): Partial<ThemeTokens> {
  const up = look.up && indicatorColorValue(tokens, look.up);
  const down = look.down && indicatorColorValue(tokens, look.down);
  const { chartBg } = tokens;
  return {
    ...(up && { candleUp: up, candleUpDim: mixOpaqueHex(up, chartBg, SERIES_DIM_MIX), candleUpVol: withAlpha(up, HISTOGRAM_OPACITY), candleUpVolDim: mixOpaqueHex(up, chartBg, VOLUME_DIM_MIX) }),
    ...(down && { candleDown: down, candleDownDim: mixOpaqueHex(down, chartBg, SERIES_DIM_MIX), candleDownVol: withAlpha(down, HISTOGRAM_OPACITY), candleDownVolDim: mixOpaqueHex(down, chartBg, VOLUME_DIM_MIX) }),
  };
}

export const withCandleColors = (tokens: ThemeTokens, look: CandleColors | undefined): ThemeTokens =>
  look ? { ...tokens, ...candleTokens(tokens, look) } : tokens;

const signed = new WeakMap<ThemeTokens, WeakMap<CandleColors, ThemeTokens>>();

export function signedTokens(tokens: ThemeTokens, look: SignLook | undefined): ThemeTokens {
  if (look?.up === undefined && look?.down === undefined) return tokens;
  const held = signed.get(tokens) ?? new WeakMap<CandleColors, ThemeTokens>();
  signed.set(tokens, held);
  const known = held.get(look);
  if (known) return known;
  const candle = candleTokens(tokens, look);
  const next: ThemeTokens = {
    ...tokens,
    ...candle,
    ...(candle.candleUp && { up: candle.candleUp, upVol: candle.candleUpVol }),
    ...(candle.candleDown && { down: candle.candleDown, downVol: candle.candleDownVol }),
  };
  held.set(look, next);
  return next;
}

const RGB_FUNC = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i;

function parseRgbChannels(value: string): readonly [number, number, number] | null {
  if (typeof value !== "string") return null;
  const hex = value.startsWith("#") ? normalizeHex(value) : null;
  if (hex) {
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
  }
  const match = RGB_FUNC.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export const SERIES_DIM_MIX = 0.3;
export const INDICATOR_DIM_MIX = 0.35;

export function isDimmedAt(t: UnixSeconds, dimAfterT: UnixSeconds | null | undefined): boolean {
  if (dimAfterT === undefined) return false;
  return dimAfterT === null || t > dimAfterT;
}

export function mixOpaqueHex(fg: string, bg: string, ratio: number): string {
  const f = parseRgbChannels(fg);
  const b = parseRgbChannels(bg);
  if (!f || !b) return fg;
  const r = Math.min(1, Math.max(0, ratio));
  const channel = (i: 0 | 1 | 2) =>
    Math.min(255, Math.max(0, Math.round(f[i] * r + b[i] * (1 - r))))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`.toUpperCase();
}
