import type { ApiRequestError } from "../api/http";
import type { IndicatorAlertHit } from "./indicators/alertJudge";
import type { Bar } from "../api/generated/Bar";
import type { DayHistory } from "../api/generated/DayHistory";
import type { InvestorNetSharesDay } from "../api/generated/InvestorNetSharesDay";
import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import type { ProgramSeriesPage } from "../api/generated/ProgramSeriesPage";
import type { QuoteDepthPage } from "../api/generated/QuoteDepthPage";
import type { QuoteTotalsPage } from "../api/generated/QuoteTotalsPage";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolDaySummary } from "../api/generated/SymbolDaySummary";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { TickCvdPage } from "../api/generated/TickCvdPage";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import type { MicroRange } from "../api/microSeries";
import type { ChartSource } from "../api/savedSource";
import type { MarketSocketLike } from "../feed/marketSocket";
import type { ShownVenue } from "../lib/venue";
import type { ReplayFutureBarsMode } from "../persist/uiState";
import type { ReplayEngine } from "../replay/replayEngine";
import type { ReplaySession } from "../replay/replayModel";
import type { FetchPage } from "./barFeed";
import type { BarInterval } from "./crosshairSync";
import type { OpenPort } from "./indicators/client";
import type { IndicatorCommand } from "./indicators/legendRows";
import type { ValueScrubTarget } from "./indicators/valueScrub";
import type { JumpBadgeState } from "./jumpBadge";
import type { FetchJump } from "./jumpFeed";
import type { QuoteKey, QuoteRange } from "./quotes/feed";
import type { ChartSettings, IndicatorConfig, Panel, PriceReorderPlace } from "./settings";
import type { ThemeTokens } from "./theme";

export function barIndexAtOrAfter(bars: readonly { readonly t: UnixSeconds }[], t: UnixSeconds): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo < bars.length ? lo : -1;
}

export function barIndexAt(bars: readonly { readonly t: UnixSeconds }[], t: UnixSeconds): number {
  const index = barIndexAtOrAfter(bars, t);
  return index >= 0 && bars[index]!.t === t ? index : -1;
}

export function barIndexAfter(bars: readonly { readonly t: UnixSeconds }[], t: UnixSeconds): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo < bars.length ? lo : -1;
}

export interface JumpRequest {
  date: KstDate;
  interval: BarInterval;
  forceMode?: boolean;
}

export interface ChartTickReplayConfig {
  readonly session: ReplaySession;
  readonly engine: ReplayEngine;
  readonly isArchive: boolean;
  readonly futureBars?: ReplayFutureBarsMode;
}

export interface CellView {
  symbol: SymbolCode;
  venue: ShownVenue | null;
  period: Period;
  settings: ChartSettings;
  info: SymbolInfo | undefined;
  previewIndicator?: string | null;
  focusedIndicator?: string | null;
  ghost?: IndicatorConfig | null;
  compareNames?: Readonly<Partial<Record<SymbolCode, string>>>;
  keepDateOnPeriodChange?: boolean;
  regularClosed?: boolean;
  regularCalendarSupported?: boolean;
}

export type HistoryEnd = "intradayYear" | "intraday" | "longer";

/** React가 그리는 칸 상태: 불러오는 중, 오류, 또는 마지막 봉(휴대폰 머리용). */
export type CellStatus =
  | { kind: "loading" }
  | {
      kind: "ready";
      latest: Bar;
      prev: Bar | null;
      isCurrent: boolean;
      pastView?: boolean;
      olderError: ApiRequestError | null;
      olderLoading: boolean;
      refreshError?: ApiRequestError | null;
      historyEnd: HistoryEnd | null;
    }
  | { kind: "error"; error: ApiRequestError };

export type ReadyStatus = Extract<CellStatus, { kind: "ready" }>;

export interface QuotePreviousClose {
  readonly symbol: SymbolCode;
  readonly price: number;
}

export interface HoverBar {
  readonly bar: Bar;
  readonly previousClose: number | null;
}

export type ChartNoticeTone = "info" | "failed";

export interface ControllerDeps {
  readonly lastPriceGlow?: boolean;
  readonly crosshairExitsOnTouchEnd?: boolean;
  cellId?: string;
  tokens: ThemeTokens;
  onStatus: (s: CellStatus) => void;
  fetchPage?: FetchPage;
  fetchJump?: FetchJump;
  fetchDaySummary?: (code: SymbolCode, venue: Venue, signal?: AbortSignal) => Promise<SymbolDaySummary>;
  now?: () => UnixSeconds;
  fetchQuoteTotals?: (key: QuoteKey, range: QuoteRange, signal: AbortSignal) => Promise<QuoteTotalsPage>;
  fetchQuoteDepth?: (key: QuoteKey, range: QuoteRange, signal: AbortSignal) => Promise<QuoteDepthPage>;
  fetchTickCvd?: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<TickCvdPage>;
  fetchProgramSeries?: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<ProgramSeriesPage>;
  fetchInvestorNetShares?: (symbol: SymbolCode, from: KstDate, to: KstDate, signal: AbortSignal) => Promise<DayHistory<InvestorNetSharesDay>>;
  /** 없으면 실시간 없이 조회한 봉만 그린다. */
  socket?: MarketSocketLike;
  indicators?: OpenPort;
  onIndicatorCommand?: (id: string, command: IndicatorCommand, anchor: HTMLElement, field?: string) => void;
  indicatorScrub?: (id: string, field: string) => ValueScrubTarget;
  onIndicatorMerge?: (indicatorId: string, targetPanelId: "price" | Panel["id"]) => void;
  onIndicatorSplit?: (indicatorId: string, insertAt: number) => void;
  onPriceIndicatorReorder?: (indicatorId: string, place: PriceReorderPlace) => void;
  onPanelStretch?: (stretches: Panel["stretch"][]) => void;
  onIndicatorAlerts?: (hits: IndicatorAlertHit[]) => void;
  onCompareRemove?: (code: SymbolCode) => void;
  onCorner?: (corner: { width: number; height: number }) => void;
  onJumpBadge?: (state: JumpBadgeState | null) => void;
  onMatchedDay?: (day: KstDate | null) => void;
  onNotice?: (message: string, tone: ChartNoticeTone) => void;
  onSource?: (source: ChartSource | null) => void;
  onReplayGoCursor?: (visible: boolean) => void;
}

export interface ChartBarsView {
  readonly bars: readonly Bar[];
  readonly hasOlderBars: boolean;
  readonly symbol: SymbolCode | null;
  readonly period: Period | null;
}

export interface ChartViewportSnapshot extends ChartBarsView {
  readonly venue: ShownVenue | null;
  readonly ready: boolean;
  readonly plotRect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly barSpacing: number;
  readonly xToLogical: (plotX: number) => number | null;
  readonly logicalToX: (index: number) => number | null;
}
