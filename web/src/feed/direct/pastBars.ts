import type { BarsPage } from "../../api/generated/BarsPage";
import { fetchBarsPage, observeLatestBars, type BarsQuery } from "../../api/bars";
import type { FetchSeed } from "../hubRoutes";

export type PastBars = (q: BarsQuery, signal?: AbortSignal) => Promise<BarsPage>;

export const MINUTE_SEED_BARS = 60;
export const MINUTE_SEED_REUSE_MS = 3_000;
export const PERIOD_SEED_REUSE_MS = 10_000;
export const MINUTE_SEED_DEFER_MS = 1_000;
export const MINUTE_SEED_SPACING_MS = 200;
export const MINUTE_SEED_MAX_DEFER_MS = 3_000;

export interface SeedSharingDeps {
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export interface SeedSharing {
  readonly past: PastBars;
  readonly note: (q: BarsQuery, page: Promise<BarsPage>) => void;
}

interface LatestPage {
  readonly page: Promise<BarsPage>;
  readonly requestedAtMs: number;
  settled: boolean;
}

const seriesId = (q: BarsQuery): string => `${q.symbol}|${q.venue}|${q.period}`;

const isSeed = (q: BarsQuery): boolean => q.before === undefined && (q.limit === 1 || (q.period === "1m" && q.limit === MINUTE_SEED_BARS));

function abortable<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function sharingSeeds(fetch: PastBars, deps: SeedSharingDeps): SeedSharing {
  const latest = new Map<string, LatestPage>();
  let lastSlotMs = Number.NEGATIVE_INFINITY;

  const usable = (q: BarsQuery): LatestPage | null => {
    const entry = latest.get(seriesId(q));
    if (!entry) return null;
    const reuseMs = q.period === "1m" ? MINUTE_SEED_REUSE_MS : PERIOD_SEED_REUSE_MS;
    return !entry.settled || deps.now() - entry.requestedAtMs <= reuseMs ? entry : null;
  };

  const shared = async (entry: LatestPage): Promise<BarsPage> => {
    const page = await entry.page;
    return { ...page, asOf: page.asOf ?? Math.floor(entry.requestedAtMs / 1000) };
  };

  const deferred = async (signal: AbortSignal | undefined): Promise<void> => {
    const nowMs = deps.now();
    lastSlotMs = Math.min(Math.max(nowMs + MINUTE_SEED_DEFER_MS, lastSlotMs + MINUTE_SEED_SPACING_MS), nowMs + MINUTE_SEED_MAX_DEFER_MS);
    let timer: unknown = null;
    try {
      await abortable(new Promise<void>((resolve) => (timer = deps.setTimer(resolve, lastSlotMs - nowMs))), signal);
    } finally {
      deps.clearTimer(timer);
    }
  };

  const seed = async (q: BarsQuery, signal: AbortSignal | undefined): Promise<BarsPage> => {
    await Promise.resolve();
    if (q.period === "1m" && !usable(q)) await deferred(signal);
    const entry = usable(q);
    if (entry) {
      try {
        return await abortable(shared(entry), signal);
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    return fetch(q, signal);
  };

  return {
    past: (q, signal) => (isSeed(q) ? seed(q, signal) : fetch(q, signal)),
    note: (q, page) => {
      if (isSeed(q)) return;
      const nowMs = deps.now();
      for (const [id, entry] of latest) if (entry.settled && nowMs - entry.requestedAtMs > PERIOD_SEED_REUSE_MS) latest.delete(id);
      const id = seriesId(q);
      const entry: LatestPage = { page, requestedAtMs: nowMs, settled: false };
      latest.set(id, entry);
      page.then(
        () => (entry.settled = true),
        () => {
          if (latest.get(id) === entry) latest.delete(id);
        },
      );
    },
  };
}

const browserSharing = sharingSeeds(fetchBarsPage, {
  now: () => Date.now(),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as number),
});

export const serverPastBars: PastBars = browserSharing.past;

export const shareMainLoadsWithSeeds = (): void => observeLatestBars(browserSharing.note);

export const pastSeed = (past: PastBars): FetchSeed => async (key, signal) => (await past({ ...key, limit: 1 }, signal)).current;
