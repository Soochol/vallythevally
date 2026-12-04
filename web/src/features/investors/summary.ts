import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorPeriod } from "../../api/generated/InvestorPeriod";
import { ALL_INVESTOR_COLUMNS, type InvestorFieldKey } from "./columns";

export type SummaryActorKey = "individual" | "foreign" | "institution";

export const PERIOD_DAYS: Readonly<Record<InvestorPeriod, number>> = {
  d5: 5,
  d20: 20,
  d60: 60,
};

export const STREAK_MIN_DAYS = 3;

export interface ActorStreak {
  readonly direction: "buy" | "sell";
  readonly days: number;
}

export interface SummaryActor {
  readonly key: SummaryActorKey;
  readonly label: string;
  readonly total: number;
  readonly ratio: number;
  readonly streak: ActorStreak | null;
}

export interface PeriodSummary {
  readonly requestedDays: number;
  readonly actualDays: number;
  readonly actors: readonly [SummaryActor, SummaryActor, SummaryActor];
}

const SUMMARY_ACTORS: readonly { readonly key: SummaryActorKey; readonly label: string }[] = [
  { key: "individual", label: "개인" },
  { key: "foreign", label: "외국인" },
  { key: "institution", label: "기관계" },
];

export function computeLeadingStreak(
  rowsDesc: readonly InvestorDay[],
  key: InvestorFieldKey,
): ActorStreak | null {
  const first = rowsDesc[0];
  if (!first) return null;
  const firstVal = first[key];
  if (firstVal === 0) return null;
  const positive = firstVal > 0;
  let days = 0;
  for (const row of rowsDesc) {
    const val = row[key];
    if (positive ? val > 0 : val < 0) days += 1;
    else break;
  }
  if (days < STREAK_MIN_DAYS) return null;
  return { direction: positive ? "buy" : "sell", days };
}

export function computeAllLeadingStreaks(
  rowsDesc: readonly InvestorDay[],
): Partial<Record<InvestorFieldKey, ActorStreak>> {
  const streaks: Partial<Record<InvestorFieldKey, ActorStreak>> = {};
  for (const col of ALL_INVESTOR_COLUMNS) {
    if (!col.investorKey) continue;
    const streak = computeLeadingStreak(rowsDesc, col.investorKey);
    if (streak !== null) streaks[col.investorKey] = streak;
  }
  return streaks;
}

export function summarizePeriod(
  rowsDesc: readonly InvestorDay[],
  period: InvestorPeriod,
): PeriodSummary {
  const requestedDays = PERIOD_DAYS[period];
  const slice = rowsDesc.slice(0, requestedDays);
  const rawTotals = SUMMARY_ACTORS.map(({ key }) =>
    slice.reduce((sum, row) => sum + row[key], 0),
  );
  const maxAbs = Math.max(0, ...rawTotals.map((v) => Math.abs(v)));
  const build = (index: 0 | 1 | 2): SummaryActor => {
    const spec = SUMMARY_ACTORS[index]!;
    const total = rawTotals[index]!;
    return {
      key: spec.key,
      label: spec.label,
      total,
      ratio: maxAbs > 0 ? Math.abs(total) / maxAbs : 0,
      streak: computeLeadingStreak(rowsDesc, spec.key),
    };
  };
  return {
    requestedDays,
    actualDays: slice.length,
    actors: [build(0), build(1), build(2)],
  };
}
