import type { CustomIndicatorLook } from "../../api/generated/CustomIndicatorLook";
import type { CustomIndicatorPlotView } from "../../api/generated/CustomIndicatorPlotView";
import type { Period } from "../../api/generated/Period";
import type { DayLevelDash } from "../../chart/dayLevels";
import { baselineLineWidth, effectiveBarOpacity } from "../../chart/indicators/flowLook";
import { FINANCIAL_LABEL, GUIDE_COLOR_TOKEN, isDashedIndicatorColor, isFinancialBar, KINDS, LINE_LABEL, partColor, type ColorPartId, type FinancialSpec, type FlowView, type IndicatorColor, type PlotLineId, type SpecOf } from "../../chart/indicators/kinds";
import { isLineHidden, lineDashOf, lineWidthOf } from "../../chart/indicators/lineLook";
import { barOpacityOf, ichimokuStyleOf, type IndicatorConfig } from "../../chart/settings";
import { kstIsoMinute } from "../../lib/kst";
import { isIntraday } from "../../lib/time";
import { freshName } from "./code/names";
import { MAX_PLOTS, quoted } from "./code/plots";
import type { PlotLook } from "./types";

const SHIFT_LIMIT = 200;
const MAX_WIDTH = 5;
const HISTOGRAM_OPACITY = 0.32;

export interface BuiltinSource {
  readonly base: string;
  readonly source: string;
  readonly look: CustomIndicatorLook;
  readonly bindings: Readonly<Record<string, LineBinding>>;
  readonly ids: readonly string[];
  readonly style: Partial<Pick<IndicatorConfig["style"], "barOpacity" | "ichimoku">>;
}

export interface LineBinding {
  readonly configId: string;
  readonly part: ColorPartId;
}

interface Line {
  readonly binding?: LineBinding;
  readonly expression: string;
  readonly label: string;
  readonly shift?: number;
  readonly ownScale?: boolean;
  readonly look: Omit<PlotLook, "label">;
}

const look = (color: IndicatorColor | null, width: number, view: CustomIndicatorPlotView = "line", dash: DayLevelDash = color !== null && isDashedIndicatorColor(color) ? "dashed" : "solid"): Line["look"] => ({
  color,
  width,
  view,
  ...(dash === "solid" ? {} : { dash }),
});

const colored = (config: IndicatorConfig, part: PlotLineId, expression: string, label: string = LINE_LABEL[part]!): Line => ({
  expression,
  label,
  look: look(partColor(config.spec, config.style.colors, part), lineWidthOf(config, part), isLineHidden(config, part) ? "hidden" : "line", lineDashOf(config, part)),
  binding: { configId: config.id, part },
});

const guide = (level: number): Line => ({ expression: String(level), label: String(level), look: look(GUIDE_COLOR_TOKEN, 1, "line", "dashed") });

function ichimokuLines(config: IndicatorConfig, spec: SpecOf<"ichimoku">): Line[] {
  const style = ichimokuStyleOf(config.style);
  const ahead = Math.min(SHIFT_LIMIT, spec.displacement - 1);
  const line = (part: "conversion" | "base" | "spanA" | "spanB" | "lagging", shown: boolean, expression: string, shift: number): Line => {
    const color = partColor(spec, config.style.colors, part);
    const width = Math.min(MAX_WIDTH, lineWidthOf(config, part));
    return { expression, label: LINE_LABEL[part], shift, look: look(color, width, shown ? "line" : "hidden", lineDashOf(config, part)), binding: { configId: config.id, part } };
  };
  return [
    line("conversion", style.showConversion, `ichimoku_conversion(${spec.conversion})`, 0),
    line("base", style.showBase, `ichimoku_base(${spec.base})`, 0),
    line("spanA", style.showSpanA, `ichimoku_span_a(${spec.conversion}, ${spec.base})`, ahead),
    line("spanB", style.showSpanB, `ichimoku_span_b(${spec.spanB})`, ahead),
    line("lagging", style.showLagging, "close", -ahead),
  ];
}

interface Drawing {
  readonly setup?: readonly string[];
  readonly lines: readonly Line[];
}

const drawing = (...lines: readonly Line[]): Drawing => ({ lines });

function tradeBarLines(config: IndicatorConfig, series: "volume" | "value", maPeriod: number | null, label: string): Drawing {
  const bars: Line = { expression: series, label, look: look(null, config.style.width, "bar") };
  return maPeriod === null ? drawing(bars) : drawing(bars, colored(config, "ma", `sma(${series}, ${maPeriod})`));
}

const bySign = (expression: string, label: string, width: number, view: CustomIndicatorPlotView, ownScale = false): Line => ({ expression, label, ownScale, look: look(null, width, view) });

function flowViewLines(config: IndicatorConfig, view: FlowView, bar: readonly [string, string], level: readonly [string, string]): Line[] {
  const width = baselineLineWidth(config);
  switch (view) {
    case "oscillator":
      return [bySign(...bar, 1, "bar")];
    case "lineOscillator":
      return [bySign(...bar, 1, "bar", true), bySign(...level, width, "line")];
    default:
      return [bySign(...level, width, view)];
  }
}

function programLines(config: IndicatorConfig, spec: SpecOf<"programFlow">, period: Period): Line[] {
  const bar = spec.unit === "shares" ? "program_qty" : "program_net";
  const day = spec.unit === "shares" ? "program_qty_day" : "program_day";
  const flow = flowViewLines(config, spec.view, [bar, LINE_LABEL.flowBar], [isIntraday(period) ? day : `cum(${bar})`, LINE_LABEL.flowCum]);
  return spec.showShare ? [...flow, { ...colored(config, "programShare", "program_share"), ownScale: true }] : flow;
}

function investorLines(config: IndicatorConfig, spec: SpecOf<"foreignFlow" | "institutionFlow">): Line[] {
  const net = spec.kind === "foreignFlow" ? "foreign_net" : "institution_net";
  const bar = spec.unit === "shares" ? `${net} / close` : net;
  return flowViewLines(config, spec.view, [bar, LINE_LABEL.flowBar], [`cum(${bar})`, LINE_LABEL.flowCum]);
}

const TIERS = [
  ["showWhale", "cvdWhale", "whale_day"],
  ["showLarge", "cvdLarge", "large_day"],
  ["showMid", "cvdMid", "mid_day"],
  ["showRetail", "cvdRetail", "retail_day"],
] as const;

const TAPE_BARS = {
  tps: ["trade_speed", "체결속도"],
  turnover: ["trade_amount", "체결대금"],
  buyRatio: ["buy_ratio", "매수우위"],
} as const satisfies Record<SpecOf<"tapeVelocity">["metric"], readonly [string, string]>;

function tapeLines(config: IndicatorConfig, spec: SpecOf<"tapeVelocity">): Line[] {
  const [material, label] = TAPE_BARS[spec.metric];
  const speed: Line = { expression: material, label, look: look(null, 1, "bar") };
  return spec.showStrength ? [speed, { ...colored(config, "tapeStrength", "trade_strength"), ownScale: true }] : [speed];
}

function quoteTotalLines(config: IndicatorConfig, spec: SpecOf<"quoteTotals">): Line[] {
  const [ask, bid] = spec.unit === "won" ? ["ask_total_won", "bid_total_won"] : ["ask_total", "bid_total"];
  if (spec.view !== "split") {
    return [{ expression: `${ask} - ${bid}`, label: "매도 - 매수", look: look(partColor(spec, config.style.colors, "quoteAsk"), baselineLineWidth(config), spec.view === "net" ? "area" : "line"), binding: { configId: config.id, part: "quoteAsk" } }];
  }
  const side = (part: "quoteAsk" | "quoteBid", material: string): Line => {
    const line = colored(config, part, material);
    return { ...line, look: { ...line.look, width: baselineLineWidth(config) } };
  };
  return [...(spec.showAsk ? [side("quoteAsk", ask!)] : []), ...(spec.showBid ? [side("quoteBid", bid!)] : [])];
}

function anchoredVwap(config: IndicatorConfig, spec: SpecOf<"anchoredVwap">): Drawing | null {
  if (spec.anchorPreset !== "open" && spec.anchorPreset !== "custom" && spec.anchorPreset !== "vi") return null;
  const anchor = spec.anchorPreset === "custom" ? spec.anchorTime : null;
  const vi = spec.anchorPreset === "vi";
  const amount = anchor === null ? "volume" : "amount";
  const total = (series: string) => (vi ? `since(anchor, ${series})` : `cum(${series})`);
  const average = [
    `price = ${spec.priceSource === "close" ? "close" : "(high + low + close) / 3"}`,
    ...(anchor === null ? [] : [`amount = volume if time >= ${kstIsoMinute(anchor).replace(/\D/g, "")} else 0`]),
    ...(vi ? ["anchor = shift(vi_count, 1) > 0"] : []),
    `vwap = ${total(`price * ${amount}`)} / ${total(amount)}`,
  ];
  const center = colored(config, "avwap", "vwap");
  if (!spec.showBands) return { setup: average, lines: [center] };
  return {
    setup: [...average, `sd = sqrt(max(${total(`price * price * ${amount}`)} / ${total(amount)} - vwap * vwap, 0))`],
    lines: [
      center,
      colored(config, "avwapUpper1", "vwap + sd"),
      colored(config, "avwapLower1", "vwap - sd"),
      colored(config, "avwapUpper2", "vwap + sd * 2"),
      colored(config, "avwapLower2", "vwap - sd * 2"),
    ],
  };
}

function financialLine(config: IndicatorConfig, { kind }: FinancialSpec): Line {
  const label = FINANCIAL_LABEL[kind];
  return isFinancialBar(kind) ? bySign(kind, label, 1, "bar") : colored(config, "financial", kind, label);
}

function drawingOf(config: IndicatorConfig, period: Period): Drawing | null {
  const { spec } = config;
  switch (spec.kind) {
    case "bollinger": {
      const band = `(close, ${spec.period}, ${spec.k})`;
      return drawing(colored(config, "upper", `bb_upper${band}`), colored(config, "middle", `bb_mid${band}`), colored(config, "lower", `bb_lower${band}`));
    }
    case "ichimoku":
      return drawing(...ichimokuLines(config, spec));
    case "volume":
      return tradeBarLines(config, "volume", spec.maPeriod, LINE_LABEL.volume);
    case "tradedValue":
      return tradeBarLines(config, "value", spec.maPeriod, LINE_LABEL.tradedValue);
    case "rsi": {
      const rsi = `rsi(close, ${spec.period})`;
      const signal = spec.signal === null ? [] : [colored(config, "signal", `sma(${rsi}, ${spec.signal})`)];
      return drawing(colored(config, "rsi", rsi), ...signal, guide(70), guide(30));
    }
    case "macd": {
      const macd = `(close, ${spec.fast}, ${spec.slow}, ${spec.signal})`;
      const histogram: Line = { expression: `macd_hist${macd}`, label: LINE_LABEL.histogram, look: look(null, config.style.width, isLineHidden(config, "histogram") ? "hidden" : "bar") };
      return drawing(colored(config, "macd", `macd${macd}`), colored(config, "signal", `macd_signal${macd}`), histogram);
    }
    case "stochSlow": {
      const stoch = `(${spec.k}, ${spec.d}, ${spec.smooth})`;
      return drawing(colored(config, "k", `stoch_k${stoch}`), colored(config, "d", `stoch_d${stoch}`), guide(80), guide(20));
    }
    case "programFlow":
      return drawing(...programLines(config, spec, period));
    case "foreignFlow":
    case "institutionFlow":
      return drawing(...investorLines(config, spec));
    case "foreignBrokerFlow":
      if (spec.source !== "auto") return null;
      return drawing(...flowViewLines(config, spec.view, ["foreign_broker_net", LINE_LABEL.foreignBrokerBar], ["foreign_broker_day", LINE_LABEL.foreignBrokerCum]));
    case "tickCvd":
      return drawing(...TIERS.flatMap(([shown, part, material]) => (spec[shown] ? [colored(config, part, material)] : [])));
    case "tapeVelocity":
      return drawing(...tapeLines(config, spec));
    case "quoteTotals":
      return drawing(...quoteTotalLines(config, spec));
    case "quoteRatio":
      return drawing({ expression: "ask_total / bid_total", label: LINE_LABEL.quoteRatio, look: look(partColor(spec, config.style.colors, "ask"), config.style.width), binding: { configId: config.id, part: "ask" } }, guide(1));
    case "anchoredVwap":
      return anchoredVwap(config, spec);
    case "revenue":
    case "operating_income":
    case "owner_roe":
    case "investing_cash_flow":
    case "dps":
    case "debt_ratio":
      return drawing(financialLine(config, spec));
    case "ma":
    case "volumeProfile":
    case "quoteDepth":
    case "freshWall":
    case "custom":
      return null;
  }
}

function pickedAverages(configs: readonly IndicatorConfig[], clickedId: string | undefined): IndicatorConfig[] {
  const averages = configs.filter((config) => config.spec.kind === "ma");
  const visible = averages.filter((config) => config.visible);
  const pool = visible.length > 0 ? visible : averages;
  const picked = pool.slice(0, MAX_PLOTS);
  const clicked = pool.find((config) => config.id === clickedId);
  if (clicked && !picked.includes(clicked)) picked[picked.length - 1] = clicked;
  return picked;
}

function movingAverages(configs: readonly IndicatorConfig[]): Line[] {
  const taken = new Set<string>();
  return configs.flatMap((config) => {
    const { spec } = config;
    if (spec.kind !== "ma") return [];
    const period = String(spec.period);
    const label = freshName(taken.has(period) ? `${spec.method === "ema" ? "지수" : "단순"} ${period}` : period, taken);
    taken.add(label);
    return [colored(config, "ma", `${spec.method}(close, ${spec.period})`, label)];
  });
}

const plotStatement = ({ expression, label, shift = 0, ownScale = false }: Line) => `plot(${expression}, ${quoted(label)}${shift === 0 ? "" : `, shift=${shift}`}${ownScale ? ", own_scale=True" : ""})`;

function carriedStyle(config: IndicatorConfig): BuiltinSource["style"] {
  switch (config.spec.kind) {
    case "ichimoku":
      return config.style.ichimoku ? { ichimoku: config.style.ichimoku } : {};
    case "volume":
    case "tradedValue":
      return { barOpacity: barOpacityOf(config.style, config.spec.kind) };
    case "macd":
      return { barOpacity: HISTOGRAM_OPACITY };
    case "programFlow":
    case "foreignFlow":
    case "institutionFlow":
    case "foreignBrokerFlow":
    case "tapeVelocity":
      return { barOpacity: effectiveBarOpacity(config) };
    default:
      return {};
  }
}

export function builtinSource(configs: readonly IndicatorConfig[], period: Period, clickedId?: string): BuiltinSource | null {
  const sources = configs[0]?.spec.kind === "ma" ? pickedAverages(configs, clickedId) : configs.slice(0, 1);
  const [first] = sources;
  if (!first) return null;
  const drawn = first.spec.kind === "ma" ? drawing(...movingAverages(sources)) : drawingOf(first, period);
  if (!drawn || drawn.lines.length === 0) return null;
  const { setup = [], lines } = drawn;
  const base = KINDS[first.spec.kind].label;
  return {
    base,
    source: [...setup, ...lines.map(plotStatement)].join("\n"),
    look: {
      place: first.panel === "price" ? "price" : "own",
      plots: lines.map((line) => ({ label: line.label, ...line.look })),
    },
    bindings: Object.fromEntries(lines.flatMap((line) => (line.binding ? [[line.label, line.binding]] : []))),
    ids: sources.map((config) => config.id),
    style: carriedStyle(first),
  };
}
