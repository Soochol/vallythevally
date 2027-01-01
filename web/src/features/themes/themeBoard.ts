import type { HeatmapBoardMember } from "../../api/generated/HeatmapBoardMember";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";

export type ThemeSort = "rate" | "traded";

const LEADER_COUNT = 3;

export interface ThemeRow {
  readonly id: string;
  readonly name: string;
  readonly rate: number | null;
  readonly tradedMillionWon: number;
  readonly leaders: string;
  readonly members: readonly HeatmapBoardMember[];
}

function leadersOf(members: readonly HeatmapBoardMember[], rate: number | null): string {
  const inFront = rate !== null && rate < 0 ? members.toReversed() : members;
  return inFront.slice(0, LEADER_COUNT).map((member) => member.name).join(" · ");
}

function themeRowOf({ id, name, summary, members }: HeatmapBoardTheme): ThemeRow {
  const byRate = members.toSorted((a, b) => b.changeRate - a.changeRate);
  const rate = summary?.weightedRate ?? null;
  return { id, name, rate, tradedMillionWon: summary?.tradedMillionWon ?? 0, leaders: leadersOf(byRate, rate), members: byRate };
}

const SORT_VALUE: Readonly<Record<ThemeSort, (row: ThemeRow) => number>> = {
  rate: (row) => row.rate ?? -Infinity,
  traded: (row) => row.tradedMillionWon,
};

export function themeRowsOf(themes: readonly HeatmapBoardTheme[], sort: ThemeSort): ThemeRow[] {
  const valueOf = SORT_VALUE[sort];
  return themes
    .filter((theme) => theme.members.length > 0)
    .map(themeRowOf)
    .toSorted((a, b) => (valueOf(a) === valueOf(b) ? 0 : valueOf(b) - valueOf(a)));
}
