import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { FrameKind } from "../../api/generated/contract/FrameKind";
import type { MinuteBar } from "../../api/generated/contract/MinuteBar";
import type { MinuteBars } from "../../api/generated/contract/MinuteBars";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import { originOf } from "../../api/savedSource";
import { MINUTE_SEED_BARS, type PastBars } from "./pastBars";

export const MINUTE_MS = 60_000;
export const SEED_TIMEOUT_MS = 10_000;
const MINUTES_KEPT = 120;

export interface TradeMinutesDeps {
  readonly past: PastBars;
  readonly now: () => number;
  readonly emit: (kind: FrameKind, data: MinuteBars) => void;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

const LONGEST_BUCKET_MS = 60 * MINUTE_MS;

const minuteStart = (atMs: number): number => atMs - (atMs % MINUTE_MS);
const longestBucketStart = (atMs: number): number => atMs - (atMs % LONGEST_BUCKET_MS);
const minuteBar = (bar: Bar): MinuteBar => ({ startMs: bar.t * 1000, open: bar.o, high: bar.h, low: bar.l, close: bar.c, volume: bar.v });

export class TradeMinutes {
  private readonly minutes = new Map<number, MinuteBar>();
  private readonly lastTradeAt = new Map<number, number>();
  private readonly pending: TradePrint[] = [];
  private readonly abort = new AbortController();
  private coveredFromMs: number | null = null;
  private floorMs = 0;
  private seedAfterMs: number | null = null;
  private seeded = false;
  private closed = false;
  private sent = false;
  private timer: unknown = null;

  constructor(
    symbol: string,
    private readonly deps: TradeMinutesDeps,
  ) {
    const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.timer = setTimer(() => {
      this.timer = null;
      this.abort.abort(new Error("씨앗 요청 시간 초과"));
      this.settle(null);
    }, SEED_TIMEOUT_MS);
    deps.past({ symbol, venue: "combined", period: "1m", limit: MINUTE_SEED_BARS }, this.abort.signal).then(
      (page) => this.settle(originOf(page) === "saved" ? null : page),
      () => this.settle(null),
    );
  }

  push(prints: readonly TradePrint[]): void {
    if (this.closed || prints.length === 0) return;
    if (!this.seeded) {
      this.pending.push(...prints);
      return;
    }
    this.apply(prints);
  }

  close(): void {
    this.closed = true;
    this.abort.abort(new Error("구독이 닫혔다"));
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    (this.deps.clearTimer ?? ((handle) => clearTimeout(handle as number)))(this.timer);
    this.timer = null;
  }

  private settle(page: BarsPage | null): void {
    if (this.seeded || this.closed) return;
    this.seeded = true;
    this.clearTimer();
    if (page !== null) this.seed(page);
    const buffered = this.pending.splice(0);
    if (buffered.length > 0) return this.apply(buffered);
    if (this.minutes.size > 0) this.flush(new Set(this.minutes.keys()));
  }

  private seed(page: BarsPage): void {
    const { current } = page;
    const oldest = page.bars[0] ?? current;
    const newestClosed = page.bars.at(-1);
    if (!oldest) return;
    const seededAtMs = (page.asOf ?? Math.floor(this.deps.now() / 1000)) * 1000;
    const bucketMs = longestBucketStart(current ? current.t * 1000 : seededAtMs);
    this.coveredFromMs = Math.max(oldest.t * 1000, bucketMs);
    for (const bar of current ? [...page.bars, current] : page.bars) {
      if (bar.t * 1000 >= bucketMs) this.minutes.set(bar.t * 1000, minuteBar(bar));
    }
    if (current) {
      this.floorMs = current.t * 1000;
      this.seedAfterMs = seededAtMs;
    } else if (newestClosed) {
      this.floorMs = newestClosed.t * 1000 + MINUTE_MS;
    }
  }

  private apply(prints: readonly TradePrint[]): void {
    const touched = new Set<number>();
    for (const print of prints) {
      if (this.seedAfterMs !== null && print.atMs <= this.seedAfterMs) continue;
      const startMs = minuteStart(print.atMs);
      if (this.coveredFromMs === null) {
        this.coveredFromMs = startMs + MINUTE_MS;
        this.floorMs = startMs;
      }
      if (startMs < this.floorMs) continue;
      const bar = this.minutes.get(startMs);
      if (!bar) {
        this.minutes.set(startMs, { startMs, open: print.price, high: print.price, low: print.price, close: print.price, volume: print.quantity });
        this.lastTradeAt.set(startMs, print.atMs);
      } else {
        const latest = print.atMs >= (this.lastTradeAt.get(startMs) ?? 0);
        this.minutes.set(startMs, { ...bar, high: Math.max(bar.high, print.price), low: Math.min(bar.low, print.price), close: latest ? print.price : bar.close, volume: bar.volume + print.quantity });
        if (latest) this.lastTradeAt.set(startMs, print.atMs);
      }
      touched.add(startMs);
    }
    if (touched.size > 0) this.flush(touched);
  }

  private flush(touched: ReadonlySet<number>): void {
    if (this.coveredFromMs === null) return;
    const newest = Math.max(...this.minutes.keys());
    for (const start of [...this.minutes.keys()]) {
      if (start >= newest - MINUTES_KEPT * MINUTE_MS) continue;
      this.minutes.delete(start);
      this.lastTradeAt.delete(start);
    }
    const kind: FrameKind = this.sent ? "delta" : "snapshot";
    const starts = kind === "snapshot" ? [...this.minutes.keys()] : [...touched].filter((start) => this.minutes.has(start));
    this.sent = true;
    this.deps.emit(kind, { coveredFromMs: this.coveredFromMs, bars: starts.sort((a, b) => a - b).map((start) => this.minutes.get(start)!) });
  }
}
