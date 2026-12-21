import type { FrameKind } from "../../api/generated/contract/FrameKind";
import type { MinuteBar } from "../../api/generated/contract/MinuteBar";
import type { MinuteBars } from "../../api/generated/contract/MinuteBars";
import type { TradePrint } from "../../api/generated/contract/TradePrint";

export const MINUTE_MS = 60_000;
const MINUTES_KEPT = 480;

const minuteStart = (atMs: number): number => atMs - (atMs % MINUTE_MS);

export class TradeMinutes {
  private readonly minutes = new Map<number, MinuteBar>();
  private readonly lastTradeAt = new Map<number, number>();
  private coveredFromMs: number | null = null;
  private closed = false;
  private sent = false;

  constructor(private readonly emit: (kind: FrameKind, data: MinuteBars) => void) {}

  push(prints: readonly TradePrint[]): void {
    if (this.closed) return;
    const touched = new Set<number>();
    for (const print of prints) {
      const startMs = minuteStart(print.atMs);
      this.coveredFromMs ??= print.atMs + 1;
      if (startMs < minuteStart(this.coveredFromMs - 1)) continue;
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
    if (touched.size > 0) this.flush(this.coveredFromMs!, touched);
  }

  close(): void {
    this.closed = true;
  }

  private flush(coveredFromMs: number, touched: ReadonlySet<number>): void {
    const newest = Math.max(...this.minutes.keys());
    for (const start of [...this.minutes.keys()]) {
      if (start >= newest - MINUTES_KEPT * MINUTE_MS) continue;
      this.minutes.delete(start);
      this.lastTradeAt.delete(start);
    }
    const kind: FrameKind = this.sent ? "delta" : "snapshot";
    const starts = kind === "snapshot" ? [...this.minutes.keys()] : [...touched].filter((start) => this.minutes.has(start));
    this.sent = true;
    this.emit(kind, { coveredFromMs, bars: starts.sort((a, b) => a - b).map((start) => this.minutes.get(start)!) });
  }
}
