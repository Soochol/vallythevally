import type { IndicatorSpec as TechnicalSpec } from "../../api/generated/IndicatorSpec";
import type { FinancialMetric } from "../../api/generated/FinancialMetric";
import type { LineId } from "../../api/generated/LineId";
import type { QuoteDepthSource } from "../../api/generated/QuoteDepthSource";
import type { SpecValidation } from "../../wasm/indicators/indicators.js";
import { isHexColor, isPaletteColorToken, PRESET_COLORS, shiftPaletteToken, type HexColor, type PaletteColorToken } from "../../lib/colors";
import { adaptHexForBackground } from "../../lib/colorContrast";
import { CUSTOM_FALLBACK_NAME, customLineIds, customName, customTitle, customParams, isCustom, type CustomLineId, type CustomSpec } from "./custom";

export type QuoteDepthSpec = {
  kind: "quoteDepth";
  source: QuoteDepthSource;
  topLevels: number | null;
  maxOpacity: number;
  aboveBars: boolean;
  dynamicContrast?: boolean;
};
export type QuoteTotalsUnit = "shares" | "won";
export type QuoteTotalsView = "net" | "netLine" | "split";
export type QuoteRatioView = "area" | "line";
export type QuoteTotalsSpec = { kind: "quoteTotals"; view: QuoteTotalsView; showAsk: boolean; showBid: boolean; unit: QuoteTotalsUnit; showRatio: boolean };
export type QuoteRatioSpec = { kind: "quoteRatio"; view: QuoteRatioView };
export type FreshWallDisplay = "number" | "line" | "both";
export type FreshWallSpec = { kind: "freshWall"; display: FreshWallDisplay; windowMin: number; showAsk: boolean; showBid: boolean; maxOpacity: number };
export const FRESH_WALL_WINDOW_MIN = 1;
export const FRESH_WALL_WINDOW_MAX = 120;
export type QuoteSpec = QuoteTotalsSpec | QuoteRatioSpec | QuoteDepthSpec | FreshWallSpec;
export type TickCvdSpec = {
  kind: "tickCvd";
  showWhale: boolean;
  showLarge: boolean;
  showMid: boolean;
  showRetail: boolean;
};
export type FlowDisplayMode = "histogram" | "line" | "both";
export type FlowAggregation = "bar" | "cumulative";
export type FlowUnit = "eok" | "shares";
export type FlowView = "area" | "line" | "oscillator" | "lineOscillator";

export type ForeignFlowSpec = {
  kind: "foreignFlow";
  view: FlowView;
  displayMode: FlowDisplayMode;
  aggregation: FlowAggregation;
  unit: FlowUnit;
};
export type InstitutionFlowSpec = {
  kind: "institutionFlow";
  view: FlowView;
  displayMode: FlowDisplayMode;
  aggregation: FlowAggregation;
  unit: FlowUnit;
};
export type ProgramFlowSpec = {
  kind: "programFlow";
  view: FlowView;
  displayMode: FlowDisplayMode;
  aggregation: FlowAggregation;
  unit: FlowUnit;
  showShare: boolean;
};
export type AnchoredVwapSpec = {
  kind: "anchoredVwap";
  priceSource: "hlc3" | "close";
  showBands: boolean;
  anchorPreset: "open" | "low" | "high" | "vi" | "custom";
  anchorTime: number | null;
};
export type VolumeProfileSpec = {
  kind: "volumeProfile";
  mode: "vrvp" | "session";
  bins: number;
  showDelta: boolean;
  valueAreaPct: number;
};
export const VOLUME_PROFILE_BINS_MIN = 4;
export const VOLUME_PROFILE_BINS_MAX = 200;
export const VOLUME_PROFILE_VA_MIN = 10;
export const VOLUME_PROFILE_VA_MAX = 100;
export type TapeVelocitySpec = {
  kind: "tapeVelocity";
  metric: "tps" | "turnover" | "buyRatio";
  showStrength: boolean;
};
export type ForeignBrokerFlowSpec = {
  kind: "foreignBrokerFlow";
  view: FlowView;
  source: "auto" | "fid261" | "top5";
  displayMode: FlowDisplayMode;
};
export type ProIndicatorSpec = AnchoredVwapSpec | VolumeProfileSpec | TapeVelocitySpec | ForeignBrokerFlowSpec;
export type InvestorFlowSpec = ForeignFlowSpec | InstitutionFlowSpec;
export type FlowSpec = InvestorFlowSpec | ProgramFlowSpec;
export type MicroSpec = TickCvdSpec | ProgramFlowSpec;
export type IndicatorSpec = TechnicalSpec | { [K in FinancialMetric]: { kind: K } }[FinancialMetric] | QuoteSpec | MicroSpec | InvestorFlowSpec | ProIndicatorSpec | CustomSpec;
export type FinancialSpec = Extract<IndicatorSpec, { kind: FinancialMetric }>;
export const FINANCIAL_LABEL: Record<FinancialMetric, string> = { revenue: "매출액", operating_income: "영업이익", owner_roe: "지배주주 ROE", investing_cash_flow: "투자활동 현금흐름", dps: "DPS", debt_ratio: "부채비율" };
export const isFinancial = (spec: IndicatorSpec): spec is FinancialSpec => spec.kind in FINANCIAL_LABEL;
export const isQuoteTotals = (spec: IndicatorSpec): spec is QuoteTotalsSpec => spec.kind === "quoteTotals";
export const isNetQuoteTotals = (spec: IndicatorSpec): spec is QuoteTotalsSpec => isQuoteTotals(spec) && spec.view !== "split";
export const isQuoteRatio = (spec: IndicatorSpec): spec is QuoteRatioSpec => spec.kind === "quoteRatio";
export const usesQuoteTotalsFeed = (spec: IndicatorSpec): spec is QuoteTotalsSpec | QuoteRatioSpec => isQuoteTotals(spec) || isQuoteRatio(spec);
export const isQuoteDepth = (spec: IndicatorSpec): spec is QuoteDepthSpec => spec.kind === "quoteDepth";
export const isFreshWall = (spec: IndicatorSpec): spec is FreshWallSpec => spec.kind === "freshWall";
export const isQuote = (spec: IndicatorSpec): spec is QuoteSpec => isQuoteTotals(spec) || isQuoteRatio(spec) || isQuoteDepth(spec) || isFreshWall(spec);
export const isTickCvd = (spec: IndicatorSpec): spec is TickCvdSpec => spec.kind === "tickCvd";
export const isProgramFlow = (spec: IndicatorSpec): spec is ProgramFlowSpec => spec.kind === "programFlow";
export const isForeignFlow = (spec: IndicatorSpec): spec is ForeignFlowSpec => spec.kind === "foreignFlow";
export const isInstitutionFlow = (spec: IndicatorSpec): spec is InstitutionFlowSpec => spec.kind === "institutionFlow";
export const isInvestorFlow = (spec: IndicatorSpec): spec is InvestorFlowSpec => isForeignFlow(spec) || isInstitutionFlow(spec);
export const isFlow = (spec: IndicatorSpec): spec is FlowSpec => isInvestorFlow(spec) || isProgramFlow(spec);
export const isMicro = (spec: IndicatorSpec): spec is MicroSpec => isTickCvd(spec) || isProgramFlow(spec);
export const isAnchoredVwap = (spec: IndicatorSpec): spec is AnchoredVwapSpec => spec.kind === "anchoredVwap";
export const isVolumeProfile = (spec: IndicatorSpec): spec is VolumeProfileSpec => spec.kind === "volumeProfile";
export const isProPriceOverlay = (spec: IndicatorSpec): spec is AnchoredVwapSpec | VolumeProfileSpec => isAnchoredVwap(spec) || isVolumeProfile(spec);
export const isTapeVelocity = (spec: IndicatorSpec): spec is TapeVelocitySpec => spec.kind === "tapeVelocity";
export const isForeignBrokerFlow = (spec: IndicatorSpec): spec is ForeignBrokerFlowSpec => spec.kind === "foreignBrokerFlow";
export type ViewedFlowSpec = FlowSpec | ForeignBrokerFlowSpec;
export const isViewedFlow = (spec: IndicatorSpec): spec is ViewedFlowSpec => isFlow(spec) || isForeignBrokerFlow(spec);
export const isMicroFeed = (spec: IndicatorSpec): spec is MicroSpec | TapeVelocitySpec | ForeignBrokerFlowSpec => isMicro(spec) || isTapeVelocity(spec) || isForeignBrokerFlow(spec);
export const isProIndicator = (spec: IndicatorSpec): spec is ProIndicatorSpec => isAnchoredVwap(spec) || isVolumeProfile(spec) || isTapeVelocity(spec) || isForeignBrokerFlow(spec);
export const isTechnical = (spec: IndicatorSpec): spec is TechnicalSpec => !isFinancial(spec) && !isQuote(spec) && !isMicro(spec) && !isInvestorFlow(spec) && !isProIndicator(spec) && !isCustom(spec);

export function validateNonTechnicalSpec(spec: IndicatorSpec): SpecValidation {
  if (isTickCvd(spec) && !spec.showWhale && !spec.showLarge && !spec.showMid && !spec.showRetail) {
    return { ok: false, errors: [{ field: "", message: "최소 1개 계층을 선택해야 합니다." }] };
  }
  if (isQuoteTotals(spec) && !spec.showAsk && !spec.showBid) {
    return { ok: false, errors: [{ field: "", message: "매도 총잔량과 매수 총잔량 가운데 하나는 표시해야 합니다." }] };
  }
  if (isFreshWall(spec)) {
    if (!Number.isInteger(spec.windowMin) || spec.windowMin < FRESH_WALL_WINDOW_MIN || spec.windowMin > FRESH_WALL_WINDOW_MAX) {
      return { ok: false, errors: [{ field: "windowMin", message: `기준창은 ${FRESH_WALL_WINDOW_MIN}~${FRESH_WALL_WINDOW_MAX}분 사이 정수입니다.` }] };
    }
    if (!spec.showAsk && !spec.showBid) {
      return { ok: false, errors: [{ field: "", message: "매도벽과 매수벽 가운데 하나는 표시해야 합니다." }] };
    }
  }
  if (isVolumeProfile(spec)) {
    const errors: { field: string; message: string }[] = [];
    if (!Number.isInteger(spec.bins) || spec.bins < VOLUME_PROFILE_BINS_MIN || spec.bins > VOLUME_PROFILE_BINS_MAX) {
      errors.push({ field: "bins", message: `가격대 수는 ${VOLUME_PROFILE_BINS_MIN}~${VOLUME_PROFILE_BINS_MAX}단 사이 정수입니다.` });
    }
    if (!Number.isInteger(spec.valueAreaPct) || spec.valueAreaPct < VOLUME_PROFILE_VA_MIN || spec.valueAreaPct > VOLUME_PROFILE_VA_MAX) {
      errors.push({ field: "valueAreaPct", message: `가치영역은 ${VOLUME_PROFILE_VA_MIN}~${VOLUME_PROFILE_VA_MAX}% 사이 정수입니다.` });
    }
    if (errors.length > 0) return { ok: false, errors };
  }
  return { ok: true };
}
export const isFinancialBar = (kind: FinancialMetric) => kind !== "owner_roe" && kind !== "debt_ratio";
export type PlotLineId =
  | LineId
  | "financial"
  | "quoteAsk"
  | "quoteBid"
  | "quoteRatio"
  | "cvdWhale"
  | "cvdLarge"
  | "cvdMid"
  | "cvdRetail"
  | "flowBar"
  | "flowCum"
  | "programShare"
  | "avwap"
  | "avwapUpper1"
  | "avwapLower1"
  | "avwapUpper2"
  | "avwapLower2"
  | "vpPoc"
  | "tapeBar"
  | "tapeStrength"
  | "foreignBrokerBar"
  | "foreignBrokerCum"
  | CustomLineId;

export type IndicatorKind = IndicatorSpec["kind"];
export type SpecOf<K extends IndicatorKind> = Extract<IndicatorSpec, { kind: K }>;
export type Placement = "price" | "panel";
export type Validate = (spec: IndicatorSpec) => SpecValidation;

export const QUICK_MA_PERIODS = [5, 10, 20, 60, 120, 240] as const;

export const INDICATOR_TIER_SIZE = 8;
export const INDICATOR_BASE_COUNT = INDICATOR_TIER_SIZE * 2;
export const INDICATOR_COLORS = [
  "ind-1", "ind-2", "ind-3", "ind-4", "ind-5", "ind-6",
  "ind-7", "ind-8", "ind-9", "ind-10", "ind-11", "ind-12",
  "ind-13", "ind-14", "ind-15", "ind-16", "ind-17", "ind-18",
  "ind-19", "ind-20", "ind-21", "ind-22", "ind-23", "ind-24",
] as const;
export const SEMANTIC_COLORS = ["up", "down"] as const;
export type IndicatorToken = (typeof INDICATOR_COLORS)[number];
export type SemanticColorToken = (typeof SEMANTIC_COLORS)[number];
export const GUIDE_COLOR_TOKEN = "line";
export type ThemeColorToken = IndicatorToken | PaletteColorToken | SemanticColorToken | typeof GUIDE_COLOR_TOKEN;
export type IndicatorColor = ThemeColorToken | HexColor;
export const isIndicatorToken = (value: unknown): value is IndicatorToken => INDICATOR_COLORS.some((c) => c === value);
export const isDashedIndicatorColor = (color: IndicatorColor): boolean =>
  isIndicatorToken(color) && INDICATOR_COLORS.indexOf(color) >= INDICATOR_BASE_COUNT;
export const isSemanticColor = (value: unknown): value is SemanticColorToken => SEMANTIC_COLORS.some((c) => c === value);
export const isThemeColorToken = (value: unknown): value is ThemeColorToken =>
  isIndicatorToken(value) || isPaletteColorToken(value) || isSemanticColor(value) || value === GUIDE_COLOR_TOKEN;
export const isIndicatorColor = (value: unknown): value is IndicatorColor => isHexColor(value) || isThemeColorToken(value);
export const indicatorCssColor = (color: IndicatorColor, backgroundHex = ""): string =>
  isHexColor(color) ? (backgroundHex ? adaptHexForBackground(color, backgroundHex) : color) : `var(--${color})`;

export type ColorPartId = PlotLineId | "cloudBull" | "cloudBear" | "ask" | "bid";

export interface ColorPart {
  readonly id: ColorPartId;
  readonly role: "line" | "fill";
  readonly slot?: number;
  readonly label?: string;
  readonly defaultColor?: IndicatorColor;
  readonly followsPrimary?: boolean;
  readonly followsPart?: ColorPartId;
}

export type SlottedColorPart = ColorPart & { readonly slot: number };
export type EditableColorPart = ColorPart & { readonly label: string; readonly slot: number };

export type ChoiceOption =
  | readonly [value: string, label: string]
  | readonly [value: string, label: string, detail: string];

export type ChoiceLayout = "inline" | "grid";

export interface FieldCondition {
  readonly key: string;
  readonly oneOf: readonly string[];
}

export type SpecField =
  | { key: string; label: string; type: "int"; unit?: string }
  | { key: string; label: string; type: "float" }
  | { key: string; label: string; type: "optionalInt"; unit?: string; toggle: string; start: number; max?: number }
  | { key: string; label: string; type: "method" }
  | { key: string; label: string; type: "choice"; layout?: ChoiceLayout; options: readonly ChoiceOption[] }
  | { key: string; label: string; type: "flag"; visibleWhen?: FieldCondition }
  | { key: string; label: string; type: "percent"; min: number; max: number; step: number };

interface KindInfo<K extends IndicatorKind> {
  label: string;
  place: Placement;
  overPrice?: true;
  defaultWidth?: 1 | 2 | 3 | 4 | 5;
  editableLineWidth?: true;
  defaults: SpecOf<K>;
  fields: SpecField[];
  parts?: readonly ColorPart[];
  name(spec: SpecOf<K>): string;
  lines(spec: SpecOf<K>): PlotLineId[];
}

type Registry = { [K in IndicatorKind]: KindInfo<K> };

const FLOW_VIEW_FIELD: SpecField = {
  key: "view",
  label: "그래프",
  type: "choice",
  layout: "grid",
  options: [["area", "면"], ["line", "라인"], ["oscillator", "오실레이터"], ["lineOscillator", "라인+오실레이터"]],
};
const FLOW_FIELDS: SpecField[] = [
  FLOW_VIEW_FIELD,
  { key: "unit", label: "단위", type: "choice", options: [["eok", "억 원"], ["shares", "주"]] },
];

const PROGRAM_SHARE_SLOT = 1;

function viewLines(view: FlowView, bar: PlotLineId, cumulative: PlotLineId): PlotLineId[] {
  if (view === "oscillator") return [bar];
  return view === "lineOscillator" ? [bar, cumulative] : [cumulative];
}

export function flowLines(spec: FlowSpec): PlotLineId[] {
  const lines = viewLines(spec.view, "flowBar", "flowCum");
  return isProgramFlow(spec) && spec.showShare ? [...lines, "programShare"] : lines;
}

const int = (key: string, label: string, unit?: string): SpecField => ({ key, label, type: "int", unit });

const financialKind = <K extends FinancialMetric>(kind: K, defaults: SpecOf<K>): KindInfo<K> => ({ label: FINANCIAL_LABEL[kind], place: "panel", defaults, fields: [], name: () => FINANCIAL_LABEL[kind], lines: () => ["financial"] });

export const KINDS: Registry = {
  revenue: financialKind("revenue", { kind: "revenue" }),
  operating_income: financialKind("operating_income", { kind: "operating_income" }),
  owner_roe: financialKind("owner_roe", { kind: "owner_roe" }),
  investing_cash_flow: financialKind("investing_cash_flow", { kind: "investing_cash_flow" }),
  dps: financialKind("dps", { kind: "dps" }),
  debt_ratio: financialKind("debt_ratio", { kind: "debt_ratio" }),
  ma: {
    label: "이동평균",
    place: "price",
    defaults: { kind: "ma", method: "sma", period: 20 },
    fields: [{ key: "method", label: "계산 방식", type: "method" }, int("period", "기간", "봉")],
    name: (s) => (s.method === "sma" ? `이동평균 ${s.period}` : `이동평균 지수 ${s.period}`),
    lines: () => ["ma"],
  },
  bollinger: {
    label: "볼린저 밴드",
    place: "price",
    defaults: { kind: "bollinger", period: 20, k: 2 },
    fields: [int("period", "기간", "봉"), { key: "k", label: "표준편차 배수", type: "float" }],
    name: (s) => `볼린저 밴드 ${s.period} ${s.k}`,
    lines: () => ["upper", "middle", "lower"],
  },
  ichimoku: {
    label: "일목균형표",
    place: "price",
    defaults: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 },
    fields: [int("conversion", "전환선", "봉"), int("base", "기준선", "봉"), int("spanB", "선행스팬 B", "봉"), int("displacement", "이동", "봉")],
    parts: [
      { id: "conversion", role: "line", slot: 0, defaultColor: "ind-3", followsPrimary: true },
      { id: "base", role: "line", slot: 1, defaultColor: "ind-1", followsPrimary: true },
      { id: "spanA", role: "line", slot: 2, label: "선행스팬 A (양운)", defaultColor: "up", followsPrimary: true },
      { id: "spanB", role: "line", slot: 3, label: "선행스팬 B (음운)", defaultColor: "down", followsPrimary: true },
      { id: "lagging", role: "line", slot: 4, defaultColor: "ind-2", followsPrimary: true },
      { id: "cloudBull", role: "fill", followsPart: "spanA" },
      { id: "cloudBear", role: "fill", followsPart: "spanB" },
    ],
    name: (s) => `일목균형표 ${s.conversion} ${s.base} ${s.spanB} ${s.displacement}`,
    lines: () => ["conversion", "base", "spanA", "spanB", "lagging"],
  },
  volume: {
    label: "거래량",
    place: "panel",
    overPrice: true,
    defaults: { kind: "volume", maPeriod: 20 },
    fields: [{ key: "maPeriod", label: "이동평균", type: "optionalInt", unit: "봉", toggle: "이동평균 함께 그리기", start: 20 }],
    name: () => "거래량",
    lines: (s) => (s.maPeriod === null ? ["volume"] : ["volume", "ma"]),
  },
  tradedValue: {
    label: "거래대금",
    place: "panel",
    overPrice: true,
    defaults: { kind: "tradedValue", maPeriod: 20 },
    fields: [{ key: "maPeriod", label: "이동평균", type: "optionalInt", unit: "봉", toggle: "이동평균 함께 그리기", start: 20 }],
    name: () => "거래대금",
    lines: (s) => (s.maPeriod === null ? ["tradedValue"] : ["tradedValue", "ma"]),
  },
  rsi: {
    label: "RSI",
    place: "panel",
    defaults: { kind: "rsi", period: 14, signal: null },
    fields: [int("period", "기간", "봉"), { key: "signal", label: "시그널", type: "optionalInt", unit: "봉", toggle: "시그널 함께 그리기", start: 9 }],
    name: (s) => (s.signal === null ? `RSI ${s.period}` : `RSI ${s.period} ${s.signal}`),
    lines: (s) => (s.signal === null ? ["rsi"] : ["rsi", "signal"]),
  },
  macd: {
    label: "MACD",
    place: "panel",
    defaults: { kind: "macd", fast: 12, slow: 26, signal: 9 },
    fields: [int("fast", "빠른 기간", "봉"), int("slow", "느린 기간", "봉"), int("signal", "시그널", "봉")],
    name: (s) => `MACD ${s.fast} ${s.slow} ${s.signal}`,
    lines: () => ["macd", "signal", "histogram"],
  },
  stochSlow: {
    label: "스토캐스틱 슬로우",
    place: "panel",
    defaults: { kind: "stochSlow", k: 5, d: 3, smooth: 3 },
    fields: [int("k", "%K 기간", "봉"), int("d", "%D 기간", "봉"), int("smooth", "평활", "봉")],
    name: (s) => `스토캐스틱 슬로우 ${s.k} ${s.d} ${s.smooth}`,
    lines: () => ["k", "d"],
  },
  tickCvd: {
    label: "계층별 CVD",
    place: "panel",
    defaults: { kind: "tickCvd", showWhale: true, showLarge: false, showMid: false, showRetail: true },
    fields: [
      { key: "showWhale", label: "초대형(1억+)", type: "flag" },
      { key: "showLarge", label: "대형(3천만~1억)", type: "flag" },
      { key: "showMid", label: "중형(5백만~3천만)", type: "flag" },
      { key: "showRetail", label: "소형(5백만 미만)", type: "flag" },
    ],
    name: () => "계층별 CVD",
    lines: (s) => {
      const out: PlotLineId[] = [];
      if (s.showWhale) out.push("cvdWhale");
      if (s.showLarge) out.push("cvdLarge");
      if (s.showMid) out.push("cvdMid");
      if (s.showRetail) out.push("cvdRetail");
      return out;
    },
  },
  programFlow: {
    label: "프로그램 수급",
    place: "panel",
    defaults: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: false },
    fields: [
      ...FLOW_FIELDS,
      { key: "showShare", label: "프로그램 비중(%) 표시", type: "flag" },
    ],
    name: (s) => (s.view === "oscillator" ? "프로그램 봉별 순매수" : "프로그램 수급"),
    lines: flowLines,
  },
  foreignFlow: {
    label: "외국인 순매수",
    place: "panel",
    defaults: { kind: "foreignFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "eok" },
    fields: FLOW_FIELDS,
    name: () => "외국인 순매수",
    lines: flowLines,
  },
  institutionFlow: {
    label: "기관 순매수",
    place: "panel",
    defaults: { kind: "institutionFlow", view: "oscillator", displayMode: "histogram", aggregation: "bar", unit: "eok" },
    fields: FLOW_FIELDS,
    name: () => "기관 순매수",
    lines: flowLines,
  },
  quoteTotals: {
    label: "총잔량",
    place: "panel",
    defaults: { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "shares", showRatio: true },
    fields: [
      { key: "view", label: "그래프", type: "choice", layout: "grid", options: [["net", "차이 (면)"], ["netLine", "차이 (라인)"], ["split", "매도·매수 따로"]] },
      { key: "showAsk", label: "매도 총잔량", type: "flag", visibleWhen: { key: "view", oneOf: ["split"] } },
      { key: "showBid", label: "매수 총잔량", type: "flag", visibleWhen: { key: "view", oneOf: ["split"] } },
      {
        key: "unit",
        label: "표시 단위",
        type: "choice",
        layout: "grid",
        options: [
          ["shares", "잔량", "주"],
          ["won", "금액", "억 원"],
        ],
      },
      { key: "showRatio", label: "호가비 함께 보기", type: "flag", visibleWhen: { key: "view", oneOf: ["net", "netLine"] } },
    ],
    parts: [
      { id: "quoteAsk", role: "line", defaultColor: "down", followsPrimary: false },
      { id: "quoteBid", role: "line", defaultColor: "up", followsPrimary: false },
    ],
    name: (s) => (s.unit === "shares" ? "총잔량" : "총잔량 금액"),
    lines: (s) => {
      if (s.view !== "split") return ["quoteBid"];
      const out: PlotLineId[] = [];
      if (s.showAsk) out.push("quoteAsk");
      if (s.showBid) out.push("quoteBid");
      return out;
    },
  },
  quoteRatio: {
    label: "호가비",
    place: "panel",
    defaultWidth: 2,
    editableLineWidth: true,
    defaults: { kind: "quoteRatio", view: "area" },
    fields: [{ key: "view", label: "그래프", type: "choice", options: [["area", "면"], ["line", "라인"]] }],
    parts: [
      { id: "ask", role: "line", slot: 0, label: "매도 많음 색", defaultColor: "down", followsPrimary: false },
      { id: "bid", role: "line", slot: 1, label: "매수 많음 색", defaultColor: "up", followsPrimary: false },
    ],
    name: () => "호가비",
    lines: () => ["quoteRatio"],
  },
  quoteDepth: {
    label: "호가 잔량 히트맵",
    place: "price",
    defaults: { kind: "quoteDepth", source: "priceMax", topLevels: null, maxOpacity: 0.7, aboveBars: false, dynamicContrast: true },
    fields: [
      { key: "source", label: "잔량 기준", type: "choice", options: [["priceMax", "가격대마다 최댓값"], ["peak", "총잔량 최대 순간"], ["close", "종가 호가"]] },
      { key: "topLevels", label: "가격대 수", type: "optionalInt", unit: "개", toggle: "최대 잔량 가격대만", start: 1, max: 5 },
      { key: "maxOpacity", label: "최대 불투명도", type: "percent", min: 20, max: 100, step: 5 },
      { key: "dynamicContrast", label: "동적 대비 (Log + p95)", type: "flag" },
      { key: "aboveBars", label: "봉 앞에 그리기", type: "flag" },
    ],
    parts: [
      { id: "ask", role: "fill", slot: 0, label: "매도 색", defaultColor: "down", followsPrimary: false },
      { id: "bid", role: "fill", slot: 1, label: "매수 색", defaultColor: "up", followsPrimary: false },
    ],
    name: () => "호가 잔량 히트맵",
    lines: () => [],
  },
  freshWall: {
    label: "새 호가 벽",
    place: "price",
    defaults: { kind: "freshWall", display: "number", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 },
    fields: [
      { key: "display", label: "표시 방식", type: "choice", options: [["number", "숫자만"], ["line", "라인만"], ["both", "둘다"]] },
      int("windowMin", "기준창", "분"),
      { key: "showAsk", label: "매도벽 표시", type: "flag" },
      { key: "showBid", label: "매수벽 표시", type: "flag" },
      { key: "maxOpacity", label: "최대 불투명도", type: "percent", min: 20, max: 100, step: 5 },
    ],
    parts: [
      { id: "ask", role: "fill", slot: 0, label: "매도벽 색", defaultColor: "down", followsPrimary: false },
      { id: "bid", role: "fill", slot: 1, label: "매수벽 색", defaultColor: "up", followsPrimary: false },
    ],
    name: (s) => `새 호가 벽 ${s.windowMin}`,
    lines: () => [],
  },
  anchoredVwap: {
    label: "기준점 VWAP",
    place: "price",
    defaults: { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: "open", anchorTime: null },
    fields: [
      { key: "anchorPreset", label: "기준점", type: "choice", options: [["open", "시가"], ["low", "장중 저점"], ["high", "장중 고점"], ["vi", "VI 발동"], ["custom", "직접 클릭"]] },
      { key: "priceSource", label: "가격 기준", type: "choice", options: [["hlc3", "HLC3"], ["close", "종가"]] },
      { key: "showBands", label: "±1σ / ±2σ 밴드", type: "flag" },
    ],
    name: (s) => `기준점 VWAP (${s.anchorPreset === "open" ? "시가" : s.anchorPreset === "low" ? "저점" : s.anchorPreset === "high" ? "고점" : s.anchorPreset === "vi" ? "VI" : "지정"})`,
    lines: (s) => (s.showBands ? ["avwap", "avwapUpper1", "avwapLower1", "avwapUpper2", "avwapLower2"] : ["avwap"]),
  },
  volumeProfile: {
    label: "매물대 (Volume Profile)",
    place: "price",
    defaults: { kind: "volumeProfile", mode: "vrvp", bins: 32, showDelta: true, valueAreaPct: 70 },
    fields: [
      { key: "mode", label: "구간 모드", type: "choice", options: [["vrvp", "가시 구간 (VRVP)"], ["session", "당일 세션"]] },
      int("bins", "가격대 수", "단"),
      { key: "showDelta", label: "매수/매도 Delta 분리", type: "flag" },
      int("valueAreaPct", "가치영역(VA)", "%"),
    ],
    parts: [
      { id: "vpPoc", role: "line", slot: 0, label: "POC · 매물대 색", defaultColor: "ind-2", followsPrimary: true },
    ],
    name: (s) => `매물대 (${s.mode === "vrvp" ? "VRVP" : "세션"} ${s.bins}단)`,
    lines: () => [],
  },
  tapeVelocity: {
    label: "체결강도 & 체결속도",
    place: "panel",
    defaults: { kind: "tapeVelocity", metric: "tps", showStrength: true },
    fields: [
      { key: "metric", label: "속도 지표", type: "choice", options: [["tps", "초당 체결건수(TPS)"], ["turnover", "체결대금(백만)"], ["buyRatio", "매수 우위(%)"]] },
      { key: "showStrength", label: "체결강도(%) 함께 표시", type: "flag" },
    ],
    name: () => "체결강도 & 체결속도",
    lines: (s) => (s.showStrength ? ["tapeBar", "tapeStrength"] : ["tapeBar"]),
  },
  foreignBrokerFlow: {
    label: "외국계 추정 순매수",
    place: "panel",
    defaults: { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" },
    fields: [
      { key: "source", label: "집계 기준", type: "choice", options: [["auto", "자동 (FID267 우선)"], ["fid261", "FID 261..268 전체"], ["top5", "0F 상위 5개 창구"]] },
      FLOW_VIEW_FIELD,
    ],
    name: () => "외국계 추정 순매수",
    lines: (s) => viewLines(s.view, "foreignBrokerBar", "foreignBrokerCum"),
  },
  custom: {
    label: CUSTOM_FALLBACK_NAME,
    place: "panel",
    overPrice: true,
    defaults: { kind: "custom", indicatorId: "", params: {}, definition: null },
    fields: [],
    name: customTitle,
    lines: customLineIds,
  },
};

export const KIND_ORDER: IndicatorKind[] = ["ma", "bollinger", "ichimoku", "anchoredVwap", "volumeProfile", "volume", "tradedValue", "rsi", "macd", "stochSlow", "tickCvd", "tapeVelocity", "foreignBrokerFlow", "programFlow", "foreignFlow", "institutionFlow", "quoteTotals", "quoteRatio", "quoteDepth", "freshWall", "revenue", "operating_income", "owner_roe", "investing_cash_flow", "dps", "debt_ratio"];

export const isIndicatorKind = (value: string): value is IndicatorKind => Object.hasOwn(KINDS, value);

const kindInfo = <K extends IndicatorKind>(kind: K): KindInfo<K> => KINDS[kind];

export function specName(spec: IndicatorSpec): string {
  return (kindInfo(spec.kind).name as (s: IndicatorSpec) => string)(spec);
}

export interface NameToken { readonly key: string; readonly text: string }
export interface NameParts { readonly head: string; readonly tokens: readonly NameToken[] }

const NAME_PARTS = new WeakMap<IndicatorSpec, NameParts>();

export function nameParts(spec: IndicatorSpec): NameParts {
  if (isCustom(spec)) return { head: customName(spec), tokens: customParams(spec).map(({ key, value }) => ({ key, text: String(value) })) };
  const known = NAME_PARTS.get(spec);
  if (known) return known;
  const name = specName(spec);
  const values: Record<string, unknown> = { ...spec };
  const tokens: NameToken[] = [];
  for (const field of KINDS[spec.kind].fields) {
    if (field.type !== "int" && field.type !== "float" && field.type !== "optionalInt") continue;
    const value = values[field.key];
    if (typeof value === "number") tokens.push({ key: field.key, text: String(value) });
  }
  const suffix = tokens.map((token) => token.text).join(" ");
  const parts: NameParts = tokens.length > 0 && name.endsWith(` ${suffix}`)
    ? { head: name.slice(0, name.length - suffix.length - 1), tokens }
    : { head: name, tokens: [] };
  NAME_PARTS.set(spec, parts);
  return parts;
}

export function opensAsCode(spec: IndicatorSpec): boolean {
  switch (spec.kind) {
    case "volumeProfile":
    case "quoteDepth":
    case "freshWall":
      return false;
    case "foreignBrokerFlow":
      return (spec as SpecOf<"foreignBrokerFlow">).source === "auto";
    case "anchoredVwap": {
      const { anchorPreset } = spec as SpecOf<"anchoredVwap">;
      return anchorPreset === "open" || anchorPreset === "custom" || anchorPreset === "vi";
    }
    default:
      return true;
  }
}

export function specLines(spec: IndicatorSpec): PlotLineId[] {
  return (kindInfo(spec.kind).lines as (s: IndicatorSpec) => PlotLineId[])(spec);
}

export function placementOf(spec: IndicatorSpec): Placement {
  return KINDS[spec.kind].place;
}

export const placementsOf = (kind: IndicatorKind): readonly Placement[] => KINDS[kind].overPrice ? ["panel", "price"] : [KINDS[kind].place];

const TRADE_BAR_LINE = { volume: "volume", tradedValue: "tradedValue" } as const satisfies Partial<Record<IndicatorKind, PlotLineId>>;

export type TradeBarKind = keyof typeof TRADE_BAR_LINE;

export const isTradeBar = (kind: IndicatorKind): kind is TradeBarKind => Object.hasOwn(TRADE_BAR_LINE, kind);

export const tradeBarLineOf = (kind: IndicatorKind): PlotLineId | null => (isTradeBar(kind) ? TRADE_BAR_LINE[kind] : null);

export const isTradeBarLine = (line: string): boolean => Object.values<string>(TRADE_BAR_LINE).includes(line);

export const isBarLine = (line: PlotLineId): boolean => isTradeBarLine(line) || line === "histogram" || line === "flowBar" || line === "tapeBar" || line === "foreignBrokerBar";

export const LINE_LABEL: Record<PlotLineId, string> = {
  financial: "재무지표",
  ma: "이동평균",
  upper: "상단",
  middle: "중심",
  lower: "하단",
  conversion: "전환선",
  base: "기준선",
  spanA: "선행스팬 A",
  spanB: "선행스팬 B",
  lagging: "후행스팬",
  volume: "거래량",
  tradedValue: "거래대금",
  rsi: "RSI",
  signal: "시그널",
  macd: "MACD",
  histogram: "히스토그램",
  k: "%K",
  d: "%D",
  quoteAsk: "매도총잔량",
  quoteBid: "매수총잔량",
  quoteRatio: "호가비",
  cvdWhale: "초대형",
  cvdLarge: "대형",
  cvdMid: "중형",
  cvdRetail: "소형",
  flowBar: "순매수",
  flowCum: "누적",
  programShare: "비중",
  avwap: "AVWAP",
  avwapUpper1: "+1σ",
  avwapLower1: "-1σ",
  avwapUpper2: "+2σ",
  avwapLower2: "-2σ",
  vpPoc: "POC",
  tapeBar: "체결속도",
  tapeStrength: "체결강도",
  foreignBrokerBar: "분당 증감",
  foreignBrokerCum: "누적 순매수",
};

export const isSignedFlowLine = (spec: IndicatorSpec): boolean => isViewedFlow(spec) && !isProgramFlow(spec) && spec.view !== "oscillator";

export function colorLine(spec: IndicatorSpec): number | null {
  if (isQuote(spec)) return null;
  if (isFinancial(spec) && isFinancialBar(spec.kind)) return null;
  if (isViewedFlow(spec)) return isProgramFlow(spec) && spec.showShare ? PROGRAM_SHARE_SLOT : null;
  const i = specLines(spec).findIndex((l) => !isBarLine(l));
  return i < 0 ? null : i;
}

export const defaultWidthFor = (kind: IndicatorKind): 1 | 2 | 3 | 4 | 5 => KINDS[kind].defaultWidth ?? 1;

export const hasLineWidth = (spec: IndicatorSpec): boolean =>
  colorLine(spec) !== null || isSignedFlowLine(spec) || KINDS[spec.kind].editableLineWidth === true;

const wrap = (i: number, groupOffset = 0): IndicatorToken =>
  INDICATOR_COLORS[groupOffset + (((i % INDICATOR_TIER_SIZE) + INDICATOR_TIER_SIZE) % INDICATOR_TIER_SIZE)]!;

export function partsOf(spec: IndicatorSpec): readonly ColorPart[] {
  const declared = KINDS[spec.kind].parts;
  if (declared) return declared;
  if (isViewedFlow(spec)) {
    return specLines(spec)
      .filter((id) => !isBarLine(id) || spec.view === "oscillator")
      .map((id) => ({ id, role: "line" as const, slot: id === "programShare" ? PROGRAM_SHARE_SLOT : 0, followsPrimary: true }));
  }
  return specLines(spec).map((id, slot) => ({ id, role: "line" as const, slot, followsPrimary: true }));
}

export function slottedPartsOf(spec: IndicatorSpec): readonly SlottedColorPart[] {
  return partsOf(spec).filter((part): part is SlottedColorPart => part.slot !== undefined);
}

export function editablePartsOf(spec: IndicatorSpec): readonly EditableColorPart[] {
  return partsOf(spec).filter((part): part is EditableColorPart => part.label !== undefined && part.slot !== undefined);
}

export function defaultSlotColor(spec: IndicatorSpec, slot: number): IndicatorColor {
  const part = partsOf(spec).find((entry) => entry.slot === slot);
  return part?.defaultColor ?? wrap(slot);
}

function derivedSlotColor(base: IndicatorColor, slot: number, primarySlot: number): IndicatorColor {
  if (isHexColor(base)) {
    const b = PRESET_COLORS.indexOf(base);
    return slot === primarySlot
      ? base
      : PRESET_COLORS[((Math.max(0, b) + slot - primarySlot) % PRESET_COLORS.length + PRESET_COLORS.length) % PRESET_COLORS.length] ?? base;
  }
  if (isSemanticColor(base)) {
    const other: SemanticColorToken = base === "up" ? "down" : "up";
    const offset = base === "up" ? 0 : 6;
    if (slot === primarySlot) return base;
    if (slot === primarySlot + 1) return other;
    return wrap(offset + slot - primarySlot - 2);
  }
  if (isPaletteColorToken(base)) {
    return shiftPaletteToken(base, slot - primarySlot);
  }
  if (base === GUIDE_COLOR_TOKEN) return base;
  const baseIndex = INDICATOR_COLORS.indexOf(base);
  const groupOffset = Math.floor(baseIndex / INDICATOR_TIER_SIZE) * INDICATOR_TIER_SIZE;
  return wrap(baseIndex - groupOffset + slot - primarySlot, groupOffset);
}

export function partColor(spec: IndicatorSpec, colors: readonly IndicatorColor[], partId: ColorPartId): IndicatorColor {
  const part = partsOf(spec).find((entry) => entry.id === partId);
  if (!part) return colors[0] ?? INDICATOR_COLORS[0];
  if (part.followsPart !== undefined) return partColor(spec, colors, part.followsPart);
  if (part.slot === undefined) return part.defaultColor ?? INDICATOR_COLORS[0];
  const explicit = colors[part.slot];
  if (explicit !== undefined) return explicit;
  if (part.defaultColor !== undefined && (isSemanticColor(part.defaultColor) || part.followsPrimary === false)) {
    return part.defaultColor;
  }
  const p = colorLine(spec) ?? 0;
  const base = colors[p] ?? colors[0];
  if (base === undefined) return part.defaultColor ?? wrap(part.slot - p);
  return derivedSlotColor(base, part.slot, p);
}

export function colorsFrom(spec: IndicatorSpec, base: IndicatorColor): IndicatorColor[] {
  const parts = slottedPartsOf(spec);
  if (parts.length === 0) return [];
  const primary = colorLine(spec);
  if (primary === null) {
    const declaredPrimary = KINDS[spec.kind].parts?.find((part) => part.followsPrimary === true && part.slot !== undefined)?.slot;
    if (declaredPrimary === undefined) return parts.map((part) => part.defaultColor ?? INDICATOR_COLORS[0]);
    return parts.map((part) => (part.followsPrimary === true ? derivedSlotColor(base, part.slot, declaredPrimary) : (part.defaultColor ?? INDICATOR_COLORS[0])));
  }
  return parts.map((part) => (part.followsPrimary === false ? (part.defaultColor ?? INDICATOR_COLORS[0]) : derivedSlotColor(base, part.slot, primary)));
}

export function initialColorsFor(spec: IndicatorSpec, base: IndicatorColor): IndicatorColor[] {
  const parts = slottedPartsOf(spec);
  const derived = colorsFrom(spec, base);
  return derived.map((color, i) => {
    const def = parts[i]?.defaultColor;
    return def !== undefined && isSemanticColor(def) ? def : color;
  });
}

export function applyPrimaryColor(spec: IndicatorSpec, colors: readonly IndicatorColor[], next: IndicatorColor): IndicatorColor[] {
  const parts = slottedPartsOf(spec);
  const derived = colorsFrom(spec, next);
  return parts.map((part, i) => (part.followsPrimary === false ? partColor(spec, colors, part.id) : (derived[i] ?? next)));
}

export function setPartColor(
  spec: IndicatorSpec,
  colors: readonly IndicatorColor[],
  partId: ColorPartId,
  next: IndicatorColor,
): IndicatorColor[] {
  const parts = slottedPartsOf(spec);
  const target = parts.find((part) => part.id === partId);
  if (!target) return [...colors];
  const resolved = parts.map((part) => partColor(spec, colors, part.id));
  resolved[target.slot] = next;
  return resolved;
}

export function firstUnusedColor(used: readonly IndicatorColor[]): IndicatorColor {
  return INDICATOR_COLORS.find((c) => !used.includes(c)) ?? PRESET_COLORS.find((c) => !used.includes(c)) ?? INDICATOR_COLORS[0];
}

export function shownColor(spec: IndicatorSpec, colors: readonly IndicatorColor[]): IndicatorColor {
  const primary = colorLine(spec);
  const parts = slottedPartsOf(spec);
  const target = primary !== null ? parts.find((part) => part.slot === primary) : parts[0];
  return target ? partColor(spec, colors, target.id) : (colors[0] ?? INDICATOR_COLORS[0]);
}

export function lineColor(spec: IndicatorSpec, colors: readonly IndicatorColor[], i: number): IndicatorColor {
  const lineId = specLines(spec)[i];
  if (lineId) return partColor(spec, colors, lineId);
  return colors[i] ?? colors[0] ?? INDICATOR_COLORS[0];
}
