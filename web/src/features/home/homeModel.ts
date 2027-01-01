import type { EtfFlowRankRow } from "../../api/generated/EtfFlowRankRow";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { HomeStock } from "./homeStocks";

export type HomeCommunityTab = "popular" | "notice";

export interface HomeCommunityTabSpec {
  readonly id: HomeCommunityTab;
  readonly label: string;
  readonly boardPath: string;
  readonly emptyTitle: string;
}

export const HOME_COMMUNITY_TABS: readonly HomeCommunityTabSpec[] = Object.freeze([
  { id: "popular", label: "인기", boardPath: "/board", emptyTitle: "아직 올라온 분석 글이 없습니다" },
  { id: "notice", label: "공지", boardPath: "/board?cat=notice", emptyTitle: "등록된 공지가 없습니다" },
]);

export const HOME_ETF_LIMIT = 6;
export const HOME_COMMUNITY_LIMIT = 4;

export type HomeRankingListKind = "tradeAmount" | "gainers" | "losers";

export type ThemeDirection = "up" | "down";

export interface HomeThemeRow {
  readonly id: string;
  readonly name: string;
  readonly rate: number;
  readonly stocks: readonly HomeStock[];
}

export function buildHomeThemeRows(
  themes: readonly HeatmapBoardTheme[],
  stocks: ReadonlyMap<SymbolCode, HomeStock>,
  direction: ThemeDirection,
): readonly HomeThemeRow[] {
  const sign = direction === "up" ? 1 : -1;
  return themes
    .flatMap((theme) => {
      const rate = theme.summary?.weightedRate ?? null;
      return rate === null || !Number.isFinite(rate) || Math.sign(rate) !== sign ? [] : [{ theme, rate }];
    })
    .toSorted((a, b) => sign * (b.rate - a.rate) || a.theme.id.localeCompare(b.theme.id))
    .map(({ theme, rate }) => ({
      id: theme.id,
      name: theme.name,
      rate,
      stocks: theme.members
        .flatMap((member) => stocks.get(member.symbol) ?? [])
        .toSorted((a, b) => b.amountWon - a.amountWon),
    }));
}

export interface HomeEtfRow {
  readonly code: string;
  readonly name: string;
  readonly flowWon: number;
}

export function buildHomeEtfRows(rows: readonly EtfFlowRankRow[], limit = HOME_ETF_LIMIT): readonly HomeEtfRow[] {
  return rows
    .map((row) => ({ code: row.code, name: row.name, flowWon: row.netFlow5dWon ?? row.netFlowWon }))
    .filter((row) => Number.isFinite(row.flowWon) && row.flowWon > 0)
    .toSorted((a, b) => b.flowWon - a.flowWon)
    .slice(0, limit);
}

export function formatFlowBasis(toDate: string | null, days: number): string {
  const match = toDate === null ? null : /^\d{4}-?(\d{2})-?(\d{2})$/.exec(toDate);
  return match === null ? `최근 ${days}거래일` : `${Number(match[1])}월 ${Number(match[2])}일까지 ${days}거래일`;
}
