import { type SeriesKey, seriesKeyId } from "../../api/bars";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ApiRequestError } from "../../api/http";
import { nextQuoteRetryPlan } from "../../api/retry";
import type { MarketSocketLike } from "../../feed/marketSocket";
import { BarFeed, type FetchPage, type History } from "../barFeed";

export const MAX_OLDER_PAGES = 20;
export const OLDER_PAUSE_MS = 5_000;

export interface BarSource {
  readonly fetchPage: FetchPage;
  readonly socket?: Pick<MarketSocketLike, "subscribe">;
}

export interface BarLease {
  history(): History | null;
  unknownSymbol(): boolean;
  cover(from: UnixSeconds): void;
  resume(): void;
  release(): void;
}

interface Holder {
  readonly changed: () => void;
  from: UnixSeconds;
}

class SharedBars {
  history: History | null = null;
  unknownSymbol = false;
  readonly holders = new Set<Holder>();
  private readonly feed: BarFeed;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private halted: (() => void) | null = null;
  private attempts = 0;
  private pages = 0;

  constructor(source: BarSource, key: SeriesKey) {
    const take = (history: History) => {
      this.history = history;
      this.notify();
    };
    this.feed = new BarFeed(
      source.fetchPage,
      {
        reset: (history) => {
          this.attempts = 0;
          this.pages = 0;
          this.stopRetry();
          this.history = history;
          this.cover();
          this.notify();
        },
        prepended: (history) => {
          this.attempts = 0;
          this.history = history;
          this.cover();
          this.notify();
        },
        live: take,
        confirmed: take,
        failed: (error) => {
          if (error.code !== "unknown_symbol") return this.retryLater(error, () => this.feed.reload());
          this.unknownSymbol = true;
          this.feed.dispose();
          this.notify();
        },
        olderFailed: (error) => this.retryLater(error, () => this.feed.retryOlder()),
        subError: () => {},
        reloadCoverFrom: () => this.history?.bars[0]?.t ?? null,
      },
      source.socket,
    );
    this.feed.open(key);
  }

  cover(): void {
    const history = this.history;
    const first = history?.bars[0];
    if (!history || !first || this.feed.filling || this.retry !== undefined) return;
    if (history.nextBefore === null || [...this.holders].every((holder) => first.t <= holder.from)) {
      this.pages = 0;
    } else if (this.pages < MAX_OLDER_PAGES) {
      this.pages++;
      this.feed.needOlder();
    } else {
      this.pages = 0;
      this.schedule(OLDER_PAUSE_MS, () => this.cover());
    }
  }

  resume(): void {
    const run = this.halted;
    this.halted = null;
    run?.();
  }

  close(): void {
    this.stopRetry();
    this.feed.dispose();
  }

  private notify(): void {
    for (const holder of [...this.holders]) holder.changed();
  }

  private retryLater(error: ApiRequestError, run: () => void): void {
    const plan = nextQuoteRetryPlan(this.attempts, error, undefined, true);
    if (!plan) {
      this.halted = run;
      return;
    }
    this.attempts++;
    this.schedule(plan.delayMs, run);
  }

  private schedule(delayMs: number, run: () => void): void {
    this.stopRetry();
    this.retry = setTimeout(() => {
      this.retry = undefined;
      run();
    }, delayMs);
  }

  private stopRetry(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    this.halted = null;
  }
}

const registry = new WeakMap<object, Map<string, SharedBars>>();

export function leaseBars(source: BarSource, key: SeriesKey, changed: () => void): BarLease {
  const owner = source.socket ?? source.fetchPage;
  const held = registry.get(owner) ?? new Map<string, SharedBars>();
  registry.set(owner, held);
  const id = seriesKeyId(key);
  const shared = held.get(id) ?? new SharedBars(source, key);
  held.set(id, shared);
  const holder: Holder = { changed, from: Number.POSITIVE_INFINITY };
  shared.holders.add(holder);
  return {
    history: () => shared.history,
    unknownSymbol: () => shared.unknownSymbol,
    cover: (from) => {
      holder.from = from;
      shared.cover();
    },
    resume: () => shared.resume(),
    release: () => {
      if (!shared.holders.delete(holder) || shared.holders.size > 0) return;
      shared.close();
      held.delete(id);
    },
  };
}
