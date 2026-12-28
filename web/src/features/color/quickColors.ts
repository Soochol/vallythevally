import { indicatorCssColor, type IndicatorColor } from "../../chart/indicators/kinds";

export interface QuickColor<C extends string> {
  readonly name: string;
  readonly value: C;
  readonly css: string;
}

const TREND_COLORS = [
  { name: "상승", value: "up", css: indicatorCssColor("up") },
  { name: "하락", value: "down", css: indicatorCssColor("down") },
] as const satisfies readonly QuickColor<IndicatorColor>[];

export const startColor = <C extends IndicatorColor>(value: C): QuickColor<C> => ({ name: "처음 색", value, css: indicatorCssColor(value) });

export const indicatorQuickColors = (start?: IndicatorColor): readonly QuickColor<IndicatorColor>[] =>
  start === undefined ? TREND_COLORS : [startColor(start), ...TREND_COLORS.filter(({ value }) => value !== start)];
