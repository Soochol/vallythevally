import { INDICATOR_COLORS, indicatorCssColor, isDashedIndicatorColor, type IndicatorToken, type ThemeColorToken } from "../../chart/indicators/kinds";
import type { ThemeSwatch } from "./ColorTable";

const ALL_INDICATOR_SWATCHES: readonly ThemeSwatch<IndicatorToken>[] = INDICATOR_COLORS.map((token, i) => ({
  name: `테마 ${i + 1}`,
  value: token,
  css: indicatorCssColor(token),
  dashed: isDashedIndicatorColor(token),
}));

export const LEGACY_INDICATOR_SWATCHES: readonly ThemeSwatch<IndicatorToken>[] = ALL_INDICATOR_SWATCHES.filter((swatch) => !swatch.dashed);

export const DASHED_INDICATOR_SWATCHES: readonly ThemeSwatch<IndicatorToken>[] = ALL_INDICATOR_SWATCHES.filter((swatch) => swatch.dashed);

export const PART_INDICATOR_SWATCHES: readonly ThemeSwatch<ThemeColorToken>[] = [
  { name: "테마 상승", value: "up", css: indicatorCssColor("up") },
  { name: "테마 하락", value: "down", css: indicatorCssColor("down") },
  ...DASHED_INDICATOR_SWATCHES,
];
