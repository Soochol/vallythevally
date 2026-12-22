import { endsWithFinalConsonant } from "../../../lib/josa";
import { MINUS } from "../../../lib/format";
import { formatFlowWon } from "../etfModel";

const WHOLE_PERCENT_FROM_BPS = 1_000;

export const asSubject = (word: string): string => `${word}${endsWithFinalConsonant(word) ? "이" : "가"}`;
export const asObject = (word: string): string => `${word}${endsWithFinalConsonant(word) ? "을" : "를"}`;
export const asPartner = (word: string): string => `${word}${endsWithFinalConsonant(word) ? "과" : "와"}`;

export function dayText(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  return `${Number(month)}월 ${Number(day)}일`;
}

export const weightText = (bps: number): string => (bps / 100).toFixed(bps < WHOLE_PERCENT_FROM_BPS ? 1 : 0);

export const signedText = (value: number, digits = 2): string => {
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return text;
  return `${value > 0 ? "+" : MINUS}${text}`;
};

export const toneOf = (value: number | null): "up" | "down" | "flat" => (value === null || value === 0 ? "flat" : value > 0 ? "up" : "down");

export const signedWon = (won: number): string => formatFlowWon(won, true).replace("-", MINUS);

export const plainWon = (won: number): string => `${formatFlowWon(Math.abs(won), false)}원`;
