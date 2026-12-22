import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { subject } from "../../lib/josa";

export interface HeadlinePart {
  readonly text: string;
  readonly side?: "up" | "down";
}

interface RatedTheme {
  readonly name: string;
  readonly rate: number;
}

function ratedThemes(themes: readonly HeatmapBoardTheme[]): RatedTheme[] {
  return themes.flatMap((theme) => {
    const rate = theme.summary?.weightedRate ?? null;
    return rate === null ? [] : [{ name: theme.name, rate }];
  });
}

function said(name: string, side: "up" | "down", predicate: string): HeadlinePart[] {
  return [{ text: name, side }, { text: `${subject(name).slice(name.length)} ${predicate}` }];
}

export function headlineOf(themes: readonly HeatmapBoardTheme[]): HeadlinePart[] | null {
  const rated = ratedThemes(themes);
  if (rated.length === 0) return null;
  const strongest = rated.reduce((best, theme) => (theme.rate > best.rate ? theme : best));
  const weakest = rated.reduce((worst, theme) => (theme.rate < worst.rate ? theme : worst));
  const rose = strongest.rate > 0;
  const fell = weakest.rate < 0;
  if (rose && fell) return [...said(strongest.name, "up", "가장 많이 올랐고 "), ...said(weakest.name, "down", "가장 많이 내렸습니다")];
  if (rose) return rated.length === 1 ? said(strongest.name, "up", "올랐습니다") : [{ text: "내린 테마 없이 " }, ...said(strongest.name, "up", "가장 많이 올랐습니다")];
  if (fell) return rated.length === 1 ? said(weakest.name, "down", "내렸습니다") : [{ text: "오른 테마 없이 " }, ...said(weakest.name, "down", "가장 많이 내렸습니다")];
  return null;
}
