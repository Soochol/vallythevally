import type { BacktestParamValue } from "../../../api/generated/BacktestParamValue";
import type { MinuteRun } from "../../../wasm/script/script";

export interface MinuteBars {
  readonly code: string;
  readonly t: Float64Array;
  readonly o: Float64Array;
  readonly h: Float64Array;
  readonly l: Float64Array;
  readonly c: Float64Array;
  readonly v: Float64Array;
  readonly vi: Float64Array;
}

export type ToRunner = { readonly type: "run"; readonly id: number; readonly source: string; readonly params: readonly BacktestParamValue[]; readonly stocks: readonly MinuteBars[] };

export type FromRunner = { readonly type: "done"; readonly id: number; readonly run: MinuteRun; readonly elapsedMs: number } | { readonly type: "fatal"; readonly message: string };

export interface FlatBars {
  readonly codes: string[];
  readonly offsets: Uint32Array;
  readonly t: Float64Array;
  readonly o: Float64Array;
  readonly h: Float64Array;
  readonly l: Float64Array;
  readonly c: Float64Array;
  readonly v: Float64Array;
  readonly viOffsets: Uint32Array;
  readonly vi: Float64Array;
}

export function flatten(stocks: readonly MinuteBars[]): FlatBars {
  const total = stocks.reduce((sum, s) => sum + s.t.length, 0);
  const offsets = new Uint32Array(stocks.length + 1);
  const columns = { t: new Float64Array(total), o: new Float64Array(total), h: new Float64Array(total), l: new Float64Array(total), c: new Float64Array(total), v: new Float64Array(total) };
  let at = 0;
  stocks.forEach((s, k) => {
    for (const key of ["t", "o", "h", "l", "c", "v"] as const) columns[key].set(s[key].subarray(0, s.t.length), at);
    at += s.t.length;
    offsets[k + 1] = at;
  });
  const viOffsets = new Uint32Array(stocks.length + 1);
  const vi = new Float64Array(stocks.reduce((sum, s) => sum + s.vi.length, 0));
  let viAt = 0;
  stocks.forEach((s, k) => {
    vi.set(s.vi, viAt);
    viAt += s.vi.length;
    viOffsets[k + 1] = viAt;
  });
  return { codes: stocks.map((s) => s.code), offsets, ...columns, viOffsets, vi };
}
