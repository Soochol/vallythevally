import { isDayLevelColor, isDayLevelDash, isDayLevelWidth, resolveDayLevelColor, type DayLevelColor, type DayLevelDash } from "./dayLevels";
import { isPaletteColorToken, normalizeHex } from "../lib/colors";
import type { LineWidth } from "./settings";
import type { ThemeTokens } from "./theme";

export interface PriceLineSettings {
  readonly on: boolean;
  readonly color: DayLevelColor;
  readonly width: LineWidth;
  readonly dash: DayLevelDash;
}

export interface RenderedPriceLine {
  readonly color: string | null;
  readonly width: LineWidth;
  readonly dash: DayLevelDash;
}

export const DEFAULT_PRICE_LINE: PriceLineSettings = { on: true, color: "pal-gray-5", width: 1, dash: "solid" };
export const DEFAULT_AVERAGE_LINE: PriceLineSettings = { on: false, color: "pal-yellow-strong", width: 1, dash: "dashed" };
export const BAR_COLOR_LINE: RenderedPriceLine = { color: null, width: 1, dash: "solid" };

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

export function readPriceLine(raw: unknown): PriceLineSettings | null {
  if (!isRecord(raw)) return null;
  const { on, width, dash } = raw;
  if (typeof on !== "boolean" || !isDayLevelColor(raw.color) || !isDayLevelWidth(width) || !isDayLevelDash(dash)) return null;
  const color = isPaletteColorToken(raw.color) ? raw.color : (normalizeHex(raw.color) ?? raw.color);
  return { on, color, width, dash };
}

export const samePriceLine = (a: PriceLineSettings, b: PriceLineSettings): boolean =>
  a === b || (a.on === b.on && a.color === b.color && a.width === b.width && a.dash === b.dash);

export function renderedPriceLine(line: PriceLineSettings, tokens: Pick<ThemeTokens, "pal">): RenderedPriceLine | null {
  if (!line.on) return null;
  return { color: resolveDayLevelColor(line.color, tokens), width: line.width, dash: line.dash };
}
