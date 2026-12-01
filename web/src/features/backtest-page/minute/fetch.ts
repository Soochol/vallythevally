import { fetchBarsPage } from "../../../api/bars";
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
  readonly message?: string;
}

export type PageSource = (code: string, period: MinutePeriod, before: number | undefined, signal: AbortSignal) => Promise<BarsPage>;

export const apiPages: PageSource = (code, period, before, signal) => fetchBarsPage({ symbol: code, venue: "krx", period, limit: PAGE_BARS, before }, signal);

export async function fetchStock(code: string, period: MinutePeriod, range: MinuteRange, pages: PageSource, signal: AbortSignal, onProgress: (p: StockProgress) => void): Promise<MinuteBars> {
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
  onProgress({ code, pages: count, bars: bars.length, oldest, state: "done" });
  return { code, t: column((b) => b.t), o: column((b) => b.o), h: column((b) => b.h), l: column((b) => b.l), c: column((b) => b.c), v: column((b) => b.v) };
}

export async function fetchMinute(codes: readonly string[], period: MinutePeriod, range: MinuteRange, pages: PageSource, signal: AbortSignal, onProgress: (p: StockProgress) => void): Promise<MinuteBars[]> {
  const loaded: MinuteBars[] = [];
  for (const code of codes) {
    try {
      loaded.push(await fetchStock(code, period, range, pages, signal, onProgress));
    } catch (error) {
      if (signal.aborted) throw error;
      onProgress({ code, pages: 0, bars: 0, oldest: null, state: "failed", message: error instanceof Error ? error.message : String(error) });
    }
  }
  return loaded;
}
