import { MINUS } from "./format";

export const MIN_WON_INPUT = 10_000_000;

export function parseWonInput(raw: string, options?: { readonly clampMin?: boolean }): number | null {
  const trimmed = raw.trim().replace(/,/g, "");
  if (!trimmed) return null;
  const match = /^(\d+(?:\.\d+)?)\s*(억|만|천만?)?$/.exec(trimmed);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2];
  let won: number;
  if (unit === "억") won = Math.round(value * 100_000_000);
  else if (unit === "천" || unit === "천만") won = Math.round(value * 10_000_000);
  else if (unit === "만") won = Math.round(value * 10_000);
  else won = value >= 1_000 ? Math.round(value * 10_000) : Math.round(value * 100_000_000);
  if (won < MIN_WON_INPUT) return options?.clampMin === false ? null : MIN_WON_INPUT;
  return won;
}

export function formatWonShort(won: number, signed = false): string {
  const abs = Math.abs(won);
  const sign = signed ? (won > 0 ? "+" : won < 0 ? MINUS : "") : won < 0 ? MINUS : "";
  if (abs >= 100_000_000) {
    const eok = abs / 100_000_000;
    return `${sign}${eok.toFixed(abs >= 1_000_000_000 ? 1 : 2)}억`;
  }
  return `${sign}${Math.round(abs / 10_000).toLocaleString("ko-KR")}만`;
}
