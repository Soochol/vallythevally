import type { EtfFlowRankRow } from "../../api/generated/EtfFlowRankRow";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import type { MoveReasonDirection } from "../../api/generated/MoveReasonDirection";
import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { INDEX_SERIES_META } from "../../layout/windows/indexSeries";
import { type Direction, formatPercent } from "../../lib/format";
import { endsWithFinalConsonant } from "../../lib/josa";
import type { SeriesRuntime } from "../index-intraday/intradayData";
import { formatCount, formatEok, formatLevel, pointChangeOf, signedRate, toneOf } from "../market-page/marketFormat";
import { SECTOR_RATE_RANGE } from "../market-page/sectorMap";
import {
  formatMoveReasonPrimary,
  formatMoveReasonSince,
  type MoveReasonPrimaryLine,
} from "../move-reason/moveReasonModel";
import type { HomeStock } from "./homeStocks";
import { rateOffset } from "./swarmLayout";

export type HomeMarketTab = "kospi" | "kosdaq";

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

export const HOME_INDEX_SERIES: readonly IndexSeries[] = Object.freeze(["kospi", "kosdaq"]);
export const HOME_RANKING_LIMIT = 8;
export const HOME_THEME_LIMIT = 8;
export const HOME_NET_BUY_LIMIT = 8;
export const HOME_ETF_LIMIT = 8;
export const HOME_COMMUNITY_LIMIT = 4;
export const HOME_MOVE_REASON_LIMIT = 5;

export type HomeRankingListKind = "tradeAmount" | "gainers" | "losers" | "foreignNetBuy" | "institutionNetBuy";

export type HomeHeroVariant = "full" | "band";

export const heroVariantOf = (signedOut: boolean): HomeHeroVariant => (signedOut ? "full" : "band");

const indexOf = (card: MarketOverviewIndexCard | undefined) => (card?.index.status === "ok" ? card.index.value : null);

export interface HomeIndexFigure {
  readonly id: HomeMarketTab;
  readonly label: string;
  readonly symbol: SymbolCode;
  readonly level: number | null;
  readonly pointChange: number | null;
  readonly changeRate: number | null;
  readonly direction: Direction;
  readonly closes: readonly number[];
  readonly prevClose: number | null;
}

export function buildIndexFigure(
  id: HomeMarketTab,
  card: MarketOverviewIndexCard | undefined,
  runtime: SeriesRuntime | undefined,
): HomeIndexFigure {
  const live = indexOf(card);
  const intraday = runtime?.data ?? null;
  const level = live?.level ?? intraday?.lastPrice ?? null;
  const changeRate = live?.changeRate ?? intraday?.lastPct ?? null;
  const pointChange = live === null ? (intraday?.lastChange ?? null) : pointChangeOf(live.level, live.changeRate);
  return {
    id,
    label: INDEX_SERIES_META[id].name,
    symbol: INDEX_SERIES_META[id].symbol!,
    level,
    pointChange,
    changeRate,
    direction: changeRate === null ? "flat" : toneOf(changeRate),
    closes: (intraday?.points ?? []).map((point) => point.close),
    prevClose: intraday?.base ?? (level !== null && pointChange !== null ? level - pointChange : null),
  };
}

const LINE_PAD_Y = 2;

export interface IndexLine {
  readonly path: string;
  readonly baselineY: number | null;
}

export function buildIndexLine(closes: readonly number[], prevClose: number | null, width: number, height: number): IndexLine | null {
  if (closes.length < 2) return null;
  const values = prevClose === null ? closes : [...closes, prevClose];
  const low = Math.min(...values);
  const high = Math.max(...values);
  const yOf = (value: number): number =>
    high === low ? height / 2 : height - LINE_PAD_Y - ((value - low) / (high - low)) * (height - LINE_PAD_Y * 2);
  const path = closes
    .map((close, index) => `${index === 0 ? "M" : "L"}${((index / (closes.length - 1)) * width).toFixed(1)} ${yOf(close).toFixed(1)}`)
    .join("");
  return { path, baselineY: prevClose === null ? null : yOf(prevClose) };
}

export interface BreadthClause {
  readonly countText: string;
  readonly verbText: string;
  readonly direction: "up" | "down";
}

export function buildBreadthTitle(
  kospiCard: MarketOverviewIndexCard | undefined,
  kosdaqCard: MarketOverviewIndexCard | undefined,
): readonly [BreadthClause, BreadthClause] | null {
  const breadths = [indexOf(kospiCard)?.breadth, indexOf(kosdaqCard)?.breadth];
  let rising = 0;
  let falling = 0;
  for (const breadth of breadths) {
    if (breadth === undefined || breadth.rising === null || breadth.falling === null) return null;
    rising += breadth.rising;
    falling += breadth.falling;
  }
  const up = `${formatCount(rising)}종목`;
  const down = `${formatCount(falling)}종목`;
  return falling >= rising
    ? [
        { countText: down, verbText: "이 내리고", direction: "down" },
        { countText: up, verbText: "이 올랐습니다", direction: "up" },
      ]
    : [
        { countText: up, verbText: "이 오르고", direction: "up" },
        { countText: down, verbText: "이 내렸습니다", direction: "down" },
      ];
}

export interface HomeStat {
  readonly id: "kospiTradeValue" | "kosdaqTradeValue" | "vkospi";
  readonly label: string;
  readonly valueText: string;
  readonly rateText: string | null;
  readonly direction: Direction;
}

export function buildHomeStats(
  kospiCard: MarketOverviewIndexCard | undefined,
  kosdaqCard: MarketOverviewIndexCard | undefined,
): readonly HomeStat[] {
  const kospi = indexOf(kospiCard);
  const kosdaq = indexOf(kosdaqCard);
  const volatility = kospi?.volatility ?? null;
  const tradeValue = (id: HomeStat["id"], label: string, eok: number | undefined): HomeStat => ({
    id,
    label,
    valueText: eok === undefined ? "—" : formatEok(eok),
    rateText: null,
    direction: "flat",
  });
  return [
    tradeValue("kospiTradeValue", "코스피 거래대금", kospi?.tradeValueEok),
    tradeValue("kosdaqTradeValue", "코스닥 거래대금", kosdaq?.tradeValueEok),
    {
      id: "vkospi",
      label: "VKOSPI",
      valueText: volatility === null ? "—" : formatLevel(volatility.level),
      rateText: volatility === null ? null : signedRate(volatility.changeRate),
      direction: volatility === null ? "flat" : toneOf(volatility.changeRate),
    },
  ];
}

const CONCENTRATED_SHARE = 0.3;

export function buildSectorTitle(sectors: readonly MarketOverviewSector[], marketTradeValueEok: number | null): string | null {
  const roots = sectors.filter((sector) => sector.partOf === null && sector.tradeValueEok > 0);
  const largest = roots.toSorted((a, b) => b.tradeValueEok - a.tradeValueEok)[0];
  if (largest === undefined) return null;
  const sectorTotal = roots.reduce((sum, sector) => sum + sector.tradeValueEok, 0);
  const total = marketTradeValueEok !== null && marketTradeValueEok >= largest.tradeValueEok ? marketTradeValueEok : sectorTotal;
  const share = largest.tradeValueEok / total;
  return share >= CONCENTRATED_SHARE
    ? `코스피 거래대금의 ${Math.round(share * 100)}%가 ${largest.name}에 몰렸습니다`
    : `코스피에서 ${largest.name}의 거래대금이 가장 많습니다`;
}

const TILE_MIN_MIX = 46;

export function sectorTileFill(rate: number): string {
  if (rate === 0) return "var(--home-tile-base)";
  const strength = Math.min(1, Math.abs(rate) / SECTOR_RATE_RANGE);
  const mix = Math.round(TILE_MIN_MIX + strength * (100 - TILE_MIN_MIX));
  return `color-mix(in srgb, var(--tile-${rate > 0 ? "up" : "down"}) ${mix}%, var(--home-tile-base))`;
}

export interface SectorTileText {
  readonly fontPx: number;
  readonly padPx: number;
  readonly lines: 0 | 1 | 2 | 3;
}

const TILE_FONT_MIN_PX = 12;
const TILE_FONT_MAX_PX = 52;
const TILE_PAD_MIN_PX = 5;
const TILE_PAD_MAX_PX = 28;
const TILE_TEXT_MIN_WIDTH_PX = 58;
const TILE_TEXT_MIN_HEIGHT_PX = 36;
const TILE_AMOUNT_MIN_SIDE_PX = 200;

const clamp = (low: number, value: number, high: number): number => Math.max(low, Math.min(high, value));

export function sectorTileText(width: number, height: number, name: string): SectorTileText {
  const side = Math.min(width, height);
  const fontPx = clamp(TILE_FONT_MIN_PX, Math.min(side * 0.13, width / (name.length * 1.35)), TILE_FONT_MAX_PX);
  const padPx = clamp(TILE_PAD_MIN_PX, side * 0.08, TILE_PAD_MAX_PX);
  if (width <= TILE_TEXT_MIN_WIDTH_PX || height <= TILE_TEXT_MIN_HEIGHT_PX) return { fontPx, padPx, lines: 0 };
  if (height <= fontPx * 2.4 + padPx * 2) return { fontPx, padPx, lines: 1 };
  return { fontPx, padPx, lines: side > TILE_AMOUNT_MIN_SIDE_PX ? 3 : 2 };
}

const WON_PER_EOK = 100_000_000;

const withAnd = (name: string): string => `${name}${endsWithFinalConsonant(name) ? "과" : "와"}`;

export function buildRankingTitle(rows: readonly RankingRow[]): string | null {
  const top = rows.flatMap((row) => (row.figures.kind === "tradeAmount" ? [{ name: row.name, won: row.figures.tradeAmount }] : [])).slice(0, 2);
  const first = top[0];
  if (first === undefined) return null;
  const second = top[1];
  const names = second === undefined ? first.name : `${withAnd(first.name)} ${second.name}`;
  const eok = Math.round(top.reduce((sum, { won }) => sum + won, 0) / WON_PER_EOK);
  return `${names}에서 ${formatEok(eok)}원이 오갔습니다`;
}

export interface HomeMoveReasonRow {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly direction: MoveReasonDirection;
  readonly rateText: string;
  readonly primary: MoveReasonPrimaryLine;
  readonly since: string;
}

export function buildHomeMoveReasonRows(
  entries: readonly MoveReasonListEntry[],
  limit = HOME_MOVE_REASON_LIMIT,
): readonly HomeMoveReasonRow[] {
  return entries
    .toSorted(
      (a, b) =>
        Math.abs(b.changePct) - Math.abs(a.changePct)
        || a.since - b.since
        || a.symbol.localeCompare(b.symbol),
    )
    .slice(0, limit)
    .map((entry) => ({
      symbol: entry.symbol,
      name: entry.name,
      direction: entry.direction,
      rateText: formatPercent(entry.changePct),
      primary: formatMoveReasonPrimary(entry.primary, entry.direction),
      since: formatMoveReasonSince(entry.since),
    }));
}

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
  limit = HOME_THEME_LIMIT,
): readonly HomeThemeRow[] {
  const sign = direction === "up" ? 1 : -1;
  return themes
    .flatMap((theme) => {
      const rate = theme.summary?.weightedRate ?? null;
      return rate === null || !Number.isFinite(rate) || Math.sign(rate) !== sign ? [] : [{ theme, rate }];
    })
    .toSorted((a, b) => sign * (b.rate - a.rate) || a.theme.id.localeCompare(b.theme.id))
    .slice(0, limit)
    .map(({ theme, rate }) => ({
      id: theme.id,
      name: theme.name,
      rate,
      stocks: theme.members
        .flatMap((member) => stocks.get(member.symbol) ?? [])
        .toSorted((a, b) => b.amountWon - a.amountWon),
    }));
}

export function buildThemeTitle(rows: readonly HomeThemeRow[], direction: ThemeDirection): string | null {
  const top = rows[0];
  if (top === undefined) return null;
  const name = top.name.endsWith("테마") ? top.name : `${top.name} 테마`;
  return `${name}가 ${Math.abs(top.rate).toFixed(1)}%로 가장 많이 ${direction === "up" ? "올랐습니다" : "내렸습니다"}`;
}

export const THEME_ROW_HEIGHT = 58;
const THEME_DOT_MIN_PX = 5;
const THEME_DOT_MAX_PX = 24;
const THEME_SIDE_ROOM_PX = 14;
const THEME_LABEL_GAP_PX = 8;
const THEME_LETTER_PX = 13;
const THEME_LABEL_MIN_WIDTH_PX = 420;
const WIDE_THEME_TICKS: readonly number[] = [-30, -10, -3, 0, 3, 10, 30];
const NARROW_THEME_TICKS: readonly number[] = [-30, 0, 30];

export const themeTicks = (width: number): readonly number[] => (width < THEME_LABEL_MIN_WIDTH_PX ? NARROW_THEME_TICKS : WIDE_THEME_TICKS);

export const themeRateX = (rate: number, width: number): number => width / 2 + rateOffset(rate) * (width / 2 - THEME_SIDE_ROOM_PX);

export interface ThemeDot {
  readonly stock: HomeStock;
  readonly x: number;
  readonly r: number;
}

export interface ThemeStrip {
  readonly dots: readonly ThemeDot[];
  readonly label: { readonly text: string; readonly x: number; readonly anchor: "start" | "end" } | null;
}

export function layoutThemeStrip(stocks: readonly HomeStock[], width: number): ThemeStrip {
  const dots = stocks.map((stock) => ({
    stock,
    x: themeRateX(stock.rate, width),
    r: clamp(THEME_DOT_MIN_PX, Math.sqrt(stock.amountWon / WON_PER_EOK) * 0.5, THEME_DOT_MAX_PX),
  }));
  const lead = dots[0];
  if (lead === undefined || width < THEME_LABEL_MIN_WIDTH_PX) return { dots, label: null };
  const labelWidth = lead.stock.name.length * THEME_LETTER_PX;
  const isFree = (from: number, to: number) =>
    from >= 0 && to <= width && dots.every((dot) => dot === lead || dot.x + dot.r < from || dot.x - dot.r > to);
  const right = lead.x + lead.r + THEME_LABEL_GAP_PX;
  const left = lead.x - lead.r - THEME_LABEL_GAP_PX;
  if (isFree(right, right + labelWidth)) return { dots, label: { text: lead.stock.name, x: right, anchor: "start" } };
  if (isFree(left - labelWidth, left)) return { dots, label: { text: lead.stock.name, x: left, anchor: "end" } };
  const outside = Math.min(...dots.map((dot) => dot.x - dot.r)) - THEME_LABEL_GAP_PX;
  return { dots, label: outside >= labelWidth ? { text: lead.stock.name, x: outside, anchor: "end" } : null };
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

export type HomeNavSection = "flow" | "sectors" | "ranking" | "move-reasons" | "themes" | "investors";

export interface HomeNavItem {
  readonly id: HomeNavSection;
  readonly label: string;
}

const HOME_NAV_ITEMS: readonly HomeNavItem[] = [
  { id: "flow", label: "자금 흐름" },
  { id: "sectors", label: "업종" },
  { id: "ranking", label: "순위" },
  { id: "move-reasons", label: "등락 이유" },
  { id: "themes", label: "테마" },
  { id: "investors", label: "수급·ETF" },
];

const HOME_NAV_SIGNED_OUT_ITEMS: readonly HomeNavItem[] = HOME_NAV_ITEMS.filter((item) => item.id !== "move-reasons");

export const homeNavItems = (signedOut: boolean): readonly HomeNavItem[] => (signedOut ? HOME_NAV_SIGNED_OUT_ITEMS : HOME_NAV_ITEMS);

export interface HomeSectionTop {
  readonly id: HomeNavSection;
  readonly top: number;
}

export function activeHomeSection(
  tops: readonly HomeSectionTop[],
  line: number,
  atEnd: boolean,
): HomeNavSection | null {
  if (atEnd && tops.length > 0 && tops[0]!.top <= line) return tops[tops.length - 1]!.id;
  let active: HomeNavSection | null = null;
  for (const section of tops) {
    if (section.top > line) break;
    active = section.id;
  }
  return active;
}
