import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import type { MarketOverviewSectorsCard } from "../../api/generated/MarketOverviewSectorsCard";
import type { Connection } from "../../api/connection";
import { SESSION_LABEL } from "../../lib/marketSession";
import type { SeriesRuntime } from "../index-intraday/intradayData";
import { INDEX_SERIES_META } from "../../layout/windows/indexSeries";
import { SUBJECT_LABEL, type Subject } from "../market-page/cumulativeLines";
import { investorTotals } from "../market-page/investorTotals";
import {
  formatLevel,
  pointChangeOf,
  signedEok,
  signedPoints,
  signedRate,
  toneOf,
} from "../market-page/marketFormat";
import { layoutSectorMap, SECTOR_RATE_RANGE } from "../market-page/sectorMap";
import type { MiniMapTile } from "../phone-ui/types";
import {
  HOME_SECTOR_TILE_LIMIT,
  HOME_SUBJECT_ORDER,
  type HomeConnectionBadge,
  type HomeIndexCardModel,
  type HomeIndexId,
  type HomeMarketContext,
  type HomeSubjectFlowRow,
} from "./types";

const MAX_SPARK_SAMPLES = 24;
const SECTOR_LAYOUT_W = 360;
const SECTOR_LAYOUT_H = 120;

export function sampleSparkline(values: readonly number[], maxPoints = MAX_SPARK_SAMPLES): readonly number[] {
  const finite = values.filter(Number.isFinite);
  if (finite.length <= maxPoints || maxPoints < 2) return finite;
  const sampled: number[] = [];
  const lastIndex = finite.length - 1;
  for (let i = 0; i < maxPoints; i += 1) {
    const sourceIndex = Math.round((i / (maxPoints - 1)) * lastIndex);
    const value = finite[sourceIndex];
    if (value !== undefined) sampled.push(value);
  }
  return sampled;
}

function cachedIndexById(
  cached: readonly HomeIndexCardModel[] | undefined,
  id: HomeIndexId,
): HomeIndexCardModel | undefined {
  return cached?.find((card) => card.id === id);
}

function sparkFromVolatility(level: number, changeRate: number): { readonly spark: readonly number[]; readonly prevClose: number } {
  const denom = 1 + changeRate / 100;
  const prevClose = denom > 0 && Number.isFinite(denom) ? level / denom : level;
  return { spark: [prevClose, level], prevClose };
}

export interface BuildIndexCardsInput {
  readonly kospiCard: MarketOverviewIndexCard | undefined;
  readonly kosdaqCard: MarketOverviewIndexCard | undefined;
  readonly intradaySeries: Readonly<Partial<Record<IndexSeries, SeriesRuntime>>>;
  readonly cached: readonly HomeIndexCardModel[] | undefined;
}

export function buildIndexCards(input: BuildIndexCardsInput): readonly HomeIndexCardModel[] {
  const kospiLive = input.kospiCard?.index.status === "ok" ? input.kospiCard.index.value : null;
  const kosdaqLive = input.kosdaqCard?.index.status === "ok" ? input.kosdaqCard.index.value : null;

  const buildStandard = (
    id: "kospi" | "kosdaq" | "kospi200",
    overview: { readonly level: number; readonly changeRate: number } | null,
  ): HomeIndexCardModel => {
    const meta = INDEX_SERIES_META[id];
    const runtime = input.intradaySeries[id]?.data ?? null;
    const fallback = cachedIndexById(input.cached, id);
    const level = overview?.level ?? runtime?.lastPrice ?? fallback?.level ?? null;
    const changeRate = overview?.changeRate ?? runtime?.lastPct ?? fallback?.changeRate ?? null;
    const spark =
      runtime !== null && runtime.points.length > 0
        ? sampleSparkline(runtime.points.map((point) => point.close), MAX_SPARK_SAMPLES)
        : fallback?.spark ?? [];
    const prevClose = runtime?.base ?? fallback?.prevClose;
    return {
      id,
      symbol: meta.symbol,
      name: meta.name,
      level,
      changeRate,
      direction: changeRate === null ? "flat" : toneOf(changeRate),
      spark,
      prevClose,
    };
  };

  const vkospiFallback = cachedIndexById(input.cached, "vkospi");
  const volatility = kospiLive?.volatility ?? null;
  const vkospiLevel = volatility?.level ?? vkospiFallback?.level ?? null;
  const vkospiRate = volatility?.changeRate ?? vkospiFallback?.changeRate ?? null;
  const vkospiSynthetic =
    volatility !== null ? sparkFromVolatility(volatility.level, volatility.changeRate) : null;
  const vkospiCard: HomeIndexCardModel = {
    id: "vkospi",
    symbol: null,
    name: "VKOSPI",
    level: vkospiLevel,
    changeRate: vkospiRate,
    direction: vkospiRate === null ? "flat" : toneOf(vkospiRate),
    spark: vkospiSynthetic !== null ? vkospiSynthetic.spark : (vkospiFallback?.spark ?? []),
    prevClose: vkospiSynthetic !== null ? vkospiSynthetic.prevClose : vkospiFallback?.prevClose,
  };

  return [
    buildStandard("kospi", kospiLive),
    buildStandard("kosdaq", kosdaqLive),
    buildStandard("kospi200", null),
    vkospiCard,
  ];
}

export function resolveMarketContext(
  kospiCard: MarketOverviewIndexCard | undefined,
  flowCard: MarketOverviewFlowCard | undefined,
  cached: HomeMarketContext | undefined,
): HomeMarketContext {
  const ctx =
    kospiCard?.index.status === "ok"
      ? kospiCard.context
      : flowCard?.investors.status === "ok"
        ? flowCard.context
        : null;
  if (ctx !== null) {
    return {
      receivedAt: ctx.receivedAt,
      phase: ctx.phase,
    };
  }
  if (cached !== undefined) return cached;
  return {
    receivedAt: null,
    phase: null,
  };
}

export function buildSubjectFlowRows(
  kospiCard: MarketOverviewIndexCard | undefined,
  flowCard: MarketOverviewFlowCard | undefined,
  cached: readonly HomeSubjectFlowRow[] | undefined,
): readonly HomeSubjectFlowRow[] {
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
    kospiCard?.investors?.status === "ok" && kospiCard.investors.value !== null
      ? kospiCard.investors.value
      : null;

  const merged: Record<Subject, number | null> = {
    foreign: liveInvestors !== null ? Number(liveInvestors.foreignEok) : totals.foreign,
    institution: liveInvestors !== null ? Number(liveInvestors.institutionEok) : totals.institution,
    individual: liveInvestors !== null ? Number(liveInvestors.individualEok) : totals.individual,
    program: totals.program,
  };

  const cachedBySubject = new Map<Subject, HomeSubjectFlowRow>();
  for (const row of cached ?? []) cachedBySubject.set(row.subject, row);

  return HOME_SUBJECT_ORDER.map((subject) => {
    const liveValue = merged[subject];
    const resolved = liveValue !== null ? liveValue : (cachedBySubject.get(subject)?.valueEok ?? null);
    return {
      subject,
      label: SUBJECT_LABEL[subject],
      valueEok: resolved,
      direction: resolved === null ? "flat" : toneOf(resolved),
    };
  });
}

export function buildSectorTiles(
  sectorsCard: MarketOverviewSectorsCard | undefined,
  cached: readonly MiniMapTile[] | undefined,
): readonly MiniMapTile[] {
  if (sectorsCard?.sectors.status === "ok") {
    const sectors = sectorsCard.sectors.value;
    const byCode = new Map<string, MarketOverviewSector>();
    for (const sector of sectors) byCode.set(sector.code, sector);
    const rects = layoutSectorMap(sectors, SECTOR_LAYOUT_W, SECTOR_LAYOUT_H);
    const tiles: MiniMapTile[] = [];
    for (const rect of rects) {
      if (tiles.length >= HOME_SECTOR_TILE_LIMIT) break;
      const sector = byCode.get(rect.code);
      if (!sector) continue;
      tiles.push({
        id: sector.code,
        label: sector.name,
        sublabel: signedRate(sector.changeRate),
        weight: Math.max(1, sector.tradeValueEok),
        changeRate: sector.changeRate,
        direction: toneOf(sector.changeRate),
      });
    }
    return tiles;
  }
  return cached ?? [];
}

export function resolveConnectionBadge(input: {
  readonly connection: Connection;
  readonly link: KiwoomLinkStatus | null;
  readonly phase: MarketOverviewPhase | null;
}): HomeConnectionBadge {
  if (
    input.link?.state === "disconnected"
    || input.link?.state === "failed"
    || input.link?.state === "noKey"
    || input.connection.socket === "closed"
  ) {
    return { kind: "offline", label: "연결 안 됨" };
  }
  if (input.connection.socket !== "open") {
    return { kind: "delayed", label: "실시간 아님" };
  }
  if (input.connection.status.realtime !== "live") {
    return { kind: "delayed", label: "실시간 아님" };
  }
  if (input.phase === "regular") {
    return { kind: "live", label: SESSION_LABEL.regular };
  }
  if (input.phase === "preMarket") {
    return { kind: "live", label: SESSION_LABEL.preMarket };
  }
  if (input.phase === "closed") {
    return { kind: "delayed", label: SESSION_LABEL.closed };
  }
  if (input.phase === "afterMarket") {
    return { kind: "live", label: SESSION_LABEL.nxtAfter };
  }
  return { kind: "live", label: "연결됨" };
}

export function formatIndexRate(rate: number): string {
  const rounded = Math.round(rate * 100) / 100;
  const arrow = rounded > 0 ? "▲ " : rounded < 0 ? "▼ " : "";
  return `${arrow}${Math.abs(rounded).toFixed(2)}%`;
}

export { formatLevel, pointChangeOf, SECTOR_RATE_RANGE, signedEok, signedPoints, signedRate };
