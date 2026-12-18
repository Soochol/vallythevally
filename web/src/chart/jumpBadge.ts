import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import { parseKstDate } from "../lib/kstDate";
import { isIntraday } from "../lib/time";

export interface JumpBadgeState {
  readonly date: KstDate;
  readonly viewingDate: KstDate | null;
  readonly receiving: boolean;
  readonly returningToLive: boolean;
  readonly unadjustedDays: readonly KstDate[];
  readonly compareHidden: boolean;
}

export interface JumpBadgeTooltipLine {
  readonly text: string;
  readonly tone?: "warning";
}

export interface JumpBadgeDateParts {
  readonly full: string;
  readonly compact: string;
  readonly narrow: string;
  readonly weekday: string | null;
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

export const UNADJUSTED_NOTE = "일부 날짜 수정주가 미반영";

export function isPastViewPeriod(period: Period): boolean {
  return isIntraday(period) || period === "D";
}

export function jumpBadgeWeekday(date: KstDate): string | null {
  const parts = parseKstDate(date);
  return parts ? (WEEKDAYS[parts.dow] ?? null) : null;
}

export function jumpBadgeDateParts(date: KstDate): JumpBadgeDateParts {
  const compact = date.length >= 10 ? date.slice(2).replace(/-/g, ".") : date;
  const narrow = date.length >= 10 ? date.slice(5).replace("-", ".") : date;
  return {
    full: date,
    compact,
    narrow,
    weekday: jumpBadgeWeekday(date),
  };
}

export function jumpBadgeShortDate(date: KstDate): string {
  return date.length >= 10 ? date.slice(5) : date;
}

export function jumpBadgeLabel(state: JumpBadgeState): string {
  const weekday = jumpBadgeWeekday(state.date);
  return weekday ? `${state.date} ${weekday}` : state.date;
}

export function jumpBadgeTooltipLines(state: JumpBadgeState): JumpBadgeTooltipLine[] {
  const lines: JumpBadgeTooltipLine[] = [{ text: "실시간 멈춤 · 오늘 기준 수정주가" }];
  if (state.viewingDate !== null && state.viewingDate !== state.date) {
    lines.push({ text: `화면 오른쪽 끝 · ${state.viewingDate}` });
  }
  if (state.receiving) lines.push({ text: "과거 봉 받는 중" });
  if (state.compareHidden) lines.push({ text: "비교 종목 숨김" });
  if (state.unadjustedDays.length > 0) {
    lines.push({ text: `${UNADJUSTED_NOTE} (${state.unadjustedDays.join(", ")})`, tone: "warning" });
  }
  return lines;
}

export function jumpBadgeEqual(a: JumpBadgeState | null, b: JumpBadgeState | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.date !== b.date || a.viewingDate !== b.viewingDate || a.receiving !== b.receiving || a.returningToLive !== b.returningToLive || a.compareHidden !== b.compareHidden) return false;
  if (a.unadjustedDays.length !== b.unadjustedDays.length) return false;
  return a.unadjustedDays.every((day, index) => day === b.unadjustedDays[index]);
}
