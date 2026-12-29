import { MINUS } from "../../../lib/format";
import { formatFlowWon } from "../etfModel";

const WHOLE_PERCENT_FROM_BPS = 1_000;

export function dayText(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  return `${Number(month)}월 ${Number(day)}일`;
}

export function dayRangeText(fromDate: string, toDate: string): string {
  const sameMonth = fromDate.slice(0, 7) === toDate.slice(0, 7);
  return `${dayText(fromDate)}~${sameMonth ? `${Number(toDate.slice(8))}일` : dayText(toDate)}`;
}

export const weightText = (bps: number): string => (bps / 100).toFixed(bps < WHOLE_PERCENT_FROM_BPS ? 1 : 0);

export const signedText = (value: number, digits = 2): string => {
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return text;
  return `${value > 0 ? "+" : MINUS}${text}`;
};

export const toneOf = (value: number | null): "up" | "down" | "flat" => (value === null || value === 0 ? "flat" : value > 0 ? "up" : "down");

export const signedWon = (won: number): string => formatFlowWon(won, true).replace("-", MINUS);

const ROUNDING_STEPS: readonly (readonly [from: number, step: number])[] = [[1e12, 1e11], [1e11, 1e10], [1e10, 1e9], [1e9, 1e8], [1e8, 1e7], [0, 1e5]];

export function aboutWon(won: number): string {
  const size = Math.abs(won);
  const step = ROUNDING_STEPS.find(([from]) => size >= from)![1];
  const rounded = Math.round(size / step) * step;
  if (rounded >= 1e12) return `${(rounded / 1e12).toFixed(1).replace(/\.0$/, "")}조원`;
  if (rounded >= 1e8) return `${Number((rounded / 1e8).toFixed(1)).toLocaleString("ko-KR")}억원`;
  return `${Math.round(rounded / 1e4).toLocaleString("ko-KR")}만원`;
}

export const plainWon = (won: number): string => `${formatFlowWon(Math.abs(won), false)}원`;
