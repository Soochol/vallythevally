export interface Bars {
  readonly t: Float64Array;
  readonly open: Float64Array;
  readonly high: Float64Array;
  readonly low: Float64Array;
  readonly close: Float64Array;
  readonly volume: Float64Array;
}

export interface PineCase {
  readonly pine: string;
  reference(bars: Bars): number[][];
}

type Series = number[];

const NA = Number.NaN;
const DAY_SECONDS = 86_400;
const KST_SECONDS = 32_400;

const list = (column: Float64Array): Series => Array.from(column);
const each = (bars: Bars, value: (i: number) => number): Series => Array.from(bars.close, (_, i) => value(i));
const at = (x: Series, i: number): number => (i >= 0 ? x[i]! : NA);
const lag = (x: Series, n: number): Series => x.map((_, i) => at(x, i - n));
const zip = (a: Series, b: Series, join: (a: number, b: number) => number): Series => a.map((value, i) => join(value, b[i]!));
const bool = (holds: boolean): number => (holds ? 1 : 0);
const nz = (value: number, replacement = 0): number => (Number.isNaN(value) ? replacement : value);
const over = (part: number, whole: number): number => (whole === 0 ? NA : part / whole);

const windowed = (x: Series, n: number, reduce: (window: Series) => number): Series =>
  x.map((_, i) => {
    const window = x.slice(Math.max(0, i - n + 1), i + 1);
    return window.length < n || window.some(Number.isNaN) ? NA : reduce(window);
  });

const total = (window: Series): number => window.reduce((sum, value) => sum + value, 0);
const sum = (x: Series, n: number): Series => windowed(x, n, total);
const sma = (x: Series, n: number): Series => windowed(x, n, (window) => total(window) / n);
const wma = (x: Series, n: number): Series => windowed(x, n, (window) => total(window.map((value, i) => value * (i + 1))) / ((n * (n + 1)) / 2));
const highest = (x: Series, n: number): Series => windowed(x, n, (window) => Math.max(...window));
const lowest = (x: Series, n: number): Series => windowed(x, n, (window) => Math.min(...window));
const deviations = (window: Series): Series => {
  const mean = total(window) / window.length;
  return window.every((value) => value === window[0]) ? window.map(() => 0) : window.map((value) => value - mean);
};
const stdev = (x: Series, n: number): Series => windowed(x, n, (window) => Math.sqrt(total(deviations(window).map((d) => d * d)) / n));

const ema = (x: Series, n: number): Series => {
  const alpha = 2 / (n + 1);
  let last = NA;
  return x.map((value) => (last = Number.isNaN(last) ? value : alpha * value + (1 - alpha) * last));
};

const rma = (x: Series, n: number): Series => {
  const seed = sma(x, n);
  let last = NA;
  return x.map((value, i) => (last = Number.isNaN(last) ? seed[i]! : value / n + (1 - 1 / n) * last));
};

const fixnan = (x: Series): Series => {
  let last = NA;
  return x.map((value) => (last = Number.isNaN(value) ? last : value));
};

const cum = (x: Series): Series => {
  let running = 0;
  return x.map((value) => (Number.isNaN(value) ? NA : (running += value)));
};

const change = (x: Series, n: number): Series => zip(x, lag(x, n), (now, was) => now - was);

const trueRange = (bars: Bars, handleNa: boolean): Series =>
  each(bars, (i) => {
    const range = bars.high[i]! - bars.low[i]!;
    if (i === 0) return handleNa ? range : NA;
    return Math.max(range, Math.abs(bars.high[i]! - bars.close[i - 1]!), Math.abs(bars.low[i]! - bars.close[i - 1]!));
  });

const atr = (bars: Bars, n: number): Series => rma(trueRange(bars, true), n);

const crossover = (a: Series, b: Series): Series => a.map((_, i) => bool(a[i]! > b[i]! && at(a, i - 1) <= at(b, i - 1)));
const crossunder = (a: Series, b: Series): Series => a.map((_, i) => bool(a[i]! < b[i]! && at(a, i - 1) >= at(b, i - 1)));
const rising = (x: Series, n: number): Series => x.map((value, i) => bool(i >= n && x.slice(i - n, i).every((was) => value > was)));
const falling = (x: Series, n: number): Series => x.map((value, i) => bool(i >= n && x.slice(i - n, i).every((was) => value < was)));

const barssince = (holds: Series): Series => {
  let last = NA;
  return holds.map((value, i) => {
    if (value === 1) last = i;
    return i - last;
  });
};

const correlation = (a: Series, b: Series, n: number): Series =>
  a.map((_, i) => {
    if (i < n - 1) return NA;
    const [da, db] = [deviations(a.slice(i - n + 1, i + 1)), deviations(b.slice(i - n + 1, i + 1))];
    return over(total(zip(da, db, (x, y) => x * y)), Math.sqrt(total(da.map((d) => d * d)) * total(db.map((d) => d * d))));
  });

const vwma = (bars: Bars, x: Series, n: number): Series => zip(sma(zip(x, list(bars.volume), (price, volume) => price * volume), n), sma(list(bars.volume), n), over);

const vwap = (bars: Bars, x: Series): Series => {
  let day = NA;
  let amount = 0;
  let volume = 0;
  return each(bars, (i) => {
    const today = Math.floor((bars.t[i]! + KST_SECONDS) / DAY_SECONDS);
    if (today !== day) [day, amount, volume] = [today, 0, 0];
    amount += x[i]! * bars.volume[i]!;
    volume += bars.volume[i]!;
    return over(amount, volume);
  });
};

const hlc3 = (bars: Bars): Series => each(bars, (i) => (bars.high[i]! + bars.low[i]! + bars.close[i]!) / 3);
const hl2 = (bars: Bars): Series => each(bars, (i) => (bars.high[i]! + bars.low[i]!) / 2);

const stoch = (x: Series, high: Series, low: Series, n: number): Series => {
  const [top, bottom] = [highest(high, n), lowest(low, n)];
  return x.map((value, i) => 100 * over(value - bottom[i]!, top[i]! - bottom[i]!));
};

const sar = (bars: Bars, start: number, increment: number, maximum: number): Series => {
  let result = NA;
  let extreme = NA;
  let speed = NA;
  let below = false;
  return each(bars, (i) => {
    let first = false;
    const [high, low] = [bars.high[i]!, bars.low[i]!];
    if (i === 1) {
      below = bars.close[1]! > bars.close[0]!;
      extreme = below ? high : low;
      result = below ? bars.low[0]! : bars.high[0]!;
      first = true;
      speed = start;
    }
    result += speed * (extreme - result);
    if (below && result > low) {
      [first, below, result, extreme, speed] = [true, false, Math.max(high, extreme), low, start];
    } else if (!below && result < high) {
      [first, below, result, extreme, speed] = [true, true, Math.min(low, extreme), high, start];
    }
    if (!first && (below ? high > extreme : low < extreme)) {
      extreme = below ? high : low;
      speed = Math.min(speed + increment, maximum);
    }
    if (i >= 1) {
      result = below ? Math.min(result, bars.low[i - 1]!) : Math.max(result, bars.high[i - 1]!);
      if (i > 1) result = below ? Math.min(result, bars.low[i - 2]!) : Math.max(result, bars.high[i - 2]!);
    }
    return result;
  });
};

const bb = (x: Series, n: number, k: number): Series[] => {
  const [mid, spread] = [sma(x, n), stdev(x, n)];
  return [mid, zip(mid, spread, (m, s) => m + k * s), zip(mid, spread, (m, s) => m - k * s)];
};

const kc = (bars: Bars, x: Series, n: number, k: number, useTrueRange: boolean): Series[] => {
  const mid = ema(x, n);
  const range = ema(useTrueRange ? trueRange(bars, false) : each(bars, (i) => bars.high[i]! - bars.low[i]!), n);
  return [mid, zip(mid, range, (m, r) => m + k * r), zip(mid, range, (m, r) => m - k * r)];
};

const macd = (x: Series, fast: number, slow: number, signal: number): Series[] => {
  const line = zip(ema(x, fast), ema(x, slow), (a, b) => a - b);
  const trigger = ema(line, signal);
  return [line, trigger, zip(line, trigger, (a, b) => a - b)];
};

const supertrend = (bars: Bars, factor: number, period: number): Series[] => {
  const range = atr(bars, period);
  const middle = hl2(bars);
  let lower = 0;
  let upper = 0;
  let line = NA;
  const out: Series[] = [[], []];
  for (let i = 0; i < bars.close.length; i++) {
    const previousLower = nz(lower);
    const previousUpper = nz(upper);
    const previousClose = i > 0 ? bars.close[i - 1]! : NA;
    const nextLower = middle[i]! - factor * range[i]!;
    const nextUpper = middle[i]! + factor * range[i]!;
    lower = nextLower > previousLower || previousClose < previousLower ? nextLower : previousLower;
    upper = nextUpper < previousUpper || previousClose > previousUpper ? nextUpper : previousUpper;
    const direction: number = Number.isNaN(at(range, i - 1)) ? 1 : line === previousUpper ? (bars.close[i]! > upper ? -1 : 1) : bars.close[i]! < lower ? 1 : -1;
    line = direction === -1 ? lower : upper;
    out[0]!.push(Number.isNaN(range[i]!) ? NA : line);
    out[1]!.push(direction);
  }
  return out;
};

const dmi = (bars: Bars, length: number, smoothing: number): Series[] => {
  const up = change(list(bars.high), 1);
  const down = change(list(bars.low), 1).map((value) => -value);
  const plusMove = zip(up, down, (u, d) => (Number.isNaN(u) ? NA : u > d && u > 0 ? u : 0));
  const minusMove = zip(down, up, (d, u) => (Number.isNaN(d) ? NA : d > u && d > 0 ? d : 0));
  const range = rma(trueRange(bars, false), length);
  const share = (move: Series) => fixnan(zip(rma(move, length), range, (part, whole) => 100 * over(part, whole)));
  const [plus, minus] = [share(plusMove), share(minusMove)];
  const spread = zip(plus, minus, (p, m) => Math.abs(p - m) / (p + m === 0 ? 1 : p + m));
  return [plus, minus, rma(spread, smoothing).map((value) => 100 * value)];
};

const rsi = (x: Series, n: number): Series => {
  const moves = change(x, 1);
  const up = rma(moves.map((value) => Math.max(value, 0)), n);
  const down = rma(moves.map((value) => Math.max(-value, 0)), n);
  return zip(up, down, (u, d) => (d === 0 ? (u === 0 ? NA : 100) : 100 - 100 / (1 + u / d)));
};

const cci = (x: Series, n: number): Series => {
  const spread = windowed(x, n, (window) => total(deviations(window).map(Math.abs)) / n);
  const mean = sma(x, n);
  return x.map((value, i) => over(value - mean[i]!, 0.015 * spread[i]!));
};

const mfi = (bars: Bars, x: Series, n: number): Series => {
  const moves = change(x, 1);
  const upper = sum(x.map((value, i) => bars.volume[i]! * (moves[i]! <= 0 ? 0 : value)), n);
  const lower = sum(x.map((value, i) => bars.volume[i]! * (moves[i]! >= 0 ? 0 : value)), n);
  return zip(upper, lower, (u, l) => (l === 0 ? (u === 0 ? NA : 100) : 100 - 100 / (1 + u / l)));
};

const wpr = (bars: Bars, n: number): Series => {
  const [top, bottom] = [highest(list(bars.high), n), lowest(list(bars.low), n)];
  return each(bars, (i) => 100 * over(bars.close[i]! - top[i]!, top[i]! - bottom[i]!));
};

const obv = (bars: Bars): Series => cum(each(bars, (i) => (i === 0 ? NA : Math.sign(bars.close[i]! - bars.close[i - 1]!) * bars.volume[i]!)));

const pineRound = (value: number, digits = 0): number => Math.floor(value * 10 ** digits + 0.5) / 10 ** digits;

const one = (expression: string, reference: (bars: Bars) => Series): PineCase => ({ pine: `plot(${expression}, "v")`, reference: (bars) => [reference(bars)] });
const flag = (expression: string, reference: (bars: Bars) => Series): PineCase => one(`${expression} ? 1 : 0`, reference);
const three = (call: string, reference: (bars: Bars) => Series[]): PineCase => ({ pine: `[a, b, c] = ${call}\nplot(a, "a")\nplot(b, "b")\nplot(c, "c")`, reference });
const two = (call: string, reference: (bars: Bars) => Series[]): PineCase => ({ pine: `[a, b] = ${call}\nplot(a, "a")\nplot(b, "b")`, reference });

const close = (bars: Bars) => list(bars.close);
const open = (bars: Bars) => list(bars.open);
const barwise = (value: (open: number, high: number, low: number, close: number) => number) => (bars: Bars) =>
  each(bars, (i) => value(bars.open[i]!, bars.high[i]!, bars.low[i]!, bars.close[i]!));
const finite = (value: number): number => (Number.isFinite(value) ? value : NA);

export const PINE_CASES: Readonly<Record<string, readonly PineCase[]>> = {
  "ta.sma": [one("ta.sma(close, 20)", (b) => sma(close(b), 20))],
  "ta.wma": [one("ta.wma(close, 14)", (b) => wma(close(b), 14))],
  "ta.atr": [one("ta.atr(14)", (b) => atr(b, 14))],
  "ta.highest": [one("ta.highest(close, 10)", (b) => highest(close(b), 10)), one("ta.highest(10)", (b) => highest(list(b.high), 10))],
  "ta.lowest": [one("ta.lowest(close, 10)", (b) => lowest(close(b), 10)), one("ta.lowest(10)", (b) => lowest(list(b.low), 10))],
  "ta.change": [one("ta.change(close)", (b) => change(close(b), 1)), one("ta.change(close, 5)", (b) => change(close(b), 5))],
  "ta.mom": [one("ta.mom(close, 10)", (b) => change(close(b), 10))],
  "ta.roc": [one("ta.roc(close, 10)", (b) => zip(close(b), lag(close(b), 10), (now, was) => (100 * (now - was)) / was))],
  "ta.crossover": [flag("ta.crossover(close, ta.sma(close, 5))", (b) => crossover(close(b), sma(close(b), 5))), flag("ta.crossover(close, open)", (b) => crossover(close(b), open(b)))],
  "ta.crossunder": [flag("ta.crossunder(close, ta.sma(close, 5))", (b) => crossunder(close(b), sma(close(b), 5))), flag("ta.crossunder(close, open)", (b) => crossunder(close(b), open(b)))],
  "ta.cross": [flag("ta.cross(close, open)", (b) => zip(crossover(close(b), open(b)), crossunder(close(b), open(b)), (u, d) => bool(u === 1 || d === 1)))],
  "ta.rising": [flag("ta.rising(close, 3)", (b) => rising(close(b), 3))],
  "ta.falling": [flag("ta.falling(close, 3)", (b) => falling(close(b), 3))],
  "ta.barssince": [one("ta.barssince(close > open)", (b) => barssince(zip(close(b), open(b), (c, o) => bool(c > o))))],
  "ta.cum": [one("ta.cum(volume)", (b) => cum(list(b.volume)))],
  "ta.stdev": [one("ta.stdev(close, 20)", (b) => stdev(close(b), 20)), one("ta.stdev(close, 20, true)", (b) => stdev(close(b), 20))],
  "ta.correlation": [one("ta.correlation(close, volume, 20)", (b) => correlation(close(b), list(b.volume), 20))],
  "ta.vwma": [one("ta.vwma(close, 20)", (b) => vwma(b, close(b), 20))],
  "ta.vwap": [one("ta.vwap", (b) => vwap(b, hlc3(b))), one("ta.vwap(close)", (b) => vwap(b, close(b)))],
  "ta.tr": [one("ta.tr", (b) => trueRange(b, false)), one("ta.tr(false)", (b) => trueRange(b, false)), one("ta.tr()", (b) => trueRange(b, false)), one("ta.tr(true)", (b) => trueRange(b, true))],
  "ta.stoch": [one("ta.stoch(close, high, low, 14)", (b) => stoch(close(b), list(b.high), list(b.low), 14))],
  "ta.sar": [one("ta.sar(0.02, 0.02, 0.2)", (b) => sar(b, 0.02, 0.02, 0.2)), one("ta.sar(0.01, 0.03, 0.1)", (b) => sar(b, 0.01, 0.03, 0.1))],
  "ta.bb": [three("ta.bb(close, 20, 2)", (b) => bb(close(b), 20, 2))],
  "ta.kc": [three("ta.kc(close, 20, 1.5)", (b) => kc(b, close(b), 20, 1.5, true)), three("ta.kc(close, 20, 1.5, false)", (b) => kc(b, close(b), 20, 1.5, false))],
  "ta.macd": [three("ta.macd(close, 12, 26, 9)", (b) => macd(close(b), 12, 26, 9))],
  "ta.supertrend": [two("ta.supertrend(3, 10)", (b) => supertrend(b, 3, 10)), two("ta.supertrend(1, 3)", (b) => supertrend(b, 1, 3))],
  "ta.dmi": [three("ta.dmi(14, 14)", (b) => dmi(b, 14, 14))],
  "ta.ema": [one("ta.ema(close, 20)", (b) => ema(close(b), 20))],
  "ta.rsi": [one("ta.rsi(close, 14)", (b) => rsi(close(b), 14))],
  "ta.cci": [one("ta.cci(hlc3, 20)", (b) => cci(hlc3(b), 20))],
  "ta.mfi": [one("ta.mfi(hlc3, 14)", (b) => mfi(b, hlc3(b), 14))],
  "ta.wpr": [one("ta.wpr(14)", (b) => wpr(b, 14))],
  "ta.obv": [one("ta.obv", obv)],
  "math.abs": [one("math.abs(close - open)", barwise((o, _h, _l, c) => Math.abs(c - o)))],
  "math.max": [one("math.max(open, close)", barwise((o, _h, _l, c) => Math.max(o, c))), one("math.max(open, close, 10000)", barwise((o, _h, _l, c) => Math.max(o, c, 10_000)))],
  "math.min": [one("math.min(open, close)", barwise((o, _h, _l, c) => Math.min(o, c))), one("math.min(open, close, 10000)", barwise((o, _h, _l, c) => Math.min(o, c, 10_000)))],
  "math.sqrt": [one("math.sqrt(close - open)", barwise((o, _h, _l, c) => finite(Math.sqrt(c - o))))],
  "math.log": [one("math.log(close)", barwise((_o, _h, _l, c) => Math.log(c)))],
  "math.sum": [one("math.sum(volume, 20)", (b) => sum(list(b.volume), 20))],
  "math.round": [one("math.round((open - close) / 200)", barwise((o, _h, _l, c) => pineRound((o - c) / 200))), one("math.round(close / open, 2)", barwise((o, _h, _l, c) => pineRound(c / o, 2)))],
  "math.pow": [one("math.pow(close - open, 2)", barwise((o, _h, _l, c) => (c - o) ** 2)), one("math.pow(high - low, 0.5)", barwise((_o, h, l) => (h - l) ** 0.5))],
  "math.floor": [one("math.floor((close - open) / 300)", barwise((o, _h, _l, c) => Math.floor((c - o) / 300)))],
  "math.ceil": [one("math.ceil((close - open) / 300)", barwise((o, _h, _l, c) => Math.ceil((c - o) / 300)))],
  "math.avg": [one("math.avg(open, high, close)", barwise((o, h, _l, c) => (o + h + c) / 3))],
  nz: [one("nz(close[1])", (b) => lag(close(b), 1).map((v) => nz(v))), one("nz(close[1], 5)", (b) => lag(close(b), 1).map((v) => nz(v, 5)))],
  na: [flag("na(close[3])", (b) => lag(close(b), 3).map((v) => bool(Number.isNaN(v))))],
  "input.int": [one('input.int(5, "n")', barwise(() => 5))],
  "input.float": [one('input.float(2.5, "k")', barwise(() => 2.5))],
};
