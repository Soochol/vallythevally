import type { SeriesKey } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { originOf } from "../api/savedSource";
import { barCheckSpreadMs, barClosesAt, barSettledAtMs, MAX_TIMER_MS, sameBar, samePrices } from "../lib/barClose";
import type { PastBars } from "./direct/pastBars";

export interface BarCloserOutput {
  confirmed(bar: Bar, complete: boolean): void;
  replaced(from: UnixSeconds): void;
}

export const BAR_CHECK_SPREAD_MS = 3_000;
export const BAR_CHECK_RETRY_MS: readonly number[] = [5_000, 10_000, 20_000];
const BAR_CHECK_TIMEOUT_MS = 10_000;

interface Check {
  shown: Bar | null;
  readonly closedWithoutBar: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  abort: AbortController | null;
}

export class BarCloser {
  private readonly openedAtMs: number;
  private newest: { readonly t: UnixSeconds; readonly bar: Bar | null } | null = null;
  private armed: { readonly t: UnixSeconds; readonly timer: ReturnType<typeof setTimeout> } | null = null;
  private readonly checks = new Map<UnixSeconds, Check>();

  constructor(
    private readonly key: SeriesKey,
    private readonly past: PastBars,
    private readonly now: () => number,
    private readonly output: BarCloserOutput,
  ) {
    this.openedAtMs = now();
  }

  get newestT(): UnixSeconds | null {
    return this.newest?.t ?? null;
  }

  has(t: UnixSeconds): boolean {
    return this.newest !== null && t <= this.newest.t;
  }

  delivered(t: UnixSeconds): boolean {
    return this.has(t) && this.newest!.bar !== null;
  }

  arm(t: UnixSeconds, due: () => void): void {
    const closesAtMs = barClosesAt(t, this.key.period) * 1000;
    if (this.has(t) || closesAtMs <= this.openedAtMs) return;
    const leftMs = closesAtMs - this.now();
    if (leftMs > 0 && this.armed?.t === t) return;
    this.disarm();
    if (leftMs <= 0) return due();
    const timer = setTimeout(() => {
      this.armed = null;
      this.arm(t, due);
    }, Math.min(leftMs, MAX_TIMER_MS));
    this.armed = { t, timer };
  }

  close(t: UnixSeconds, bar: Bar | null, complete: boolean): void {
    const { newest } = this;
    if (newest !== null && (t < newest.t || (t === newest.t && (bar === null || sameBar(bar, newest.bar))))) return;
    if (this.armed?.t === t) this.disarm();
    this.newest = { t, bar };
    if (bar !== null) this.output.confirmed(bar, complete);
    if (bar !== null && complete) this.drop(t);
    else this.check(t, bar);
  }

  reset(): void {
    this.disarm();
    for (const t of [...this.checks.keys()]) this.drop(t);
    this.newest = null;
  }

  private disarm(): void {
    if (this.armed !== null) clearTimeout(this.armed.timer);
    this.armed = null;
  }

  private drop(t: UnixSeconds): void {
    const check = this.checks.get(t);
    if (!check) return;
    this.checks.delete(t);
    if (check.timer !== null) clearTimeout(check.timer);
    const { abort } = check;
    check.abort = null;
    abort?.abort(new Error("봉 확인을 그만둔다"));
  }

  private check(t: UnixSeconds, shown: Bar | null): void {
    const pending = this.checks.get(t);
    if (pending) {
      pending.shown = shown;
      return;
    }
    const check: Check = { shown, closedWithoutBar: shown === null, timer: null, abort: null };
    this.checks.set(t, check);
    const spreadMs = Math.floor(Math.random() * barCheckSpreadMs(this.key.period, BAR_CHECK_SPREAD_MS));
    this.ask(t, check, Math.max(0, barSettledAtMs(t, this.key.period) - this.now()) + spreadMs, 0);
  }

  private ask(t: UnixSeconds, check: Check, delayMs: number, attempt: number): void {
    check.timer = setTimeout(() => {
      const abort = new AbortController();
      check.abort = abort;
      const answer = (page: BarsPage | null): void => {
        if (check.abort !== abort) return;
        check.abort = null;
        clearTimeout(check.timer!);
        const official = page === null || originOf(page) === "saved" ? undefined : page.bars.find((bar) => bar.t === t);
        if (official !== undefined) return this.settle(t, check, official);
        const retryMs = BAR_CHECK_RETRY_MS[attempt];
        if (retryMs === undefined) this.checks.delete(t);
        else this.ask(t, check, retryMs, attempt + 1);
      };
      check.timer = setTimeout(() => {
        answer(null);
        abort.abort(new Error("봉 확인 요청 시간 초과"));
      }, BAR_CHECK_TIMEOUT_MS);
      this.past({ ...this.key, limit: 2 }, abort.signal).then(answer, () => answer(null));
    }, Math.min(delayMs, MAX_TIMER_MS));
  }

  private settle(t: UnixSeconds, { shown, closedWithoutBar }: Check, official: Bar): void {
    this.checks.delete(t);
    const stands = t === this.newest?.t || (shown !== null && samePrices(shown, official));
    if (closedWithoutBar || !stands) this.output.replaced(t);
    if (closedWithoutBar || stands) this.output.confirmed(official, true);
  }
}
