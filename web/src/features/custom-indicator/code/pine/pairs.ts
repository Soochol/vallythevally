import { LEVEL } from "../expression";
import { edges, fn, one, series, sparse, windowed } from "./builders";
import { literalBool, type PinePair } from "./call";
import { paramInput } from "./input";
import { calls, joins, lagged, merged, operand, price, refuse, shared, worst, wrap, type Blank, type Operand } from "./operand";
import { bands, channel, convergence, EMA_SEED, movement, rangeWithGap, trend, trueRange } from "./tuples";

export type { PinePair } from "./call";

const volume = price("volume");

function averaged(ours: string, differs: string | null = null): PinePair {
  return {
    ours,
    params: ["source", "length"],
    differs,
    emit: (call) => {
      const source = call.value("source");
      return fn(ours, [source, call.value("length")], { blank: windowed(source), nonzero: source.nonzero, notes: sparse(source) });
    },
  };
}

function extreme(ours: "highest" | "lowest", side: "high" | "low"): PinePair {
  return {
    ours,
    params: ["source", "length"],
    differs: null,
    emit: (call) => {
      const lengthOnly = call.positional === 1 && !call.has("length");
      const source = lengthOnly || !call.has("source") ? price(side) : call.value("source");
      const length = lengthOnly ? call.value("source") : call.value("length");
      return fn(ours, [source, length], { blank: windowed(source), nonzero: source.nonzero, notes: edges(source) });
    },
  };
}

function lagPair(ours: string, lengthDefault: number | null, blankOf: (source: Operand) => Blank): PinePair {
  return {
    ours,
    params: ["source", "length"],
    differs: null,
    emit: (call) => {
      const source = call.value("source");
      const length = lengthDefault === null ? call.value("length") : call.optional("length");
      return fn(ours, length ? [source, length] : [source], { blank: blankOf(source) });
    },
  };
}

function crossing(source1: Operand, source2: Operand, ours: string): Operand {
  return fn(ours, [source1, source2], { type: "bool", blank: "none", notes: sparse(source1, source2) });
}

function crossPair(ours: "cross_up" | "cross_down"): PinePair {
  return { ours, params: ["source1", "source2"], differs: null, emit: (call) => crossing(call.value("source1"), call.value("source2"), ours) };
}

function streak(extremum: "highest" | "lowest", compare: ">" | "<"): PinePair {
  return {
    ours: `x ${compare} ${extremum}(x[1], n)`,
    params: ["source", "length"],
    differs: null,
    emit: (call) => {
      const source = shared(call.value("source"));
      const length = call.value("length");
      const past = fn(extremum, [lagged(source, one(1)), length], { notes: edges(source) });
      return series(`${wrap(source, LEVEL.bitor)} ${compare} ${past.text}`, [source, past], { level: LEVEL.compare, type: "bool", blank: "none" });
    },
  };
}

function vwapOf(source: Operand): Operand {
  const x = shared(source);
  return series(`cum_day(${wrap(x, LEVEL.term)} * volume) / cum_day(volume)`, [x], { level: LEVEL.term, blank: "some", nonzero: x.nonzero, notes: edges(x) });
}

function typicalOnly(ours: "cci" | "mfi", param: "source" | "series", differs: string): PinePair {
  return {
    ours,
    params: [param, "length"],
    differs,
    emit: (call) => {
      if (call.value(param).text !== "hlc3") refuse(`\`${call.name}\`는 \`hlc3\`로 계산할 때만 옮길 수 있습니다`);
      return fn(ours, [call.value("length")]);
    },
  };
}

const constantOf = (args: readonly Operand[], compute: (values: number[]) => number): Partial<Omit<Operand, "text">> => {
  const fromInput = args.some((arg) => arg.fromInput);
  const varies = args.some((arg) => arg.varies);
  const atDefault = args.every((arg) => arg.atDefault !== null) ? compute(args.map((arg) => arg.atDefault!)) : null;
  const integral = !varies && !fromInput && atDefault !== null && Number.isInteger(atDefault) && args.every((arg) => arg.constInt !== null);
  return { atDefault: varies ? null : atDefault, constInt: integral ? atDefault : null };
};

const wholeOf = (value: Operand, compute: (value: number) => number): Partial<Omit<Operand, "text">> => ({
  atDefault: value.atDefault === null ? null : compute(value.atDefault),
  constInt: value.varies || value.fromInput ? null : "unknown",
});

function elementwise(ours: "max" | "min" | "abs", params: readonly string[], compute: (values: number[]) => number, nonzero: (args: readonly Operand[]) => boolean): PinePair {
  const variadic = ours !== "abs";
  return {
    ours,
    params,
    variadic,
    differs: null,
    emit: (call) => {
      const args = variadic ? call.values() : [call.value("number")];
      if (variadic && args.length < 2) refuse(`\`${call.name}\`에는 값이 둘 이상 있어야 합니다`);
      return calls(ours, args, { ...constantOf(args, compute), nonzero: nonzero(args) });
    },
  };
}

function guarded(ours: "sqrt" | "log"): PinePair {
  return {
    ours,
    params: ["number"],
    differs: null,
    emit: (call) => {
      const x = call.value("number");
      return calls(ours, [x], { blank: x.nonzero ? x.blank : "some" });
    },
  };
}

function inputPair(integer: boolean): PinePair {
  return {
    ours: "param",
    params: ["defval", "title", "minval", "maxval", "step"],
    ignored: ["tooltip", "inline", "group", "confirm", "display", "active", "options"],
    differs: null,
    emit: (call) => paramInput(call, integer),
  };
}

export const PINE_PAIRS: ReadonlyMap<string, PinePair> = new Map<string, PinePair>([
  ["ta.sma", averaged("sma")],
  ["ta.wma", averaged("wma")],
  ["ta.ema", averaged("ema", EMA_SEED)],
  ["ta.rsi", {
    ...averaged("rsi", "값이 한 번도 움직이지 않은 구간은 파인은 비우고 여기는 50입니다"),
    emit: (call) => {
      const source = call.value("source");
      return fn("rsi", [source, call.value("length")], { blank: windowed(source), notes: sparse(source) });
    },
  }],
  ["ta.atr", { ours: "atr", params: ["length"], differs: null, emit: (call) => fn("atr", [call.value("length")]) }],
  ["ta.highest", extreme("highest", "high")],
  ["ta.lowest", extreme("lowest", "low")],
  ["ta.change", lagPair("change", 1, (source) => worst(source.blank, "lead"))],
  ["ta.mom", lagPair("momentum", null, (source) => worst(source.blank, "lead"))],
  ["ta.roc", lagPair("roc", null, (source) => (source.nonzero ? worst(source.blank, "lead") : "some"))],
  ["ta.crossover", crossPair("cross_up")],
  ["ta.crossunder", crossPair("cross_down")],
  ["ta.cross", {
    ours: "cross_up or cross_down",
    params: ["source1", "source2"],
    differs: null,
    emit: (call) => {
      const [a, b] = [shared(call.value("source1")), shared(call.value("source2"))];
      return joins(crossing(a, b, "cross_up"), "or", crossing(a, b, "cross_down"), LEVEL.or, { type: "bool", blank: "none" });
    },
  }],
  ["ta.rising", streak("highest", ">")],
  ["ta.falling", streak("lowest", "<")],
  ["ta.barssince", {
    ours: "bars_since",
    params: ["condition"],
    differs: null,
    emit: (call) => {
      const condition = call.value("condition");
      return fn("bars_since", [condition], { type: "number", notes: sparse(condition) });
    },
  }],
  ["ta.cum", {
    ours: "cum",
    params: ["source"],
    differs: null,
    emit: (call) => {
      const source = call.value("source");
      return fn("cum", [source], { blank: source.blank, notes: edges(source) });
    },
  }],
  ["ta.stdev", {
    ours: "stdev",
    params: ["source", "length", "biased"],
    differs: null,
    emit: (call) => {
      if (!literalBool(call, "biased", true)) refuse("표본 표준편차(`biased=false`)와 같은 계산이 없습니다");
      const source = call.value("source");
      return fn("stdev", [source, call.value("length")], { blank: windowed(source), notes: sparse(source) });
    },
  }],
  ["ta.correlation", {
    ours: "correlation",
    params: ["source1", "source2", "length"],
    differs: null,
    emit: (call) => {
      const [a, b] = [call.value("source1"), call.value("source2")];
      return fn("correlation", [a, b, call.value("length")], { blank: "some", notes: sparse(a, b) });
    },
  }],
  ["ta.vwma", {
    ours: "sum(x * volume, n) / sum(volume, n)",
    params: ["source", "length"],
    differs: null,
    emit: (call) => {
      const source = shared(call.value("source"));
      const length = shared(call.value("length"));
      const amount = fn("sum", [joins(source, "*", volume, LEVEL.term), length], { notes: sparse(source) });
      return series(`${amount.text} / sum(volume, ${length.text})`, [amount], { level: LEVEL.term, blank: "some", nonzero: source.nonzero });
    },
  }],
  ["ta.vwap", {
    ours: "cum_day",
    params: ["source", "anchor", "stdev_mult"],
    differs: null,
    variable: () => vwapOf(price("hlc3")),
    emit: (call) => {
      if (call.has("anchor") || call.has("stdev_mult")) refuse("`ta.vwap`의 `anchor`·`stdev_mult`는 옮길 수 없습니다");
      return vwapOf(call.optional("source") ?? price("hlc3"));
    },
  }],
  ["ta.tr", {
    ours: "true_range",
    params: ["handle_na"],
    differs: null,
    variable: trueRange,
    emit: (call) => (literalBool(call, "handle_na", false) ? rangeWithGap() : trueRange()),
  }],
  ["ta.stoch", {
    ours: "highest · lowest",
    params: ["source", "high", "low", "length"],
    differs: null,
    emit: (call) => {
      const source = call.value("source");
      const high = call.value("high");
      const low = shared(call.value("low"));
      const length = shared(call.value("length"));
      const floor = fn("lowest", [low, length], { notes: edges(low) });
      const ceiling = fn("highest", [high, length], { notes: edges(high) });
      return series(`100 * (${wrap(source, LEVEL.sum)} - ${floor.text}) / (${ceiling.text} - ${floor.text})`, [source, floor, ceiling], { level: LEVEL.term, blank: "some" });
    },
  }],
  ["ta.sar", { ours: "psar", params: ["start", "inc", "max"], differs: null, emit: (call) => fn("psar", [call.value("start"), call.value("inc"), call.value("max")]) }],
  ["ta.bb", { ours: "bb", params: ["series", "length", "mult"], differs: null, outputs: bands }],
  ["ta.kc", { ours: "ema", params: ["series", "length", "mult", "useTrueRange"], differs: EMA_SEED, outputs: channel }],
  ["ta.macd", { ours: "macd", params: ["source", "fastlen", "slowlen", "siglen"], differs: EMA_SEED, outputs: convergence }],
  ["ta.supertrend", { ours: "supertrend", params: ["factor", "atrPeriod"], differs: "아래 밴드가 0보다 낮아지는 구간은 파인과 값이 다를 수 있습니다", outputs: trend }],
  ["ta.dmi", { ours: "di_plus, di_minus, adx", params: ["diLength", "adxSmoothing"], differs: "값이 한 번도 움직이지 않은 구간은 파인과 값이 다를 수 있습니다", outputs: movement }],
  ["ta.cci", typicalOnly("cci", "source", "구간의 값이 모두 같으면 파인은 비우고 여기는 0입니다")],
  ["ta.mfi", typicalOnly("mfi", "series", "첫 값이 나오는 봉과, 거래 흐름이 없는 구간의 값이 파인과 다를 수 있습니다")],
  ["ta.wpr", { ours: "williams_r", params: ["length"], differs: "구간의 고가와 저가가 같으면 파인은 비우고 여기는 -50입니다", emit: (call) => fn("williams_r", [call.value("length")]) }],
  ["ta.obv", {
    ours: "obv",
    params: [],
    differs: "첫 봉을 다르게 다뤄 파인과 값이 다를 수 있습니다",
    variable: () => series("obv()", [], { blank: "none" }),
    emit: () => series("obv()", [], { blank: "none" }),
  }],
  ["math.round", {
    ours: "round",
    params: ["number", "precision"],
    differs: "음수의 딱 절반은 파인은 올리고 여기는 0에서 먼 쪽으로 반올림합니다",
    emit: (call) => {
      const x = call.value("number");
      const precision = call.optional("precision");
      return calls("round", precision ? [x, precision] : [x], precision ? {} : wholeOf(x, (value) => Math.sign(value) * Math.round(Math.abs(value))));
    },
  }],
  ["math.abs", elementwise("abs", ["number"], ([value]) => Math.abs(value!), ([value]) => value!.nonzero)],
  ["math.max", elementwise("max", [], (values) => Math.max(...values), (args) => args.some((arg) => arg.nonzero))],
  ["math.min", elementwise("min", [], (values) => Math.min(...values), (args) => args.every((arg) => arg.nonzero))],
  ["math.sqrt", guarded("sqrt")],
  ["math.log", guarded("log")],
  ["math.sum", averaged("sum")],
  ["math.pow", {
    ours: "a ** b",
    params: ["base", "exponent"],
    differs: null,
    emit: (call) => {
      const [base, exponent] = [call.value("base"), call.value("exponent")];
      return operand(`${wrap(base, LEVEL.atom)} ** ${wrap(exponent, LEVEL.unary)}`, { ...merged(base, exponent), level: LEVEL.power, blank: worst(base.blank, exponent.blank, base.nonzero ? "none" : "some") });
    },
  }],
  ["math.floor", {
    ours: "x // 1",
    params: ["number"],
    differs: null,
    emit: (call) => {
      const x = call.value("number");
      return operand(`${wrap(x, LEVEL.term)} // 1`, { ...merged(x), level: LEVEL.term, ...wholeOf(x, Math.floor) });
    },
  }],
  ["math.ceil", {
    ours: "-(-x // 1)",
    params: ["number"],
    differs: null,
    emit: (call) => {
      const x = call.value("number");
      return operand(`-(-${wrap(x, LEVEL.unary)} // 1)`, { ...merged(x), level: LEVEL.unary, ...wholeOf(x, Math.ceil) });
    },
  }],
  ["math.avg", {
    ours: "(a + b) / n",
    params: [],
    variadic: true,
    differs: null,
    emit: (call) => {
      const args = call.values();
      if (args.length === 0) refuse("`math.avg`에 값이 없습니다");
      const sum = args.map((arg, i) => wrap(arg, i === 0 ? LEVEL.sum : LEVEL.term)).join(" + ");
      return operand(`(${sum}) / ${args.length}`, { ...merged(...args), level: LEVEL.term, nonzero: args.every((arg) => arg.nonzero) });
    },
  }],
  ["nz", {
    ours: "x if defined(x) else 0",
    params: ["source", "replacement"],
    differs: null,
    emit: (call) => {
      const source = shared(call.value("source"));
      const replacement = call.optional("replacement") ?? one(0);
      if (source.type === "bool" || replacement.type === "bool") refuse("참거짓 값에 쓴 `nz`는 옮길 수 없습니다");
      return operand(`${wrap(source, LEVEL.or)} if defined(${source.text}) else ${wrap(replacement, LEVEL.conditional)}`, {
        ...merged(source, replacement),
        level: LEVEL.conditional,
        blank: source.blank === "none" ? "none" : replacement.blank,
        nonzero: source.nonzero && replacement.nonzero,
      });
    },
  }],
  ["na", {
    ours: "not defined",
    params: ["x"],
    differs: null,
    emit: (call) => {
      const x = call.value("x");
      if (x.type === "bool") refuse("참거짓 값에 쓴 `na`는 옮길 수 없습니다");
      return operand(`not defined(${x.text})`, { ...merged(x), level: LEVEL.not, type: "bool", blank: "none" });
    },
  }],
  ["input.int", inputPair(true)],
  ["input.float", inputPair(false)],
]);
