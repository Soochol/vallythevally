import type { KstDate } from "../api/generated/KstDate";

export interface JumpBadgeState {
  readonly date: KstDate;
  readonly viewingDate: KstDate | null;
  readonly receiving: boolean;
  readonly unadjustedDays: readonly KstDate[];
  readonly compareHidden: boolean;
}

export interface JumpBadgeTooltipLine {
  readonly text: string;
  readonly tone?: "warning";
}

export const UNADJUSTED_NOTE = "일부 날짜 수정주가 미반영";

export function jumpBadgeShortDate(date: KstDate): string {
  return date.length >= 10 ? date.slice(5) : date;
}

export function jumpBadgeLabel(state: JumpBadgeState): string {
  return `과거 ${jumpBadgeShortDate(state.date)}`;
}

export function jumpBadgeNotes(state: JumpBadgeState): string[] {
  return [
    "실시간 멈춤",
    ...(state.receiving ? ["받는 중"] : []),
    ...(state.compareHidden ? ["비교 숨김"] : []),
  ];
}

export function jumpBadgeExtraCount(state: JumpBadgeState): number {
  return (state.receiving ? 1 : 0) + (state.compareHidden ? 1 : 0) + (state.unadjustedDays.length > 0 ? 1 : 0);
}

export function jumpBadgeTooltipLines(state: JumpBadgeState): JumpBadgeTooltipLine[] {
  const lines: JumpBadgeTooltipLine[] = [{ text: "실시간 멈춤 · 오늘 기준 수정주가" }];
  if (state.viewingDate !== null && state.viewingDate !== state.date) {
    lines.push({ text: `화면 오른쪽 끝 · ${state.viewingDate}` });
  }
  if (state.receiving) lines.push({ text: "과거 분봉 받는 중" });
  if (state.compareHidden) lines.push({ text: "비교 종목 숨김" });
  if (state.unadjustedDays.length > 0) {
    lines.push({ text: `${UNADJUSTED_NOTE} (${state.unadjustedDays.join(", ")})`, tone: "warning" });
  }
  return lines;
}

export function jumpBadgeEqual(a: JumpBadgeState | null, b: JumpBadgeState | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.date !== b.date || a.viewingDate !== b.viewingDate || a.receiving !== b.receiving || a.compareHidden !== b.compareHidden) return false;
  if (a.unadjustedDays.length !== b.unadjustedDays.length) return false;
  return a.unadjustedDays.every((day, index) => day === b.unadjustedDays[index]);
}
