import type { Connection } from "../../api/connection";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { INDEX_SERIES_META } from "../../layout/windows/indexSeries";
import type { Direction } from "../../lib/format";
import { KST_OFFSET_SECONDS } from "../../lib/kst";
import type { SeriesRuntime } from "../index-intraday/intradayData";
import { SUBJECT_LABEL, type Subject } from "../market-page/cumulativeLines";
import { investorTotals } from "../market-page/investorTotals";
import { formatEok as formatMarketEok, formatLevel, pointChangeOf, signedRate, toneOf } from "../market-page/marketFormat";
import { resolveConnectionBadge, sampleSparkline } from "../phone-home/model";
import type { HomeConnectionBadge } from "../phone-home/types";
import { type Cell, formatEok as formatWonEok, priceCell, rateCell, signedWonCell } from "../ranking/rankingFormat";

export type HomeMarketTab = "kospi" | "kosdaq";

export interface HomeMarketTabSpec {
  readonly id: HomeMarketTab;
  readonly label: string;
  readonly symbol: SymbolCode;
}

export const HOME_MARKET_TABS: readonly HomeMarketTabSpec[] = Object.freeze([
  { id: "kospi", label: INDEX_SERIES_META.kospi.name, symbol: INDEX_SERIES_META.kospi.symbol! },
  { id: "kosdaq", label: INDEX_SERIES_META.kosdaq.name, symbol: INDEX_SERIES_META.kosdaq.symbol! },
]);

export type HomeRankingTab = "tradeAmount" | "gainers" | "losers" | "whale";

export interface HomeRankingTabSpec {
  readonly id: HomeRankingTab;
  readonly label: string;
}

export const HOME_RANKING_TABS: readonly HomeRankingTabSpec[] = Object.freeze([
  { id: "tradeAmount", label: "거래대금" },
  { id: "gainers", label: "상승" },
  { id: "losers", label: "하락" },
  { id: "whale", label: "고래" },
]);

export type HomeCommunityTab = "popular" | "picks" | "notice";

export interface HomeCommunityTabSpec {
  readonly id: HomeCommunityTab;
  readonly label: string;
  readonly boardPath: string;
  readonly emptyTitle: string;
}

export const HOME_COMMUNITY_TABS: readonly HomeCommunityTabSpec[] = Object.freeze([
  { id: "popular", label: "인기", boardPath: "/board", emptyTitle: "아직 올라온 분석 글이 없습니다" },
  { id: "picks", label: "운영 추천", boardPath: "/board?feed=picks", emptyTitle: "운영 추천 글이 없습니다" },
  { id: "notice", label: "공지", boardPath: "/board?cat=notice", emptyTitle: "등록된 공지가 없습니다" },
]);

export const HOME_INDEX_SERIES: readonly IndexSeries[] = Object.freeze(["kospi", "kosdaq"]);
export const HOME_RANKING_LIMIT = 6;
export const HOME_COMMUNITY_LIMIT = 4;

const INVESTOR_ORDER: readonly Subject[] = Object.freeze(["foreign", "institution", "individual", "program"]);
const KST_WEEKDAYS: readonly string[] = Object.freeze(["일", "월", "화", "수", "목", "금", "토"]);
const SPARK_MAX_POINTS = 24;
const CHART_PAD_X = 4;
const CHART_PAD_Y = 10;

export interface HomeIndexRow {
  readonly kind: "index";
  readonly id: HomeMarketTab;
  readonly label: string;
  readonly symbol: SymbolCode;
  readonly level: number | null;
  readonly pointChange: number | null;
  readonly changeRate: number | null;
  readonly direction: Direction;
  readonly spark: readonly number[];
  readonly prevClose: number | undefined;
}

export interface HomeStatRow {
  readonly kind: "stat";
  readonly id: "vkospi" | "tradeValue";
  readonly label: string;
  readonly valueText: string;
  readonly secondaryText: string;
  readonly direction: Direction;
  readonly hasData: boolean;
}

export type HomeIndexSummaryRow = HomeIndexRow | HomeStatRow;

export interface BuildIndexSummaryInput {
  readonly kospiCard: MarketOverviewIndexCard | undefined;
  readonly kosdaqCard: MarketOverviewIndexCard | undefined;
  readonly intradaySeries: Readonly<Partial<Record<IndexSeries, SeriesRuntime>>>;
}

export function buildIndexSummaryRows(input: BuildIndexSummaryInput): readonly HomeIndexSummaryRow[] {
  const kospiLive = input.kospiCard?.index.status === "ok" ? input.kospiCard.index.value : null;
  const kosdaqLive = input.kosdaqCard?.index.status === "ok" ? input.kosdaqCard.index.value : null;

  const buildMarketRow = (
    id: HomeMarketTab,
    live: { readonly level: number; readonly changeRate: number } | null,
  ): HomeIndexRow => {
    const meta = INDEX_SERIES_META[id];
    const runtime = input.intradaySeries[id]?.data ?? null;
    const level = live?.level ?? runtime?.lastPrice ?? null;
    const changeRate = live?.changeRate ?? runtime?.lastPct ?? null;
    const pointChange =
      live !== null
        ? pointChangeOf(live.level, live.changeRate)
        : runtime !== null
          ? runtime.lastChange
          : null;
    const spark =
      runtime !== null && runtime.points.length > 0
        ? sampleSparkline(
            runtime.points.map((point) => point.close),
            SPARK_MAX_POINTS,
          )
        : [];
    const prevClose = runtime?.base ?? (level !== null && pointChange !== null ? level - pointChange : undefined);
    return {
      kind: "index",
      id,
      label: meta.name,
      symbol: meta.symbol!,
      level,
      pointChange,
      changeRate,
      direction: changeRate === null ? "flat" : toneOf(changeRate),
      spark,
      prevClose,
    };
  };

  const volatility = kospiLive?.volatility ?? null;
  const vkospiRow: HomeStatRow = {
    kind: "stat",
    id: "vkospi",
    label: "VKOSPI",
    valueText: volatility === null ? "—" : formatLevel(volatility.level),
    secondaryText: volatility === null ? "변동성 지수" : signedRate(volatility.changeRate),
    direction: volatility === null ? "flat" : toneOf(volatility.changeRate),
    hasData: volatility !== null,
  };

  const tradeValueRow: HomeStatRow = {
    kind: "stat",
    id: "tradeValue",
    label: "거래대금",
    valueText: kospiLive === null ? "—" : formatMarketEok(kospiLive.tradeValueEok),
    secondaryText: kosdaqLive !== null ? `코스닥 ${formatMarketEok(kosdaqLive.tradeValueEok)}` : "—",
    direction: "flat",
    hasData: kospiLive !== null || kosdaqLive !== null,
  };

  return [
    buildMarketRow("kospi", kospiLive),
    buildMarketRow("kosdaq", kosdaqLive),
    vkospiRow,
    tradeValueRow,
  ];
}

export interface IntradayChartGeometry {
  readonly empty: boolean;
  readonly linePath: string;
  readonly areaPath: string;
  readonly baselineY: number | null;
  readonly endX: number | null;
  readonly endY: number | null;
  readonly min: number | null;
  readonly max: number | null;
}

const EMPTY_CHART_GEOMETRY: IntradayChartGeometry = Object.freeze({
  empty: true,
  linePath: "",
  areaPath: "",
  baselineY: null,
  endX: null,
  endY: null,
  min: null,
  max: null,
});

const fmt = (value: number): string => value.toFixed(1);

export function buildIntradayChartGeometry(
  points: readonly { readonly close: number }[],
  baseClose: number | null | undefined,
  width: number,
  height: number,
): IntradayChartGeometry {
  const usableWidth = Math.max(CHART_PAD_X * 2 + 1, width);
  const usableHeight = Math.max(CHART_PAD_Y * 2 + 1, height);
  const closes = points.map((point) => point.close).filter(Number.isFinite);
  if (closes.length === 0) return EMPTY_CHART_GEOMETRY;

  const hasBase = baseClose !== null && baseClose !== undefined && Number.isFinite(baseClose);
  let min = hasBase ? baseClose : closes[0]!;
  let max = hasBase ? baseClose : closes[0]!;
  for (const value of closes) {
    if (value < min) min = value;
    if (value > max) max = value;
  }

  const innerW = usableWidth - CHART_PAD_X * 2;
  const innerH = usableHeight - CHART_PAD_Y * 2;
  const range = max - min;
  const toY = (value: number): number =>
    range === 0 ? usableHeight / 2 : CHART_PAD_Y + ((max - value) / range) * innerH;

  const coords: readonly { readonly x: number; readonly y: number }[] =
    closes.length === 1
      ? [
          { x: CHART_PAD_X, y: toY(closes[0]!) },
          { x: usableWidth - CHART_PAD_X, y: toY(closes[0]!) },
        ]
      : closes.map((value, index) => ({
          x: CHART_PAD_X + (index / (closes.length - 1)) * innerW,
          y: toY(value),
        }));

  const linePath = coords
    .map((point, index) => `${index === 0 ? "M" : "L"}${fmt(point.x)} ${fmt(point.y)}`)
    .join(" ");
  const bottomY = usableHeight - CHART_PAD_Y;
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  const areaPath = `${linePath} L${fmt(last.x)} ${fmt(bottomY)} L${fmt(first.x)} ${fmt(bottomY)} Z`;

  return {
    empty: false,
    linePath,
    areaPath,
    baselineY: hasBase ? toY(baseClose) : null,
    endX: last.x,
    endY: last.y,
    min,
    max,
  };
}

export interface HomeInvestorRow {
  readonly subject: Subject;
  readonly label: string;
  readonly valueEok: number | null;
  readonly direction: Direction;
}

export interface HomeInvestorSummary {
  readonly rows: readonly HomeInvestorRow[];
  readonly maxAbs: number;
}

export function buildHomeInvestorRows(
  indexCard: MarketOverviewIndexCard | undefined,
  flowCard: MarketOverviewFlowCard | undefined,
): HomeInvestorSummary {
  const latestInvestorDay =
    flowCard?.investors.status === "ok" && flowCard.investors.value.length > 0
      ? flowCard.investors.value.slice(-1)
      : null;
  const latestProgramDay =
    flowCard?.program.status === "ok" && flowCard.program.value.length > 0
      ? flowCard.program.value.slice(-1)
      : null;

  const totals = investorTotals(latestInvestorDay, latestProgramDay);
  const liveInvestors =
    indexCard?.investors?.status === "ok" && indexCard.investors.value !== null
      ? indexCard.investors.value
      : null;

  const merged: Record<Subject, number | null> = {
    foreign: liveInvestors !== null ? Number(liveInvestors.foreignEok) : totals.foreign,
    institution: liveInvestors !== null ? Number(liveInvestors.institutionEok) : totals.institution,
    individual: liveInvestors !== null ? Number(liveInvestors.individualEok) : totals.individual,
    program: totals.program,
  };

  let maxAbs = 0;
  for (const subject of INVESTOR_ORDER) {
    const value = merged[subject];
    if (value !== null && Number.isFinite(value)) {
      maxAbs = Math.max(maxAbs, Math.abs(value));
    }
  }

  const rows = INVESTOR_ORDER.map((subject) => {
    const valueEok = merged[subject];
    return {
      subject,
      label: SUBJECT_LABEL[subject],
      valueEok,
      direction: valueEok === null ? "flat" : toneOf(valueEok),
    };
  });

  return { rows, maxAbs };
}

export interface HomeRankingMetric {
  readonly primary: string;
  readonly secondary: string | null;
  readonly rate: Cell;
}

export function formatHomeRankingMetric(
  tab: Exclude<HomeRankingTab, "whale">,
  row: RankingRow,
): HomeRankingMetric {
  const rate = rateCell(row.changeRate);
  if (tab === "tradeAmount") {
    const tradeAmountText =
      row.figures.kind === "tradeAmount" ? formatWonEok(row.figures.tradeAmount) : priceCell(row.price).text;
    return {
      primary: tradeAmountText,
      secondary: row.price === null ? null : priceCell(row.price).text,
      rate,
    };
  }
  const changeText = row.figures.kind === "movers" ? signedWonCell(row.figures.priceChange).text : null;
  return {
    primary: priceCell(row.price).text,
    secondary: changeText,
    rate,
  };
}

export function formatKstBriefDate(nowMs: number): string {
  const shifted = new Date(nowMs + KST_OFFSET_SECONDS * 1000);
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const weekday = KST_WEEKDAYS[shifted.getUTCDay()] ?? "";
  return `${month}월 ${day}일 (${weekday})`;
}

export interface HomeMarketMeta {
  readonly dateLabel: string;
  readonly sessionBadge: HomeConnectionBadge;
  readonly receivedAt: number | null;
}

export interface ResolveHomeMarketMetaInput {
  readonly nowMs: number;
  readonly selectedCard: MarketOverviewIndexCard | undefined;
  readonly fallbackCard: MarketOverviewIndexCard | undefined;
  readonly connection: Connection;
  readonly link: KiwoomLinkStatus | null;
}

export function resolveHomeMarketMeta(input: ResolveHomeMarketMetaInput): HomeMarketMeta {
  const ctx =
    input.selectedCard?.index.status === "ok"
      ? input.selectedCard.context
      : input.fallbackCard?.index.status === "ok"
        ? input.fallbackCard.context
        : null;
  const phase = ctx?.phase ?? null;
  const receivedAt = ctx?.receivedAt ?? null;
  const sessionBadge = resolveConnectionBadge({
    connection: input.connection,
    link: input.link,
    phase,
  });
  return {
    dateLabel: formatKstBriefDate(input.nowMs),
    sessionBadge,
    receivedAt,
  };
}
