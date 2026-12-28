import { NAME_PATTERN } from "../../lib/codeName";

export type TokenKind = "keyword" | "builtin" | "strategy" | "number" | "string" | "comment" | "plain";

export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set(["def", "return", "if", "elif", "else", "for", "in", "and", "or", "not", "True", "False"]);
const STRATEGY_FUNCTIONS = new Set(["strategy", "buy", "sell", "stop_loss", "take_profit", "trailing_stop", "time_stop", "costs", "plot", "param", "size_equal", "universe", "add_position", "rebalance", "size_risk", "size_volatility", "mark", "fill", "background", "bar_color", "number", "alert"]);
const BUILTINS = new Set([
  "open", "high", "low", "close", "volume", "value", "hl2", "hlc3", "ohlc4", "sma", "ema", "wma", "rsi", "roc", "momentum", "macd", "macd_signal", "macd_hist", "stoch", "stoch_k", "stoch_d", "stdev",
  "true_range", "atr", "bb", "supertrend", "supertrend_up", "psar", "bb_upper", "bb_mid", "bb_lower", "ichimoku_conversion", "ichimoku_base", "ichimoku_span_a", "ichimoku_span_b", "highest", "lowest", "sum", "cum",
  "change", "pct_change", "shift", "cross_up", "cross_down", "rising", "falling", "count", "bars_since", "defined", "abs", "min", "max", "log", "sqrt", "round", "tf", "symbol", "rank_top", "rank_pct", "range",
  "vwap_n", "cum_day", "since", "donchian_upper", "donchian_mid", "donchian_lower", "obv", "mfi", "cci", "williams_r", "adx", "di_plus", "di_minus",
  "keltner_upper", "keltner_mid", "keltner_lower", "zscore", "gap_up", "gap_down", "poc", "va_high", "va_low", "correlation", "beta", "body", "upper_wick", "lower_wick",
  "kospi", "kosdaq", "program_net", "program_day", "program_qty", "program_qty_day", "program_share", "foreign_net", "institution_net", "foreign_broker_net", "foreign_broker_day",
  "whale_net", "whale_day", "large_day", "mid_day", "retail_day", "trade_speed", "trade_amount", "buy_ratio", "trade_strength", "vi_count",
  "ask_total", "bid_total", "ask_total_won", "bid_total_won", "revenue", "operating_income", "owner_roe", "investing_cash_flow", "dps", "debt_ratio", "session", "time",
]);

const TOKEN = new RegExp(String.raw`(#.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\b\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|(` + NAME_PATTERN + ")", "g");

const BAR_LOOP_HEAD = new RegExp(String.raw`^(\s*for\s+(?:` + NAME_PATTERN + String.raw`)\s+in\s+)bars\s*:`);

function kindOfName(name: string, own: ReadonlySet<string>): TokenKind {
  if (KEYWORDS.has(name)) return "keyword";
  if (own.has(name.normalize("NFC"))) return "plain";
  if (name === "na") return "keyword";
  if (STRATEGY_FUNCTIONS.has(name)) return "strategy";
  if (BUILTINS.has(name)) return "builtin";
  return "plain";
}

export function barsOfLoopAt(line: string): number | undefined {
  return BAR_LOOP_HEAD.exec(line)?.[1]!.length;
}

export function highlightLine(line: string, own: ReadonlySet<string> = new Set()): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const barsAt = barsOfLoopAt(line);
  for (const match of line.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    if (start > at) tokens.push({ kind: "plain", text: line.slice(at, start) });
    const [text, comment, quoted, number, name] = match;
    const kind: TokenKind = comment ? "comment" : quoted ? "string" : number ? "number" : name ? (start === barsAt ? "keyword" : kindOfName(name, own)) : "plain";
    tokens.push({ kind, text });
    at = start + text.length;
  }
  if (at < line.length) tokens.push({ kind: "plain", text: line.slice(at) });
  return tokens;
}

export function offsetAt(source: string, line: number, col: number): number {
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const next = source.indexOf("\n", offset);
    if (next < 0) return source.length;
    offset = next + 1;
  }
  let column = 1;
  while (column < col && offset < source.length && source[offset] !== "\n") {
    const code = source.codePointAt(offset) ?? 0;
    offset += code > 0xffff ? 2 : 1;
    column += 1;
  }
  return offset;
}
