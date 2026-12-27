import {
  type AutoscaleInfo,
  HistogramSeries,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  LineStyle,
  type PriceFormat,
  type PriceScaleMargins,
  PriceScaleMode,
  type SeriesType,
  type Time,
} from "lightweight-charts";
import { axisPriceFormat, type AxisGeometry, PANE_LEFT_AXIS_WIDTH } from "../axisFormat";
import type { Bar } from "../../api/generated/Bar";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { FeedProgramRow } from "../../api/generated/FeedProgramRow";
import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { FinancialDetailRow } from "../financials";
import type { Period } from "../../api/generated/Period";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { QuoteTotalPoint } from "../../api/generated/QuoteTotalPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { plainReason } from "../../lib/customCondition";
import { formatPrice, formatVolume } from "../../lib/format";
import { copyDisplayBars, displayBarAt, displayLength, type History } from "../barFeed";
import { TrackedValues } from "../legendShapes";
import type { QuoteView } from "../quotes/feed";
import { barOpacityOf, ichimokuStyleOf, overlayHeightOf, volumeOverlayMargins, type IndicatorConfig, type Panel } from "../settings";
import { INDICATOR_DIM_MIX, indicatorColorValue, mixOpaqueHex, resolvePartColor, SERIES_DIM_MIX, type ThemeTokens, withAlpha } from "../theme";
import type { VolumeFormingGhost } from "../tickReplayOverlay";
import { toChartTime } from "../../lib/time";
import type { MagnetCandidate, MagnetSource } from "../drawings/magnet";
import type { DrawingTarget } from "../drawings/panelTarget";
import { AlertJudge, type IndicatorAlertHit, type JudgedSeries } from "./alertJudge";
import type { IndicatorPort, OpenPort } from "./client";
import type { PaneBounds } from "./legendRows";
import { applyToPoints, changesOnlyTail, DrawQueue, pointAtTime } from "./drawQueue";
import { FinancialIndicatorStore } from "./financialFamily";
import { addBaselineOverlay, type BaselineOverlaySeries } from "./baselineOverlay";
import { addIchimokuCloud, buildIchimokuCloudPoints, ichimokuLineOpacities, ichimokuLineWidth, ichimokuPalette, ichimokuSwatchColor, type IchimokuCloudSeries } from "./ichimokuCloud";
import { isAnchoredVwap, isDashedIndicatorColor, isFinancial, isFinancialBar, isFlow, isForeignBrokerFlow, isInvestorFlow, isMicro, isMicroFeed, isProPriceOverlay, isProgramFlow, isFreshWall, isQuoteDepth, isQuoteRatio, isQuoteTotals, isNetQuoteTotals, isViewedFlow, isTapeVelocity, isTechnical, isTickCvd, isVolumeProfile, type PlotLineId as LineId, type QuoteRatioSpec, type QuoteTotalsSpec, type TapeVelocitySpec, isBarLine, partColor, placementsOf, specLines, specName, nameParts, type NameToken, usesQuoteTotalsFeed, opensAsCode } from "./kinds";
import { activeVolumeProfileSummary, type LogicalIndexRange } from "./volumeProfile";
import { drawsBesideLines, isCustom, type CustomView } from "./custom";
import { type ChartMaterial, familyOf, type FinancialMaterial, type ForeignBrokerMaterial, type InvestorMaterial, type ProgramMaterial, type QuoteMaterial, type TapeMaterial, type TierMaterial, type MaterialColumns, type MaterialFamily, materialsOf, materialsUsedBy, type MaterialValues, isFeedMaterial, readCodes, readsFeeds } from "./materials";
import type { MaterialFeedDeps, MaterialFeeds } from "./materialFeeds";
import type { CustomExtras } from "./customExtras";
import type { SeriesKey } from "../../api/bars";
import { cloudLineIds, CUSTOM_AREA_ALPHA, CUSTOM_PRICE_PANE_MARGINS, customAxisUnit, customBarColor, customLegendColor, customPaint, customScaleId, customStroke, formatCustom, customZeroPair, drawsBySign, hasOwnScale, isInCustomZeroPair, offPriceScale, samePaint, shapeKey, toneColor, type CustomPaint } from "./customDraw";
import { lineShape } from "./customResolve";
import { baselineLineWidth, effectiveBarOpacity, isLineOscillator, THIN_TOTALS_LINE_WIDTH } from "./flowLook";
import { VolumeProfileOverlay, type VolumeProfileLayer } from "./volumeProfilePrimitive";
import { InvestorFlowController, type InvestorFamilyDeps, type InvestorTarget } from "./investorFamily";
import { type MicroFamilyDeps, MicroIndicatorController, tickCvdLineValue } from "./microFamily";
import type { MicroTarget } from "./microSeries";
import { tapeMetricValue } from "./tapeVelocity";
import { signedExtent, type ZeroAlignedRanges, zeroAlignedRanges } from "./zeroAlignedRanges";
import { GhostLines, type GhostSource } from "./ghostLines";
import { addOverlayLine, type OverlayPoint, type OverlaySeries } from "./overlayLine";
import type { BarTuple, EngineErrorKind, EngineResult, FromWorker, LineInfo, OutputId, Point, ScriptInputs } from "./protocol";
import { type QuoteFamilyDeps, QuoteIndicatorController, type QuoteTarget } from "./quoteFamily";
import { quoteRatioValue, netQuoteTotal, quoteTotalValue } from "./quoteTotals";
import {
  anchoredVwapLinePoints,
  columnsOf,
  computeAnchoredVwapForBars,
  engineRequest,
  firstAtOrAfter,
  isPlainVolume,
  type OutputPoints,
  ReplayFutureIndicators,
  type ReplayFutureIndicatorState,
  transferOf,
  usesWorker,
  volumePoint,
} from "./replayFuture";
import { priceScaleIdFor, type ResolvedAxisSlot, type ResolvedScale, resolvePanelScales, scaleDomainOf } from "./scales";
import { syncHistoryOp } from "./sync";

export type { ReplayFutureIndicatorState };

type Status = { kind: "pending" } | { kind: "ready" } | { kind: "hidden" } | { kind: "error"; error: EngineErrorKind; message: string };

type Kind = IndicatorConfig["spec"]["kind"];

const isNetArea = (config: IndicatorConfig, id: LineId): boolean =>
  isNetQuoteTotals(config.spec) || id === "flowCum" || id === "foreignBrokerCum";

interface BaselineStyle {
  readonly baseValue: number;
  readonly top: string;
  readonly bottom: string;
}

type Plot =
  | { overlay: true; baseline?: undefined; series: OverlaySeries }
  | { overlay: true; baseline: BaselineStyle; series: BaselineOverlaySeries }
  | { overlay: false; series: ISeriesApi<"Histogram"> };

type Line = Plot & {
  priceOverlay: boolean;
  id: LineId;
  shape: CustomView;
  paint?: CustomPaint;
  shift: number;
  barOpacity: number;
  points: Point[];
  futurePoints: Point[];
  volumeGhost?: VolumeFormingGhost;
  drawnLastT: UnixSeconds | null;
  guides: IPriceLine[];
  legendValues: TrackedValues;
  legendDirty: boolean;
  legendHasGap: boolean;
};

interface Shown {
  config: IndicatorConfig;
  gen: number;
  status: Status;
  lines: Line[];
  outputs?: OutputPoints[];
  cloud?: IchimokuCloudSeries;
}

export interface LegendValue {
  text: string;
  color: string;
}

export interface IndicatorPanelInfo {
  index: number;
  count: number;
  collapsed?: boolean;
  panelId?: string;
  slotIndex?: number;
  memberCount?: number;
  axisSlot?: ResolvedAxisSlot;
  axisExplicit?: boolean;
}

export interface IndicatorRowGroup {
  readonly key: string;
  readonly label: string;
  readonly token: string;
}

export interface IndicatorRow {
  id: string;
  name: string;
  tokens?: readonly NameToken[];
  color: string;
  values: LegendValue[];
  state: "ok" | "pending" | "hidden" | EngineErrorKind;
  reason?: string;
  detail?: { status: string; summary: string; rows: readonly FinancialDetailRow[]; reports: readonly FinancialReport[] };
  panel: IndicatorPanelInfo | null;
  draggable?: boolean;
  code?: boolean;
  group?: IndicatorRowGroup;
}

export interface FinancialReport { readonly label: string; readonly rows: readonly FinancialDetailRow[] }

export type PriceLegendValues = Pick<IndicatorRow, "id"> & { slots: readonly (readonly IndicatorRow["values"][number]["text"][])[] };

export interface LayerHost {
  chart: IChartApi;
  tokens(): ThemeTokens;
  isIndex(): boolean;
  isPercentScale?(): boolean;
  period(): Period;
  regularHoursOnly?(): boolean;
  alertHits?(hits: IndicatorAlertHit[]): void;
  candlesOnTop?(): boolean;
  scalePriceOnly?(): boolean;
  priceAxisGeometry?(): AxisGeometry;
  requestFrame(): void;
  axisFormatted(pane: ReturnType<IChartApi["panes"]>[number]): void;
  axisCoordinates(pane: ReturnType<IChartApi["panes"]>[number]): number[];
  axisFailed(pane: ReturnType<IChartApi["panes"]>[number], error: unknown): void;
  seriesKey?(period: Period): SeriesKey | null;
  paintBars?(colors: ReadonlyMap<UnixSeconds, string>): void;
  /** 시리즈에 그리는 동안 보이는 범위 변경으로 과거 페이지를 받지 않게 한다(주 시리즈의 setData와 같은 가드). */
  guard(draw: () => void): void;
  preserve?(draw: () => void): void;
}

const GUIDES: Partial<Record<Kind, number[]>> = {
  rsi: [70, 30],
  stochSlow: [80, 20],
  foreignFlow: [0],
  institutionFlow: [0],
  programFlow: [0],
  foreignBrokerFlow: [0],
  quoteRatio: [1],
};

const isZeroAligned = (config: IndicatorConfig, id: LineId): boolean => isCustom(config.spec) ? isInCustomZeroPair(config, id) : isLineOscillator(config) && id !== "programShare";

function fillsBaseline(config: IndicatorConfig): boolean {
  if (isViewedFlow(config.spec) || isQuoteRatio(config.spec)) return config.spec.view === "area";
  return !isQuoteTotals(config.spec) || config.spec.view === "net";
}

const lastValues = (columns: MaterialColumns): MaterialValues =>
  Object.fromEntries(Object.entries(columns).map(([name, column]) => [name, column.at(-1) ?? Number.NaN]));

const firstChange = (before: Float64Array | undefined, after: Float64Array): number =>
  before?.length === after.length ? after.findIndex((value, i) => !Object.is(value, before[i])) : 0;

const tuple = (b: Bar): BarTuple => [b.t, b.o, b.h, b.l, b.c, b.v, b.a ?? Number.NaN];

const sameLineIds = (a: readonly LineId[], b: readonly LineId[]) => a.length === b.length && a.every((id, i) => id === b[i]);
const sameComputation = (prev: IndicatorConfig["spec"], next: IndicatorConfig["spec"]): boolean =>
  isCustom(next)
    ? isCustom(prev) && prev.indicatorId === next.indicatorId
    : isTechnical(next) && prev.kind === next.kind && sameLineIds(specLines(prev), specLines(next));
const recomputesInPlace = (shown: Shown, next: IndicatorConfig): boolean =>
  shown.lines.length > 0
  && shown.config.visible
  && next.visible
  && sameComputation(shown.config.spec, next.spec);
const isVolumeOverPrice = (config: IndicatorConfig) => config.panel === "price" && config.spec.kind === "volume";
const isOverlay = (config: IndicatorConfig, id: LineId) => config.panel === "price" && lineShape(config, id) !== "bar" && !isVolumeOverPrice(config) && !offPriceScale(config, id);
const isSecondaryOverlayLine = (config: IndicatorConfig, id: LineId): boolean =>
  id === "programShare" ||
  id === "tapeStrength" ||
  hasOwnScale(config, id) ||
  (isBarLine(id) && isLineOscillator(config));
const EXCLUDE_AUTOSCALE = () => null;
const autoscaleFromZero = (autoscale: () => AutoscaleInfo | null): AutoscaleInfo | null => {
  const info = autoscale();
  if (!info?.priceRange) return info;
  return { ...info, priceRange: { minValue: Math.min(0, info.priceRange.minValue), maxValue: info.priceRange.maxValue } };
};
type OrderedSeries = Pick<ISeriesApi<SeriesType, Time>, "seriesOrder" | "setSeriesOrder">;

function isQuoteHistoryTail(prev: readonly Bar[], next: History, bar: Bar): boolean {
  const nextLen = displayLength(next);
  if (displayBarAt(next, nextLen - 1) !== bar) return false;
  const kept = nextLen - 1;
  if (kept !== prev.length && !(kept === prev.length - 1 && prev[kept]?.t === bar.t)) return false;
  for (let i = 0; i < kept; i++) if (displayBarAt(next, i)?.t !== prev[i]?.t) return false;
  return true;
}

type UnexplainedError = Exclude<EngineErrorKind, "refused">;
const ERROR_TEXT: Record<UnexplainedError, string> = { spec: "설정 오류", calc: "계산 오류" };
export const indicatorErrorText = (kind: UnexplainedError) => ERROR_TEXT[kind];

export class IndicatorLayer {
  private readonly port: IndicatorPort;
  private feeds: MaterialFeeds | null = null;
  private feedsLoading = false;
  private replayCursor: number | null = null;
  private extras: CustomExtras | null = null;
  private extrasLoading = false;
  private disposed = false;
  private readonly replayFuture: ReplayFutureIndicators<Line, Shown>;
  private readonly shown = new Map<string, Shown>();
  private readonly panelAnchors = new Map<string, OverlaySeries>();
  private readonly queue = new DrawQueue<Line>();
  private readonly ghost: GhostLines;
  private previewId: string | null = null;
  private focusId: string | null = null;
  private configs: IndicatorConfig[] = [];
  private panels: Panel[] = [];
  private panelScales = new Map<string, Map<string, ResolvedScale>>();
  private panelTopMargins: ReadonlyMap<Panel["id"], number> = new Map();
  private gen = 0;
  private materialsSent: MaterialColumns = {};
  private history: History | null = null;
  private display: Bar[] = [];
  private readonly allTimes = new Set<UnixSeconds>();
  private timesDirty = true;
  private committedT: UnixSeconds | null = null;
  private broken = false;
  private viTimes: readonly UnixSeconds[] = [];
  private readonly financialStore = new FinancialIndicatorStore();
  private readonly alerts = new AlertJudge();
  private readonly quotes: QuoteIndicatorController;
  private readonly micro: MicroIndicatorController;
  private readonly investors: InvestorFlowController;
  private readonly volumeProfile: VolumeProfileOverlay;
  private volumeProfileDirty = false;
  private lastVisibleBounds: string | null = null;
  private mainSeries: ISeriesApi<SeriesType, Time> | null = null;

  private readonly onVisibleRangeChange = (): void => {
    if (!this.configs.some((c) => c.visible && isVolumeProfile(c.spec))) return;
    const range = this.visibleLogicalRange();
    const bounds = range === null || this.display.length === 0
      ? "all"
      : `${Math.max(0, Math.floor(range.from))}:${Math.min(this.display.length - 1, Math.ceil(range.to))}`;
    if (bounds === this.lastVisibleBounds) return;
    this.lastVisibleBounds = bounds;
    this.host.requestFrame();
  };

  attachMainSeries(series: ISeriesApi<SeriesType, Time>): void {
    if (this.mainSeries !== series) {
      this.mainSeries?.detachPrimitive(this.volumeProfile);
      this.mainSeries = series;
      series.attachPrimitive(this.volumeProfile);
    }
    this.quotes.attachMainSeries(series);
    this.syncPriceOrder();
  }

  detachMainSeries(series: ISeriesApi<SeriesType, Time>): void {
    if (this.mainSeries === series) {
      series.detachPrimitive(this.volumeProfile);
      this.extras?.clear();
      this.mainSeries = null;
    }
    this.quotes.detachMainSeries(series);
  }

  syncPriceOrder(): void {
    if (!this.mainSeries) return;
    const background: OrderedSeries[] = this.extras?.priceSeries() ?? [];
    const overlays: OrderedSeries[] = [];
    for (const config of this.configs) {
      if (config.panel !== "price") continue;
      const s = this.shown.get(config.id);
      if (!s) continue;
      if (s.cloud) background.push(s.cloud);
      for (const line of s.lines) {
        if (isVolumeOverPrice(config) && line.id === "volume") background.push(line.series);
        else overlays.push(line.series);
      }
    }
    const ordered: OrderedSeries[] = this.host.candlesOnTop?.()
      ? [...background, ...overlays, this.mainSeries]
      : [...background, this.mainSeries, ...overlays];
    ordered.forEach((series, idx) => {
      if (series.seriesOrder() !== idx) series.setSeriesOrder(idx);
    });
  }

  syncPriceScale(): void {
    const autoscaleInfoProvider = this.host.scalePriceOnly?.() ? EXCLUDE_AUTOSCALE : undefined;
    for (const s of this.shown.values()) {
      if (s.config.panel !== "price" || isVolumeOverPrice(s.config)) continue;
      for (const line of s.lines) {
        if (line.priceOverlay) line.series.applyOptions({ autoscaleInfoProvider });
      }
      if (s.cloud) s.cloud.applyOptions({ autoscaleInfoProvider });
    }
  }

  setQuoteTarget(target: QuoteTarget | null, sync = true): void {
    this.quotes.setTarget(target, sync);
  }

  setMicroTarget(target: MicroTarget | null, sync = true): void {
    this.micro.setTarget(target, sync);
  }

  setInvestorTarget(target: InvestorTarget | null, sync = true): void {
    this.investors.setTarget(target, sync);
  }

  setMicroLive(enabled: boolean): void {
    this.micro.setLiveEnabled(enabled);
  }

  setActive(active: boolean): void {
    this.quotes.setActive(active);
  }

  setReplayCursor(cursorMs: number | null): void {
    this.quotes.setReplayCursor(cursorMs);
    this.replayCursor = cursorMs === null ? null : cursorMs / 1000;
    this.feeds?.flush();
  }

  setReplayFuture(state: ReplayFutureIndicatorState | null): void {
    this.replayFuture.setState(state);
  }

  applyLiveTrade(symbol: SymbolCode, tick: FeedTrade): boolean {
    return this.micro.applyLiveTrade(symbol, tick);
  }

  applyLiveTrades(symbol: SymbolCode, ticks: readonly FeedTrade[]): boolean {
    return this.micro.applyLiveTrades(symbol, ticks);
  }

  applyLiveProgram(symbol: SymbolCode, row: FeedProgramRow): boolean {
    return this.micro.applyLiveProgram(symbol, row);
  }

  applyLiveBrokers(symbol: SymbolCode, snapshot: FeedBrokers): boolean {
    return this.micro.applyLiveBrokers(symbol, snapshot);
  }

  setQuoteTotals(view: QuoteView<QuoteTotalPoint> | null, from: UnixSeconds | null = null): void {
    this.quotes.setTotalsOverride(view);
    this.applyQuoteTotalsUpdate(from);
    this.syncMaterials("quote");
  }

  setQuoteDepths(views: ReadonlyMap<IndicatorConfig["id"], QuoteView<QuoteDepthPoint>>): void {
    this.quotes.setDepthOverrides(views);
    this.applyQuoteDepthUpdate();
  }

  setFinancials(page: FinancialsPage | null, message?: string): void {
    this.financialStore.update(page, message);
    this.timesDirty = true;
    this.host.guard(() => {
      for (const s of this.shown.values()) if (isFinancial(s.config.spec)) {
        s.status = { kind: s.config.visible ? "ready" : "hidden" };
        this.drawFinancial(s);
      }
    });
    this.syncMaterials("financial");
    this.host.requestFrame();
  }

  setViTimes(times: readonly UnixSeconds[]): void {
    if (times.length === this.viTimes.length && times.every((t, i) => t === this.viTimes[i])) return;
    this.viTimes = [...times];
    this.syncMaterials("vi");
    let hasViAvwap = false;
    for (const s of this.shown.values()) {
      if (isAnchoredVwap(s.config.spec) && s.config.spec.anchorPreset === "vi") {
        hasViAvwap = true;
        break;
      }
    }
    if (!hasViAvwap) return;
    this.timesDirty = true;
    this.host.guard(() => {
      for (const s of this.shown.values()) {
        if (isAnchoredVwap(s.config.spec) && s.config.spec.anchorPreset === "vi") {
          this.syncProIndicator(s);
        }
      }
    });
    this.host.requestFrame();
  }

  constructor(
    private readonly host: LayerHost,
    open: OpenPort,
    quoteDeps?: QuoteFamilyDeps,
    microDeps?: MicroFamilyDeps,
    investorDeps?: InvestorFamilyDeps,
    private readonly materialDeps?: MaterialFeedDeps,
  ) {
    this.ghost = new GhostLines(host.chart);
    this.port = open({ message: (m) => this.onMessage(m), broken: () => this.onBroken() });
    this.replayFuture = new ReplayFutureIndicators<Line, Shown>({
      openPort: open,
      period: () => this.host.period(),
      tokens: () => this.host.tokens(),
      viTimes: () => this.viTimes,
      isBroken: () => this.broken,
      materialsOf: (names, bars) => this.materialColumns(names, bars),
      framesOf: (configs) => this.feeds?.frames(configs) ?? {},
      configs: () => this.configs,
      shownEntries: () => this.shown.values(),
      shownById: (id) => this.shown.get(id),
      guard: (draw) => this.host.guard(draw),
      redrawLine: (line) => {
        this.queue.forget(line);
        this.draw(line, line.points);
      },
      redrawCloud: (shown) => {
        if (shown.cloud) this.drawCloud(shown);
      },
      restyleAll: () => {
        for (const s of this.shown.values()) this.styleLines(s);
      },
      requestFrame: () => this.host.requestFrame(),
    });
    this.quotes = new QuoteIndicatorController(
      {
        bars: () => this.display,
        tokens: () => this.host.tokens(),
        configs: () => this.configs,
        period: () => this.host.period(),
        onTotalsChanged: (_view, from) => {
          this.applyQuoteTotalsUpdate(from);
          this.syncMaterials("quote");
        },
        onDepthChanged: () => this.applyQuoteDepthUpdate(),
      },
      quoteDeps,
    );
    this.micro = new MicroIndicatorController(
      {
        bars: () => this.display,
        tokens: () => this.host.tokens(),
        configs: () => this.configs,
        regularHoursOnly: () => this.host.regularHoursOnly?.() ?? false,
        onTickCvdChanged: (from) => {
          this.applyTickCvdUpdate(from);
          this.syncMaterials("tier");
        },
        onProgramChanged: () => {
          this.applyProgramUpdate();
          this.syncMaterials("program");
        },
        onTapeVelocityChanged: (from) => {
          this.applyTapeVelocityUpdate(from);
          this.syncMaterials("tape");
        },
        onForeignBrokerChanged: () => {
          this.applyForeignBrokerUpdate();
          this.syncMaterials("foreignBroker");
        },
      },
      microDeps,
    );
    this.investors = new InvestorFlowController(
      {
        bars: () => this.display,
        tokens: () => this.host.tokens(),
        configs: () => this.configs,
        onInvestorChanged: () => {
          this.applyInvestorUpdate();
          this.syncMaterials("investor");
        },
      },
      investorDeps,
    );
    this.volumeProfile = new VolumeProfileOverlay({
      bars: () => this.display,
      tokens: () => this.host.tokens(),
      period: () => this.host.period(),
      layers: () => this.volumeProfileLayers(),
    });
    this.host.chart.timeScale?.()?.subscribeVisibleLogicalRangeChange?.(this.onVisibleRangeChange);
  }

  private applyTickCvdUpdate(from: UnixSeconds | null): void {
    for (const s of this.shown.values()) if (isTickCvd(s.config.spec)) {
      this.updateTickCvdStatus(s);
      if (s.config.visible) this.syncTickCvd(s, from);
    }
    this.host.requestFrame();
  }

  private applyProgramUpdate(): void {
    for (const s of this.shown.values()) if (isProgramFlow(s.config.spec)) {
      this.updateProgramStatus(s);
      if (s.config.visible) this.syncProgramFlow(s, true);
    }
    this.host.requestFrame();
  }

  private materialColumns(names: readonly ChartMaterial[], bars: readonly Bar[]): MaterialColumns {
    const columns: MaterialColumns = {};
    const together = <N extends ChartMaterial>(family: MaterialFamily, build: (names: readonly N[]) => readonly Float64Array[]) => {
      const wanted = names.filter((name): name is N => familyOf(name) === family);
      if (wanted.length === 0) return;
      const built = build(wanted);
      wanted.forEach((name, i) => (columns[name] = built[i]!));
    };
    together<ProgramMaterial>("program", (wanted) => this.micro.programMaterials(wanted, bars));
    together<ForeignBrokerMaterial>("foreignBroker", (wanted) => this.micro.foreignBrokerMaterials(wanted, bars));
    together<TierMaterial | "whale_net">("tier", (wanted) => wanted.map((name) => this.micro.tierMaterial(name, bars)));
    together<TapeMaterial>("tape", (wanted) => wanted.map((name) => this.micro.tapeMaterial(name, bars)));
    together<InvestorMaterial>("investor", (wanted) => wanted.map((name) => this.investors.material(name, bars)));
    together<QuoteMaterial>("quote", (wanted) => wanted.map((name) => this.quotes.material(name, bars)));
    together<FinancialMaterial>("financial", (wanted) => wanted.map((name) => this.financialStore.material(name, bars)));
    for (const name of names.filter(isFeedMaterial)) columns[name] = this.feeds?.column(name, bars) ?? new Float64Array(bars.length).fill(Number.NaN);
    return columns;
  }

  private syncMaterialFeeds(retry: boolean): void {
    if (this.feeds) return this.feeds.sync(retry);
    if (this.feedsLoading || !this.configs.some(readsFeeds)) return;
    this.feedsLoading = true;
    void import("./materialFeeds").then(
      ({ MaterialFeeds }) => this.startMaterialFeeds(MaterialFeeds),
      () => {
        this.feedsLoading = false;
      },
    );
  }

  private startMaterialFeeds(Feeds: typeof MaterialFeeds): void {
    if (this.disposed) return;
    this.feeds = new Feeds(
      {
        bars: () => this.display,
        series: (period) => this.host.seriesKey?.(period) ?? null,
        period: () => this.host.period(),
        configs: () => this.configs,
        viTimes: () => this.viTimes,
        committedT: () => this.committedT,
        replayCursor: () => this.replayCursor,
        tick: (symbol, kind, bar) => this.port.post({ type: "symbol", chart: this.port.chart, symbol, kind, bar: tuple(bar) }),
        changed: (codes) => this.applyMaterialFeeds(codes),
      },
      this.materialDeps,
    );
    this.feeds.sync(true);
    this.applyMaterialFeeds(null);
    this.feeds.flush();
  }

  private applyMaterialFeeds(codes: readonly string[] | null): void {
    let changed = codes !== null && codes.length > 0;
    if (codes) this.create(this.configs.filter((c) => c.visible && readCodes(c.spec).some((code) => codes.includes(code))));
    else for (const family of ["index", "vi", "session"] as const) changed = this.syncMaterials(family) || changed;
    if (changed && this.replayFuture.isActive()) this.replayFuture.recomputeAll();
    this.host.requestFrame();
  }

  refreshTradingHours(): void {
    this.syncMaterials("session");
  }

  private syncExtras(): void {
    if (this.extras) return this.extras.sync();
    if (this.extrasLoading || !this.configs.some((c) => c.visible && isCustom(c.spec) && c.spec.definition && drawsBesideLines(c.spec.definition))) return;
    this.extrasLoading = true;
    void import("./customExtras").then(
      ({ CustomExtras }) => this.startExtras(CustomExtras),
      () => {
        this.extrasLoading = false;
      },
    );
  }

  private startExtras(Extras: typeof CustomExtras): void {
    if (this.disposed) return;
    this.extras = new Extras(this.host, {
      configs: () => this.configs,
      bars: () => this.replayFuture.fullBars() ?? this.display,
      points: (id) => this.outputPoints(id),
      main: () => this.mainSeries,
      place: (config) => ({ pane: this.paneOf(config), slot: this.resolvedScaleOf(config).slot, top: this.panelTopMargins.get(config.panel), format: this.priceFormat(config), faded: this.fades(config) }),
    });
    this.host.requestFrame();
  }

  scriptInputs(names: readonly ChartMaterial[]): ScriptInputs {
    return { bars: this.display, materials: this.materialColumns(names, this.display), frames: this.feeds?.frames(this.configs) ?? {} };
  }

  outputPoints(configId: string): ReadonlyMap<OutputId, readonly Point[]> {
    return new Map(this.shown.get(configId)?.outputs?.map((output) => [output.id, this.replayFuture.mergedPoints(output, output.points)]));
  }

  private syncMaterials(family: MaterialFamily): boolean {
    const configs = this.configs.filter((c) => c.visible && materialsOf(c.spec).some((name) => familyOf(name) === family));
    if (configs.length === 0 || this.broken || !this.history) return false;
    const fresh = this.materialColumns(materialsUsedBy(configs).filter((name) => familyOf(name) === family), this.display);
    const changes = (Object.keys(fresh) as ChartMaterial[]).map((name) => firstChange(this.materialsSent[name], fresh[name]!)).filter((at) => at >= 0);
    if (changes.length === 0) return false;
    const bar = this.display.at(-1);
    const onlyForming = Math.min(...changes) === this.display.length - 1 && bar !== undefined && this.committedT !== null && bar.t > this.committedT;
    this.materialsSent = { ...this.materialsSent, ...fresh };
    if (onlyForming) this.port.post({ type: "bar", chart: this.port.chart, kind: "preview", bar: tuple(bar), materials: lastValues(this.materialsSent) });
    else this.create(configs);
    return true;
  }

  private applyTapeVelocityUpdate(from: UnixSeconds | null): void {
    for (const s of this.shown.values()) if (isTapeVelocity(s.config.spec)) {
      this.updateTapeVelocityStatus(s);
      if (s.config.visible) this.syncTapeVelocity(s, from);
    }
    this.host.requestFrame();
  }

  private applyForeignBrokerUpdate(): void {
    for (const s of this.shown.values()) if (isForeignBrokerFlow(s.config.spec)) {
      this.updateForeignBrokerStatus(s);
      if (s.config.visible) this.syncForeignBrokerFlow(s, true);
    }
    this.host.requestFrame();
  }

  private applyInvestorUpdate(): void {
    for (const s of this.shown.values()) if (isInvestorFlow(s.config.spec)) {
      this.updateInvestorStatus(s);
      if (s.config.visible) this.syncInvestorFlow(s);
    }
    this.host.requestFrame();
  }

  private applyQuoteTotalsUpdate(from: UnixSeconds | null): void {
    for (const s of this.shown.values()) if (usesQuoteTotalsFeed(s.config.spec)) {
      this.updateQuoteStatus(s);
      if (s.config.visible) this.syncQuoteTotals(s, from);
    }
    this.host.requestFrame();
  }

  private applyQuoteDepthUpdate(): void {
    for (const s of this.shown.values()) if (isQuoteDepth(s.config.spec) || isFreshWall(s.config.spec)) {
      this.updateQuoteDepthStatus(s);
    }
    this.host.requestFrame();
  }

  setPreview(id: string | null): void {
    if (id === this.previewId) return;
    this.previewId = id;
    for (const s of this.shown.values()) this.styleLines(s);
    this.volumeProfile.redraw();
  }

  setGhost(config: IndicatorConfig | null): void {
    if ((config?.id ?? null) === this.ghost.id) return;
    this.host.guard(() => {
      this.ghost.hold(config?.id ?? null, config ? this.ghostSources(config.id) : []);
      this.drawGhost();
    });
    this.host.requestFrame();
  }

  ghostLineCount(): number {
    return this.ghost.count;
  }

  private ghostSources(id: string): GhostSource[] {
    const s = this.shown.get(id);
    if (!s || !s.config.visible) return [];
    return s.lines
      .filter((line) => (line.shape === "line" || line.shape === "area") && line.points.length > 0)
      .map((line) => ({ lineId: line.id, priceOverlay: line.priceOverlay === true, color: resolvePartColor(s.config, line.id, this.host.tokens()), points: [...line.points] }));
  }

  private drawGhost(): void {
    const s = this.ghost.id === null ? undefined : this.shown.get(this.ghost.id);
    if (!s || !s.config.visible) return this.ghost.erase();
    this.ghost.draw((source) => ({
      pane: this.paneOf(s.config),
      scaleId: this.lineScaleId(s.config, source.lineId),
      rows: source.priceOverlay ? this.overlayRows(source.points, undefined) : source.points.map((point) => this.toOverlayPoint(point, {})),
    }));
  }

  setConfigs(configs: IndicatorConfig[], panels: Panel[]): void {
    try {
      this.host.guard(() => this.applyConfigs(configs, panels));
    } finally {
      this.host.requestFrame();
    }
  }

  leftAxisAt(paneIndex: number): { panelId: Panel["id"]; series: Plot["series"] } | null {
    const panel = this.panels[paneIndex - 1];
    if (!panel || panel.collapsed) return null;
    const leader = this.configs.find((config) => config.panel === panel.id && config.visible && this.resolvedScaleOf(config).slot === "left");
    const series = leader && this.shown.get(leader.id)?.lines[0]?.series;
    return series ? { panelId: panel.id, series } : null;
  }

  private recomputePanelScales(): void {
    this.panelScales.clear();
    for (const panel of this.panels) {
      this.panelScales.set(panel.id, resolvePanelScales(this.configs, panel.id));
    }
  }

  private resolvedScaleOf(config: IndicatorConfig): ResolvedScale {
    const found = config.panel === "price" ? undefined : this.panelScales.get(config.panel)?.get(config.id);
    return found ?? { slot: "right", domain: scaleDomainOf(config.spec), explicit: false };
  }

  private isVolumeMergedWithOther(config: IndicatorConfig, configs: readonly IndicatorConfig[] = this.configs): boolean {
    return config.panel !== "price" && config.spec.kind === "volume" && configs.some((other) => other.panel === config.panel && other.spec.kind !== "volume");
  }

  private applyConfigs(configs: IndicatorConfig[], panels: Panel[]): void {
    this.timesDirty = true;
    this.extras?.clear();
    const prevConfigs = this.configs;
    const prevPanels = this.panels;
    const prevPaneById = new Map<string, number>();
    const prevSlotById = new Map<string, ResolvedAxisSlot>();
    const prevVolMergedById = new Map<string, boolean>();
    for (const config of prevConfigs) {
      prevPaneById.set(config.id, this.paneOf(config));
      prevSlotById.set(config.id, this.resolvedScaleOf(config).slot);
      prevVolMergedById.set(config.id, this.isVolumeMergedWithOther(config, prevConfigs));
    }
    this.configs = configs;
    this.panels = panels;
    this.alerts.keep(configs);
    this.recomputePanelScales();
    const keep = new Set(configs.map((c) => c.id));
    const dropped = [...this.shown.keys()].filter((id) => !keep.has(id));
    if (this.ghost.id !== null && !keep.has(this.ghost.id)) this.ghost.hold(null, []);
    for (const id of dropped) this.removeShown(id);
    if (dropped.length) this.port.post({ type: "drop", chart: this.port.chart, ids: dropped });

    const fresh: IndicatorConfig[] = [];
    const survivingIds = new Set<string>();
    let reshaped = false;
    for (const config of configs) {
      const s = this.shown.get(config.id);
      const recomputes = s !== undefined && recomputesInPlace(s, config);
      if (!s || (s.config.spec !== config.spec && !recomputes)) {
        if (s) {
          this.removeShown(config.id);
          this.port.post({ type: "drop", chart: this.port.chart, ids: [config.id] });
        }
        this.shown.set(config.id, { config, gen: 0, status: { kind: config.visible ? "pending" : "hidden" }, lines: [] });
        if (config.visible) fresh.push(config);
        continue;
      }
      const prev = s.config;
      s.config = config;
      survivingIds.add(config.id);
      if (isCustom(config.spec) && s.lines.length > 0 && shapeKey(prev, specLines(prev.spec)) !== shapeKey(config, specLines(config.spec))) reshaped = true;
      if (recomputes && prev.spec !== config.spec) fresh.push(config);
      if (prev.visible !== config.visible) {
        if (config.visible) {
          s.status = { kind: "pending" };
          fresh.push(config);
        } else {
          s.status = { kind: "hidden" };
          s.gen = 0;
          this.clearLines(s);
          this.port.post({ type: "drop", chart: this.port.chart, ids: [config.id] });
        }
      }
      if (prev.spec !== config.spec || prev.style !== config.style || prev.visible !== config.visible) this.styleLines(s);
      if (barOpacityOf(prev.style, prev.spec.kind) !== barOpacityOf(config.style, config.spec.kind)) this.redrawBars(s);
      if (isVolumeOverPrice(prev) && isVolumeOverPrice(config) && overlayHeightOf(prev.style) !== overlayHeightOf(config.style)) {
        this.applyVolumeOverlayMargins(s);
      }
    }
    if (!reshaped && this.canPatchSeries(prevConfigs, prevPanels, prevPaneById, prevSlotById, prevVolMergedById, survivingIds)) {
      const added = configs
        .filter((config) => {
          const s = this.shown.get(config.id);
          return s !== undefined && s.lines.length === 0 && specLines(config.spec).length > 0;
        })
        .sort((a, b) => this.paneOf(a) - this.paneOf(b));
      for (const config of added) {
        const s = this.shown.get(config.id);
        if (s) {
          s.lines = this.addLines(config, []);
          s.cloud = this.addCloud(config);
        }
      }
    } else {
      this.rebuildSeries();
    }
    this.applyStretch();
    if (!this.broken && configs.some((c) => c.visible && usesWorker(c))) this.port.warm?.();
    this.syncMaterialFeeds(true);
    this.create(fresh);
    this.quotes.syncFeeds();
    this.micro.syncFeeds();
    this.investors.syncFeeds();
    for (const s of this.shown.values()) {
      if (isFinancial(s.config.spec)) this.drawFinancial(s);
      else if (usesQuoteTotalsFeed(s.config.spec)) {
        this.updateQuoteStatus(s);
        if (s.config.visible) this.syncQuoteTotals(s, null);
      } else if (isQuoteDepth(s.config.spec) || isFreshWall(s.config.spec)) {
        this.updateQuoteDepthStatus(s);
      } else if (isTickCvd(s.config.spec)) {
        this.updateTickCvdStatus(s);
        if (s.config.visible) this.syncTickCvd(s, null);
      } else if (isProgramFlow(s.config.spec)) {
        this.updateProgramStatus(s);
        if (s.config.visible) this.syncProgramFlow(s);
      } else if (isInvestorFlow(s.config.spec)) {
        this.updateInvestorStatus(s);
        if (s.config.visible) this.syncInvestorFlow(s);
      } else if (isTapeVelocity(s.config.spec)) {
        this.updateTapeVelocityStatus(s);
        if (s.config.visible) this.syncTapeVelocity(s, null);
      } else if (isForeignBrokerFlow(s.config.spec)) {
        this.updateForeignBrokerStatus(s);
        if (s.config.visible) this.syncForeignBrokerFlow(s);
      } else if (isProPriceOverlay(s.config.spec)) {
        this.syncProIndicator(s);
      }
    }
    this.lastVisibleBounds = null;
    this.volumeProfile.redraw();
    this.extras?.sync();
    this.syncPriceOrder();
    if (this.replayFuture.isActive()) {
      this.replayFuture.syncVolumeGhosts();
      this.replayFuture.recomputeAll();
    }
  }

  private canPatchSeries(
    prevConfigs: readonly IndicatorConfig[],
    prevPanels: readonly Panel[],
    prevPaneById: ReadonlyMap<string, number>,
    prevSlotById: ReadonlyMap<string, ResolvedAxisSlot>,
    prevVolMergedById: ReadonlyMap<string, boolean>,
    survivingIds: ReadonlySet<string>,
  ): boolean {
    if (this.panelAnchors.size > 0) return false;
    for (const panel of this.panels) {
      if (!this.configs.some((config) => config.panel === panel.id && specLines(config.spec).length > 0)) return false;
    }
    const survivingPanes = new Set<number>();
    let maxSurvivingPane = 0;
    for (const config of this.configs) {
      if (!survivingIds.has(config.id)) continue;
      const s = this.shown.get(config.id);
      if (!s || s.lines.length === 0) continue;
      const nextPane = this.paneOf(config);
      if (prevPaneById.get(config.id) !== nextPane) return false;
      if (prevSlotById.get(config.id) !== this.resolvedScaleOf(config).slot) return false;
      if (prevVolMergedById.get(config.id) !== this.isVolumeMergedWithOther(config)) return false;
      survivingPanes.add(nextPane);
      if (nextPane > maxSurvivingPane) maxSurvivingPane = nextPane;
    }
    for (let pane = 1; pane <= maxSurvivingPane; pane++) {
      if (!survivingPanes.has(pane)) return false;
      if (prevPanels[pane - 1]?.id !== this.panels[pane - 1]?.id) return false;
    }
    for (const config of this.configs) {
      if (survivingIds.has(config.id)) continue;
      if (specLines(config.spec).length > 0 && this.paneOf(config) < maxSurvivingPane) return false;
    }
    for (let pane = this.mainSeries ? 1 : 0; pane <= maxSurvivingPane; pane++) {
      const prevOrder = prevConfigs
        .filter((config) => survivingIds.has(config.id) && (this.shown.get(config.id)?.lines.length ?? 0) > 0 && prevPaneById.get(config.id) === pane)
        .map((config) => config.id);
      const nextSeriesConfigs = this.configs.filter((config) => specLines(config.spec).length > 0 && this.paneOf(config) === pane);
      if (nextSeriesConfigs.length < prevOrder.length) return false;
      for (let i = 0; i < prevOrder.length; i++) {
        if (nextSeriesConfigs[i]?.id !== prevOrder[i]) return false;
      }
    }
    return true;
  }

  reset(h: History, preserveMicro = false): void {
    this.host.guard(() => this.resetNow(h, false, preserveMicro));
  }

  refilter(h: History): void {
    this.host.guard(() => {
      this.ghost.forget();
      for (const s of this.shown.values()) {
        this.clearLines(s, !this.replayFuture.isActive());
        if (s.config.visible) s.status = { kind: "pending" };
      }
      this.quotes.markDepthLegendsDirty();
      this.load(h, false);
      this.quotes.redrawHeatmap();
      this.volumeProfile.redraw();
    });
  }

  prepend(h: History): void {
    this.host.guard(() => {
      this.load(h);
      if (this.host.isPercentScale?.() ?? true) this.redrawPriceOverlays();
      else this.volumeProfile.redraw();
    });
  }

  private resetNow(h: History, keepQuotes = false, preserveMicro = false): void {
    this.ghost.forget();
    for (const s of this.shown.values()) {
      if (keepQuotes && (usesQuoteTotalsFeed(s.config.spec) || isQuoteDepth(s.config.spec) || isFreshWall(s.config.spec) || isMicroFeed(s.config.spec) || isInvestorFlow(s.config.spec))) continue;
      this.clearLines(s, !this.replayFuture.isActive());
      if (s.config.visible) s.status = { kind: "pending" };
    }
    if (!keepQuotes) {
      this.quotes.markDepthLegendsDirty();
      if (!preserveMicro) this.micro.invalidateCoverage();
      this.investors.invalidateCoverage();
    }
    this.load(h, keepQuotes);
  }

  private load(h: History, keepQuotes = false): void {
    this.history = h;
    this.display = copyDisplayBars(h);
    this.timesDirty = true;
    this.lastVisibleBounds = null;
    if (!keepQuotes) this.quotes.markDepthLegendsDirty();
    this.committedT = h.bars[h.bars.length - 1]?.t ?? null;
    this.quotes.cover(this.display);
    this.micro.cover(this.display);
    this.investors.cover(this.display);
    this.syncMaterialFeeds(true);
    this.create(this.configs.filter((c) => c.visible));
    for (const s of this.shown.values()) {
      if (isFinancial(s.config.spec)) this.drawFinancial(s);
      else if (usesQuoteTotalsFeed(s.config.spec) && !keepQuotes) {
        this.updateQuoteStatus(s);
        if (s.config.visible) this.syncQuoteTotals(s, null);
      } else if ((isQuoteDepth(s.config.spec) || isFreshWall(s.config.spec)) && !keepQuotes) {
        this.updateQuoteDepthStatus(s);
      } else if (isTickCvd(s.config.spec) && !keepQuotes) {
        this.updateTickCvdStatus(s);
        if (s.config.visible) this.syncTickCvd(s, null);
      } else if (isProgramFlow(s.config.spec) && !keepQuotes) {
        this.updateProgramStatus(s);
        if (s.config.visible) this.syncProgramFlow(s);
      } else if (isInvestorFlow(s.config.spec) && !keepQuotes) {
        this.updateInvestorStatus(s);
        if (s.config.visible) this.syncInvestorFlow(s);
      } else if (isTapeVelocity(s.config.spec) && !keepQuotes) {
        this.updateTapeVelocityStatus(s);
        if (s.config.visible) this.syncTapeVelocity(s, null);
      } else if (isForeignBrokerFlow(s.config.spec) && !keepQuotes) {
        this.updateForeignBrokerStatus(s);
        if (s.config.visible) this.syncForeignBrokerFlow(s);
      } else if (isProPriceOverlay(s.config.spec)) {
        this.syncProIndicator(s);
      }
    }
  }

  private redrawTail(line: Line, config: IndicatorConfig, next: Point[]): boolean {
    const prev = line.points;
    if (this.replayFuture.isActive() || !changesOnlyTail(prev, next)) return false;
    const prevLast = prev.length - 1;
    line.points = next;
    for (let i = prevLast; i < next.length; i++) {
      const point = next[i]!;
      this.updateLineLegend(line, config, prev.length, next[Math.max(prevLast, i - 1)]!.t, point);
      this.queue.push(line, { op: "update", point });
    }
    return true;
  }

  private writeFlowLine(s: Shown, line: Line, points: Point[], tail: boolean): void {
    if (tail && line.points === points && !this.replayFuture.isActive()) return;
    if (tail && this.redrawTail(line, s.config, points)) return;
    line.points = points;
    this.queue.push(line, { op: "set", points });
  }

  private writeProLine(line: Line, config: IndicatorConfig, pts: Point[], defer: boolean): void {
    if (defer && this.redrawTail(line, config, pts)) return;
    const hadPoints = line.points.length > 0;
    line.points = pts;
    line.legendDirty = true;
    if (pts.length === 0 && !hadPoints) return;
    if (defer) {
      this.queue.push(line, { op: "set", points: pts });
    } else {
      this.queue.forget(line);
      this.draw(line, pts);
    }
  }

  private syncProIndicator(s: Shown, defer = false): void {
    const spec = s.config.spec;
    s.status = s.config.visible ? { kind: "ready" } : { kind: "hidden" };
    if (isVolumeProfile(spec)) {
      if (defer) this.volumeProfileDirty = true;
      else {
        this.volumeProfileDirty = false;
        this.volumeProfile.redraw();
      }
      return;
    }
    if (!s.config.visible || this.display.length === 0) return;
    if (isAnchoredVwap(spec)) {
      const computed = computeAnchoredVwapForBars(spec, this.display, this.viTimes);
      for (const line of s.lines) {
        this.writeProLine(line, s.config, anchoredVwapLinePoints(computed, line.id), defer);
      }
      return;
    }
  }

  clear(): void {
    this.host.guard(() => this.clearNow());
  }

  private clearNow(): void {
    this.alerts.reset();
    this.ghost.forget();
    this.history = null;
    this.display = [];
    this.feeds?.sync(false);
    this.timesDirty = true;
    this.committedT = null;
    this.volumeProfileDirty = false;
    this.lastVisibleBounds = null;
    this.port.post({ type: "drop", chart: this.port.chart, ids: "all" });
    for (const s of this.shown.values()) {
      s.gen = 0;
      this.clearLines(s);
      if (s.config.visible && s.status.kind !== "error") s.status = { kind: "pending" };
    }
    this.quotes.clearDepthLegends();
    this.volumeProfile.redraw();
  }

  noteBarEnded(t: UnixSeconds): void {
    this.alerts.noteEnded(t, this.host.period());
  }

  judgeClosedBar(series: JudgedSeries, t: UnixSeconds): void {
    const asked = this.alerts.ask(series, t);
    if (asked && !this.broken) this.port.post({ type: "judge", chart: this.port.chart, ...asked });
  }

  advance(h: History, bar: Bar, kind: "live" | "confirmed"): void {
    const prev = this.display;
    const prevLen = prev.length;
    const prevLast = prev[prevLen - 1];
    const op = syncHistoryOp(prev, h, bar, kind, this.committedT);
    if (op === "create" || !this.history) {
      const keepQuotes = this.history !== null && isQuoteHistoryTail(prev, h, bar);
      const wrap = prevLen > 0 ? (draw: () => void) => this.preserveTime(draw) : (draw: () => void) => this.host.guard(draw);
      wrap(() => {
        this.resetNow(h, keepQuotes);
        if (keepQuotes) {
          this.advanceQuoteTotals(bar);
          this.advanceMicro(bar);
          this.quotes.advanceDepthLegends(this.configs, bar);
        }
      });
      return;
    }
    this.history = h;
    const nextLen = displayLength(h);
    const grew = nextLen > prevLen;
    const closeChanged = grew || bar.c !== prevLast?.c;
    if (grew) prev.push(bar);
    else prev[prevLen - 1] = bar;
    if (grew) {
      this.quotes.cover(prev);
      this.quotes.redrawWalls();
      this.micro.cover(prev);
      this.investors.cover(prev);
      this.syncMaterialFeeds(false);
    }
    if (!this.timesDirty) this.allTimes.add(bar.t);
    if (op === "confirm") this.committedT = bar.t;
    if (closeChanged) {
      this.rebaseLeadingSpans(bar);
      for (const s of this.shown.values()) {
        if (s.config.visible && isInvestorFlow(s.config.spec)) this.syncInvestorFlow(s, true);
      }
    }
    const point = volumePoint(bar);
    for (const s of this.shown.values()) {
      if (!s.config.visible) continue;
      if (isPlainVolume(s.config.spec)) {
        for (const line of s.lines) {
          const prevLen = line.points.length;
          const lastT = line.points[prevLen - 1]?.t;
          line.points = applyToPoints(line.points, { op: "update", point });
          this.updateLineLegend(line, s.config, prevLen, lastT, point);
          this.queue.push(line, { op: "update", point });
        }
      } else if (isProPriceOverlay(s.config.spec)) {
        this.syncProIndicator(s, true);
      }
    }
    this.advanceQuoteTotals(bar);
    this.advanceMicro(bar);
    this.quotes.advanceDepthLegends(this.configs, bar);
    if (this.configs.some((c) => c.visible && usesWorker(c)) && !this.broken) {
      this.materialsSent = this.materialColumns(materialsUsedBy(this.configs), this.display);
      this.port.post({ type: "bar", chart: this.port.chart, kind: op, bar: tuple(bar), materials: lastValues(this.materialsSent) });
    }
  }

  private advanceQuoteTotals(bar: Bar): void {
    const view = this.quotes.totalsView();
    const quotePt = view?.at(bar.t);
    const lastIdx = this.display.length - 1;
    if (lastIdx < 0 || this.display[lastIdx]!.t !== bar.t) return;
    const prevBar = lastIdx >= 1 ? this.display[lastIdx - 1] : undefined;
    const prevPt = prevBar ? view?.at(prevBar.t) : undefined;
    for (const s of this.shown.values()) if (s.config.visible && usesQuoteTotalsFeed(s.config.spec)) {
      const spec = s.config.spec;
      if (!quotePt) {
        for (const line of s.lines) {
          if (line.points.at(-1)?.t === bar.t) {
            line.points = line.points.slice(0, -1);
            this.queue.push(line, { op: "set", points: line.points });
          }
        }
        continue;
      }
      for (const line of s.lines) {
        const v = this.quoteValue(quotePt, spec, line.id);
        if (v === null) {
          if (line.points.at(-1)?.t === bar.t) {
            line.points = line.points.slice(0, -1);
            this.queue.push(line, { op: "set", points: line.points });
          }
          continue;
        }
        const prevVal = prevPt ? this.quoteValue(prevPt, spec, line.id) : null;
        const brk = prevBar !== undefined && prevVal === null;
        const qp: Point = brk ? { t: bar.t, v, break: true } : { t: bar.t, v };
        line.points = applyToPoints(line.points, { op: "update", point: qp });
        this.queue.push(line, { op: "update", point: qp });
      }
    }
  }

  private preserveTime(draw: () => void): void {
    (this.host.preserve ?? this.host.guard)(draw);
  }

  flush(): void {
    this.syncExtras();
    if (this.volumeProfileDirty) {
      this.volumeProfileDirty = false;
      this.volumeProfile.redraw();
    }
    if (this.queue.size === 0) return;
    const entries = this.queue.drain();
    const redraws = entries.filter(([, pending]) => pending === "redraw");
    const updates = entries.filter(([, pending]) => pending !== "redraw");
    if (redraws.length > 0) this.preserveTime(() => this.applyDrained(redraws));
    if (updates.length > 0) this.host.guard(() => this.applyDrained(updates));
  }

  private drain(): void {
    this.applyDrained(this.queue.drain());
  }

  private applyDrained(entries: [Line, "redraw" | Point[]][]): void {
    let cloudDirty = false;
    for (const [line, p] of entries) {
      try {
        if (p === "redraw") this.draw(line, line.points);
        else for (const pt of p) this.put(line, pt);
      } catch (e) {
        console.error(`지표 선(${line.id})을 점 사본으로 다시 그림: ${e instanceof Error ? e.message : String(e)}`);
        this.draw(line, line.points);
      }
      if (line.id === "spanA" || line.id === "spanB" || line.paint !== undefined) cloudDirty = true;
    }
    if (cloudDirty) {
      for (const s of this.shown.values()) {
        if (s.cloud) this.drawCloud(s);
      }
    }
  }

  setTheme(): void {
    this.host.guard(() => this.recolor());
  }

  private recolor(): void {
    this.drain();
    this.replayFuture.syncVolumeGhosts();
    for (const s of this.shown.values()) {
      this.styleLines(s);
      if (isFinancial(s.config.spec)) this.drawFinancial(s);
      for (const line of s.lines) if (line.shape === "bar" || line.paint?.colored) this.draw(line, line.points);
    }
    this.quotes.redrawHeatmap();
    this.volumeProfile.redraw();
  }

  refreshPriceFormat(): void {
    for (const s of this.shown.values()) {
      for (const line of s.lines) {
        line.series.applyOptions({ priceFormat: this.linePriceFormat(s.config, line.id) });
        line.legendDirty = true;
      }
      if (s.cloud) s.cloud.applyOptions({ priceFormat: this.priceFormat(s.config) });
    }
  }

  rows(t: UnixSeconds | null): IndicatorRow[] {
    const tokens = this.host.tokens();
    let fiscalMonthShown = false;
    const panelMembers = new Map<string, IndicatorConfig[]>();
    let priceCount = 0;
    for (const config of this.configs) {
      if (config.panel === "price") {
        priceCount++;
        continue;
      }
      const list = panelMembers.get(config.panel);
      if (list) list.push(config);
      else panelMembers.set(config.panel, [config]);
    }
    return this.configs.map((config) => {
      const s = this.shown.get(config.id);
      const status = s?.status ?? { kind: "pending" };
      const state = status.kind === "error" ? status.error : status.kind === "ready" ? "ok" : status.kind;
      const lines = specLines(config.spec);
      const panelIndex = config.panel === "price" ? -1 : this.panels.findIndex((p) => p.id === config.panel);
      const collapsed = this.panels[panelIndex]?.collapsed;
      const time = collapsed ? this.display.at(-1)?.t ?? t : t;
      const members = panelIndex < 0 ? null : panelMembers.get(config.panel) ?? [config];
      const scale = panelIndex < 0 ? null : this.resolvedScaleOf(config);
      const panelInfo: IndicatorPanelInfo | null = panelIndex < 0
        ? null
        : {
            index: panelIndex,
            count: this.panels.length,
            collapsed,
            panelId: config.panel,
            slotIndex: members!.indexOf(config),
            memberCount: members!.length,
            axisSlot: scale!.slot,
            axisExplicit: scale!.explicit,
          };
      const draggable = placementsOf(config.spec.kind).includes("panel") || (config.panel === "price" && priceCount >= 2);
      const common = { draggable, code: opensAsCode(config.spec) };
      if (isFinancial(config.spec)) {
        const showFiscalMonth = !fiscalMonthShown;
        fiscalMonthShown = true;
        return {
          ...this.financialStore.row(config, time, this.host.period(), tokens, panelInfo ?? { index: panelIndex, count: this.panels.length, collapsed }, showFiscalMonth),
          ...common,
        };
      }
      if (isQuoteTotals(config.spec)) {
        return { ...this.quotes.totalsRow(config, time, tokens, panelInfo), ...common };
      }
      if (isQuoteRatio(config.spec)) {
        return { ...this.quotes.ratioRow(config, time, tokens, panelInfo), ...common };
      }
      if (isQuoteDepth(config.spec)) {
        return { ...this.quotes.depthRow(config, time, tokens), ...common };
      }
      if (isFreshWall(config.spec)) {
        return { ...this.quotes.freshWallRow(config, time, tokens), ...common };
      }
      if (isTickCvd(config.spec)) {
        return { ...this.micro.tickCvdRow(config, time, tokens, panelInfo), ...common };
      }
      if (isProgramFlow(config.spec)) {
        return { ...this.micro.programFlowRow(config, time, tokens, panelInfo), ...common };
      }
      if (isTapeVelocity(config.spec)) {
        return { ...this.micro.tapeVelocityRow(config, time, tokens, panelInfo), ...common };
      }
      if (isForeignBrokerFlow(config.spec)) {
        return { ...this.micro.foreignBrokerFlowRow(config, time, tokens, panelInfo), ...common };
      }
      if (isInvestorFlow(config.spec)) {
        return { ...this.investors.row(config, time, tokens, panelInfo), ...common };
      }
      if (isVolumeProfile(config.spec)) {
        return { ...this.volumeProfileRow(config, time, tokens), ...common };
      }
      const values: LegendValue[] =
        state !== "ok" || time === null || !s
          ? []
          : config.spec.kind === "ichimoku"
            ? this.ichimokuLegendValues(config, s, time, tokens)
            : s.lines.filter((line) => line.shape !== "hidden").map((line) => {
                const pt = this.pointForLegend(line, time);
                const color = line.paint ? toneColor(line.paint, pt, tokens) ?? customLegendColor(line.paint, line.shape === "bar" || drawsBySign(config, line.id), tokens) : isBarLine(line.id) ? tokens.text2 : resolvePartColor(config, line.id, tokens);
                return { text: this.legendText(config, pt, line.id), color };
              });
      const primary = lines.findIndex((l) => lineShape(config, l) !== "bar" && lineShape(config, l) !== "hidden");
      const customSwatch = isCustom(config.spec) ? lines[primary] ?? lines.find((l) => lineShape(config, l) !== "hidden") : undefined;
      const group: IndicatorRowGroup | undefined =
        config.panel === "price" && config.spec.kind === "ma"
          ? {
              key: `ma:${config.spec.method}`,
              label: config.spec.method === "sma" ? "이동평균" : "이동평균 지수",
              token: String(config.spec.period),
            }
          : undefined;
      const reason = status.kind === "error" && status.error === "refused" ? status.message : isCustom(config.spec) && config.visible ? this.feeds?.reason(config.spec) : null;
      return {
        id: config.id,
        name: specName(config.spec),
        tokens: nameParts(config.spec).tokens,
        color: config.spec.kind === "ichimoku"
          ? ichimokuSwatchColor(ichimokuStyleOf(config.style), ichimokuPalette(tokens, config.style.colors))
          : customSwatch !== undefined
            ? resolvePartColor(config, customSwatch, tokens)
            : primary < 0 ? tokens.text2 : resolvePartColor(config, lines[primary]!, tokens),
        values,
        state,
        ...(reason ? { reason: plainReason(reason) } : {}),
        panel: panelInfo,
        ...common,
        ...(group === undefined ? {} : { group }),
      };
    });
  }

  priceLegendValues(): readonly PriceLegendValues[] {
    if (this.timesDirty) this.rebuildAllTimes();
    const totalTimes = this.allTimes.size;
    const rows: PriceLegendValues[] = [];
    for (const config of this.configs) {
      const shown = this.shown.get(config.id);
      const panelIndex = config.panel === "price" ? -1 : this.panels.findIndex((panel) => panel.id === config.panel);
      if (isFinancial(config.spec) || usesQuoteTotalsFeed(config.spec) || isMicro(config.spec) || isInvestorFlow(config.spec) || panelIndex >= 0) continue;
      if (isQuoteDepth(config.spec)) {
        rows.push(this.quotes.depthPriceLegend(config, this.display));
        continue;
      }
      if (isFreshWall(config.spec)) {
        rows.push({ id: config.id, slots: [] });
        continue;
      }
      if (isVolumeProfile(config.spec)) {
        const texts = this.volumeProfileSummaryTexts(config, this.display.at(-1)?.t ?? null);
        rows.push({ id: config.id, slots: texts.map((text) => [text]) });
        continue;
      }
      const slots: (readonly string[])[] = [];
      if (shown?.status.kind === "ready") {
        if (config.spec.kind === "ichimoku") {
          const style = ichimokuStyleOf(config.style);
          const visibleIds: Partial<Record<LineId, boolean>> = {
            conversion: style.showConversion,
            base: style.showBase,
            spanA: style.showSpanA,
            spanB: style.showSpanB,
            lagging: style.showLagging,
          };
          for (const line of shown.lines) {
            if (!visibleIds[line.id]) continue;
            this.syncLineLegend(line, config, totalTimes);
            slots.push(line.legendValues.values);
          }
          if (style.showCloud) {
            const spanA = shown.lines.find((l) => l.id === "spanA")?.points ?? [];
            const spanB = shown.lines.find((l) => l.id === "spanB")?.points ?? [];
            const cloudTexts: string[] = [];
            let ia = 0;
            let ib = 0;
            while (ia < spanA.length && ib < spanB.length) {
              const a = spanA[ia]!;
              const b = spanB[ib]!;
              if (a.t < b.t) { ia++; continue; }
              if (b.t < a.t) { ib++; continue; }
              cloudTexts.push(this.ichimokuCloudStatusText(a.v, b.v));
              ia++;
              ib++;
            }
            if (cloudTexts.length > 0) {
              if (cloudTexts.length < totalTimes) cloudTexts.push("—");
              slots.push(cloudTexts);
            }
          }
        } else {
          for (const line of shown.lines) {
            if (line.shape === "hidden") continue;
            this.syncLineLegend(line, config, totalTimes);
            slots.push(line.legendValues.values);
          }
        }
      }
      rows.push({ id: config.id, slots });
    }
    return rows;
  }

  private rebuildAllTimes(): void {
    this.allTimes.clear();
    for (const bar of this.display) this.allTimes.add(bar.t);
    for (const config of this.configs) {
      const shown = this.shown.get(config.id);
      for (const line of shown?.lines ?? []) for (const point of line.points) this.allTimes.add(point.t);
    }
    this.timesDirty = false;
  }

  private syncLineLegend(line: Line, config: IndicatorConfig, totalTimes: number): void {
    const wantGap = line.points.length < totalTimes;
    if (line.legendDirty) {
      const values = line.points.map((point) => this.legendText(config, point, line.id));
      if (wantGap) values.push(this.legendText(config, undefined, line.id));
      line.legendValues.syncAll(values);
      line.legendHasGap = wantGap;
      line.legendDirty = false;
      return;
    }
    if (wantGap && !line.legendHasGap) {
      line.legendValues.push(this.legendText(config, undefined, line.id));
      line.legendHasGap = true;
    } else if (!wantGap && line.legendHasGap) {
      line.legendValues.truncate(line.points.length);
      line.legendHasGap = false;
    }
  }

  private updateLineLegend(line: Line, config: IndicatorConfig, prevLen: number, lastT: UnixSeconds | undefined, point: Point): void {
    if (line.legendDirty) return;
    if (lastT !== undefined && point.t < lastT) return;
    const text = this.legendText(config, point, line.id);
    if (lastT === point.t) line.legendValues.setAt(prevLen - 1, text);
    else if (line.legendHasGap) line.legendValues.pushBeforeLast(text);
    else line.legendValues.push(text);
  }

  stretches(): Panel["stretch"][] {
    const panes = this.host.chart.panes();
    const base = panes[0]?.getStretchFactor() ?? 1;
    return this.panels.map((p, i) => p.collapsed ? p.stretch : (panes[i + 1]?.getStretchFactor() ?? base) / base);
  }

  drawingTargets(panes: readonly PaneBounds[]): DrawingTarget[] {
    const targets: DrawingTarget[] = [];
    for (const config of this.configs) {
      if (config.panel === "price" && !isVolumeOverPrice(config)) continue;
      const s = this.shown.get(config.id);
      if (!s || s.lines.length === 0) continue;
      const panelIndex = config.panel === "price" ? -1 : this.panels.findIndex((p) => p.id === config.panel);
      if (config.panel !== "price" && panelIndex < 0) continue;
      const paneIndex = config.panel === "price" ? 0 : panelIndex + 1;
      const panel = paneIndex > 0 ? this.panels[paneIndex - 1] : undefined;
      const primaryLines = s.lines.filter((line) => !isSecondaryOverlayLine(config, line.id));
      const primary = primaryLines.find((line) => line.overlay) ?? primaryLines[0] ?? s.lines[0]!;
      const magnetLines = primaryLines.length > 0 ? primaryLines : s.lines;
      const state: DrawingTarget["state"] = !config.visible ? "hidden" : panel?.collapsed ? "collapsed" : "shown";
      const bounds = panes[paneIndex] ?? { top: 0, height: 0 };
      const scale = scaleDomainOf(config.spec);
      const label = specName(config.spec);
      const magnet: MagnetSource = (barIndex) => {
        const candidates: MagnetCandidate[] = [];
        for (const line of magnetLines) {
          const datum = line.series.dataByIndex(barIndex);
          if (datum && "value" in datum && typeof datum.value === "number" && Number.isFinite(datum.value)) {
            candidates.push({ value: datum.value, tag: label });
          }
        }
        return candidates;
      };
      targets.push({
        key: config.id,
        indicator: config.spec.kind,
        scale,
        paneIndex,
        series: primary.series,
        bounds,
        state,
        format: (value: number) => primary.series.priceFormatter().format(value),
        magnet,
        label,
      });
    }
    targets.sort((a, b) => a.paneIndex - b.paneIndex);
    return targets;
  }

  dispose(): void {
    this.disposed = true;
    this.feeds?.dispose();
    this.host.chart.timeScale?.()?.unsubscribeVisibleLogicalRangeChange?.(this.onVisibleRangeChange);
    if (this.mainSeries) {
      this.mainSeries.detachPrimitive(this.volumeProfile);
      this.mainSeries = null;
    }
    this.extras?.clear();
    this.quotes.dispose();
    this.micro.dispose();
    this.investors.dispose();
    this.port.close();
    this.replayFuture.dispose();
    this.clearPanelAnchors();
    this.ghost.erase();
    for (const id of [...this.shown.keys()]) this.removeShown(id);
  }

  private volumeProfileLayers(): VolumeProfileLayer[] {
    const out: VolumeProfileLayer[] = [];
    for (const config of this.configs) {
      if (!config.visible || !isVolumeProfile(config.spec)) continue;
      out.push({ id: config.id, spec: config.spec, style: config.style, preview: config.id === this.previewId });
    }
    return out;
  }

  private visibleLogicalRange(): LogicalIndexRange | null {
    const range = this.host.chart.timeScale?.()?.getVisibleLogicalRange?.();
    return range ? { from: range.from, to: range.to } : null;
  }

  private volumeProfileSummaryTexts(config: IndicatorConfig, time: UnixSeconds | null): string[] {
    if (!config.visible || !isVolumeProfile(config.spec) || this.display.length === 0) return [];
    const summary = activeVolumeProfileSummary(
      this.display,
      config.spec,
      this.host.period(),
      this.visibleLogicalRange(),
      time,
    );
    if (!summary || summary.pocPrice === null) return [];
    const isIndex = this.host.isIndex();
    const texts = [`POC ${formatPrice(summary.pocPrice, isIndex)}`];
    if (summary.vahPrice !== null) texts.push(`VAH ${formatPrice(summary.vahPrice, isIndex)}`);
    if (summary.valPrice !== null) texts.push(`VAL ${formatPrice(summary.valPrice, isIndex)}`);
    return texts;
  }

  private volumeProfileRow(config: IndicatorConfig, time: UnixSeconds | null, tokens: ThemeTokens): IndicatorRow {
    const color = resolvePartColor(config, "vpPoc", tokens);
    if (!config.visible) {
      return {
        id: config.id,
        name: specName(config.spec),
        tokens: nameParts(config.spec).tokens,
        color,
        values: [],
        state: "hidden",
        panel: null,
      };
    }
    const texts = this.volumeProfileSummaryTexts(config, time);
    const values: LegendValue[] = texts.map((text, idx) => ({
      text,
      color: idx === 0 ? color : tokens.text2,
    }));
    return {
      id: config.id,
      name: specName(config.spec),
      tokens: nameParts(config.spec).tokens,
      color,
      values,
      state: "ok",
      panel: null,
    };
  }

  private create(configs: IndicatorConfig[]): void {
    configs = configs.filter((c) => isTechnical(c.spec) || isCustom(c.spec));
    const h = this.history;
    if (!h || configs.length === 0) return;
    const gen = ++this.gen;
    if (this.broken && configs.some(usesWorker) && this.port.recover?.()) {
      this.broken = false;
    }
    for (const c of configs) {
      const s = this.shown.get(c.id);
      if (!s) continue;
      s.gen = gen;
      if (isPlainVolume(c.spec)) {
        for (const line of s.lines) {
          this.queue.forget(line);
          line.points = this.display.map(volumePoint);
          line.legendDirty = true;
          this.draw(line, line.points);
        }
        s.status = { kind: "ready" };
      } else if (this.broken) s.status = { kind: "error", error: "calc", message: "" };
      else if (s.status.kind === "error") s.status = { kind: "pending" };
    }
    configs = configs.filter(usesWorker);
    if (this.broken || configs.length === 0) return;
    const last = this.display[this.display.length - 1];
    const current = last && last !== h.bars[h.bars.length - 1] ? tuple(last) : null;
    const cols = columnsOf(h.bars);
    const sent = this.materialColumns(materialsUsedBy(configs), this.display);
    this.materialsSent = { ...this.materialsSent, ...sent };
    const materials = Object.fromEntries(Object.entries(sent).map(([name, column]) => [name, column.slice(0, h.bars.length)])) as MaterialColumns;
    const frames = this.feeds?.frames(configs, true) ?? {};
    this.port.post(
      {
        type: "create",
        chart: this.port.chart,
        gen,
        period: this.host.period(),
        cols,
        current,
        engines: configs.map(engineRequest),
        materials: { cols: materials, current: current ? lastValues(sent) : {} },
        frames,
      },
      transferOf(cols, materials, frames),
    );
  }

  private onMessage(m: Exclude<FromWorker, { type: "fatal" }>): void {
    this.broken = false;
    if (m.type === "judged") {
      const hits = this.alerts.answer(m.ask, m.hits);
      if (hits.length > 0) this.host.alertHits?.(hits);
      return;
    }
    const run = () => {
      if (m.type === "created") for (const r of m.results) this.accept(r, r.ok ? r.lines : null);
      else for (const r of m.results) this.accept(r, null);
    };
    if (m.type === "created" || m.results.some((r) => !r.ok)) this.preserveTime(run);
    else this.host.guard(run);
    this.host.requestFrame();
  }

  private accept(r: EngineResult, lines: LineInfo[] | null): void {
    const s = this.shown.get(r.id);
    if (!s || s.gen !== r.gen || s.status.kind === "hidden") return;
    if (!r.ok) {
      s.status = { kind: "error", error: r.error, message: r.message };
      s.gen = 0;
      this.timesDirty = true;
      this.clearLines(s);
      if (r.error === "spec") console.warn(`지표 설정 오류(${specName(s.config.spec)}): ${r.message}`);
      else if (r.error === "refused") console.warn(`지표 실행 거절(${specName(s.config.spec)}): ${r.message}`);
      else console.error(`지표 계산 오류(${specName(s.config.spec)}): ${r.message}`);
      return;
    }
    const wasReady = s.status.kind === "ready";
    lines?.forEach((l, i) => {
      const line = s.lines[i];
      if (line) line.shift = l.shift;
    });
    if (lines) s.outputs = lines.slice(s.lines.length).map(({ id, shift }) => ({ id: id as OutputId, shift, points: [], futurePoints: s.outputs?.find((o) => o.id === id)?.futurePoints ?? [] }));
    s.status = { kind: "ready" };
    if (lines !== null || !wasReady) this.timesDirty = true;
    r.draws.forEach((d, i) => {
      const output = s.outputs?.[i - s.lines.length];
      if (output) output.points = applyToPoints(output.points, d);
      const line = s.lines[i];
      if (!line) return;
      const prevLen = line.points.length;
      const lastT = line.points[prevLen - 1]?.t;
      const firstPoint = d.op === "update" && line.overlay && prevLen === 0;
      line.points = applyToPoints(line.points, d);
      if (lines !== null || !wasReady || d.op === "set") {
        line.legendDirty = true;
        if (d.op === "set") this.timesDirty = true;
      } else if (d.op === "update") {
        if (!this.timesDirty && !(lastT !== undefined && d.point.t < lastT)) this.allTimes.add(d.point.t);
        this.updateLineLegend(line, s.config, prevLen, lastT, d.point);
      }
      if (!lines) return this.queue.push(line, firstPoint ? { op: "set", points: line.points } : d);
      this.queue.forget(line);
      this.draw(line, line.points);
    });
    if (lines && s.cloud) this.drawCloud(s);
  }

  private onBroken(): void {
    this.broken = true;
    this.timesDirty = true;
    this.preserveTime(() => {
      for (const s of this.shown.values()) {
        if (s.status.kind === "hidden" || !usesWorker(s.config)) continue;
        s.status = { kind: "error", error: "calc", message: "" };
        s.gen = 0;
        this.clearLines(s);
      }
    });
    this.host.requestFrame();
  }

  private paneOf(config: IndicatorConfig): number {
    return config.panel === "price" ? 0 : 1 + this.panels.findIndex((p) => p.id === config.panel);
  }

  /** 빈 pane은 라이브러리가 지우므로 앞 pane부터 붙인다. */
  private clearPanelAnchors(): void {
    for (const anchor of this.panelAnchors.values()) this.host.chart.removeSeries(anchor);
    this.panelAnchors.clear();
  }

  private rebuildSeries(): void {
    this.drain();
    this.ghost.erase();
    this.clearPanelAnchors();
    const old = new Map<string, Line[]>();
    for (const [id, s] of this.shown) {
      const lines = s.lines;
      old.set(id, lines);
      s.lines = [];
      for (const line of lines) this.removeLine(line);
      if (s.cloud) {
        this.host.chart.removeSeries(s.cloud);
        s.cloud = undefined;
      }
    }
    for (const config of this.configs) {
      if (this.paneOf(config) !== 0) continue;
      const s = this.shown.get(config.id);
      if (s) {
        s.lines = this.addLines(config, old.get(config.id) ?? []);
        s.cloud = this.addCloud(config);
      }
    }
    for (let i = 0; i < this.panels.length; i++) {
      const panel = this.panels[i]!;
      const pane = i + 1;
      let addedOnPane = 0;
      for (const config of this.configs) {
        if (config.panel !== panel.id) continue;
        const s = this.shown.get(config.id);
        if (!s) continue;
        s.lines = this.addLines(config, old.get(config.id) ?? []);
        addedOnPane += s.lines.length;
      }
      if (addedOnPane === 0) {
        const anchor = addOverlayLine(
          this.host.chart,
          { visible: false, priceLineVisible: false, lastValueVisible: false, title: "" },
          pane,
          false,
        );
        this.panelAnchors.set(panel.id, anchor);
      }
    }
    for (const s of this.shown.values()) {
      if (isFinancial(s.config.spec)) this.drawFinancial(s);
      else if (usesQuoteTotalsFeed(s.config.spec)) {
        this.updateQuoteStatus(s);
        if (s.config.visible) {
          for (const line of s.lines) {
            line.points = this.buildQuotePoints(this.quotes.totalsView(), s.config.spec, line.id);
            if (line.points.length) this.draw(line, line.points);
          }
        }
      } else if (isQuoteDepth(s.config.spec) || isFreshWall(s.config.spec)) {
        this.updateQuoteDepthStatus(s);
      } else if (isTickCvd(s.config.spec)) {
        this.updateTickCvdStatus(s);
        if (s.config.visible) {
          for (const line of s.lines) {
            line.points = this.buildTickCvdPoints(line);
            if (line.points.length) this.draw(line, line.points);
          }
        }
      } else if (isProgramFlow(s.config.spec)) {
        this.updateProgramStatus(s);
        if (s.config.visible) {
          const data = this.micro.programSeriesFor(s.config);
          for (const line of s.lines) {
            line.points = this.programLinePoints(line.id, data);
            if (line.points.length) this.draw(line, line.points);
          }
        }
      } else if (isInvestorFlow(s.config.spec)) {
        this.updateInvestorStatus(s);
        if (s.config.visible) {
          const data = this.investors.seriesFor(s.config);
          for (const line of s.lines) {
            line.points = this.investorLinePoints(line.id, data);
            if (line.points.length) this.draw(line, line.points);
          }
        }
      } else if (isTapeVelocity(s.config.spec)) {
        this.updateTapeVelocityStatus(s);
        if (s.config.visible) {
          for (const line of s.lines) {
            line.points = this.buildTapeVelocityPoints(line, s.config.spec);
            if (line.points.length) this.draw(line, line.points);
          }
        }
      } else if (isForeignBrokerFlow(s.config.spec)) {
        this.updateForeignBrokerStatus(s);
        if (s.config.visible) {
          const data = this.micro.foreignBrokerSeriesFor(s.config);
          for (const line of s.lines) {
            line.points = this.foreignBrokerLinePoints(line.id, data);
            if (line.points.length) this.draw(line, line.points);
          }
        }
      } else if (isProPriceOverlay(s.config.spec)) {
        this.syncProIndicator(s);
      } else {
        for (const line of s.lines) if (line.points.length) this.draw(line, line.points);
        if (s.cloud) this.drawCloud(s);
      }
    }
    this.drawGhost();
  }

  private addLines(config: IndicatorConfig, kept: readonly Line[]): Line[] {
    const pane = this.paneOf(config);
    const mergedVolume = this.isVolumeMergedWithOther(config);
    return specLines(config.spec).map((id, i): Line => {
      const plot = this.addPlot(config, id, pane);
      const { series } = plot;
      // 새 pane은 차트 단위 rightPriceScale을 물려받는데, 가격 패널의 축 모드(%·로그)를 바꾸면 그 값도 바뀐다.
      if (pane > 0) {
        series.priceScale().applyOptions({
          mode: isQuoteRatio(config.spec) ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
          scaleMargins: this.panelScaleMargins(config, id),
        });
      }
      if (isVolumeOverPrice(config)) series.priceScale().applyOptions({ mode: PriceScaleMode.Normal, scaleMargins: volumeOverlayMargins(config.style) });
      if ((isVolumeOverPrice(config) || mergedVolume) && id === "volume") series.setSeriesOrder(0);
      const guides = i === 0 ? (GUIDES[config.spec.kind] ?? []).map((price) => series.createPriceLine(this.guide(price))) : [];
      const same = kept.find((line) => line.id === id);
      if (offPriceScale(config, id)) series.priceScale().applyOptions({ mode: PriceScaleMode.Normal, scaleMargins: CUSTOM_PRICE_PANE_MARGINS });
      const line: Line = {
        ...plot,
        priceOverlay: isOverlay(config, id),
        id,
        shape: lineShape(config, id),
        paint: customPaint(config, id),
        shift: same?.shift ?? 0,
        barOpacity: effectiveBarOpacity(config),
        points: same?.points ?? [],
        futurePoints: same?.futurePoints ?? [],
        drawnLastT: null,
        guides,
        legendValues: new TrackedValues(),
        legendDirty: true,
        legendHasGap: false,
      };
      this.replayFuture.attachVolumeGhost(line, config.visible);
      return line;
    });
  }

  setPanelTopMargins(topMargins: ReadonlyMap<Panel["id"], number>): void {
    const previous = this.panelTopMargins;
    this.panelTopMargins = topMargins;
    for (const { config, lines } of this.shown.values()) {
      if (!topMargins.has(config.panel) && !previous.has(config.panel)) continue;
      for (const line of lines) line.series.priceScale().applyOptions({ scaleMargins: this.panelScaleMargins(config, line.id) });
    }
  }

  private panelScaleMargins(config: IndicatorConfig, id: LineId): PriceScaleMargins {
    const top = this.panelTopMargins.get(config.panel);
    if (top !== undefined) return { top, bottom: this.sharesVolumeScale(config, id) ? 0 : 0.08 };
    if (id !== "volume") return { top: 0.14, bottom: 0.08 };
    return { top: this.isVolumeMergedWithOther(config) ? 0.45 : 0.12, bottom: 0 };
  }

  private sharesVolumeScale(config: IndicatorConfig, id: LineId): boolean {
    const scaleId = this.lineScaleId(config, id);
    return this.configs.some((other) => other.panel === config.panel && other.spec.kind === "volume" && this.lineScaleId(other, "volume") === scaleId);
  }

  private lineScaleId(config: IndicatorConfig, id: LineId): string {
    if (isVolumeOverPrice(config)) return `volume:${config.id}`;
    if (hasOwnScale(config, id) || offPriceScale(config, id)) return customScaleId(config, id);
    if (isBarLine(id) && isZeroAligned(config, id)) return `${id}:${config.id}`;
    if (id === "programShare" || id === "tapeStrength") return `${id}:${config.id}`;
    return this.paneOf(config) > 0 ? priceScaleIdFor(config, this.resolvedScaleOf(config).slot) : "right";
  }

  private linePriceFormat(config: IndicatorConfig, id: LineId): PriceFormat {
    if (id === "programShare" || id === "tapeStrength") return axisPriceFormat("%", 0.1);
    return this.priceFormat(config);
  }

  private addPlot(config: IndicatorConfig, id: LineId, pane: number): Plot {
    const priceFormat = this.linePriceFormat(config, id);
    const scaleId = this.lineScaleId(config, id);
    const scaleOverride = scaleId === "right" ? {} : { priceScaleId: scaleId };
    if (isQuoteRatio(config.spec) || isNetArea(config, id) || (isCustom(config.spec) && (lineShape(config, id) === "area" || drawsBySign(config, id)) && !isOverlay(config, id))) {
      const options = { ...this.baselineOptions(config, id), priceFormat, ...scaleOverride, ...this.zeroAlignment(config, id) };
      return {
        overlay: true,
        baseline: { baseValue: options.baseValue, top: options.topColor, bottom: options.bottomColor },
        series: addBaselineOverlay(this.host.chart, options, pane),
      };
    }
    const options = { ...this.lineOptions(config, id), priceFormat, ...scaleOverride, ...this.zeroAlignment(config, id) };
    const bar = isFinancial(config.spec) ? isFinancialBar(config.spec.kind) : lineShape(config, id) === "bar";
    if (!bar) return { overlay: true, series: addOverlayLine(this.host.chart, options, pane, isOverlay(config, id)) };
    return { overlay: false, series: this.host.chart.addSeries(HistogramSeries, options, pane) };
  }

  private zeroAlignment(config: IndicatorConfig, id: LineId) {
    if (!isZeroAligned(config, id)) return {};
    return {
      autoscaleInfoProvider: (autoscale: () => AutoscaleInfo | null): AutoscaleInfo | null => {
        const info = autoscale();
        const aligned = info === null ? null : this.zeroAlignedRangesOf(config.id);
        return info === null || aligned === null ? info : { ...info, priceRange: lineShape(config, id) === "bar" ? aligned.bars : aligned.line };
      },
    };
  }

  private zeroAlignedRangesOf(configId: string): ZeroAlignedRanges | null {
    const shown = this.shown.get(configId);
    const pair = shown ? customZeroPair(shown.config) : null;
    const line = shown?.lines.find((entry) => (pair ? entry.id === pair.line : entry.id === "flowCum" || entry.id === "foreignBrokerCum"));
    const bars = shown?.lines.find((entry) => (pair ? entry.id === pair.bar : isBarLine(entry.id)));
    if (!line || !bars) return null;
    const drawn = this.replayFuture.fullBars() ?? this.display;
    const range = this.visibleLogicalRange();
    const from = range === null ? -Infinity : (drawn[Math.max(0, Math.floor(range.from))]?.t ?? -Infinity);
    const to = range === null ? Infinity : (drawn[Math.max(0, Math.ceil(range.to))]?.t ?? Infinity);
    return zeroAlignedRanges(signedExtent(line.points, from, to), signedExtent(bars.points, from, to));
  }

  private guide(price: number) {
    return { price, color: this.host.tokens().line, lineWidth: 1 as const, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: "" };
  }

  private addCloud(config: IndicatorConfig): IchimokuCloudSeries | undefined {
    if (cloudLineIds(config) === null) return undefined;
    return addIchimokuCloud(this.host.chart, this.cloudOptions(config), 0);
  }

  private cloudOptions(config: IndicatorConfig, shown?: Shown) {
    const style = ichimokuStyleOf(config.style);
    const tokens = this.host.tokens();
    const opacities = ichimokuLineOpacities(tokens.chartBg);
    const pair = cloudLineIds(config) ?? (["spanA", "spanB"] as const);
    const [bull, bear] = isCustom(config.spec) ? pair : (["cloudBull", "cloudBear"] as const);
    const bullColor = resolvePartColor(config, bull, tokens, opacities.spanA);
    const bearColor = resolvePartColor(config, bear, tokens, opacities.spanB);
    const spanA = shown?.lines.find((l) => l.id === pair[0])?.points ?? [];
    const spanB = shown?.lines.find((l) => l.id === pair[1])?.points ?? [];
    const rawDimAfterT = this.replayFuture.cloudDimAfterT(spanA, spanB);
    const dimAfterTime = rawDimAfterT === undefined
      ? undefined
      : rawDimAfterT === null
        ? null
        : (toChartTime(rawDimAfterT) as number);
    return {
      visible: config.visible && style.showCloud && pair.every((id) => lineShape(config, id) !== "hidden"),
      priceLineVisible: false,
      lastValueVisible: false,
      title: "",
      bullColor,
      bearColor,
      dimAfterTime,
      dimBullColor: mixOpaqueHex(bullColor, tokens.chartBg, INDICATOR_DIM_MIX),
      dimBearColor: mixOpaqueHex(bearColor, tokens.chartBg, INDICATOR_DIM_MIX),
      opacity: style.cloudOpacity,
      priceFormat: this.priceFormat(config),
      autoscaleInfoProvider: this.host.scalePriceOnly?.() ? EXCLUDE_AUTOSCALE : undefined,
    };
  }

  private drawCloud(s: Shown): void {
    if (!s.cloud) return;
    if (this.replayFuture.isActive()) {
      s.cloud.applyOptions(this.cloudOptions(s.config, s));
    }
    const pair = cloudLineIds(s.config);
    const spanALine = s.lines.find((l) => l.id === pair?.[0]);
    const spanBLine = s.lines.find((l) => l.id === pair?.[1]);
    const spanA = spanALine ? this.replayFuture.mergedPoints(spanALine, spanALine.points) : [];
    const spanB = spanBLine ? this.replayFuture.mergedPoints(spanBLine, spanBLine.points) : [];
    s.cloud.setData(buildIchimokuCloudPoints(spanA, spanB, this.replayFuture.fullBars() ?? this.display));
  }

  private ichimokuLineStyle(config: IndicatorConfig, id: LineId) {
    const style = ichimokuStyleOf(config.style);
    const tokens = this.host.tokens();
    const palette = ichimokuPalette(tokens, config.style.colors);
    const opacities = ichimokuLineOpacities(tokens.chartBg);
    const baseWidth = config.style.width;
    const lineStyle = isDashedIndicatorColor(partColor(config.spec, config.style.colors, id)) ? ("dashed" as const) : ("solid" as const);
    switch (id) {
      case "conversion":
        return { visible: config.visible && style.showConversion, color: palette.conversion, lineWidth: ichimokuLineWidth(baseWidth, id), lineStyle, opacity: opacities.conversion };
      case "base":
        return { visible: config.visible && style.showBase, color: palette.base, lineWidth: ichimokuLineWidth(baseWidth, id), lineStyle, opacity: opacities.base };
      case "spanA":
        return { visible: config.visible && style.showSpanA, color: palette.spanA, lineWidth: ichimokuLineWidth(baseWidth, id), lineStyle, opacity: opacities.spanA };
      case "spanB":
        return { visible: config.visible && style.showSpanB, color: palette.spanB, lineWidth: ichimokuLineWidth(baseWidth, id), lineStyle, opacity: opacities.spanB };
      case "lagging":
        return { visible: config.visible && style.showLagging, color: palette.lagging, lineWidth: ichimokuLineWidth(baseWidth, id), lineStyle: "dashed" as const, opacity: opacities.lagging };
      default:
        return null;
    }
  }

  private ichimokuCloudStatusText(spanAVal: number, spanBVal: number): string {
    const bull = spanAVal >= spanBVal;
    const mid = (spanAVal + spanBVal) / 2;
    const pct = mid !== 0 ? ((Math.abs(spanAVal - spanBVal) / mid) * 100).toFixed(1) : "0.0";
    return `${bull ? "양운" : "음운"} ${pct}%`;
  }

  private ichimokuLegendValues(config: IndicatorConfig, s: Shown, time: UnixSeconds, tokens: ThemeTokens): LegendValue[] {
    const style = ichimokuStyleOf(config.style);
    const palette = ichimokuPalette(tokens, config.style.colors);
    const out: LegendValue[] = [];
    const labels: Partial<Record<LineId, { shown: boolean; color: string }>> = {
      conversion: { shown: style.showConversion, color: palette.conversion },
      base: { shown: style.showBase, color: palette.base },
      spanA: { shown: style.showSpanA, color: palette.spanA },
      spanB: { shown: style.showSpanB, color: palette.spanB },
      lagging: { shown: style.showLagging, color: palette.lagging },
    };
    let spanAVal: number | undefined;
    let spanBVal: number | undefined;
    for (const line of s.lines) {
      const pt = this.pointForLegend(line, time);
      if (line.id === "spanA") spanAVal = pt?.v;
      if (line.id === "spanB") spanBVal = pt?.v;
      const info = labels[line.id];
      if (!info || !info.shown) continue;
      out.push({ text: this.legendText(config, pt), color: info.color });
    }
    if (style.showCloud && spanAVal !== undefined && spanBVal !== undefined) {
      const bull = spanAVal >= spanBVal;
      out.push({ text: this.ichimokuCloudStatusText(spanAVal, spanBVal), color: bull ? palette.spanA : palette.spanB });
    }
    return out;
  }

  setFocus(id: string | null): void {
    if (id === this.focusId) return;
    this.focusId = id;
    this.host.guard(() => {
      for (const s of this.shown.values()) this.styleLines(s);
    });
    this.host.requestFrame();
  }

  private fades(config: IndicatorConfig): boolean {
    return this.focusId !== null && config.id !== this.focusId;
  }

  private toned(config: IndicatorConfig, color: string) {
    const dimColor = mixOpaqueHex(color, this.host.tokens().chartBg, INDICATOR_DIM_MIX);
    return { color: this.fades(config) ? dimColor : color, dimColor };
  }

  private lineOptions(config: IndicatorConfig, id: LineId) {
    const tokens = this.host.tokens();
    const common = {
      visible: config.visible,
      priceLineVisible: false,
      lastValueVisible: false,
      title: "",
    };
    if (isQuoteTotals(config.spec)) {
      const color = resolvePartColor(config, id, tokens);
      return { ...common, ...this.toned(config, color), lineWidth: THIN_TOTALS_LINE_WIDTH, crosshairMarkerVisible: false, autoscaleInfoProvider: autoscaleFromZero };
    }
    const autoscaleInfoProvider = this.host.scalePriceOnly?.() ? EXCLUDE_AUTOSCALE : undefined;
    if (config.spec.kind === "ichimoku") {
      const ichi = this.ichimokuLineStyle(config, id);
      if (ichi) {
        return {
          ...common,
          ...ichi,
          ...this.toned(config, ichi.color),
          halo: config.id === this.previewId,
          ...(isOverlay(config, id) ? { autoscaleInfoProvider } : {}),
        };
      }
    }
    const colorToken = partColor(config.spec, config.style.colors, id);
    const color = indicatorColorValue(tokens, colorToken);
    if (isCustom(config.spec)) return this.customLineOptions(config, id, color, common, autoscaleInfoProvider);
    if (isBarLine(id) || (isFinancial(config.spec) && isFinancialBar(config.spec.kind))) return common;
    const line = {
      ...common,
      ...this.toned(config, color),
      lineWidth: config.style.width,
      lineStyle: isDashedIndicatorColor(colorToken) ? ("dashed" as const) : ("solid" as const),
      opacity: 1,
    };
    return isOverlay(config, id) ? { ...line, halo: config.id === this.previewId, autoscaleInfoProvider } : { ...line, crosshairMarkerVisible: false };
  }

  private customLineOptions(
    config: IndicatorConfig,
    id: LineId,
    color: string,
    common: { visible: boolean; priceLineVisible: boolean; lastValueVisible: boolean; title: string },
    autoscaleInfoProvider: (() => null) | undefined,
  ) {
    const shape = lineShape(config, id);
    const base = { ...common, visible: config.visible && shape !== "hidden" };
    if (shape === "bar") return base;
    const overlay = isOverlay(config, id);
    const line = {
      ...base,
      ...this.toned(config, color),
      ...customStroke(config, id),
      opacity: 1,
      ...(shape === "area" && overlay ? { fillColor: withAlpha(color, CUSTOM_AREA_ALPHA) } : {}),
    };
    return overlay ? { ...line, halo: config.id === this.previewId, autoscaleInfoProvider } : { ...line, crosshairMarkerVisible: false };
  }

  private baselineOptions(config: IndicatorConfig, id: LineId) {
    const tokens = this.host.tokens();
    const paint = customPaint(config, id);
    const signed = drawsBySign(config, id);
    const own = paint !== undefined && !signed ? indicatorColorValue(tokens, paint.color) : null;
    const net = !isQuoteRatio(config.spec);
    const [topColor, bottomColor] = isQuoteRatio(config.spec)
      ? [resolvePartColor(config, "ask", tokens), resolvePartColor(config, "bid", tokens)]
      : isQuoteTotals(config.spec)
        ? [tokens.down, tokens.up]
        : own !== null
          ? [own, own]
          : [tokens.up, tokens.down];
    const dimTopColor = mixOpaqueHex(topColor, tokens.chartBg, INDICATOR_DIM_MIX);
    const dimBottomColor = mixOpaqueHex(bottomColor, tokens.chartBg, INDICATOR_DIM_MIX);
    const faded = this.fades(config);
    return {
      visible: config.visible && lineShape(config, id) !== "hidden",
      priceLineVisible: false,
      lastValueVisible: false,
      title: "",
      color: faded ? dimTopColor : topColor,
      baseValue: net ? 0 : 1,
      topColor: faded ? dimTopColor : topColor,
      bottomColor: faded ? dimBottomColor : bottomColor,
      dimTopColor,
      dimBottomColor,
      filled: paint ? lineShape(config, id) === "area" : fillsBaseline(config),
      lineWidth: paint ? customStroke(config, id).lineWidth : baselineLineWidth(config),
      opacity: 1,
    };
  }

  private styleLines(s: Shown): void {
    s.lines.forEach((line) => {
      const paint = customPaint(s.config, line.id);
      if (paint && line.paint && !samePaint(paint, line.paint)) {
        line.paint = { ...paint, signed: line.paint.signed };
        line.legendDirty = true;
        if ((!line.overlay || paint.colored) && line.points.length) {
          this.queue.forget(line);
          this.draw(line, line.points);
        }
      }
      if (line.overlay && line.baseline) {
        const options = this.baselineOptions(s.config, line.id);
        const baselineChanged =
          line.baseline.baseValue !== options.baseValue ||
          line.baseline.top !== options.topColor ||
          line.baseline.bottom !== options.bottomColor;
        line.baseline = { baseValue: options.baseValue, top: options.topColor, bottom: options.bottomColor };
        line.series.applyOptions(options);
        if (baselineChanged && line.points.length) {
          this.queue.forget(line);
          this.draw(line, line.points);
        }
      } else {
        line.series.applyOptions(this.lineOptions(s.config, line.id));
      }
      line.guides.forEach((g) => g.applyOptions({ color: this.host.tokens().line }));
    });
    if (s.cloud) s.cloud.applyOptions(this.cloudOptions(s.config, s));
  }

  private priceFormat(config: IndicatorConfig): PriceFormat {
    const financialFormat = this.financialStore.priceFormat(config, this.axisGeometry(config));
    if (financialFormat !== null) return financialFormat;
    if (isFlow(config.spec)) {
      return axisPriceFormat(config.spec.unit, config.spec.unit === "shares" ? 1 : 0.01, this.axisGeometry(config));
    }
    if (isForeignBrokerFlow(config.spec)) {
      return axisPriceFormat("shares", 1, this.axisGeometry(config));
    }
    if (isTapeVelocity(config.spec)) {
      return config.spec.metric === "buyRatio"
        ? axisPriceFormat("%", 0.1, this.axisGeometry(config))
        : axisPriceFormat(config.spec.metric === "turnover" ? "millionWon" : "number", 0.01, this.axisGeometry(config));
    }
    if (isTickCvd(config.spec)) return axisPriceFormat("millionWon", 0.01, this.axisGeometry(config));
    if (isQuoteRatio(config.spec)) return axisPriceFormat("배", 0.01, this.axisGeometry(config));
    if (isQuoteTotals(config.spec)) {
      switch (config.spec.unit) {
        case "shares":
          return axisPriceFormat("volume", 0.01, this.axisGeometry(config));
        case "won":
          return axisPriceFormat("KRW", 1, this.axisGeometry(config));
      }
    }
    if (config.panel === "price" && !isVolumeOverPrice(config)) {
      return axisPriceFormat(this.host.isIndex() ? "index" : "price", this.host.isIndex() ? 0.01 : 1, this.host.priceAxisGeometry?.() ?? this.axisGeometry(config));
    }
    if (isCustom(config.spec)) return axisPriceFormat(customAxisUnit(config.spec.definition), 0.01, this.axisGeometry(config));
    const unit = config.spec.kind === "volume" ? "volume" : config.spec.kind === "macd" || config.spec.kind === "rsi" || config.spec.kind === "stochSlow" ? "number" : this.host.isIndex() ? "index" : "price";
    return axisPriceFormat(unit, 0.01, this.axisGeometry(config));
  }

  private axisGeometry(config: IndicatorConfig): AxisGeometry {
    const slot = config.panel === "price" ? "right" : this.resolvedScaleOf(config).slot;
    if (slot === "overlay") {
      return { toCoordinate: () => null, lastCoordinates: () => [] };
    }
    if (slot === "left") return this.leftAxisGeometry(config);
    return {
      fontSize: () => this.host.chart.options?.().layout.fontSize ?? this.host.tokens().fontSize,
      formatted: () => {
        const series = this.shown.get(config.id)?.lines[0]?.series;
        if (series) this.host.axisFormatted(series.getPane());
      },
      failed: (error) => {
        const series = this.shown.get(config.id)?.lines[0]?.series;
        if (series) this.host.axisFailed(series.getPane(), error);
      },
      toCoordinate: (value) => this.shown.get(config.id)?.lines[0]?.series.priceToCoordinate(value) ?? null,
      lastCoordinates: () => {
        const series = this.shown.get(config.id)?.lines[0]?.series;
        return series ? this.host.axisCoordinates(series.getPane()) : [];
      },
    };
  }

  private leftAxisGeometry(config: IndicatorConfig): AxisGeometry {
    const series = () => this.shown.get(config.id)?.lines[0]?.series;
    return {
      fontSize: () => this.host.tokens().fontSize,
      width: () => PANE_LEFT_AXIS_WIDTH,
      toCoordinate: (value) => series()?.priceToCoordinate(value) ?? null,
      lastCoordinates: () => [],
    };
  }

  private legendText(config: IndicatorConfig, point: Point | undefined, id?: LineId): string {
    if (id !== undefined && isCustom(config.spec)) return `${id.slice("plot:".length)} ${point ? formatCustom(config, id, point.v, this.host.isIndex()) : "—"}`;
    return point ? this.format(config, point.v) : "—";
  }

  private format(config: IndicatorConfig, v: number): string {
    switch (config.spec.kind) {
      case "volume":
        return formatVolume(v);
      case "rsi":
      case "stochSlow":
      case "macd":
        return formatPrice(v, true);
      default:
        return formatPrice(v, this.host.isIndex());
    }
  }

  private drawFinancial(s: Shown): void {
    if (!isFinancial(s.config.spec) || !s.config.visible) return;
    const period = this.host.period();
    const points = this.financialStore.availablePoints(s.config.spec.kind);
    for (const line of s.lines) {
      line.points = points;
      line.series.applyOptions({ priceFormat: this.priceFormat(s.config) });
      if (line.overlay) line.series.setData(points.map((p, i) => ({ time: toChartTime(p.t), value: p.v, base: p.v, connect: i > 0 && this.financialStore.adjacent(points[i - 1]!.t, p.t, period) })));
      else line.series.setData(points.map((p) => ({ time: toChartTime(p.t), value: p.v, color: p.v >= 0 ? this.host.tokens().upVol : this.host.tokens().downVol })));
      line.drawnLastT = points.at(-1)?.t ?? null;
    }
  }

  private advanceMicro(bar: Bar): void {
    const cvdPt = this.micro.cvdPointAt(bar.t);
    if (cvdPt) {
      for (const s of this.shown.values()) if (s.config.visible && isTickCvd(s.config.spec)) {
        for (const line of s.lines) {
          const point: Point = { t: bar.t, v: tickCvdLineValue(line.id, cvdPt) };
          line.points = applyToPoints(line.points, { op: "update", point });
          this.queue.push(line, { op: "update", point });
        }
      }
    }
    const programPt = this.micro.programPointAt(bar.t);
    if (programPt) {
      for (const s of this.shown.values()) if (s.config.visible && isProgramFlow(s.config.spec)) {
        this.syncProgramFlow(s, true);
      }
    }
    const tapePt = this.micro.tapePointAt(bar.t);
    if (tapePt) {
      for (const s of this.shown.values()) if (s.config.visible && isTapeVelocity(s.config.spec)) {
        this.syncTapeVelocity(s, bar.t);
      }
    }
    const brokerPt = this.micro.foreignBrokerPointAt(bar.t);
    if (brokerPt) {
      for (const s of this.shown.values()) if (s.config.visible && isForeignBrokerFlow(s.config.spec)) {
        this.syncForeignBrokerFlow(s, true);
      }
    }
  }

  private updateTickCvdStatus(s: Shown): void {
    if (!s.config.visible) {
      s.status = { kind: "hidden" };
      return;
    }
    s.status = this.micro.cvdState() === "loading" ? { kind: "pending" } : { kind: "ready" };
  }

  private updateProgramStatus(s: Shown): void {
    if (!s.config.visible) {
      s.status = { kind: "hidden" };
      return;
    }
    s.status = this.micro.programState() === "loading" ? { kind: "pending" } : { kind: "ready" };
  }

  private updateTapeVelocityStatus(s: Shown): void {
    if (!s.config.visible) {
      s.status = { kind: "hidden" };
      return;
    }
    s.status = this.micro.tapeState() === "loading" ? { kind: "pending" } : { kind: "ready" };
  }

  private updateForeignBrokerStatus(s: Shown): void {
    if (!s.config.visible) {
      s.status = { kind: "hidden" };
      return;
    }
    s.status = this.micro.foreignBrokerState() === "loading" ? { kind: "pending" } : { kind: "ready" };
  }

  private updateInvestorStatus(s: Shown): void {
    if (!s.config.visible) {
      s.status = { kind: "hidden" };
      return;
    }
    s.status = this.investors.feedState() === "loading" ? { kind: "pending" } : { kind: "ready" };
  }

  private buildTickCvdPoints(line: Line): Point[] {
    const out: Point[] = [];
    let prevHad = true;
    for (let i = 0; i < this.display.length; i++) {
      const t = this.display[i]!.t;
      const pt = this.micro.cvdPointAt(t);
      if (!pt) {
        prevHad = false;
        continue;
      }
      const v = tickCvdLineValue(line.id, pt);
      out.push(prevHad ? { t, v } : { t, v, break: true });
      prevHad = true;
    }
    const liveT = this.micro.cvdLiveLatestT();
    const lastBarT = this.display.at(-1)?.t ?? null;
    if (liveT !== null && (lastBarT === null || liveT > lastBarT)) {
      const livePt = this.micro.cvdPointAt(liveT);
      if (livePt) out.push({ t: liveT, v: tickCvdLineValue(line.id, livePt) });
    }
    return out;
  }

  private programLinePoints(lineId: LineId, data: ReturnType<MicroIndicatorController["programSeriesFor"]>): Point[] {
    switch (lineId) {
      case "flowBar":
        return data.bar;
      case "flowCum":
        return data.cum;
      case "programShare":
        return data.share;
      default:
        return [];
    }
  }

  private investorLinePoints(lineId: LineId, data: ReturnType<InvestorFlowController["seriesFor"]>): Point[] {
    switch (lineId) {
      case "flowBar":
        return data.bar;
      case "flowCum":
        return data.cum;
      default:
        return [];
    }
  }

  private syncTickCvd(s: Shown, from: UnixSeconds | null): void {
    if (from === null) {
      for (const line of s.lines) {
        line.points = this.buildTickCvdPoints(line);
        this.queue.push(line, { op: "set", points: line.points });
      }
      return;
    }
    const pt = this.micro.cvdPointAt(from);
    if (!pt) return;
    for (const line of s.lines) {
      const lastT = line.points.at(-1)?.t ?? -Infinity;
      if (from < lastT) {
        line.points = this.buildTickCvdPoints(line);
        this.queue.push(line, { op: "set", points: line.points });
      } else {
        const point: Point = { t: from, v: tickCvdLineValue(line.id, pt) };
        line.points = applyToPoints(line.points, { op: "update", point });
        this.queue.push(line, { op: "update", point });
      }
    }
  }

  private syncProgramFlow(s: Shown, tail = false): void {
    const data = this.micro.programSeriesFor(s.config);
    for (const line of s.lines) this.writeFlowLine(s, line, this.programLinePoints(line.id, data), tail);
  }

  private buildTapeVelocityPoints(line: Line, spec: TapeVelocitySpec): Point[] {
    const out: Point[] = [];
    let prevHad = true;
    for (let i = 0; i < this.display.length; i++) {
      const t = this.display[i]!.t;
      const pt = this.micro.tapePointAt(t);
      if (!pt) {
        prevHad = false;
        continue;
      }
      if (line.id === "tapeStrength") {
        if (pt.strength === undefined) {
          prevHad = false;
          continue;
        }
        out.push(prevHad ? { t, v: pt.strength } : { t, v: pt.strength, break: true });
      } else {
        const v = tapeMetricValue(pt, spec.metric);
        const up = pt.buyRatioPct >= 50;
        out.push(prevHad ? { t, v, up } : { t, v, up, break: true });
      }
      prevHad = true;
    }
    const liveT = this.micro.tapeLiveLatestT();
    const lastBarT = this.display.at(-1)?.t ?? null;
    if (liveT !== null && (lastBarT === null || liveT > lastBarT)) {
      const livePt = this.micro.tapePointAt(liveT);
      if (livePt) {
        if (line.id === "tapeStrength") {
          if (livePt.strength !== undefined) out.push({ t: liveT, v: livePt.strength });
        } else {
          out.push({ t: liveT, v: tapeMetricValue(livePt, spec.metric), up: livePt.buyRatioPct >= 50 });
        }
      }
    }
    return out;
  }

  private syncTapeVelocity(s: Shown, from: UnixSeconds | null): void {
    if (!isTapeVelocity(s.config.spec)) return;
    const spec = s.config.spec;
    if (from === null) {
      for (const line of s.lines) {
        line.points = this.buildTapeVelocityPoints(line, spec);
        this.queue.push(line, { op: "set", points: line.points });
      }
      return;
    }
    const pt = this.micro.tapePointAt(from);
    if (!pt) return;
    for (const line of s.lines) {
      if (line.id === "tapeStrength" && pt.strength === undefined) continue;
      const lastT = line.points.at(-1)?.t ?? -Infinity;
      if (from < lastT) {
        line.points = this.buildTapeVelocityPoints(line, spec);
        this.queue.push(line, { op: "set", points: line.points });
      } else {
        const point: Point = line.id === "tapeStrength"
          ? { t: from, v: pt.strength! }
          : { t: from, v: tapeMetricValue(pt, spec.metric), up: pt.buyRatioPct >= 50 };
        line.points = applyToPoints(line.points, { op: "update", point });
        this.queue.push(line, { op: "update", point });
      }
    }
  }

  private foreignBrokerLinePoints(
    lineId: LineId,
    data: ReturnType<MicroIndicatorController["foreignBrokerSeriesFor"]>,
  ): Point[] {
    if (lineId === "foreignBrokerBar") return data.bar;
    if (lineId === "foreignBrokerCum") return data.cum;
    return [];
  }

  private syncForeignBrokerFlow(s: Shown, tail = false): void {
    const data = this.micro.foreignBrokerSeriesFor(s.config);
    for (const line of s.lines) this.writeFlowLine(s, line, this.foreignBrokerLinePoints(line.id, data), tail);
  }

  private syncInvestorFlow(s: Shown, tail = false): void {
    const data = this.investors.seriesFor(s.config);
    for (const line of s.lines) this.writeFlowLine(s, line, this.investorLinePoints(line.id, data), tail);
  }

  private updateQuoteStatus(s: Shown): void {
    if (!s.config.visible) {
      s.status = { kind: "hidden" };
      return;
    }
    const state = this.quotes.totalsView()?.state ?? "loading";
    s.status = state === "loading" ? { kind: "pending" } : { kind: "ready" };
  }

  private updateQuoteDepthStatus(s: Shown): void {
    if (!s.config.visible) {
      s.status = { kind: "hidden" };
      return;
    }
    if (isFreshWall(s.config.spec)) {
      s.status = this.quotes.freshWallState(s.config) === "loading" ? { kind: "pending" } : { kind: "ready" };
      return;
    }
    const state = this.quotes.depthView(s.config.id)?.state ?? "loading";
    s.status = state === "loading" ? { kind: "pending" } : { kind: "ready" };
  }

  private quoteValue(pt: QuoteTotalPoint, spec: QuoteTotalsSpec | QuoteRatioSpec, id: LineId): number | null {
    if (isQuoteRatio(spec)) return quoteRatioValue(pt);
    if (spec.view !== "split") return netQuoteTotal(spec.unit, pt);
    return quoteTotalValue(spec.unit, id === "quoteAsk" ? "ask" : "bid", pt);
  }

  private buildQuotePoints(
    view: QuoteView<QuoteTotalPoint> | null,
    spec: QuoteTotalsSpec | QuoteRatioSpec,
    id: LineId,
  ): Point[] {
    if (!view) return [];
    const out: Point[] = [];
    let prevHad = true;
    for (let i = 0; i < this.display.length; i++) {
      const t = this.display[i]!.t;
      const pt = view.at(t);
      if (!pt) {
        prevHad = false;
        continue;
      }
      const v = this.quoteValue(pt, spec, id);
      if (v === null) {
        prevHad = false;
        continue;
      }
      out.push(prevHad ? { t, v } : { t, v, break: true });
      prevHad = true;
    }
    return out;
  }

  private syncQuoteTotals(s: Shown, from: UnixSeconds | null): void {
    if (!usesQuoteTotalsFeed(s.config.spec)) return;
    const spec = s.config.spec;
    const view = this.quotes.totalsView();
    if (!view || from === null) {
      for (const line of s.lines) {
        line.points = this.buildQuotePoints(view, spec, line.id);
        this.queue.push(line, { op: "set", points: line.points });
      }
      return;
    }
    const start = firstAtOrAfter(this.display, from);
    for (const line of s.lines) {
      let pIdx = firstAtOrAfter(line.points, from);
      let lastDrawnT = line.points.at(-1)?.t ?? -Infinity;
      let needRedraw = false;
      const updates: { index: number | null; point: Point }[] = [];
      for (let i = start; i < this.display.length; i++) {
        const t = this.display[i]!.t;
        while (pIdx < line.points.length && line.points[pIdx]!.t < t) pIdx++;
        const existing = pIdx < line.points.length && line.points[pIdx]!.t === t ? pIdx : -1;
        const q = view.at(t);
        const v = q ? this.quoteValue(q, spec, line.id) : null;
        if (v === null) {
          if (existing >= 0) {
            needRedraw = true;
            break;
          }
          continue;
        }
        let brk = false;
        if (i > 0) {
          const prevQ = view.at(this.display[i - 1]!.t);
          brk = !prevQ || this.quoteValue(prevQ, spec, line.id) === null;
        }
        const point: Point = brk ? { t, v, break: true } : { t, v };
        if (existing >= 0) {
          updates.push({ index: existing, point });
          pIdx++;
        } else if (t > lastDrawnT) {
          updates.push({ index: null, point });
          lastDrawnT = t;
        } else {
          needRedraw = true;
          break;
        }
      }
      if (!needRedraw && pIdx < line.points.length) needRedraw = true;
      if (needRedraw) {
        line.points = this.buildQuotePoints(view, spec, line.id);
        this.queue.push(line, { op: "set", points: line.points });
      } else {
        for (const u of updates) {
          if (u.index !== null) line.points[u.index] = u.point;
          else line.points.push(u.point);
          this.queue.push(line, { op: "update", point: u.point });
        }
      }
    }
  }

  private pointForLegend(line: Line, time: UnixSeconds): Point | undefined {
    const known = pointAtTime(line.points, time);
    if (known !== undefined) return known;
    return this.replayFuture.futurePointForLegend(line, time);
  }

  private toOverlayPoint(pt: Point, { baseline, paint }: { baseline?: BaselineStyle; paint?: CustomPaint }): OverlayPoint {
    const base: OverlayPoint = pt.break
      ? { time: toChartTime(pt.t), value: pt.v, base: pt.v, break: true }
      : { time: toChartTime(pt.t), value: pt.v, base: pt.v };
    const withColor = baseline ? { ...base, color: pt.v >= baseline.baseValue ? baseline.top : baseline.bottom } : base;
    return this.tonedPoint(pt.dim ? { ...withColor, dim: true } : withColor, pt, paint);
  }

  private tonedPoint(row: OverlayPoint, pt: Point, paint: CustomPaint | undefined): OverlayPoint {
    const tone = paint && toneColor(paint, pt, this.host.tokens());
    return tone === undefined ? row : { ...row, color: tone, tone };
  }

  private draw(line: Line, points: readonly Point[]): void {
    const rendered = this.replayFuture.mergedPoints(line, points);
    if (line.paint?.tone === "none") line.paint.signed = rendered.some((point) => point.v < 0);
    if (line.overlay) {
      line.series.setData(line.priceOverlay ? this.overlayRows(rendered, line.paint) : rendered.map((pt) => this.toOverlayPoint(pt, line)));
    } else {
      line.series.setData(rendered.map((pt) => this.toChart(line, pt)));
    }
    line.drawnLastT = rendered.at(-1)?.t ?? null;
  }

  private put(line: Line, pt: Point): void {
    if (line.paint?.tone === "none" && !line.paint.chosen && !line.paint.signed && !line.overlay && pt.v < 0) return this.draw(line, line.points);
    if (line.overlay) {
      const row = line.priceOverlay ? this.overlayPoint(pt, line.paint) : this.toOverlayPoint(pt, line);
      if (line.drawnLastT !== null && pt.t < line.drawnLastT) {
        line.series.update(row, true);
      } else {
        line.series.update(row);
        if (line.drawnLastT === null || pt.t > line.drawnLastT) line.drawnLastT = pt.t;
      }
    } else {
      const row = this.toChart(line, pt);
      if (line.drawnLastT !== null && pt.t < line.drawnLastT) {
        line.series.update(row, true);
      } else {
        line.series.update(row);
        if (line.drawnLastT === null || pt.t > line.drawnLastT) line.drawnLastT = pt.t;
      }
    }
  }

  private overlayRows(points: readonly Point[], paint: CustomPaint | undefined): OverlayPoint[] {
    const first = points[0];
    if (!first) return [];
    const bars = this.replayFuture.fullBars() ?? this.display;
    const warmup = bars.slice(0, firstAtOrAfter(bars, first.t));
    return [...warmup.map((b) => ({ time: toChartTime(b.t), base: b.c })), ...points.map((pt) => this.overlayPoint(pt, paint))];
  }

  private overlayPoint(pt: Point, paint: CustomPaint | undefined): OverlayPoint {
    const bars = this.replayFuture.fullBars() ?? this.display;
    const main = bars[firstAtOrAfter(bars, pt.t)];
    const out: OverlayPoint = { time: toChartTime(pt.t), value: pt.v, base: main?.t === pt.t ? main.c : pt.v };
    return this.tonedPoint(pt.dim ? { ...out, dim: true } : out, pt, paint);
  }

  private applyVolumeOverlayMargins(s: Shown): void {
    const scaleMargins = volumeOverlayMargins(s.config.style);
    for (const line of s.lines) {
      line.series.priceScale().applyOptions({ mode: PriceScaleMode.Normal, scaleMargins });
    }
  }

  private redrawBars(s: Shown): void {
    for (const line of s.lines) {
      line.barOpacity = effectiveBarOpacity(s.config);
      if (line.shape === "bar" && line.points.length) {
        this.queue.forget(line);
        this.draw(line, line.points);
      }
    }
  }

  private redrawPriceOverlays(): void {
    for (const s of this.shown.values()) if (usesWorker(s.config) || isProPriceOverlay(s.config.spec)) {
      for (const line of s.lines) if (line.priceOverlay && line.points.length) {
        this.queue.forget(line);
        this.draw(line, line.points);
      }
      if (s.cloud) this.drawCloud(s);
    }
    this.volumeProfile.redraw();
  }

  refreshPriceOverlays(): void {
    this.host.guard(() => this.redrawPriceOverlays());
  }

  private rebaseLeadingSpans(bar: Bar): void {
    if (this.host.isPercentScale && !this.host.isPercentScale()) return;
    for (const s of this.shown.values()) {
      for (const line of s.lines) {
        if (!line.priceOverlay || line.shift <= 0 || line.points.length === 0) continue;
        if (bar.t < line.points[0]!.t) {
          this.queue.push(line, { op: "set", points: line.points });
          continue;
        }
        const pt = pointAtTime(line.points, bar.t);
        if (pt) this.queue.push(line, { op: "update", point: pt });
      }
    }
  }

  private toChart(line: Line, pt: Point) {
    const time = toChartTime(pt.t);
    if (line.shape !== "bar") return { time, value: pt.v };
    const t = this.host.tokens();
    if (line.paint) return { time, value: pt.v, color: customBarColor(line.paint, pt, t, line.barOpacity) };
    if (pt.dim) {
      if (line.id === "volume") return { time, value: pt.v, color: pt.up !== false ? t.candleUpVolDim : t.candleDownVolDim };
      if (line.id === "tapeBar") return { time, value: pt.v, color: mixOpaqueHex(pt.up !== false ? t.up : t.down, t.chartBg, SERIES_DIM_MIX) };
      return { time, value: pt.v, color: mixOpaqueHex(pt.v >= 0 ? t.up : t.down, t.chartBg, SERIES_DIM_MIX) };
    }
    if (line.id === "volume") return { time, value: pt.v, color: withAlpha(pt.up !== false ? t.candleUp : t.candleDown, line.barOpacity) };
    if (line.id === "tapeBar") return { time, value: pt.v, color: withAlpha(pt.up !== false ? t.up : t.down, line.barOpacity) };
    if (line.id === "flowBar" || line.id === "foreignBrokerBar") return { time, value: pt.v, color: withAlpha(pt.v >= 0 ? t.up : t.down, line.barOpacity) };
    return { time, value: pt.v, color: pt.v >= 0 ? t.upVol : t.downVol };
  }

  private clearLines(s: Shown, clearFuture = true): void {
    for (const output of s.outputs ?? []) {
      output.points = [];
      if (clearFuture) output.futurePoints = [];
    }
    for (const line of s.lines) {
      this.queue.forget(line);
      if (line.points.length || (clearFuture && line.futurePoints.length)) line.series.setData([]);
      line.points = [];
      if (clearFuture) line.futurePoints = [];
      line.drawnLastT = null;
      line.legendValues.clear();
      line.legendDirty = true;
      line.legendHasGap = false;
    }
    if (s.cloud) s.cloud.setData([]);
  }

  private removeLine(line: Line): void {
    this.queue.forget(line);
    this.replayFuture.detachVolumeGhost(line);
    this.host.chart.removeSeries(line.series);
  }

  private removeShown(id: string): void {
    const s = this.shown.get(id);
    if (!s) return;
    this.shown.delete(id);
    this.quotes.removeDepthLegend(id);
    for (const line of s.lines) this.removeLine(line);
    if (s.cloud) {
      this.host.chart.removeSeries(s.cloud);
      s.cloud = undefined;
    }
  }

  applyStretch(): void {
    const panes = this.host.chart.panes();
    const height = panes.reduce((sum, pane) => sum + pane.getHeight(), 0);
    const collapsedHeight = this.panels.filter((p) => p.collapsed).length * 30;
    const expandedStretch = 1 + this.panels.reduce((sum, p) => sum + (p.collapsed ? 0 : p.stretch), 0);
    const priceHeight = Math.max(30, (height - collapsedHeight) / expandedStretch);
    panes[0]?.setStretchFactor(1);
    this.panels.forEach((p, i) => {
      panes[i + 1]?.setStretchFactor(p.collapsed ? 30 / priceHeight : p.stretch);
      const element = panes[i + 1]?.getHTMLElement();
      if (element) element.style.visibility = p.collapsed ? "hidden" : "";
    });
  }
}

