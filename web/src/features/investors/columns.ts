import type { InvestorUnit } from "../../api/generated/InvestorUnit";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import { formatSignedVolume, formatVolume, MINUS } from "../../lib/format";
import { formatWonShort } from "../../lib/won";

const WON_PER_MILLION = 1_000_000;
const DIGIT_WIDTH_PX = 8;

export type ValueTone = "up" | "down" | "flat";

export function apiUnitOf(unit: InvestorViewUnit): InvestorUnit {
  return unit === "shares" ? "shares" : "amount";
}

export function valueTone(value: number): ValueTone {
  return value > 0 ? "up" : value < 0 ? "down" : "flat";
}

const wholeNumber = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });

const signOf = (value: number): string => (value > 0 ? "+" : value < 0 ? MINUS : "");

function wholeOrShort(whole: string, short: string, widthPx: number): string {
  return whole.length * DIGIT_WIDTH_PX > widthPx ? short : whole;
}

export function formatNet(raw: number, unit: InvestorViewUnit, widthPx = Infinity): string {
  if (raw === 0) return "0";
  if (unit === "eok") return formatWonShort(raw * WON_PER_MILLION, true);
  const whole = signOf(raw) + wholeNumber.format(Math.abs(raw));
  const short = unit === "million" ? formatWonShort(raw * WON_PER_MILLION, true) : (raw > 0 ? "+" : "") + formatSignedVolume(raw);
  return wholeOrShort(whole, short, widthPx);
}

export function formatTraded(won: number, shares: number, unit: InvestorViewUnit, widthPx = Infinity): string {
  if (unit === "eok") return formatWonShort(won);
  if (unit === "shares") return wholeOrShort(wholeNumber.format(shares), formatVolume(shares), widthPx);
  return wholeOrShort(wholeNumber.format(won / WON_PER_MILLION), formatWonShort(won), widthPx);
}

export function formatDayShort(day: string): string {
  return day.length >= 10 ? `${day.slice(5, 7)}/${day.slice(8, 10)}` : day;
}

export function formatDayLong(day: string): string {
  return `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일`;
}

export function formatCloseWon(closeWon: number): string {
  return closeWon > 0 ? wholeNumber.format(closeWon) : "—";
}
