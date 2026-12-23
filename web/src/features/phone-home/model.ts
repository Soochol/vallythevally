import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Connection } from "../../api/connection";
import { INDEX_SERIES_META } from "../../layout/windows/indexSeries";
import { SESSION_LABEL } from "../../lib/marketSession";
import type { SeriesRuntime } from "../index-intraday/intradayData";
import { formatLevel, toneOf } from "../market-page/marketFormat";
import { HOME_INDEX_SYMBOLS, type HomeConnectionBadge, type HomeIndexCardModel, type HomePrimaryIndexId } from "./types";

const SYMBOL_OF: Readonly<Record<HomePrimaryIndexId, SymbolCode>> = { kospi: HOME_INDEX_SYMBOLS[0], kosdaq: HOME_INDEX_SYMBOLS[1] };

export interface BuildIndexCardsInput {
  readonly kospiCard: MarketOverviewIndexCard | undefined;
  readonly kosdaqCard: MarketOverviewIndexCard | undefined;
  readonly intradaySeries: Readonly<Partial<Record<IndexSeries, SeriesRuntime>>>;
  readonly cached: readonly HomeIndexCardModel[] | undefined;
}

export function buildIndexCards(input: BuildIndexCardsInput): readonly HomeIndexCardModel[] {
  const cardOf = (id: HomePrimaryIndexId, overview: MarketOverviewIndexCard | undefined): HomeIndexCardModel => {
    const live = overview?.index.status === "ok" ? overview.index.value : null;
    const runtime = input.intradaySeries[id]?.data ?? null;
    const saved = input.cached?.find((card) => card.id === id);
    const level = live?.level ?? runtime?.lastPrice ?? saved?.level ?? null;
    const changeRate = live?.changeRate ?? runtime?.lastPct ?? saved?.changeRate ?? null;
    return { id, symbol: SYMBOL_OF[id], name: INDEX_SERIES_META[id].name, level, changeRate, direction: changeRate === null ? "flat" : toneOf(changeRate) };
  };
  return [cardOf("kospi", input.kospiCard), cardOf("kosdaq", input.kosdaqCard)];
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

export { formatLevel };
