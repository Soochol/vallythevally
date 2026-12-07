import {
  aggregateSummary,
  buildCalendarWeeks,
  type CalendarCell,
  type CalendarWeekRow,
  computePeriodRange,
  formatCompactWon,
  formatPct,
  formatPeriodLabel,
  tradePnl,
} from "../journal-page/journalEngine";
import { PATTERN_CONDITIONS, type PatternCondition, type PatternIndex } from "../journal-page/journalPatternConditions";
import { PATTERN_MIN_TRADES } from "../journal-page/journalPatternModel";
import type { JournalPeriod, JournalSummary, JournalTrade } from "../journal-page/journalTypes";
import { aggregateWhere, formatProfitRatio, formatWinRate, WHERE_STYLES } from "../journal-page/journalWhereModel";
import type { PhoneDirection } from "../phone-ui/types";

export interface MeTimeBucket {
  readonly id: string;
  readonly label: string;
  readonly slots: readonly number[];
}

export const ME_TIME_BUCKETS: readonly MeTimeBucket[] = [
  { id: "open", label: "09시", slots: [0, 1, 2] },
  { id: "morning", label: "10–11시", slots: [3] },
  { id: "midday", label: "11–13시", slots: [4] },
  { id: "afternoon", label: "13–14시", slots: [5] },
  { id: "close", label: "15시", slots: [6, 7] },
];

export interface MeCalendarDayCell {
  readonly day: string;
  readonly dayNum: number;
  readonly pnl: number;
  readonly count: number;
  readonly tone: PhoneDirection;
  readonly intensity: number;
  readonly empty: boolean;
}

export interface MeCalendarModel {
  readonly year: number;
  readonly month: number;
  readonly monthLabel: string;
  readonly weeks: readonly (readonly (MeCalendarDayCell | null)[])[];
  readonly winDays: number;
  readonly lossDays: number;
}

export function directionOfNumber(value: number): PhoneDirection {
  if (value > 0) return "up";
  if (value < 0) return "down";
  return "flat";
}

function toPhoneCalendarCell(cell: CalendarCell | null, maxAbs: number): MeCalendarDayCell | null {
  if (cell === null) return null;
  if (cell.count === 0) {
    return {
      day: cell.day,
      dayNum: cell.dayNum,
      pnl: 0,
      count: 0,
      tone: "flat",
      intensity: 0,
      empty: true,
    };
  }
  return {
    day: cell.day,
    dayNum: cell.dayNum,
    pnl: cell.pnl,
    count: cell.count,
    tone: directionOfNumber(cell.pnl),
    intensity: maxAbs > 0 ? Math.min(1, Math.abs(cell.pnl) / maxAbs) : 0,
    empty: false,
  };
}

export function buildMeCalendar(
  anchorDay: string,
  range: readonly [string, string],
  trades: readonly JournalTrade[],
  afterCost: boolean,
): MeCalendarModel {
  const raw = buildCalendarWeeks(anchorDay, range, trades, afterCost);
  const weeks = raw.weeks.map((week: CalendarWeekRow) =>
    week.cells.map((cell) => toPhoneCalendarCell(cell, raw.maxAbs)),
  );
  return {
    year: raw.year,
    month: raw.month,
    monthLabel: `${raw.month}월`,
    weeks,
    winDays: raw.winDays,
    lossDays: raw.lossDays,
  };
}

export interface MeMatrixColumn {
  readonly key: string;
  readonly label: string;
}

export interface MeMatrixCellModel {
  readonly key: string;
  readonly rowId: string;
  readonly rowLabel: string;
  readonly colKey: string;
  readonly colLabel: string;
  readonly count: number;
  readonly winRate: number | null;
  readonly net: number;
  readonly hidden: boolean;
  readonly tone: PhoneDirection;
  readonly intensity: number;
  readonly tradeIds: readonly string[];
}

export interface MeMatrixRowModel {
  readonly id: string;
  readonly label: string;
  readonly cells: readonly MeMatrixCellModel[];
}

export interface MeTimeContextMatrix {
  readonly contextName: string;
  readonly source: "pattern" | "style";
  readonly columns: readonly MeMatrixColumn[];
  readonly rows: readonly MeMatrixRowModel[];
  readonly minTrades: number;
}

const PREFERRED_CONTEXT_IDS = ["vwap", "prog", "align", "pos", "chg"] as const;

function pickPatternCondition(
  trades: readonly JournalTrade[],
  patternIndex: PatternIndex,
): PatternCondition | null {
  if (patternIndex.size === 0) return null;
  for (const preferredId of PREFERRED_CONTEXT_IDS) {
    const condition = PATTERN_CONDITIONS.find((item) => item.id === preferredId);
    if (condition === undefined) continue;
    const measured = trades.some((trade) => patternIndex.get(trade.id)?.has(condition.id) === true);
    if (measured) return condition;
  }
  for (const condition of PATTERN_CONDITIONS) {
    const measured = trades.some((trade) => patternIndex.get(trade.id)?.has(condition.id) === true);
    if (measured) return condition;
  }
  return null;
}

function shortContextLabel(raw: string): string {
  if (raw === "시가↑ · VWAP↑") return "시↑V↑";
  if (raw === "시가↑ · VWAP↓") return "시↑V↓";
  if (raw === "시가↓ · VWAP↑") return "시↓V↑";
  if (raw === "시가↓ · VWAP↓") return "시↓V↓";
  if (raw === "강한 유입") return "강유입";
  if (raw === "단기 정배열") return "단정배";
  if (raw === "수렴·혼조") return "혼조";
  return raw.length > 5 ? raw.slice(0, 5) : raw;
}

function winRateTone(winRate: number | null): { readonly tone: PhoneDirection; readonly intensity: number } {
  if (winRate === null || !Number.isFinite(winRate)) {
    return { tone: "flat", intensity: 0 };
  }
  const delta = winRate - 50;
  if (Math.abs(delta) < 1) {
    return { tone: "flat", intensity: 0.2 };
  }
  return {
    tone: delta > 0 ? "up" : "down",
    intensity: Math.min(1, Math.abs(delta) / 40),
  };
}

export function buildTimeContextMatrix(
  trades: readonly JournalTrade[],
  patternIndex: PatternIndex,
  afterCost: boolean,
): MeTimeContextMatrix {
  const condition = pickPatternCondition(trades, patternIndex);
  const columns: readonly MeMatrixColumn[] =
    condition !== null
      ? condition.bins.map((bin) => ({ key: bin, label: shortContextLabel(bin) }))
      : WHERE_STYLES.map((style) => ({ key: String(style.idx), label: style.name }));

  const colOfTrade = (trade: JournalTrade): string | null => {
    if (condition !== null) {
      return patternIndex.get(trade.id)?.get(condition.id) ?? null;
    }
    return String(trade.styleIdx);
  };

  const rows: MeMatrixRowModel[] = ME_TIME_BUCKETS.map((bucket) => {
    const slotSet = new Set(bucket.slots);
    const rowTrades = trades.filter((trade) => slotSet.has(trade.entrySlot));
    const cells: MeMatrixCellModel[] = columns.map((column) => {
      const matched = rowTrades.filter((trade) => colOfTrade(trade) === column.key);
      const agg = aggregateWhere(matched, afterCost);
      const hidden = agg.n < PATTERN_MIN_TRADES;
      const styled = hidden ? { tone: "flat" as const, intensity: 0 } : winRateTone(agg.wr);
      return {
        key: `${bucket.id}|${column.key}`,
        rowId: bucket.id,
        rowLabel: bucket.label,
        colKey: column.key,
        colLabel: column.label,
        count: agg.n,
        winRate: agg.wr,
        net: agg.net,
        hidden,
        tone: styled.tone,
        intensity: styled.intensity,
        tradeIds: matched.map((trade) => trade.id),
      };
    });
    return { id: bucket.id, label: bucket.label, cells };
  });

  return {
    contextName: condition !== null ? condition.name : "진입 방식",
    source: condition !== null ? "pattern" : "style",
    columns,
    rows,
    minTrades: PATTERN_MIN_TRADES,
  };
}

export type MeJournalFilter =
  | { readonly kind: "none" }
  | { readonly kind: "day"; readonly day: string }
  | { readonly kind: "cell"; readonly key: string; readonly label: string };

export function filterJournalTrades(
  trades: readonly JournalTrade[],
  filter: MeJournalFilter,
  matrix?: MeTimeContextMatrix,
): readonly JournalTrade[] {
  switch (filter.kind) {
    case "none":
      return trades;
    case "day":
      return trades.filter((trade) => trade.exitDay === filter.day);
    case "cell": {
      if (!matrix) return [];
      for (const row of matrix.rows) {
        const matched = row.cells.find((cell) => cell.key === filter.key);
        if (matched !== undefined) {
          const idSet = new Set(matched.tradeIds);
          return trades.filter((trade) => idSet.has(trade.id));
        }
      }
      return [];
    }
  }
}

export interface MeJournalSummaryView {
  readonly range: readonly [string, string];
  readonly periodLabel: string;
  readonly summary: JournalSummary;
  readonly pnlText: string;
  readonly pnlTone: PhoneDirection;
  readonly winRateText: string;
  readonly rrText: string;
  readonly retText: string;
  readonly calendar: MeCalendarModel;
  readonly matrix: MeTimeContextMatrix;
  readonly orderedTrades: readonly JournalTrade[];
}

export function buildMeJournalSummaryView(input: {
  readonly period: JournalPeriod;
  readonly allTrades: readonly JournalTrade[];
  readonly today: string;
  readonly afterCost: boolean;
  readonly patternIndex: PatternIndex;
}): MeJournalSummaryView {
  const range = computePeriodRange(input.period, input.allTrades, input.today);
  const periodTrades = input.allTrades.filter((t) => t.exitDay >= range[0] && t.exitDay <= range[1]);
  const summary = aggregateSummary(periodTrades, input.afterCost);
  const orderedTrades = periodTrades
    .slice()
    .sort((a, b) => (a.exitDay !== b.exitDay ? (a.exitDay < b.exitDay ? 1 : -1) : b.exitOrd - a.exitOrd));
  return {
    range,
    periodLabel: formatPeriodLabel(input.period, range),
    summary,
    pnlText: formatCompactWon(summary.net),
    pnlTone: directionOfNumber(summary.net),
    winRateText: summary.count > 0 ? formatWinRate(summary.winRate) : "—",
    rrText: summary.rr > 0 && Number.isFinite(summary.rr) ? formatProfitRatio(summary.rr) : "—",
    retText: formatPct(summary.retPct, 2),
    calendar: buildMeCalendar(input.period.anchor, range, periodTrades, input.afterCost),
    matrix: buildTimeContextMatrix(periodTrades, input.patternIndex, input.afterCost),
    orderedTrades,
  };
}

export function tradeSummaryAmount(trade: JournalTrade, afterCost: boolean): number {
  return tradePnl(trade, afterCost);
}
