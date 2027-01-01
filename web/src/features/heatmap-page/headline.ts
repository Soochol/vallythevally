import type { HeatmapBoardMember } from "../../api/generated/HeatmapBoardMember";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { subject, topic } from "../../lib/josa";

export interface HeadlinePart {
  readonly text: string;
  readonly side?: "up" | "down";
}

interface RatedTheme {
  readonly name: string;
  readonly rate: number;
}

const UNRELATED_STOCK_THEMES: ReadonlySet<string> = new Set(["신규상장"]);
const FEWEST_TOGETHER = 3;

function ratedThemes(themes: readonly HeatmapBoardTheme[]): RatedTheme[] {
  return themes.flatMap((theme) => {
    const rate = theme.summary?.weightedRate ?? null;
    return rate === null ? [] : [{ name: theme.name, rate }];
  });
}

export function rateWithoutStrongest(members: readonly HeatmapBoardMember[]): number | null {
  const strongest = members.reduce<HeatmapBoardMember | null>((best, member) => (best === null || member.changeRate > best.changeRate ? member : best), null);
  const rest = members.filter((member) => member !== strongest);
  const traded = rest.reduce((sum, member) => sum + (member.tradedMillionWon ?? 0), 0);
  if (traded === 0) return null;
  return rest.reduce((sum, member) => sum + member.changeRate * (member.tradedMillionWon ?? 0), 0) / traded;
}

interface JointRise {
  readonly id: string;
  readonly name: string;
  readonly rising: number;
  readonly total: number;
  readonly rate: number;
}

function jointRiseOf(theme: HeatmapBoardTheme): JointRise | null {
  const total = theme.members.length;
  const rising = theme.members.filter((member) => member.changeRate > 0).length;
  const rate = rateWithoutStrongest(theme.members);
  if (UNRELATED_STOCK_THEMES.has(theme.name) || total < FEWEST_TOGETHER || rising * 2 <= total || rate === null || rate <= 0) return null;
  return { id: theme.id, name: theme.name, rising, total, rate };
}

export function strongestJointRise(themes: readonly HeatmapBoardTheme[]): JointRise | null {
  return themes.flatMap((theme) => jointRiseOf(theme) ?? []).reduce<JointRise | null>((best, theme) => (best === null || theme.rate > best.rate ? theme : best), null);
}

const named = (name: string, side: "up" | "down", withParticle: (name: string) => string, predicate: string): HeadlinePart[] => [
  { text: name, side },
  { text: `${withParticle(name).slice(name.length)} ${predicate}` },
];

export function headlineOf(themes: readonly HeatmapBoardTheme[]): HeadlinePart[] | null {
  const together = strongestJointRise(themes);
  if (together !== null) {
    const { name, rising, total } = together;
    return named(name, "up", topic, rising === total ? `${total}종목이 모두 올랐습니다` : `${total}종목 중 ${rising}종목이 함께 올랐습니다`);
  }
  const rated = ratedThemes(themes);
  if (rated.length === 0) return null;
  const weakest = rated.reduce((worst, theme) => (theme.rate <= worst.rate ? theme : worst));
  if (weakest.rate < 0) return named(weakest.name, "down", subject, "가장 많이 내렸습니다");
  const strongest = rated.reduce((best, theme) => (theme.rate > best.rate ? theme : best));
  return strongest.rate > 0 ? named(strongest.name, "up", subject, "가장 많이 올랐습니다") : null;
}
