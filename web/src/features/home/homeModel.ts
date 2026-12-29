import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import type { EtfFlowRankRow } from "../../api/generated/EtfFlowRankRow";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { MoveReasonDirection } from "../../api/generated/MoveReasonDirection";
import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatPercent } from "../../lib/format";
import { partner } from "../../lib/josa";
import { formatEok, readableThemeName } from "../market-page/marketFormat";
import {
  formatMoveReasonPrimary,
  formatMoveReasonSince,
  type MoveReasonPrimaryLine,
} from "../move-reason/moveReasonModel";
import type { HomeStock } from "./homeStocks";
import { rateOffset } from "./swarmLayout";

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

export const HOME_RANKING_LIMIT = 8;
export const HOME_THEME_LIMIT = 6;
export const HOME_ETF_LIMIT = 6;
export const HOME_WHALE_LIMIT = 6;
export const HOME_COMMUNITY_LIMIT = 4;
export const HOME_MOVE_REASON_LIMIT = 5;

export type HomeRankingListKind = "tradeAmount" | "gainers" | "losers";

const clamp = (low: number, value: number, high: number): number => Math.max(low, Math.min(high, value));

const WON_PER_EOK = 100_000_000;


export function buildRankingTitle(rows: readonly RankingRow[]): string | null {
  const top = rows.flatMap((row) => (row.figures.kind === "tradeAmount" ? [{ name: row.name, won: row.figures.tradeAmount }] : [])).slice(0, 2);
  const first = top[0];
  if (first === undefined) return null;
  const second = top[1];
  const names = second === undefined ? first.name : `${partner(first.name)} ${second.name}`;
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

export interface ThemeReason {
  readonly code: SymbolCode;
  readonly text: string;
}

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

const BRACKETED_HEAD = /^(?:\[[^\]]*\]\s*)+/;

function reasonBesideName(text: string, name: string): string {
  const body = text.replace(BRACKETED_HEAD, "");
  if (!body.startsWith(name)) return body;
  const rest = body.slice(name.length);
  return /^[,·]\s*\S/.test(rest) ? rest.slice(1).trimStart() : body;
}

export function pickThemeReason(
  stocks: readonly HomeStock[],
  reasons: ReadonlyMap<SymbolCode, MoveReasonListEntry>,
  direction: ThemeDirection,
): ThemeReason | null {
  const sign = direction === "up" ? 1 : -1;
  const found = stocks.flatMap((stock) => {
    const primary = reasons.get(stock.code)?.primary;
    return primary?.kind === "news" && Math.sign(stock.rate) === sign ? [{ stock, primary }] : [];
  });
  const picked = found.find(({ primary }) => primary.disclosure !== true) ?? found[0];
  return picked === undefined ? null : { code: picked.stock.code, text: reasonBesideName(picked.primary.reason, picked.stock.name) };
}

function themeMove(rows: readonly HomeThemeRow[]): string | null {
  const top = rows[0];
  if (top === undefined) return null;
  const readable = readableThemeName(top.name);
  const name = readable.endsWith("테마") ? readable : `${readable} 테마`;
  return `${name}가 ${Math.abs(top.rate).toFixed(1)}%로 가장 많이`;
}

export function buildThemeTitle(rising: readonly HomeThemeRow[], falling: readonly HomeThemeRow[]): string | null {
  const up = themeMove(rising);
  const down = themeMove(falling);
  if (up !== null && down !== null) return `${up} 올랐고, ${down} 내렸습니다`;
  if (up !== null) return `${up} 올랐습니다`;
  return down === null ? null : `${down} 내렸습니다`;
}

export const THEME_ROW_HEIGHT = 72;
export const THEME_MIDDLE_Y = 27;
const THEME_DOT_MIN_PX = 5;
const THEME_DOT_MAX_PX = 24;
const THEME_SIDE_ROOM_PX = 14;
const THEME_LABEL_GAP_PX = 15;
const THEME_LABEL_SPACE_PX = 10;
const THEME_LETTER_PX = 13;
const THEME_LABEL_MIN_WIDTH_PX = 420;
const THEME_REASON_LETTER_PX = 14;
const THEME_REASON_MIN_LETTERS = 6;
const WIDE_THEME_TICKS: readonly number[] = [-30, -10, -3, 0, 3, 10, 30];
const NARROW_THEME_TICKS: readonly number[] = [-30, 0, 30];

export const themeTicks = (width: number): readonly number[] => (width < THEME_LABEL_MIN_WIDTH_PX ? NARROW_THEME_TICKS : WIDE_THEME_TICKS);

export const themeRateX = (rate: number, width: number): number => width / 2 + rateOffset(rate) * (width / 2 - THEME_SIDE_ROOM_PX);

export interface ThemeDot {
  readonly stock: HomeStock;
  readonly x: number;
  readonly r: number;
}

export interface ThemeLabel {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

export interface ThemeReasonLine extends ThemeLabel {
  readonly anchor: "start" | "end";
}

export interface ThemeStrip {
  readonly dots: readonly ThemeDot[];
  readonly labels: readonly ThemeLabel[];
  readonly reason: ThemeReasonLine | null;
}

function placeReason(text: string, label: ThemeLabel, half: number, width: number, direction: ThemeDirection): { readonly line: ThemeReasonLine; readonly from: number; readonly to: number } | null {
  const left = label.x - half - THEME_LABEL_SPACE_PX;
  const right = width - label.x - half - THEME_LABEL_SPACE_PX;
  const wanted = text.length * THEME_REASON_LETTER_PX;
  const [near, far] = direction === "up" ? [left, right] : [right, left];
  const onLeft = (near >= wanted || near >= far) === (direction === "up");
  const letters = Math.floor((onLeft ? left : right) / THEME_REASON_LETTER_PX);
  if (letters < THEME_REASON_MIN_LETTERS) return null;
  const shown = text.length <= letters ? text : `${text.slice(0, letters - 1).trimEnd()}…`;
  const length = shown.length * THEME_REASON_LETTER_PX;
  return onLeft
    ? { line: { text: shown, x: left, y: label.y, anchor: "end" }, from: left - length, to: label.x + half }
    : { line: { text: shown, x: width - right, y: label.y, anchor: "start" }, from: label.x - half, to: width - right + length };
}

export function layoutThemeStrip(stocks: readonly HomeStock[], width: number, direction: ThemeDirection, themeReason: ThemeReason | null = null): ThemeStrip {
  const dots = stocks.map((stock) => ({
    stock,
    x: themeRateX(stock.rate, width),
    r: clamp(THEME_DOT_MIN_PX, Math.sqrt(stock.amountWon / WON_PER_EOK) * 0.5, THEME_DOT_MAX_PX),
  }));
  const lead = dots[0];
  if (lead === undefined) return { dots, labels: [], reason: null };
  const mover = dots.reduce((far, dot) => ((direction === "up" ? dot.stock.rate > far.stock.rate : dot.stock.rate < far.stock.rate) ? dot : far), lead);
  const y = THEME_MIDDLE_Y + Math.max(...dots.map((dot) => dot.r)) + THEME_LABEL_GAP_PX;
  const halfOf = (dot: ThemeDot) => (dot.stock.name.length * THEME_LETTER_PX) / 2;
  const labelOf = (dot: ThemeDot): ThemeLabel => ({ text: dot.stock.name, x: clamp(halfOf(dot), dot.x, width - halfOf(dot)), y });
  const leadLabel = labelOf(lead);
  const moverLabel = labelOf(mover);
  const apart = Math.abs(moverLabel.x - leadLabel.x) >= halfOf(mover) + halfOf(lead) + THEME_LABEL_SPACE_PX;
  const labels = mover !== lead && apart ? [{ dot: lead, label: leadLabel }, { dot: mover, label: moverLabel }] : [{ dot: lead, label: leadLabel }];
  const reasonDot = width < THEME_LABEL_MIN_WIDTH_PX ? undefined : dots.find((dot) => dot.stock.code === themeReason?.code);
  if (reasonDot === undefined || themeReason === null) return { dots, labels: labels.map(({ label }) => label), reason: null };
  const reasonLabel = labelOf(reasonDot);
  const placed = placeReason(themeReason.text, reasonLabel, halfOf(reasonDot), width, direction);
  if (placed === null) return { dots, labels: labels.map(({ label }) => label), reason: null };
  const clear = labels.filter(
    ({ dot, label }) => dot !== reasonDot && (label.x + halfOf(dot) + THEME_LABEL_SPACE_PX <= placed.from || label.x - halfOf(dot) - THEME_LABEL_SPACE_PX >= placed.to),
  );
  return { dots, labels: [reasonLabel, ...clear.map(({ label }) => label)], reason: placed.line };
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

export interface HomeEtfPickRow {
  readonly code: SymbolCode;
  readonly name: string;
  readonly etfCount: number;
  readonly funds: string;
}

const MIN_SHARED_ETFS = 2;

export function buildHomeEtfPickRows(rows: readonly EtfAccumulationRow[], limit = HOME_ETF_LIMIT): readonly HomeEtfPickRow[] {
  return rows
    .filter((row) => row.buyingEtfCount >= MIN_SHARED_ETFS)
    .toSorted((a, b) => b.buyingEtfCount - a.buyingEtfCount)
    .slice(0, limit)
    .map((row) => {
      const first = row.contributors.find(({ kind }) => kind === "added" || kind === "increased");
      return {
        code: row.code,
        name: row.name,
        etfCount: row.buyingEtfCount,
        funds: first === undefined ? "" : `${first.fundName} 외 ${row.buyingEtfCount - 1}개`,
      };
    });
}

export function formatFlowBasis(toDate: string | null, days: number): string {
  const match = toDate === null ? null : /^\d{4}-?(\d{2})-?(\d{2})$/.exec(toDate);
  return match === null ? `최근 ${days}거래일` : `${Number(match[1])}월 ${Number(match[2])}일까지 ${days}거래일`;
}
