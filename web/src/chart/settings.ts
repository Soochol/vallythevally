import type { FlowAggregation, FlowDisplayMode, FlowUnit, FlowView, FreshWallDisplay, IndicatorKind, IndicatorSpec, QuoteRatioView, QuoteTotalsUnit, QuoteTotalsView } from "./indicators/kinds";
import type { Period } from "../api/generated/Period";
import type { QuoteDepthSource } from "../api/generated/QuoteDepthSource";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { isMinutePeriod } from "../lib/symbol";
import { defaultSlotColor, FRESH_WALL_WINDOW_MAX, FRESH_WALL_WINDOW_MIN, isIndicatorColor, isTechnical, type IndicatorColor, KINDS, type Placement, placementOf, placementsOf, setPartColor, validateNonTechnicalSpec } from "./indicators/kinds";
import { scaleDomainOf } from "./indicators/scales";
import { CUSTOM_VIEWS, isPlotWidth, savedPlotDash, storedSpec, type CustomPlotStyle, type CustomPlotStyles } from "./indicators/custom";
import { DEFAULT_DAY_LEVELS, isDayLevelDash, readDayLevels, sameDayLevels, type DayLevelsSettings } from "./dayLevels";
import { type CandleColors, readCandleColors, readSign, sameSign, type SignLook } from "./indicators/signLook";
import { styledLinesOf, withLineLook, type LineLooks } from "./indicators/lineLook";
import { DEFAULT_AVERAGE_LINE, DEFAULT_PRICE_LINE, type PriceLineSettings, readPriceLine, samePriceLine } from "./priceLine";
import { isRightOffset, RIGHT_OFFSET_DEFAULT } from "./rightOffset";

export const PERIOD_PROFILES = ["minute", "D", "W", "M", "Q", "Y"] as const;
export type PeriodProfile = (typeof PERIOD_PROFILES)[number];

export const PERIOD_PROFILE_LABEL: Record<PeriodProfile, string> = {
  minute: "분봉",
  D: "일봉",
  W: "주봉",
  M: "월봉",
  Q: "분기봉",
  Y: "연봉",
};

export const isPeriodProfile = (value: unknown): value is PeriodProfile => isOneOf(PERIOD_PROFILES, value);

export function periodProfileOf(period: Period): PeriodProfile {
  return isMinutePeriod(period) ? "minute" : period;
}

export type ChartStyle = "candle" | "bar" | "line" | "area";
export type PriceScale = "normal" | "log" | "percent";
export type LineWidth = 1 | 2 | 3 | 4 | 5;
export type ExtremeBasis = "last" | "extreme";
export type IndicatorAxis = "auto" | "right" | "left" | "overlay";

export const MAX_INDICATORS_PER_PANEL = 4;
export const MERGED_PANEL_MIN_STRETCH = 0.34;

export interface IchimokuStyle {
  showCloud: boolean;
  showConversion: boolean;
  showBase: boolean;
  showSpanA: boolean;
  showSpanB: boolean;
  showLagging: boolean;
  cloudOpacity: number;
}

export const ICHIMOKU_CLOUD_OPACITY_MIN = 0.08;
export const ICHIMOKU_CLOUD_OPACITY_MAX = 0.35;
export const DEFAULT_ICHIMOKU_STYLE: IchimokuStyle = {
  showCloud: true,
  showConversion: true,
  showBase: true,
  showSpanA: true,
  showSpanB: true,
  showLagging: true,
  cloudOpacity: 0.18,
};

export interface IndicatorConfig {
  id: string;
  spec: IndicatorSpec;
  panel: "price" | Panel["id"];
  visible: boolean;
  alertsOff?: true;
  style: { colors: IndicatorColor[]; width: LineWidth; barOpacity?: number; overlayHeight?: number; ichimoku?: IchimokuStyle; plots?: CustomPlotStyles; lines?: LineLooks; sign?: SignLook };
  axis?: IndicatorAxis;
}

export const DEFAULT_BAR_OPACITY = 0.38;
export const DEFAULT_FLOW_BAR_OPACITY = 0.72;
export const BAR_OPACITY_MIN = 0.1;
export const BAR_OPACITY_MAX = 1;
export const DEFAULT_VOLUME_OVERLAY_HEIGHT = 0.2;
export const VOLUME_OVERLAY_HEIGHT_MIN = 0.1;
export const VOLUME_OVERLAY_HEIGHT_MAX = 0.5;
export const VOLUME_OVERLAY_HEIGHT_STEP = 0.05;

export const defaultBarOpacity = (kind?: IndicatorKind): number =>
  kind === "foreignFlow" || kind === "institutionFlow" || kind === "programFlow" || kind === "foreignBrokerFlow" || kind === "tapeVelocity"
    ? DEFAULT_FLOW_BAR_OPACITY
    : DEFAULT_BAR_OPACITY;

export const barOpacityOf = (style: IndicatorConfig["style"], kind?: IndicatorKind): number =>
  style.barOpacity ?? defaultBarOpacity(kind);
export const overlayHeightOf = (style: IndicatorConfig["style"]): number =>
  style.overlayHeight ?? DEFAULT_VOLUME_OVERLAY_HEIGHT;
export const volumeOverlayMargins = (style: IndicatorConfig["style"]): { top: number; bottom: number } => ({
  top: Math.round((1 - overlayHeightOf(style)) * 100) / 100,
  bottom: 0,
});
export const ichimokuStyleOf = (style: IndicatorConfig["style"]): IchimokuStyle => style.ichimoku ?? DEFAULT_ICHIMOKU_STYLE;
function normalizeIndicatorStyle(kind: IndicatorKind, style: IndicatorConfig["style"]): Record<string, unknown> {
  return {
    colors: style.colors,
    width: style.width,
    barOpacity: barOpacityOf(style, kind),
    overlayHeight: overlayHeightOf(style),
    ...(kind === "ichimoku" ? { ichimoku: ichimokuStyleOf(style) } : {}),
    ...(kind === "custom" ? { plots: style.plots ?? {} } : {}),
    lines: style.lines ?? {},
    sign: style.sign ?? {},
  };
}
export function sameIndicatorStyle(
  kind: IndicatorKind,
  a: IndicatorConfig["style"],
  b: IndicatorConfig["style"],
): boolean {
  return a === b || sameJsonValue(normalizeIndicatorStyle(kind, a), normalizeIndicatorStyle(kind, b));
}
const isBarOpacity = (x: unknown): x is number => isNum(x) && x >= BAR_OPACITY_MIN && x <= BAR_OPACITY_MAX;
const isVolumeOverlayHeight = (x: unknown): x is number =>
  isNum(x) && x >= VOLUME_OVERLAY_HEIGHT_MIN && x <= VOLUME_OVERLAY_HEIGHT_MAX;
const isIchimokuCloudOpacity = (x: unknown): x is number => isNum(x) && x >= ICHIMOKU_CLOUD_OPACITY_MIN && x <= ICHIMOKU_CLOUD_OPACITY_MAX;

function readIchimokuStyle(raw: unknown): IchimokuStyle | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.showCloud !== "boolean"
    || typeof raw.showConversion !== "boolean"
    || typeof raw.showBase !== "boolean"
    || typeof raw.showSpanA !== "boolean"
    || typeof raw.showSpanB !== "boolean"
    || typeof raw.showLagging !== "boolean"
    || !isIchimokuCloudOpacity(raw.cloudOpacity)
  ) return null;
  return {
    showCloud: raw.showCloud,
    showConversion: raw.showConversion,
    showBase: raw.showBase,
    showSpanA: raw.showSpanA,
    showSpanB: raw.showSpanB,
    showLagging: raw.showLagging,
    cloudOpacity: raw.cloudOpacity,
  };
}

export const placementOfConfig = (config: Pick<IndicatorConfig, "panel">): Placement => config.panel === "price" ? "price" : "panel";

export interface Panel {
  id: string;
  /** 가격 패널(1) 대비 높이 비율. */
  stretch: number;
  collapsed?: boolean;
}

/** 칸의 차트 설정(frontend.md §5.5). */
export interface ChartSettings {
  v: 2;
  style: ChartStyle;
  scale: PriceScale;
  indicators: IndicatorConfig[];
  compare: SymbolCode[];
  panels: Panel[];
  visibleBars: number | null;
  rightOffset: number;
  showExtremes: boolean;
  showLegend: boolean;
  showOhlcChange: boolean;
  extremeBasis: ExtremeBasis;
  showDaySeparators: boolean;
  showHorzGrid: boolean;
  showVertGrid: boolean;
  regularHoursOnly: boolean;
  candlesOnTop: boolean;
  scalePriceOnly: boolean;
  dayLevels: DayLevelsSettings;
  priceLine: PriceLineSettings;
  averageLine: PriceLineSettings;
  showOwnTrades: boolean;
  showBarCountdown: boolean;
  candleColors?: CandleColors;
}

export const VISIBLE_BARS_MIN = 10;
export const VISIBLE_BARS_MAX = 2000;

const isVisibleBars = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= VISIBLE_BARS_MIN && x <= VISIBLE_BARS_MAX;

export function clampVisibleBars(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  return Math.min(VISIBLE_BARS_MAX, Math.max(VISIBLE_BARS_MIN, Math.round(n)));
}

export const DEFAULT_PANEL_STRETCH = 0.25;
export const DEFAULT_MINUTE_VOLUME_STRETCH = 0.5514765246463142;
export const DEFAULT_SHOW_OHLC_CHANGE = true;
export const MAX_COMPARE = 3;

const DEFAULT_VOLUME_ID = "01900000-0000-7000-8000-00000000a001";
const DEFAULT_VOLUME_PANEL = "01900000-0000-7000-8000-00000000b001";
const DEFAULT_MA_ID = {
  5: "01900000-0000-7000-8000-00000000a002",
  10: "01900000-0000-7000-8000-00000000a006",
  20: "01900000-0000-7000-8000-00000000a003",
  60: "01900000-0000-7000-8000-00000000a004",
  120: "01900000-0000-7000-8000-00000000a005",
} as const;

function defaultMaLine(period: keyof typeof DEFAULT_MA_ID, color: IndicatorColor): IndicatorConfig {
  return { id: DEFAULT_MA_ID[period], spec: { kind: "ma", method: "sma", period }, panel: "price", visible: true, style: { colors: [color], width: 1 } };
}

const DEFAULT_MA_COLOR = {
  5: "pal-pink-base",
  10: "pal-blue-base",
  20: "pal-orange-soft",
  60: "pal-green-base",
  120: "pal-gray-1",
} as const satisfies Record<keyof typeof DEFAULT_MA_ID, IndicatorColor>;

const defaultMaLines = (periods: readonly (keyof typeof DEFAULT_MA_ID)[]): IndicatorConfig[] =>
  periods.map((period) => defaultMaLine(period, DEFAULT_MA_COLOR[period]));

function defaultVolume(maPeriod: number | null, style: Omit<IndicatorConfig["style"], "colors" | "width"> = {}): IndicatorConfig {
  return { id: DEFAULT_VOLUME_ID, spec: { kind: "volume", maPeriod }, panel: DEFAULT_VOLUME_PANEL, visible: true, style: { colors: ["ind-1"], width: 1, ...style } };
}

const OWN_TRADING_OFF: Pick<ChartSettings, "averageLine" | "showOwnTrades" | "showBarCountdown"> = {
  averageLine: DEFAULT_AVERAGE_LINE,
  showOwnTrades: false,
  showBarCountdown: false,
};

const readOwnTrading = (raw: Record<string, unknown>): typeof OWN_TRADING_OFF => ({
  averageLine: readPriceLine(raw.averageLine) ?? DEFAULT_AVERAGE_LINE,
  showOwnTrades: raw.showOwnTrades === true,
  showBarCountdown: raw.showBarCountdown === true,
});

export const SAVED_CHART_BASE_SETTINGS: ChartSettings = {
  v: 2,
  style: "candle",
  scale: "normal",
  indicators: [
    defaultVolume(20),
    defaultMaLine(5, "ind-1"),
    defaultMaLine(20, "ind-2"),
    defaultMaLine(60, "ind-3"),
    defaultMaLine(120, "ind-4"),
  ],
  compare: [],
  panels: [{ id: DEFAULT_VOLUME_PANEL, stretch: DEFAULT_PANEL_STRETCH }],
  visibleBars: null,
  rightOffset: RIGHT_OFFSET_DEFAULT,
  showExtremes: false,
  showLegend: true,
  showOhlcChange: false,
  extremeBasis: "last",
  showDaySeparators: false,
  showHorzGrid: true,
  showVertGrid: true,
  regularHoursOnly: false,
  candlesOnTop: false,
  scalePriceOnly: false,
  dayLevels: DEFAULT_DAY_LEVELS,
  priceLine: DEFAULT_PRICE_LINE,
  ...OWN_TRADING_OFF,
};

export type PeriodChartSettings = Omit<ChartSettings, "v" | "compare" | "showOhlcChange">;
export type PeriodSettingsMap = Partial<Record<PeriodProfile, PeriodChartSettings>>;
export type PeriodApplyScope = "all" | "indicators";

export function extractPeriodSettings(settings: ChartSettings): PeriodChartSettings {
  const { v: _v, compare: _compare, showOhlcChange: _showOhlcChange, ...periodSettings } = settings;
  return periodSettings;
}

const DEFAULT_PERIOD_VIEW: Omit<PeriodChartSettings, "indicators" | "panels"> = {
  style: "candle",
  scale: "normal",
  visibleBars: null,
  rightOffset: RIGHT_OFFSET_DEFAULT,
  showExtremes: true,
  showLegend: true,
  extremeBasis: "extreme",
  showDaySeparators: true,
  showHorzGrid: true,
  showVertGrid: false,
  regularHoursOnly: false,
  candlesOnTop: false,
  scalePriceOnly: true,
  dayLevels: DEFAULT_DAY_LEVELS,
  priceLine: { ...DEFAULT_PRICE_LINE, on: false },
  ...OWN_TRADING_OFF,
};

const DEFAULT_MINUTE_SETTINGS: PeriodChartSettings = {
  ...DEFAULT_PERIOD_VIEW,
  indicators: [
    defaultVolume(null, { barOpacity: 0.85 }),
    ...defaultMaLines([5, 20, 60, 120]),
  ],
  panels: [{ id: DEFAULT_VOLUME_PANEL, stretch: DEFAULT_MINUTE_VOLUME_STRETCH }],
};

const DEFAULT_DAILY_SETTINGS: PeriodChartSettings = {
  ...DEFAULT_PERIOD_VIEW,
  indicators: [
    defaultVolume(null, { barOpacity: 0.7, overlayHeight: 0.2 }),
    ...defaultMaLines([5, 10, 20, 60, 120]),
  ],
  panels: [{ id: DEFAULT_VOLUME_PANEL, stretch: DEFAULT_PANEL_STRETCH }],
};

export const CODE_DEFAULT_PERIOD_SETTINGS: Readonly<Record<PeriodProfile, PeriodChartSettings>> = {
  minute: DEFAULT_MINUTE_SETTINGS,
  D: DEFAULT_DAILY_SETTINGS,
  W: DEFAULT_DAILY_SETTINGS,
  M: DEFAULT_DAILY_SETTINGS,
  Q: DEFAULT_DAILY_SETTINGS,
  Y: DEFAULT_DAILY_SETTINGS,
};

export function defaultPeriodSettings(profile: PeriodProfile, templates: PeriodSettingsMap = {}): PeriodChartSettings {
  return templates[profile] ?? CODE_DEFAULT_PERIOD_SETTINGS[profile];
}

export function defaultChartSettings(period: Period, templates: PeriodSettingsMap = {}): ChartSettings {
  const newChart = { ...SAVED_CHART_BASE_SETTINGS, showOhlcChange: DEFAULT_SHOW_OHLC_CHANGE };
  return applyPeriodSettings(newChart, defaultPeriodSettings(periodProfileOf(period), templates));
}

export function mergePeriodSettings(
  target: PeriodChartSettings,
  source: PeriodChartSettings,
  scope: PeriodApplyScope,
): PeriodChartSettings {
  switch (scope) {
    case "all":
      return structuredClone(source);
    case "indicators":
      return {
        ...structuredClone(target),
        indicators: structuredClone(source.indicators),
        panels: structuredClone(source.panels),
      };
    default: {
      const _exhaustive: never = scope;
      return _exhaustive;
    }
  }
}

export function applyPeriodSettings(current: ChartSettings, periodSettings: PeriodChartSettings): ChartSettings {
  const cloned = structuredClone(periodSettings);
  return {
    v: 2,
    ...cloned,
    compare: current.compare,
    showOhlcChange: current.showOhlcChange,
  };
}

export function sameJsonValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameJsonValue(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
    const bKeys = Object.keys(b).filter((key) => b[key] !== undefined);
    return aKeys.length === bKeys.length && aKeys.every((key) => Object.hasOwn(b, key) && sameJsonValue(a[key], b[key]));
  }
  return false;
}

export function samePeriodSettings(a: PeriodChartSettings, b: PeriodChartSettings): boolean {
  if (a === b) return true;
  return a.style === b.style
    && a.scale === b.scale
    && a.visibleBars === b.visibleBars
    && a.rightOffset === b.rightOffset
    && a.showExtremes === b.showExtremes
    && a.showLegend === b.showLegend
    && a.extremeBasis === b.extremeBasis
    && a.showDaySeparators === b.showDaySeparators
    && a.showHorzGrid === b.showHorzGrid
    && a.showVertGrid === b.showVertGrid
    && a.regularHoursOnly === b.regularHoursOnly
    && a.candlesOnTop === b.candlesOnTop
    && a.scalePriceOnly === b.scalePriceOnly
    && sameDayLevels(a.dayLevels, b.dayLevels)
    && samePriceLine(a.priceLine, b.priceLine)
    && samePriceLine(a.averageLine, b.averageLine)
    && a.showOwnTrades === b.showOwnTrades
    && a.showBarCountdown === b.showBarCountdown
    && sameSign(a.candleColors, b.candleColors)
    && sameJsonValue(a.panels, b.panels)
    && sameJsonValue(a.indicators, b.indicators);
}

export const CHART_STYLE_LABEL: Record<ChartStyle, string> = {
  candle: "캔들",
  bar: "바",
  line: "라인",
  area: "영역",
};

const CHART_STYLES = ["candle", "bar", "line", "area"] as const satisfies readonly ChartStyle[];
const PRICE_SCALES = ["normal", "log", "percent"] as const satisfies readonly PriceScale[];
const WIDTHS = [1, 2, 3, 4, 5] as const satisfies readonly LineWidth[];
const EXTREME_BASES = ["last", "extreme"] as const satisfies readonly ExtremeBasis[];
const INDICATOR_AXES = ["auto", "right", "left", "overlay"] as const satisfies readonly IndicatorAxis[];

const isOneOf = <T extends string | number>(xs: readonly T[], x: unknown): x is T => (xs as readonly unknown[]).includes(x);
const isEmptyArray = (x: unknown): x is never[] => Array.isArray(x) && x.length === 0;
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isNumOrNull = (x: unknown): x is number | null => x === null || isNum(x);
const QUOTE_TOTALS_VIEWS = ["net", "netLine", "split"] as const satisfies readonly QuoteTotalsView[];
const QUOTE_RATIO_VIEWS = ["area", "line"] as const satisfies readonly QuoteRatioView[];
const QUOTE_TOTALS_UNITS = ["shares", "won"] as const satisfies readonly QuoteTotalsUnit[];
const QUOTE_DEPTH_SOURCES = ["priceMax", "peak", "close"] as const satisfies readonly QuoteDepthSource[];
const FRESH_WALL_DISPLAYS = ["number", "line", "both"] as const satisfies readonly FreshWallDisplay[];
const FLOW_VIEWS = ["area", "line", "oscillator", "lineOscillator"] as const satisfies readonly FlowView[];
const FLOW_DISPLAY_MODES = ["histogram", "line", "both"] as const satisfies readonly FlowDisplayMode[];
const FLOW_AGGREGATIONS = ["bar", "cumulative"] as const satisfies readonly FlowAggregation[];
const FLOW_UNITS = ["eok", "shares"] as const satisfies readonly FlowUnit[];
const isOptionalBool = (x: unknown): x is boolean | undefined => x === undefined || typeof x === "boolean";
const isOptionalFreshWallDisplay = (x: unknown): x is FreshWallDisplay | undefined => x === undefined || isOneOf(FRESH_WALL_DISPLAYS, x);
const isTopLevels = (x: unknown): x is number | null => x === null || (typeof x === "number" && Number.isInteger(x) && x >= 1 && x <= 5);
const isDepthOpacity = (x: unknown): x is number => isNum(x) && x >= 0.2 && x <= 1;

type PeriodScalarSettings = Omit<PeriodChartSettings, "indicators" | "panels">;

function readPeriodScalarSettings(raw: Record<string, unknown>): PeriodScalarSettings | null {
  const {
    style, scale,
    visibleBars = SAVED_CHART_BASE_SETTINGS.visibleBars,
    rightOffset = SAVED_CHART_BASE_SETTINGS.rightOffset,
    showExtremes = SAVED_CHART_BASE_SETTINGS.showExtremes,
    showLegend = SAVED_CHART_BASE_SETTINGS.showLegend,
    extremeBasis = SAVED_CHART_BASE_SETTINGS.extremeBasis,
    showDaySeparators = SAVED_CHART_BASE_SETTINGS.showDaySeparators,
    showHorzGrid = SAVED_CHART_BASE_SETTINGS.showHorzGrid,
    showVertGrid = SAVED_CHART_BASE_SETTINGS.showVertGrid,
    regularHoursOnly = SAVED_CHART_BASE_SETTINGS.regularHoursOnly,
    candlesOnTop = SAVED_CHART_BASE_SETTINGS.candlesOnTop,
    scalePriceOnly = SAVED_CHART_BASE_SETTINGS.scalePriceOnly,
  } = raw;
  if (!isOneOf(CHART_STYLES, style) || !isOneOf(PRICE_SCALES, scale)) return null;
  if (!(visibleBars === null || isVisibleBars(visibleBars)) || !isRightOffset(rightOffset) || typeof showExtremes !== "boolean") return null;
  if (typeof showLegend !== "boolean" || !isOneOf(EXTREME_BASES, extremeBasis)) return null;
  if (typeof showDaySeparators !== "boolean" || typeof showHorzGrid !== "boolean" || typeof showVertGrid !== "boolean" || typeof regularHoursOnly !== "boolean") return null;
  if (typeof candlesOnTop !== "boolean" || typeof scalePriceOnly !== "boolean") return null;
  const dayLevels = raw.dayLevels === undefined ? DEFAULT_DAY_LEVELS : readDayLevels(raw.dayLevels);
  if (dayLevels === null) return null;
  const priceLine = readPriceLine(raw.priceLine) ?? DEFAULT_PRICE_LINE;
  const candleColors = readCandleColors(raw.candleColors);
  return {
    ...(candleColors ? { candleColors } : {}),
    style,
    scale,
    visibleBars,
    rightOffset,
    showExtremes,
    showLegend,
    extremeBasis,
    showDaySeparators,
    showHorzGrid,
    showVertGrid,
    regularHoursOnly,
    candlesOnTop,
    scalePriceOnly,
    dayLevels,
    priceLine,
    ...readOwnTrading(raw),
  };
}

function readIndicatorsAndPanels(raw: Record<string, unknown>): Pick<ChartSettings, "indicators" | "panels"> | null {
  const { indicators, panels } = raw;
  if (!Array.isArray(indicators) || !Array.isArray(panels)) return null;
  const readPanels = panels.map(readPanel);
  const readIndicators = indicators.map(readIndicator);
  if (readPanels.includes(null) || readIndicators.includes(null)) return null;
  const next = { panels: readPanels as Panel[], indicators: readIndicators as IndicatorConfig[] };
  return panelsMatch(next) ? next : null;
}

export function parsePeriodChartSettings(raw: unknown): PeriodChartSettings | null {
  if (!isRecord(raw)) return null;
  const scalars = readPeriodScalarSettings(raw);
  if (!scalars) return null;
  const parts = readIndicatorsAndPanels(raw);
  if (!parts) return null;
  return { ...scalars, ...parts };
}

export function parseChartPeriodTemplates(raw: unknown): { templates: PeriodSettingsMap; clean: boolean } {
  if (raw === undefined) return { templates: {}, clean: true };
  if (!isRecord(raw)) return { templates: {}, clean: false };
  const templates: PeriodSettingsMap = {};
  let clean = true;
  for (const [key, value] of Object.entries(raw)) {
    if (!isPeriodProfile(key)) {
      clean = false;
      continue;
    }
    const parsed = parsePeriodChartSettings(value);
    if (parsed) templates[key] = parsed;
    else clean = false;
  }
  return { templates, clean };
}

export function parseChartSettings(raw: unknown, period: Period = "D"): ChartSettings {
  return parseChartSettingsBundle(raw, period).chartSettings;
}

export function sanitizeChartSettings(raw: unknown): ChartSettings {
  const exact = readChartSettings(raw);
  if (exact) return exact;
  if (!isRecord(raw)) return SAVED_CHART_BASE_SETTINGS;
  const style = isOneOf(CHART_STYLES, raw.style) ? raw.style : SAVED_CHART_BASE_SETTINGS.style;
  const scale = isOneOf(PRICE_SCALES, raw.scale) ? raw.scale : SAVED_CHART_BASE_SETTINGS.scale;
  const visibleBars = raw.visibleBars === null || isVisibleBars(raw.visibleBars)
    ? raw.visibleBars
    : SAVED_CHART_BASE_SETTINGS.visibleBars;
  const rightOffset = isRightOffset(raw.rightOffset) ? raw.rightOffset : SAVED_CHART_BASE_SETTINGS.rightOffset;
  const showLegend = typeof raw.showLegend === "boolean" ? raw.showLegend : SAVED_CHART_BASE_SETTINGS.showLegend;
  const showOhlcChange = typeof raw.showOhlcChange === "boolean" ? raw.showOhlcChange : SAVED_CHART_BASE_SETTINGS.showOhlcChange;
  const dayLevels = readDayLevels(raw.dayLevels) ?? DEFAULT_DAY_LEVELS;
  const priceLine = readPriceLine(raw.priceLine) ?? DEFAULT_PRICE_LINE;
  const candleColors = readCandleColors(raw.candleColors);
  const painted = candleColors ? { candleColors } : {};
  const compare = isCompareList(raw.compare) ? raw.compare : [];
  const rawPanels = Array.isArray(raw.panels) ? raw.panels : [];
  const validPanels: Panel[] = [];
  const panelIds = new Set<string>();
  for (const item of rawPanels) {
    const parsedPanel = readPanel(item);
    if (parsedPanel && !panelIds.has(parsedPanel.id)) {
      panelIds.add(parsedPanel.id);
      validPanels.push(parsedPanel);
    }
  }
  const rawIndicators = Array.isArray(raw.indicators) ? raw.indicators : null;
  if (rawIndicators === null) {
    return { ...SAVED_CHART_BASE_SETTINGS, ...painted, style, scale, visibleBars, rightOffset, showLegend, showOhlcChange, dayLevels, priceLine, ...readOwnTrading(raw), compare };
  }
  const validIndicators: IndicatorConfig[] = [];
  const indicatorIds = new Set<string>();
  for (const item of rawIndicators) {
    const parsedIndicator = readIndicator(item);
    if (!parsedIndicator || indicatorIds.has(parsedIndicator.id)) continue;
    if (parsedIndicator.panel !== "price" && !panelIds.has(parsedIndicator.panel)) continue;
    indicatorIds.add(parsedIndicator.id);
    validIndicators.push(parsedIndicator);
  }
  const panels = prunePanels(validPanels, validIndicators);
  return {
    ...SAVED_CHART_BASE_SETTINGS,
    ...painted,
    style,
    scale,
    visibleBars,
    rightOffset,
    showLegend,
    showOhlcChange,
    dayLevels,
    priceLine,
    ...readOwnTrading(raw),
    compare,
    indicators: validIndicators,
    panels,
  };
}

export function parseChartSettingsBundle(raw: unknown, period: Period): { chartSettings: ChartSettings; settingsByPeriod?: PeriodSettingsMap } {
  const chartSettings = readChartSettings(raw);
  if (!chartSettings) {
    console.warn("chartSettings 모양이 틀려 기본 설정으로 엽니다", raw);
    return { chartSettings: defaultChartSettings(period) };
  }
  if (!isRecord(raw) || raw.byPeriod === undefined) return { chartSettings };
  if (!isRecord(raw.byPeriod)) {
    console.warn("chartSettings.byPeriod 모양이 틀려 무시합니다", raw.byPeriod);
    return { chartSettings };
  }
  const activeProfile = periodProfileOf(period);
  const settingsByPeriod: PeriodSettingsMap = {};
  let hasAny = false;
  for (const [key, value] of Object.entries(raw.byPeriod)) {
    if (!isPeriodProfile(key) || key === activeProfile) continue;
    const parsed = parsePeriodChartSettings(value);
    if (parsed) {
      settingsByPeriod[key] = parsed;
      hasAny = true;
    } else {
      console.warn(`chartSettings.byPeriod.${key} 모양이 틀려 무시합니다`, value);
    }
  }
  return hasAny ? { chartSettings, settingsByPeriod } : { chartSettings };
}

export function serializeChartSettingsBundle(
  chartSettings: ChartSettings,
  period: Period,
  settingsByPeriod?: PeriodSettingsMap,
): ChartSettings | (ChartSettings & { byPeriod: PeriodSettingsMap }) {
  if (!settingsByPeriod) return chartSettings;
  const activeProfile = periodProfileOf(period);
  const byPeriod: PeriodSettingsMap = {};
  let hasAny = false;
  for (const profile of PERIOD_PROFILES) {
    if (profile === activeProfile) continue;
    const slot = settingsByPeriod[profile];
    if (slot) {
      byPeriod[profile] = slot;
      hasAny = true;
    }
  }
  if (!hasAny) return chartSettings;
  return { ...chartSettings, byPeriod };
}

function readChartSettings(raw: unknown): ChartSettings | null {
  if (!isRecord(raw)) return null;
  const scalars = readPeriodScalarSettings(raw);
  if (!scalars) return null;
  const { showOhlcChange = SAVED_CHART_BASE_SETTINGS.showOhlcChange } = raw;
  if (typeof showOhlcChange !== "boolean") return null;
  if (!isCompareList(raw.compare)) return null;
  if (raw.v === 1) return migrateV1({ ...scalars, showOhlcChange, compare: raw.compare, indicators: raw.indicators, panels: raw.panels });
  if (raw.v !== 2) return null;
  const parts = readIndicatorsAndPanels(raw);
  if (!parts) return null;
  return { v: 2, compare: raw.compare, showOhlcChange, ...scalars, ...parts };
}

type V1Kept = PeriodScalarSettings & Pick<ChartSettings, "compare" | "showOhlcChange">;

function migrateV1({ indicators, panels, ...kept }: V1Kept & { indicators: unknown; panels: unknown }): ChartSettings | null {
  if (!isEmptyArray(indicators) || !isEmptyArray(panels)) return null;
  return { ...SAVED_CHART_BASE_SETTINGS, ...kept };
}

function readPanel(raw: unknown): Panel | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !isNum(raw.stretch)) return null;
  if (raw.collapsed !== undefined && typeof raw.collapsed !== "boolean") return null;
  return { id: raw.id, stretch: raw.stretch > 0 ? raw.stretch : DEFAULT_PANEL_STRETCH, ...(raw.collapsed === undefined ? {} : { collapsed: raw.collapsed }) };
}

function readPlotStyles(raw: unknown): CustomPlotStyles | null {
  if (!isRecord(raw)) return null;
  const styles: [string, CustomPlotStyle][] = [];
  for (const [label, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) return null;
    const { color, width, view } = entry;
    const dash = savedPlotDash(entry);
    if (width !== undefined && !isPlotWidth(width)) return null;
    if (view !== undefined && !isOneOf(CUSTOM_VIEWS, view)) return null;
    styles.push([label, {
      ...(isIndicatorColor(color) ? { color } : {}),
      ...(width === undefined ? {} : { width }),
      ...(view === undefined ? {} : { view }),
      ...(dash === undefined ? {} : { dash }),
    }]);
  }
  return Object.fromEntries(styles);
}

function readLineLooks(spec: IndicatorSpec, raw: unknown): LineLooks {
  if (!isRecord(raw)) return {};
  return styledLinesOf(spec).reduce<LineLooks>((looks, id) => {
    const entry = raw[id];
    if (!isRecord(entry)) return looks;
    const { width, dash, hidden } = entry;
    return withLineLook(looks, [id], {
      width: isOneOf(WIDTHS, width) ? width : undefined,
      dash: isDayLevelDash(dash) ? dash : undefined,
      hidden: hidden === true ? hidden : undefined,
    });
  }, {});
}

const readParams = (raw: unknown): Record<string, number> | null =>
  isRecord(raw) && Object.values(raw).every(isNum) ? { ...(raw as Record<string, number>) } : null;

function readIndicator(raw: unknown): IndicatorConfig | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.panel !== "string" || typeof raw.visible !== "boolean") return null;
  const spec = readSpecShape(raw.spec);
  const style = raw.style;
  if (!spec || (!isTechnical(spec) && !validateNonTechnicalSpec(spec).ok) || !isRecord(style) || !isOneOf(WIDTHS, style.width)) return null;
  const rawColors = style.colors;
  if (!Array.isArray(rawColors)) return null;
  let colors: IndicatorColor[] = rawColors.map((entry, slot) => (isIndicatorColor(entry) ? entry : defaultSlotColor(spec, slot)));
  const barOpacity = style.barOpacity;
  if (barOpacity !== undefined && !isBarOpacity(barOpacity)) return null;
  const overlayHeight = style.overlayHeight;
  if (overlayHeight !== undefined && !isVolumeOverlayHeight(overlayHeight)) return null;
  const ichimoku = style.ichimoku === undefined ? undefined : readIchimokuStyle(style.ichimoku);
  if (style.ichimoku !== undefined && ichimoku === null) return null;
  const plots = spec.kind !== "custom" || style.plots === undefined ? undefined : readPlotStyles(style.plots);
  if (plots === null) return null;
  const lines = readLineLooks(spec, style.lines);
  const sign = readSign(spec.kind, style.sign);
  if (spec.kind === "ichimoku" && isRecord(style.ichimoku)) {
    if (isIndicatorColor(style.ichimoku.spanAColor)) colors = setPartColor(spec, colors, "spanA", style.ichimoku.spanAColor);
    if (isIndicatorColor(style.ichimoku.spanBColor)) colors = setPartColor(spec, colors, "spanB", style.ichimoku.spanBColor);
  }
  if (spec.kind === "quoteDepth" && isRecord(raw.spec) && ("askColor" in raw.spec || "bidColor" in raw.spec)) {
    const ask = isIndicatorColor(raw.spec.askColor) ? raw.spec.askColor : defaultSlotColor(spec, 0);
    const bid = isIndicatorColor(raw.spec.bidColor) ? raw.spec.bidColor : defaultSlotColor(spec, 1);
    colors = [ask, bid];
  }
  const axis = raw.axis;
  if (axis !== undefined && !isOneOf(INDICATOR_AXES, axis)) return null;
  return {
    id: raw.id,
    spec,
    panel: raw.panel,
    visible: raw.visible,
    ...(raw.alertsOff === true ? { alertsOff: true as const } : {}),
    style: {
      colors,
      width: style.width,
      ...(barOpacity === undefined ? {} : { barOpacity }),
      ...(overlayHeight === undefined ? {} : { overlayHeight }),
      ...(ichimoku === undefined || ichimoku === null ? {} : { ichimoku }),
      ...(plots === undefined ? {} : { plots }),
      ...(Object.keys(lines).length === 0 ? {} : { lines }),
      ...(sign ? { sign } : {}),
    },
    ...(axis === undefined || axis === "auto" ? {} : { axis }),
  };
}

function viewBeforeViews(displayMode: FlowDisplayMode, aggregation: FlowAggregation): FlowView {
  if (displayMode === "both") return "lineOscillator";
  return aggregation === "cumulative" ? "area" : "oscillator";
}

export function readSpecShape(raw: unknown): IndicatorSpec | null {
  if (!isRecord(raw) || typeof raw.kind !== "string" || !(raw.kind in KINDS)) return null;
  const r = raw;
  switch (raw.kind) {
    case "quoteTotals":
      return {
        kind: "quoteTotals",
        view: isOneOf(QUOTE_TOTALS_VIEWS, r.view) ? r.view : "net",
        showAsk: typeof r.showAsk === "boolean" ? r.showAsk : true,
        showBid: typeof r.showBid === "boolean" ? r.showBid : true,
        unit: isOneOf(QUOTE_TOTALS_UNITS, r.unit) ? r.unit : "shares",
        showRatio: typeof r.showRatio === "boolean" ? r.showRatio : true,
      };
    case "quoteRatio":
      return { kind: "quoteRatio", view: isOneOf(QUOTE_RATIO_VIEWS, r.view) ? r.view : "area" };
    case "revenue":
    case "operating_income":
    case "owner_roe":
    case "investing_cash_flow":
    case "dps":
    case "debt_ratio":
      return { kind: raw.kind };
    case "quoteDepth":
      return isOneOf(QUOTE_DEPTH_SOURCES, r.source)
        && isTopLevels(r.topLevels)
        && isDepthOpacity(r.maxOpacity)
        && typeof r.aboveBars === "boolean"
        && isOptionalBool(r.dynamicContrast)
        ? {
            kind: "quoteDepth",
            source: r.source,
            topLevels: r.topLevels,
            maxOpacity: r.maxOpacity,
            aboveBars: r.aboveBars,
            ...(r.dynamicContrast !== undefined ? { dynamicContrast: r.dynamicContrast } : {}),
          }
        : null;
    case "freshWall":
      return isOptionalFreshWallDisplay(r.display)
        && isNum(r.windowMin)
        && Number.isInteger(r.windowMin)
        && r.windowMin >= FRESH_WALL_WINDOW_MIN
        && r.windowMin <= FRESH_WALL_WINDOW_MAX
        && typeof r.showAsk === "boolean"
        && typeof r.showBid === "boolean"
        && isDepthOpacity(r.maxOpacity)
        ? {
            kind: "freshWall",
            display: r.display ?? "number",
            windowMin: r.windowMin,
            showAsk: r.showAsk,
            showBid: r.showBid,
            maxOpacity: r.maxOpacity,
          }
        : null;
    case "custom": {
      const params = readParams(r.params);
      return typeof r.indicatorId === "string" && r.indicatorId !== "" && params ? { kind: "custom", indicatorId: r.indicatorId, params, definition: null } : null;
    }
    case "ma":
      return (r.method === "sma" || r.method === "ema") && isNum(r.period) ? { kind: "ma", method: r.method, period: r.period } : null;
    case "bollinger":
      return isNum(r.period) && isNum(r.k) ? { kind: "bollinger", period: r.period, k: r.k } : null;
    case "ichimoku":
      return isNum(r.conversion) && isNum(r.base) && isNum(r.spanB) && isNum(r.displacement)
        ? { kind: "ichimoku", conversion: r.conversion, base: r.base, spanB: r.spanB, displacement: r.displacement }
        : null;
    case "volume":
    case "tradedValue":
      return isNumOrNull(r.maPeriod) ? { kind: r.kind === "volume" ? "volume" : "tradedValue", maPeriod: r.maPeriod } : null;
    case "rsi":
      return isNum(r.period) && isNumOrNull(r.signal) ? { kind: "rsi", period: r.period, signal: r.signal } : null;
    case "macd":
      return isNum(r.fast) && isNum(r.slow) && isNum(r.signal) ? { kind: "macd", fast: r.fast, slow: r.slow, signal: r.signal } : null;
    case "stochSlow":
      return isNum(r.k) && isNum(r.d) && isNum(r.smooth) ? { kind: "stochSlow", k: r.k, d: r.d, smooth: r.smooth } : null;
    case "tickCvd":
      return typeof r.showWhale === "boolean"
        && typeof r.showLarge === "boolean"
        && typeof r.showMid === "boolean"
        && typeof r.showRetail === "boolean"
        ? { kind: "tickCvd", showWhale: r.showWhale, showLarge: r.showLarge, showMid: r.showMid, showRetail: r.showRetail }
        : null;
    case "anchoredVwap":
      return (r.priceSource === "hlc3" || r.priceSource === "close")
        && typeof r.showBands === "boolean"
        && (r.anchorPreset === "open" || r.anchorPreset === "low" || r.anchorPreset === "high" || r.anchorPreset === "vi" || r.anchorPreset === "custom")
        && (r.anchorTime === null || isNum(r.anchorTime))
        ? { kind: "anchoredVwap", priceSource: r.priceSource, showBands: r.showBands, anchorPreset: r.anchorPreset, anchorTime: r.anchorTime }
        : null;
    case "volumeProfile":
      return (r.mode === "vrvp" || r.mode === "session")
        && isNum(r.bins)
        && Number.isInteger(r.bins)
        && typeof r.showDelta === "boolean"
        && isNum(r.valueAreaPct)
        && Number.isInteger(r.valueAreaPct)
        ? { kind: "volumeProfile", mode: r.mode, bins: r.bins, showDelta: r.showDelta, valueAreaPct: r.valueAreaPct }
        : null;
    case "tapeVelocity":
      return (r.metric === "tps" || r.metric === "turnover" || r.metric === "buyRatio")
        && typeof r.showStrength === "boolean"
        ? { kind: "tapeVelocity", metric: r.metric, showStrength: r.showStrength }
        : null;
    case "foreignBrokerFlow":
      return (r.source === "auto" || r.source === "fid261" || r.source === "top5")
        && isOneOf(FLOW_DISPLAY_MODES, r.displayMode)
        ? { kind: "foreignBrokerFlow", view: isOneOf(FLOW_VIEWS, r.view) ? r.view : viewBeforeViews(r.displayMode, r.displayMode === "line" ? "cumulative" : "bar"), source: r.source, displayMode: r.displayMode }
        : null;
    case "foreignFlow":
    case "institutionFlow":
      return isOneOf(FLOW_DISPLAY_MODES, r.displayMode)
        && isOneOf(FLOW_AGGREGATIONS, r.aggregation)
        && isOneOf(FLOW_UNITS, r.unit)
        ? { kind: raw.kind, view: isOneOf(FLOW_VIEWS, r.view) ? r.view : viewBeforeViews(r.displayMode, r.aggregation), displayMode: r.displayMode, aggregation: r.aggregation, unit: r.unit }
        : null;
    case "programFlow": {
      if (typeof r.showShare !== "boolean") return null;
      const view = isOneOf(FLOW_VIEWS, r.view) ? r.view : "area";
      if (r.displayMode === undefined && r.aggregation === undefined && r.unit === undefined) {
        return { kind: "programFlow", view, displayMode: "line", aggregation: "cumulative", unit: "eok", showShare: r.showShare };
      }
      return isOneOf(FLOW_DISPLAY_MODES, r.displayMode)
        && isOneOf(FLOW_AGGREGATIONS, r.aggregation)
        && isOneOf(FLOW_UNITS, r.unit)
        ? { kind: "programFlow", view, displayMode: r.displayMode, aggregation: r.aggregation, unit: r.unit, showShare: r.showShare }
        : null;
    }
    default:
      return null;
  }
}

const allDistinct = (xs: readonly string[]) => new Set(xs).size === xs.length;

const isCompareList = (x: unknown): x is SymbolCode[] =>
  Array.isArray(x) && x.length <= MAX_COMPARE && x.every((c) => typeof c === "string") && allDistinct(x);

function panelsMatch(s: Pick<ChartSettings, "indicators" | "panels">): boolean {
  const panelIds = s.panels.map((p) => p.id);
  const panelSet = new Set(panelIds);
  const panelOwners = s.indicators.filter((i) => placementOfConfig(i) === "panel").map((i) => i.panel);
  const ownerSet = new Set(panelOwners);
  const eachOnItsPane = s.indicators.every((i) => placementsOf(i.spec.kind).includes(placementOfConfig(i)));
  const atLeastOnePerPanel = panelOwners.every((id) => panelSet.has(id)) && panelIds.every((id) => ownerSet.has(id));
  return allDistinct(panelIds) && allDistinct(s.indicators.map((i) => i.id)) && eachOnItsPane && atLeastOnePerPanel;
}

const newId = () => crypto.randomUUID();

export function addIndicator(
  s: ChartSettings,
  spec: IndicatorSpec,
  style: IndicatorConfig["style"],
  makeId: () => string = newId,
  placement: Placement = placementOf(spec),
): { settings: ChartSettings; id: string } {
  const id = makeId();
  const saved = storedSpec(spec);
  if ((placementsOf(spec.kind).includes(placement) ? placement : placementOf(spec)) === "price") {
    return { id, settings: { ...s, indicators: [...s.indicators, { id, spec: saved, panel: "price", visible: true, style }] } };
  }
  const panel = makeId();
  return {
    id,
    settings: {
      ...s,
      indicators: [...s.indicators, { id, spec: saved, panel, visible: true, style }],
      panels: [...s.panels, { id: panel, stretch: DEFAULT_PANEL_STRETCH }],
    },
  };
}

export type IndicatorPatch = Partial<Pick<IndicatorConfig, "spec" | "style" | "visible">> & { alertsOff?: true | undefined };

/** 같은 종류 안에서만 바꾼다. 놓인 패널은 그대로다. */
export function updateIndicator(s: ChartSettings, id: string, patch: IndicatorPatch): ChartSettings {
  const saved = patch.spec ? { ...patch, spec: storedSpec(patch.spec) } : patch;
  const indicators = s.indicators.map((i) => (i.id === id && (!patch.spec || patch.spec.kind === i.spec.kind) ? patched(i, saved) : i));
  return indicators.every((i, n) => i === s.indicators[n]) ? s : { ...s, indicators };
}

function patched(config: IndicatorConfig, patch: IndicatorPatch): IndicatorConfig {
  const { alertsOff, ...next } = { ...config, ...patch };
  return alertsOff ? { ...next, alertsOff } : next;
}

function withoutAxis(config: IndicatorConfig): IndicatorConfig {
  if (config.axis === undefined) return config;
  const { axis: _removed, ...rest } = config;
  return rest;
}

function prunePanels(panels: readonly Panel[], indicators: readonly IndicatorConfig[]): Panel[] {
  return panels.filter((p) => indicators.some((i) => i.panel === p.id));
}

export function setIndicatorPlacement(s: ChartSettings, id: string, placement: Placement, panel: Panel = { id: newId(), stretch: DEFAULT_PANEL_STRETCH }, at = 0): ChartSettings {
  const config = s.indicators.find((i) => i.id === id);
  if (!config || placementOfConfig(config) === placement || !placementsOf(config.spec.kind).includes(placement)) return s;
  const indicators = s.indicators.map((i) => (i === config ? withoutAxis({ ...i, panel: placement === "price" ? "price" : panel.id }) : i));
  const panels = placement === "price"
    ? prunePanels(s.panels, indicators)
    : s.panels.some((p) => p.id === panel.id)
      ? s.panels
      : [...s.panels.slice(0, at), panel, ...s.panels.slice(at)];
  return { ...s, indicators, panels };
}

export function removeIndicator<S extends PeriodChartSettings>(s: S, id: string): S {
  const gone = s.indicators.find((i) => i.id === id);
  if (!gone) return s;
  const indicators = s.indicators.filter((i) => i !== gone);
  return { ...s, indicators, panels: prunePanels(s.panels, indicators) };
}

export function movePanel(s: ChartSettings, panelId: string, step: -1 | 1): ChartSettings {
  const from = s.panels.findIndex((p) => p.id === panelId);
  const to = from + step;
  if (from < 0 || to < 0 || to >= s.panels.length) return s;
  const panels = [...s.panels];
  [panels[from], panels[to]] = [panels[to]!, panels[from]!];
  return { ...s, panels };
}

export function reorderPanel(s: ChartSettings, panelId: string, insertAt: number): ChartSettings {
  const from = s.panels.findIndex((p) => p.id === panelId);
  if (from < 0) return s;
  const clamped = Math.max(0, Math.min(s.panels.length, insertAt));
  if (clamped === from || clamped === from + 1) return s;
  const panels = [...s.panels];
  const [moved] = panels.splice(from, 1);
  const to = clamped > from ? clamped - 1 : clamped;
  panels.splice(to, 0, moved!);
  return { ...s, panels };
}

export type PriceReorderPlace = { readonly beforeId: string } | { readonly afterId: string };

export function reorderPriceIndicator(s: ChartSettings, indicatorId: string, place: PriceReorderPlace): ChartSettings {
  const from = s.indicators.findIndex((item) => item.id === indicatorId && item.panel === "price");
  if (from < 0) return s;
  const anchorId = "beforeId" in place ? place.beforeId : place.afterId;
  if (anchorId === indicatorId) return s;
  const anchorIndex = s.indicators.findIndex((item) => item.id === anchorId && item.panel === "price");
  if (anchorIndex < 0) return s;
  const moved = s.indicators[from]!;
  const without = s.indicators.filter((_, index) => index !== from);
  const nextAnchor = without.findIndex((item) => item.id === anchorId);
  const insertAt = "beforeId" in place ? nextAnchor : nextAnchor + 1;
  const indicators = [...without.slice(0, insertAt), moved, ...without.slice(insertAt)];
  if (indicators.every((item, index) => item === s.indicators[index])) return s;
  return { ...s, indicators };
}

export function mergeIndicatorIntoPanel(s: ChartSettings, indicatorId: string, targetPanelId: "price" | Panel["id"]): ChartSettings {
  const config = s.indicators.find((i) => i.id === indicatorId);
  if (!config || config.panel === targetPanelId) return s;
  if (targetPanelId === "price") return setIndicatorPlacement(s, indicatorId, "price");
  if (!placementsOf(config.spec.kind).includes("panel")) return s;
  if (!s.panels.some((p) => p.id === targetPanelId)) return s;
  const targetMembers = s.indicators.filter((i) => i.panel === targetPanelId);
  if (targetMembers.length >= MAX_INDICATORS_PER_PANEL) return s;
  const moved = withoutAxis({ ...config, panel: targetPanelId });
  const withoutMoved = s.indicators.filter((i) => i !== config);
  let lastTargetIndex = -1;
  for (let i = 0; i < withoutMoved.length; i++) {
    if (withoutMoved[i]!.panel === targetPanelId) lastTargetIndex = i;
  }
  const indicators = lastTargetIndex < 0
    ? [...withoutMoved, moved]
    : [...withoutMoved.slice(0, lastTargetIndex + 1), moved, ...withoutMoved.slice(lastTargetIndex + 1)];
  const panels = prunePanels(s.panels, indicators).map((p) => {
    if (p.id !== targetPanelId) return p;
    const stretch = p.stretch < MERGED_PANEL_MIN_STRETCH ? MERGED_PANEL_MIN_STRETCH : p.stretch;
    const next: Panel = { id: p.id, stretch };
    return next;
  });
  return { ...s, indicators, panels };
}

export function splitIndicatorToNewPanel(
  s: ChartSettings,
  indicatorId: string,
  insertAt: number,
  makeId: () => string = newId,
): ChartSettings {
  const config = s.indicators.find((i) => i.id === indicatorId);
  if (!config || !placementsOf(config.spec.kind).includes("panel")) return s;
  if (config.panel !== "price") {
    const siblings = s.indicators.filter((i) => i.panel === config.panel);
    if (siblings.length === 1) return reorderPanel(s, config.panel, insertAt);
  }
  const panelId = makeId();
  const clamped = Math.max(0, Math.min(s.panels.length, insertAt));
  const indicators = s.indicators.map((i) => (i === config ? withoutAxis({ ...i, panel: panelId }) : i));
  const panels = [...s.panels.slice(0, clamped), { id: panelId, stretch: DEFAULT_PANEL_STRETCH }, ...s.panels.slice(clamped)];
  return { ...s, indicators, panels };
}

export function setIndicatorAxis(s: ChartSettings, indicatorId: string, axis: IndicatorAxis): ChartSettings {
  const config = s.indicators.find((i) => i.id === indicatorId);
  if (!config || config.panel === "price") return s;
  const nextAxis = axis === "auto" ? undefined : axis;
  if (config.axis === nextAxis) return s;
  const indicators = s.indicators.map((i) => {
    if (i !== config) return i;
    return nextAxis === undefined ? withoutAxis(i) : { ...i, axis: nextAxis };
  });
  return { ...s, indicators };
}

export function takeRightAxis(s: ChartSettings, indicatorId: string): ChartSettings {
  const config = s.indicators.find((i) => i.id === indicatorId);
  if (!config || config.panel === "price") return s;
  const domain = scaleDomainOf(config.spec);
  const indicators = s.indicators.map((i): IndicatorConfig => {
    if (i === config) return { ...i, axis: "right" };
    const yieldsRight = i.panel === config.panel && i.axis === "right" && scaleDomainOf(i.spec) !== domain;
    return yieldsRight ? withoutAxis(i) : i;
  });
  return { ...s, indicators };
}

export function togglePanel(s: ChartSettings, panelId: string): ChartSettings {
  return { ...s, panels: s.panels.map((p) => p.id === panelId ? { ...p, collapsed: !p.collapsed } : p) };
}

export function setPanelStretches(s: ChartSettings, stretches: readonly Panel["stretch"][]): ChartSettings {
  if (stretches.length !== s.panels.length || stretches.some((x) => !(Number.isFinite(x) && x > 0))) return s;
  if (stretches.every((x, i) => Math.abs(x - s.panels[i]!.stretch) < 1e-3)) return s;
  return { ...s, panels: s.panels.map((p, i) => ({ ...p, stretch: stretches[i]! })) };
}

export function shownScale(s: Pick<ChartSettings, "scale" | "compare">): PriceScale {
  return s.compare.length > 0 ? "percent" : s.scale;
}

export type CompareRefusal = "full" | "dup" | "main";

export function compareRefusal(s: Pick<ChartSettings, "compare">, code: SymbolCode, main: SymbolCode): CompareRefusal | null {
  if (code === main) return "main";
  if (s.compare.includes(code)) return "dup";
  if (s.compare.length >= MAX_COMPARE) return "full";
  return null;
}

export function addCompare(s: ChartSettings, code: SymbolCode, main: SymbolCode): ChartSettings {
  return compareRefusal(s, code, main) ? s : { ...s, compare: [...s.compare, code] };
}

export function removeCompare(s: ChartSettings, code: SymbolCode): ChartSettings {
  return s.compare.includes(code) ? { ...s, compare: s.compare.filter((c) => c !== code) } : s;
}
