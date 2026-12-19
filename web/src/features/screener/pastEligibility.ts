import type { ExcludeKind } from "../../api/generated/ExcludeKind";
import type { KstDate } from "../../api/generated/KstDate";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import type { ScreenerHistoryRefusal } from "../../api/generated/ScreenerHistoryRefusal";
import type { ScreenerHistoryRefusalTarget } from "../../api/generated/ScreenerHistoryRefusalTarget";
import type { ScreenerHistoryRow } from "../../api/generated/ScreenerHistoryRow";
import type { ScreenerHistorySort } from "../../api/generated/ScreenerHistorySort";
import { parseKstDate, formatKstDate } from "../../lib/kstDate";
import { EXCLUDE_LABEL, isBarCondition, isBarKind, isMinutePeriod, KIND_LABEL, type PastDateRange, type PastRangePreset, PERIOD_NAME, RANK_LABEL } from "../../lib/screener";
import type { ScreenDraft } from "../screen-dialog/screenForm";

export const PAST_STATUS_EXCLUDE_REASON = "오늘 지정 상태라 지난 날짜에는 알 수 없습니다";
export const PAST_RANK_REASON = "순위 조건은 지난 날짜에는 실행할 수 없습니다";
export const PAST_QUOTE_REASON = "호가 조건은 지난 날짜에는 실행할 수 없습니다";
export const PAST_WEEKLY_MONTHLY_REASON = "주봉·월봉 조건은 지난 날짜에는 실행할 수 없습니다";
export const PAST_MINUTE_REASON = "분봉 조건은 지난 날짜에는 실행할 수 없습니다";
export const PAST_MARKET_CAP_NOTE = "그날 종가 × 지금 상장주식수 근사";
export const PAST_DEDUPE_NOTE = "같은 종목은 처음 든 날만";
export const PAST_DEDUPE_TOOLTIP = "최근 기간 안에 계속 맞는 동안은 다시 세지 않습니다";

const STATUS_EXCLUDES: ReadonlySet<ExcludeKind> = new Set<ExcludeKind>([
  "managed",
  "investment_caution_alert",
  "investment_warning",
  "investment_danger",
  "investment_caution",
  "short_term_overheated",
  "trading_halted",
]);

export const isPastBlockedExclude = (exclude: ExcludeKind): boolean => STATUS_EXCLUDES.has(exclude);

export interface PastBlock {
  readonly target: ScreenerHistoryRefusalTarget;
  readonly label: string;
  readonly reason: string;
}

export interface PastEligibility {
  readonly blocks: readonly PastBlock[];
  readonly marketCapConditionIndices: ReadonlySet<number>;
  readonly excludeReasons: ReadonlyMap<ExcludeKind, string>;
  readonly conditionReasons: ReadonlyMap<number, string>;
}

function periodBlockReason(period: ScreenPeriod): string | null {
  if (period === "W" || period === "M") return PAST_WEEKLY_MONTHLY_REASON;
  if (isMinutePeriod(period)) return PAST_MINUTE_REASON;
  return null;
}

function checkConditionReason(
  kind: Screen["conditions"][number]["kind"],
  period: ScreenPeriod | null,
): string | null {
  if (kind === "rank") return PAST_RANK_REASON;
  if (kind === "quote_wall" || kind === "quote_totals") return PAST_QUOTE_REASON;
  if (period !== null) return periodBlockReason(period);
  return null;
}

function conditionBlockLabel(index: number, kind: Screen["conditions"][number]["kind"], detail?: string): string {
  return `조건 ${index + 1} (${detail ?? KIND_LABEL[kind]})`;
}

function conditionDetail(
  kind: Screen["conditions"][number]["kind"],
  period: ScreenPeriod | null,
  rankBy?: keyof typeof RANK_LABEL,
): string {
  if (kind === "rank" && rankBy !== undefined) return RANK_LABEL[rankBy];
  if (kind === "quote_wall" || kind === "quote_totals") return KIND_LABEL[kind];
  if (period !== null) return PERIOD_NAME[period];
  return KIND_LABEL[kind];
}

interface EligibilityConditionInfo {
  readonly kind: Screen["conditions"][number]["kind"];
  readonly period: ScreenPeriod | null;
  readonly detail: string;
}

function evaluatePastEligibility<C>(
  exclude: readonly ExcludeKind[],
  conditions: readonly C[],
  inspect: (condition: C) => EligibilityConditionInfo,
): PastEligibility {
  const blocks: PastBlock[] = [];
  const marketCapConditionIndices = new Set<number>();
  const excludeReasons = new Map<ExcludeKind, string>();
  const conditionReasons = new Map<number, string>();

  for (const item of exclude) {
    if (!STATUS_EXCLUDES.has(item)) continue;
    excludeReasons.set(item, PAST_STATUS_EXCLUDE_REASON);
    blocks.push({
      target: { kind: "exclude", exclude: item },
      label: EXCLUDE_LABEL[item],
      reason: PAST_STATUS_EXCLUDE_REASON,
    });
  }

  conditions.forEach((condition, index) => {
    const { kind, period, detail } = inspect(condition);
    if (kind === "market_cap") {
      marketCapConditionIndices.add(index);
      return;
    }
    const reason = checkConditionReason(kind, period);
    if (reason === null) return;
    conditionReasons.set(index, reason);
    blocks.push({
      target: { kind: "condition", index },
      label: conditionBlockLabel(index, kind, detail),
      reason,
    });
  });

  return { blocks, marketCapConditionIndices, excludeReasons, conditionReasons };
}

export function checkPastScreen(screen: Pick<Screen, "exclude" | "conditions">): PastEligibility {
  return evaluatePastEligibility(screen.exclude, screen.conditions, (condition) => {
    const period = isBarCondition(condition) ? condition.period : null;
    const rankBy = condition.kind === "rank" ? condition.by : undefined;
    return { kind: condition.kind, period, detail: conditionDetail(condition.kind, period, rankBy) };
  });
}

export function checkPastDraft(draft: Pick<ScreenDraft, "exclude" | "conditions">): PastEligibility {
  return evaluatePastEligibility(draft.exclude, draft.conditions, (line) => {
    const period = isBarKind(line.kind) ? line.period : null;
    const rankBy = line.kind === "rank" ? line.by : undefined;
    return { kind: line.kind, period, detail: conditionDetail(line.kind, period, rankBy) };
  });
}

export function blocksFromRefusals(
  refused: readonly ScreenerHistoryRefusal[],
  screen: Pick<Screen, "exclude" | "conditions">,
): PastBlock[] {
  return refused.map((entry) => {
    if (entry.target.kind === "exclude") {
      return {
        target: entry.target,
        label: EXCLUDE_LABEL[entry.target.exclude] ?? entry.target.exclude,
        reason: entry.reason,
      };
    }
    const condition = screen.conditions[entry.target.index];
    const label = condition
      ? conditionBlockLabel(entry.target.index, condition.kind)
      : `조건 ${entry.target.index + 1}`;
    return { target: entry.target, label, reason: entry.reason };
  });
}

export type { PastDateRange, PastRangePreset };

const PRESET_MONTHS: Record<PastRangePreset, number> = {
  "6m": 6,
  "1y": 12,
  "2y": 24,
};

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;

export function todayKstDate(nowMs = Date.now()): KstDate {
  return new Date(nowMs + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function shiftCalendarMonths(day: KstDate, deltaMonths: number): KstDate {
  const parts = parseKstDate(day);
  if (!parts) return day;
  const totalMonths = parts.year * 12 + (parts.month - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12 + 1;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  return formatKstDate(targetYear, targetMonth, Math.min(parts.day, maxDay));
}

export function shiftDays(day: KstDate, deltaDays: number): KstDate {
  const parts = parseKstDate(day);
  if (!parts) return day;
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + deltaDays * DAY_MS);
  return formatKstDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

export function minPastStartFor(endDay: KstDate): KstDate {
  const candidate = shiftCalendarMonths(endDay, -24);
  return shiftCalendarMonths(candidate, 24) < endDay ? shiftDays(candidate, 1) : candidate;
}

export function isRangeOverTwoYears(from: KstDate, to: KstDate): boolean {
  return from < minPastStartFor(to);
}

export function defaultPastRange(endDay: KstDate, preset: PastRangePreset = "1y"): PastDateRange {
  const rawFrom = shiftDays(shiftCalendarMonths(endDay, -PRESET_MONTHS[preset]), 1);
  const minStart = minPastStartFor(endDay);
  const clamped = rawFrom < minStart ? minStart : rawFrom > endDay ? endDay : rawFrom;
  return { from: clamped, to: endDay, preset };
}

export function clampPastRange(from: KstDate, to: KstDate): { readonly from: KstDate; readonly to: KstDate } {
  const minStart = minPastStartFor(to);
  if (from > to) return { from: to, to };
  if (from < minStart) return { from: minStart, to };
  return { from, to };
}

export function detectPastPreset(from: KstDate, to: KstDate): PastRangePreset | null {
  for (const preset of ["6m", "1y", "2y"] as const) {
    if (defaultPastRange(to, preset).from === from) return preset;
  }
  return null;
}

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"] as const;

export function formatPastDayHeading(day: KstDate, referenceYear?: string): string {
  const parts = parseKstDate(day);
  if (!parts) return day;
  const dow = WEEKDAY[new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()]!;
  const base = `${parts.month}월 ${parts.day}일 (${dow})`;
  return referenceYear !== undefined && String(parts.year) !== referenceYear ? `${parts.year}년 ${base}` : base;
}

export const pastRowKey = (row: Pick<ScreenerHistoryRow, "symbol" | "day">): string => `${row.symbol}@${row.day}`;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const cmpNullsLast = (a: number | null | undefined, b: number | null | undefined, descending: boolean): number => {
  const aMissing = a === null || a === undefined;
  const bMissing = b === null || b === undefined;
  if (aMissing || bMissing) return Number(aMissing) - Number(bMissing);
  return descending ? b - a : a - b;
};

const tieBreak = (a: ScreenerHistoryRow, b: ScreenerHistoryRow): number =>
  byText(b.day, a.day) || byText(a.symbol, b.symbol);

export function sortPastRows(rows: readonly ScreenerHistoryRow[], sort: ScreenerHistorySort): ScreenerHistoryRow[] {
  const copy = [...rows];
  copy.sort((a, b) => {
    switch (sort) {
      case "day_desc":
        return byText(b.day, a.day) || cmpNullsLast(a.tradedMillionWon, b.tradedMillionWon, true) || byText(a.symbol, b.symbol);
      case "day_asc":
        return byText(a.day, b.day) || cmpNullsLast(a.tradedMillionWon, b.tradedMillionWon, true) || byText(a.symbol, b.symbol);
      case "change_rate_desc":
        return cmpNullsLast(a.changeRate, b.changeRate, true) || tieBreak(a, b);
      case "change_rate_asc":
        return cmpNullsLast(a.changeRate, b.changeRate, false) || tieBreak(a, b);
      case "close_desc":
        return b.close - a.close || tieBreak(a, b);
      case "close_asc":
        return a.close - b.close || tieBreak(a, b);
      case "traded_desc":
        return cmpNullsLast(a.tradedMillionWon, b.tradedMillionWon, true) || tieBreak(a, b);
      case "traded_asc":
        return cmpNullsLast(a.tradedMillionWon, b.tradedMillionWon, false) || tieBreak(a, b);
      case "name_asc":
        return a.name.localeCompare(b.name, "ko") || tieBreak(a, b);
      case "name_desc":
        return b.name.localeCompare(a.name, "ko") || tieBreak(a, b);
    }
  });
  return copy;
}

export interface PastDayGroup {
  readonly day: KstDate;
  readonly rows: readonly ScreenerHistoryRow[];
}

export function groupPastRowsByDay(rows: readonly ScreenerHistoryRow[]): PastDayGroup[] {
  const groups: { day: KstDate; rows: ScreenerHistoryRow[] }[] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && last.day === row.day) last.rows.push(row);
    else groups.push({ day: row.day, rows: [row] });
  }
  return groups;
}
