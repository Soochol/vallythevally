import { fetchBarsPage } from "../../../api/bars";
import { fetchBacktestVi } from "../../../api/backtest";
import { withReadRetry } from "../../../api/retry";
import type { BacktestVi } from "../../../api/generated/BacktestVi";
import type { BarsPage } from "../../../api/generated/BarsPage";
import type { MinutePeriod } from "../../../lib/symbol";
import { kstStartSeconds, PAGE_BARS, type MinuteRange } from "./limits";
import type { MinuteBars } from "./protocol";

export interface StockProgress {
  readonly code: string;
  readonly pages: number;
  readonly bars: number;
  readonly oldest: number | null;
  readonly state: "waiting" | "loading" | "done" | "failed";
  readonly viDays?: number | null;
  readonly message?: string;
}

export type PageSource = (code: string, period: MinutePeriod, before: number | undefined, signal: AbortSignal) => Promise<BarsPage>;

export type ViSource = (code: string, range: MinuteRange, signal: AbortSignal) => Promise<BacktestVi>;

export const apiVi: ViSource = (code, range, signal) => withReadRetry((s) => fetchBacktestVi(code, range.from, range.to, s ?? signal), signal);

export const apiPages: PageSource = (code, period, before, signal) => withReadRetry((s) => fetchBarsPage({ symbol: code, venue: "krx", period, limit: PAGE_BARS, before }, s ?? signal), signal);

export async function fetchStock(code: string, period: MinutePeriod, range: MinuteRange, pages: PageSource, signal: AbortSignal, onProgress: (p: StockProgress) => void, vi: ViSource = apiVi): Promise<MinuteBars> {
  const from = kstStartSeconds(range.from);
  const until = kstStartSeconds(range.to) + 86_400;
  const chunks: BarsPage["bars"][] = [];
  let before: number | undefined;
  let count = 0;
  let total = 0;
  let oldest: number | null = null;
  for (;;) {
    const page = await pages(code, period, before, signal);
    count += 1;
    const kept = page.bars.filter((b) => b.t >= from && b.t < until);
    chunks.unshift(kept);
    total += kept.length;
    oldest = page.bars[0]?.t ?? oldest;
    onProgress({ code, pages: count, bars: total, oldest, state: "loading" });
    if (page.nextBefore === null || page.bars.length === 0 || (oldest !== null && oldest < from)) break;
    before = page.nextBefore;
  }
  const bars = chunks.flat();
  const column = (pick: (b: (typeof bars)[number]) => number) => Float64Array.from(bars, pick);
  let spans: number[] = [];
  let viDays: number | null = null;
  let message: string | undefined;
  try {
    const known = await vi(code, range, signal);
    spans = known.days.flatMap((d) => d.intervals.flat());
    viDays = known.covered.length;
  } catch (error) {
    if (signal.aborted) throw error;
    message = `VI 기록을 읽지 못해 VI 구간 없이 돕니다: ${error instanceof Error ? error.message : String(error)}`;
  }
  onProgress({ code, pages: count, bars: bars.length, oldest, state: "done", viDays, message });
  return { code, t: column((b) => b.t), o: column((b) => b.o), h: column((b) => b.h), l: column((b) => b.l), c: column((b) => b.c), v: column((b) => b.v), vi: Float64Array.from(spans) };
}

export async function fetchMinute(codes: readonly string[], period: MinutePeriod, range: MinuteRange, pages: PageSource, signal: AbortSignal, onProgress: (p: StockProgress) => void, vi: ViSource = apiVi): Promise<MinuteBars[]> {
  const loaded: MinuteBars[] = [];
  for (const code of codes) {
    try {
      loaded.push(await fetchStock(code, period, range, pages, signal, onProgress, vi));
    } catch (error) {
      if (signal.aborted) throw error;
      onProgress({ code, pages: 0, bars: 0, oldest: null, state: "failed", message: error instanceof Error ? error.message : String(error) });
    }
  }
  return loaded;
}
