import { LEVEL } from "../expression";
import { fn, one, series, sparse, windowed } from "./builders";
import { literalBool, type BoundCall, type PineOutputs } from "./call";
import { joins, lagged, price, refuse, shared } from "./operand";

export const EMA_SEED = "파인 ema는 첫 값에서, 여기 ema는 처음 n봉의 평균에서 시작해 값이 다를 수 있습니다";

export const rangeWithGap = () => series("true_range()", [], { blank: "none" });

const previousClose = lagged(price("close"), one(1));

export const trueRange = () => series("max(high - low, abs(high - close[1]), abs(low - close[1]))", [previousClose]);

export function bands(call: BoundCall): PineOutputs {
  const source = call.value("series");
  const args = [source, call.value("length"), call.value("mult")];
  const fields = { blank: windowed(source), notes: sparse(source) };
  return {
    single: [fn("bb_mid", args, { ...fields, nonzero: source.nonzero }), fn("bb_upper", args, fields), fn("bb_lower", args, fields)],
    bundle: { value: fn("bb", args, fields), order: [1, 0, 2] },
  };
}

export function channel(call: BoundCall): PineOutputs {
  const source = shared(call.value("series"));
  const length = shared(call.value("length"));
  const mult = shared(call.value("mult"));
  const fields = { blank: windowed(source), notes: sparse(source) };
  const basis = fn("ema", [source, length], { ...fields, nonzero: source.nonzero });
  const spread = literalBool(call, "useTrueRange", true) ? trueRange() : series("high - low", [], { level: LEVEL.sum, blank: "none", history: false });
  const range = fn("ema", [spread, length]);
  const width = joins(mult, "*", range, LEVEL.term);
  const side = (op: "+" | "-") => series(`${basis.text} ${op} ${width.text}`, [basis, width], { level: LEVEL.sum, ...fields, blank: windowed(source) });
  return { single: [basis, side("+"), side("-")], bundle: null };
}

export function convergence(call: BoundCall): PineOutputs {
  const source = call.value("source");
  const args = [source, call.value("fastlen"), call.value("slowlen"), call.value("siglen")];
  const fields = { blank: windowed(source), notes: sparse(source) };
  return { single: ["macd", "macd_signal", "macd_hist"].map((name) => fn(name, args, fields)), bundle: { value: fn("macd", args, fields), order: [0, 1, 2] } };
}

export function trend(call: BoundCall): PineOutputs {
  const factor = shared(call.value("factor"));
  const period = shared(call.value("atrPeriod"));
  const line = fn("supertrend", [period, factor]);
  const up = fn("supertrend_up", [period, factor], { type: "bool" });
  const direction = series(`-1 if ${up.text} else 1`, [up], { level: LEVEL.conditional, blank: "none", nonzero: false });
  return { single: [line, direction], bundle: null };
}

export function movement(call: BoundCall): PineOutputs {
  const length = shared(call.value("diLength"));
  if (call.value("adxSmoothing").text !== length.text) refuse("`ta.dmi`의 두 길이가 다르면 옮길 수 없습니다");
  return { single: ["di_plus", "di_minus", "adx"].map((name) => fn(name, [length])), bundle: null };
}
