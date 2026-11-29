import type { HeatmapBoardMember } from "../../api/generated/HeatmapBoardMember";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { SymbolCode } from "../../api/generated/SymbolCode";

export interface OverviewThemeChip {
  id: string;
  name: string;
  weightedRate: number | null;
  symbolCount: number;
}

export interface RankedOverviewChip extends Omit<OverviewThemeChip, "weightedRate"> {
  weightedRate: number;
}

export interface HeatmapOverviewData {
  themeCount: number;
  symbolCount: number;
  rising: number;
  flat: number;
  falling: number;
  tradedMillionWon: number;
  strongest: RankedOverviewChip | null;
  weakest: RankedOverviewChip | null;
  chips: OverviewThemeChip[];
}

function isRankedChip(chip: OverviewThemeChip): chip is RankedOverviewChip {
  return chip.weightedRate !== null;
}

export function summarizeOverview(themes: readonly HeatmapBoardTheme[]): HeatmapOverviewData {
  const uniqueMembers = new Map<SymbolCode, HeatmapBoardMember>();
  for (const theme of themes) {
    for (const member of theme.members) {
      if (!uniqueMembers.has(member.symbol)) uniqueMembers.set(member.symbol, member);
    }
  }

  let rising = 0;
  let flat = 0;
  let falling = 0;
  let tradedMillionWon = 0;
  for (const member of uniqueMembers.values()) {
    if (member.changeRate > 0) rising += 1;
    else if (member.changeRate < 0) falling += 1;
    else flat += 1;
    tradedMillionWon += member.tradedMillionWon ?? 0;
  }

  const chips = themes
    .map((theme, index): { chip: OverviewThemeChip; index: number } => ({
      index,
      chip: {
        id: theme.id,
        name: theme.name,
        weightedRate: theme.summary?.weightedRate ?? null,
        symbolCount: theme.members.length + theme.missing.length,
      },
    }))
    .sort((a, b) => {
      const left = a.chip.weightedRate;
      const right = b.chip.weightedRate;
      if (left === right) return a.index - b.index;
      if (left === null) return 1;
      if (right === null) return -1;
      return right - left || a.index - b.index;
    })
    .map(({ chip }) => chip);

  const ranked = chips.filter(isRankedChip);
  const strongest = ranked[0] ?? null;
  const weakest = ranked.length > 1 ? (ranked[ranked.length - 1] ?? null) : null;

  return {
    themeCount: themes.length,
    symbolCount: uniqueMembers.size,
    rising,
    flat,
    falling,
    tradedMillionWon,
    strongest,
    weakest,
    chips,
  };
}
