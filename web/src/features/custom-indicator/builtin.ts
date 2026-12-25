import type { CustomIndicatorLook } from "../../api/generated/CustomIndicatorLook";
import type { CustomIndicatorPlotView } from "../../api/generated/CustomIndicatorPlotView";
import { ichimokuLineWidth } from "../../chart/indicators/ichimokuCloud";
import { KINDS, LINE_LABEL, partColor, type IndicatorColor, type PlotLineId, type SpecOf } from "../../chart/indicators/kinds";
import { ichimokuStyleOf, type IndicatorConfig } from "../../chart/settings";
import { freshName } from "./code/names";
import { quoted } from "./code/plots";
import type { PlotLook } from "./types";

const SHIFT_LIMIT = 200;
const GUIDE_COLOR: IndicatorColor = "pal-gray-5";

export interface BuiltinSource {
  readonly name: string;
  readonly base: string;
  readonly source: string;
  readonly look: CustomIndicatorLook;
}

export const builtinNotice = (base: string) => `고치면 내 지표로 따로 저장됩니다. 기본 ${base} 지표는 그대로 있습니다.`;

interface Line {
  readonly expression: string;
  readonly label: string;
  readonly shift?: number;
  readonly look: Omit<PlotLook, "label">;
}

const look = (color: IndicatorColor | null, width: number, view: CustomIndicatorPlotView = "line"): Line["look"] => ({ color, width, view });

const colored = (config: IndicatorConfig, part: PlotLineId, expression: string, label: string = LINE_LABEL[part]!): Line => ({
  expression,
  label,
  look: look(partColor(config.spec, config.style.colors, part), config.style.width),
});

const guide = (level: number): Line => ({ expression: String(level), label: String(level), look: look(GUIDE_COLOR, 1) });

function ichimokuLines(config: IndicatorConfig, spec: SpecOf<"ichimoku">): Line[] {
  const style = ichimokuStyleOf(config.style);
  const ahead = Math.min(SHIFT_LIMIT, spec.displacement - 1);
  const line = (part: "conversion" | "base" | "spanA" | "spanB" | "lagging", shown: boolean, expression: string, shift: number): Line => ({
    expression,
    label: LINE_LABEL[part],
    shift,
    look: look(partColor(spec, config.style.colors, part), ichimokuLineWidth(config.style.width, part), shown ? "line" : "hidden"),
  });
  return [
    line("conversion", style.showConversion, `ichimoku_conversion(${spec.conversion})`, 0),
    line("base", style.showBase, `ichimoku_base(${spec.base})`, 0),
    line("spanA", style.showSpanA, `ichimoku_span_a(${spec.conversion}, ${spec.base})`, ahead),
    line("spanB", style.showSpanB, `ichimoku_span_b(${spec.spanB})`, ahead),
    line("lagging", style.showLagging, "close", -ahead),
  ];
}

function linesOf(config: IndicatorConfig): Line[] | null {
  const { spec } = config;
  switch (spec.kind) {
    case "bollinger": {
      const band = `(close, ${spec.period}, ${spec.k})`;
      return [colored(config, "upper", `bb_upper${band}`), colored(config, "middle", `bb_mid${band}`), colored(config, "lower", `bb_lower${band}`)];
    }
    case "ichimoku":
      return ichimokuLines(config, spec);
    case "volume": {
      const volume: Line = { expression: "volume", label: LINE_LABEL.volume, look: look(null, config.style.width, "bar") };
      return spec.maPeriod === null ? [volume] : [volume, colored(config, "ma", `sma(volume, ${spec.maPeriod})`)];
    }
    case "rsi": {
      const rsi = `rsi(close, ${spec.period})`;
      const signal = spec.signal === null ? [] : [colored(config, "signal", `sma(${rsi}, ${spec.signal})`)];
      return [colored(config, "rsi", rsi), ...signal, guide(70), guide(30)];
    }
    case "macd": {
      const macd = `(close, ${spec.fast}, ${spec.slow}, ${spec.signal})`;
      const histogram: Line = { expression: `macd_hist${macd}`, label: LINE_LABEL.histogram, look: look(null, config.style.width, "bar") };
      return [colored(config, "macd", `macd${macd}`), colored(config, "signal", `macd_signal${macd}`), histogram];
    }
    case "stochSlow": {
      const stoch = `(${spec.k}, ${spec.d}, ${spec.smooth})`;
      return [colored(config, "k", `stoch_k${stoch}`), colored(config, "d", `stoch_d${stoch}`), guide(80), guide(20)];
    }
    default:
      return null;
  }
}

function movingAverages(configs: readonly IndicatorConfig[]): Line[] {
  const taken = new Set<string>();
  return configs.flatMap((config) => {
    const { spec } = config;
    if (spec.kind !== "ma" || !config.visible) return [];
    const period = String(spec.period);
    const label = freshName(taken.has(period) ? `${spec.method === "ema" ? "지수" : "단순"} ${period}` : period, taken);
    taken.add(label);
    return [colored(config, "ma", `${spec.method}(close, ${spec.period})`, label)];
  });
}

const plotStatement = ({ expression, label, shift = 0 }: Line) => `plot(${expression}, ${quoted(label)}${shift === 0 ? "" : `, shift=${shift}`})`;

export function builtinSource(configs: readonly IndicatorConfig[]): BuiltinSource | null {
  const [first] = configs;
  if (!first) return null;
  const lines = first.spec.kind === "ma" ? movingAverages(configs) : linesOf(first);
  if (!lines || lines.length === 0) return null;
  const base = KINDS[first.spec.kind].label;
  return {
    name: `내 ${base}`,
    base,
    source: lines.map(plotStatement).join("\n"),
    look: {
      place: first.panel === "price" ? "price" : "own",
      plots: lines.map((line) => ({ label: line.label, ...line.look })),
    },
  };
}
