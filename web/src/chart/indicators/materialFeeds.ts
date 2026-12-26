import { fetchBacktestVi } from "../../api/backtest";
import { fetchBarsPage, type SeriesKey, seriesKeyId } from "../../api/bars";
import type { BacktestVi } from "../../api/generated/BacktestVi";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { withReadRetry } from "../../api/retry";
import { useServerCalendarStore } from "../../api/serverMode";
import type { MarketSocketLike } from "../../feed/marketSocket";
import { kstDay, kstDayStartOf, kstDayStartOfIsoDate, kstIsoDate, kstIsoDateOf } from "../../lib/kst";
import type { TradingHoursByDate } from "../../lib/marketSession";
import { isIndexCode } from "../../lib/symbol";
import { BarFeed, displayBars, type FetchPage, type History, historyFromLatest, prependOlder } from "../barFeed";
import { OLDER_PAGE_MAX } from "../olderCover";
import { type DateRange, mergeRanges, missingFromRanges } from "../quotes/coverage";
import type { IndicatorConfig } from "../settings";
import { isCustom } from "./custom";
import { type FeedMaterial, materialsOf } from "./materials";
import { alignedCloses, barWindow, completeFrameBars, frameBoundary, framePeriodOf, type FramePeriod, isLongerThan, periodSpan, sessionColumn, viCountColumn } from "./materialSeries";
import type { Columns } from "./protocol";
import { columnsOf } from "./replayFuture";

export interface MaterialFeedDeps {
  readonly fetchPage?: FetchPage;
  readonly fetchVi?: (code: string, from: string, to: string, signal: AbortSignal) => Promise<BacktestVi>;
  readonly socket?: Pick<MarketSocketLike, "subscribe">;
  readonly now?: () => UnixSeconds;
  readonly tradingHours?: () => TradingHoursByDate;
}

export interface MaterialFeedHost {
  bars(): readonly Bar[];
  series(period: Period): SeriesKey | null;
  period(): Period;
  configs(): readonly IndicatorConfig[];
  viTimes(): readonly UnixSeconds[];
  changed(frames: boolean): void;
}

const INDEXES = [["kospi", "IDX:001"], ["kosdaq", "IDX:101"]] as const satisfies readonly (readonly [FeedMaterial, SymbolCode])[];
const MAX_OLDER_PAGES = 20;
const VI_RANGE_DAYS = 366;

interface IndexFeed {
  readonly feed: BarFeed;
  history: History | null;
  failed: boolean;
  pages: number;
}

interface Frame {
  readonly bars: readonly Bar[];
  readonly nextBefore: UnixSeconds | null;
}

class Opened {
  readonly abort = new AbortController();
  readonly indexes = new Map<FeedMaterial, IndexFeed>();
  readonly frames = new Map<FramePeriod, Frame & { readonly boundary: string }>();
  readonly frameAsked = new Map<FramePeriod, string>();
  readonly frameFailed = new Map<FramePeriod, string>();
  viAsked: DateRange[] = [];
  vi: "idle" | "loading" | "failed" = "idle";
  readonly viCovered = new Set<number>();
  readonly viRecorded = new Set<UnixSeconds>();
  readonly viLive = new Set<UnixSeconds>();

  constructor(
    readonly id: string,
    readonly key: SeriesKey,
  ) {}

  close(): void {
    this.abort.abort();
    for (const { feed } of this.indexes.values()) feed.dispose();
    this.indexes.clear();
  }
}

const beforePeriodOf = (code: FramePeriod, t: UnixSeconds): UnixSeconds => kstDayStartOf(periodSpan(framePeriodOf(code), kstDay(t))[0]) - 1;

const missing = (bars: readonly Bar[]) => new Float64Array(bars.length).fill(Number.NaN);

export class MaterialFeeds {
  private opened: Opened | null = null;
  private readonly fetchPage: FetchPage;
  private readonly fetchVi: NonNullable<MaterialFeedDeps["fetchVi"]>;
  private readonly now: () => UnixSeconds;
  private readonly tradingHours: () => TradingHoursByDate;

  constructor(
    private readonly host: MaterialFeedHost,
    private readonly deps: MaterialFeedDeps = {},
  ) {
    this.fetchPage = deps.fetchPage ?? ((q, signal) => withReadRetry((s) => fetchBarsPage(q, s ?? signal), signal));
    this.fetchVi = deps.fetchVi ?? ((code, from, to, signal) => withReadRetry((s) => fetchBacktestVi(code, from, to, s ?? signal), signal));
    this.now = deps.now ?? (() => Math.floor(Date.now() / 1000));
    this.tradingHours = deps.tradingHours ?? (() => useServerCalendarStore.getState().tradingHours);
  }

  sync(retry: boolean): void {
    const key = this.host.series(this.host.period());
    const id = key === null ? null : seriesKeyId(key);
    if ((this.opened?.id ?? null) !== id) {
      this.opened?.close();
      this.opened = key === null ? null : new Opened(id!, key);
    }
    const state = this.opened;
    const bars = this.host.bars();
    if (state === null || bars.length === 0) return;
    const specs = this.host.configs().flatMap((config) => (config.visible && isCustom(config.spec) ? [config.spec] : []));
    const used = new Set(specs.flatMap(materialsOf));
    for (const [name, symbol] of INDEXES) this.syncIndex(state, name, symbol, used.has(name), retry);
    if (used.has("vi_count") && !isIndexCode(state.key.symbol)) {
      if (retry && state.vi === "failed") state.vi = "idle";
      this.coverVi(state);
    }
    for (const code of new Set(specs.flatMap((spec) => (spec.definition?.frames ?? []) as FramePeriod[]))) {
      if (isLongerThan(code, state.key.period)) this.syncFrame(state, code, retry);
    }
  }

  column(name: FeedMaterial, bars: readonly Bar[]): Float64Array {
    if (name === "session") return sessionColumn(bars, this.host.period(), this.tradingHours());
    const state = this.opened;
    if (state === null) return missing(bars);
    if (name === "vi_count") {
      if (isIndexCode(state.key.symbol)) return missing(bars);
      for (const t of this.host.viTimes()) state.viLive.add(t);
      const recorded = state.key.venue === "nxt" ? [] : state.viRecorded;
      const known = new Set([...state.viCovered, ...Array.from(state.viLive, kstDay)]);
      return viCountColumn(bars, this.host.period(), [...new Set([...recorded, ...state.viLive])], known);
    }
    const history = state.indexes.get(name)?.history;
    return history ? alignedCloses(bars, displayBars(history)) : missing(bars);
  }

  frames(configs: readonly IndicatorConfig[]): Record<string, Columns> {
    const out: Record<string, Columns> = {};
    for (const { spec } of configs) {
      if (!isCustom(spec)) continue;
      for (const code of (spec.definition?.frames ?? []) as FramePeriod[]) {
        const held = this.opened?.frames.get(code);
        if (held) out[code] = columnsOf(held.bars);
      }
    }
    return out;
  }

  dispose(): void {
    this.opened?.close();
    this.opened = null;
  }

  private syncIndex(state: Opened, name: FeedMaterial, symbol: SymbolCode, wanted: boolean, retry: boolean): void {
    const held = state.indexes.get(name);
    if (!wanted) {
      held?.feed.dispose();
      state.indexes.delete(name);
    } else if (!held) {
      state.indexes.set(name, this.openIndex({ symbol, venue: null, period: state.key.period }));
    } else {
      if (retry && held.failed) {
        held.failed = false;
        held.pages = 0;
        if (held.history) held.feed.retryOlder();
        else held.feed.reload();
      }
      this.coverIndex(held);
    }
  }

  private openIndex(key: SeriesKey): IndexFeed {
    const take = (history: History) => {
      held.history = history;
      held.failed = false;
      this.coverIndex(held);
      this.host.changed(false);
    };
    const feed = new BarFeed(
      this.fetchPage,
      {
        reset: take,
        prepended: take,
        live: take,
        confirmed: take,
        failed: () => {
          held.history = null;
          held.failed = true;
          this.host.changed(false);
        },
        olderFailed: () => {
          held.failed = true;
        },
        subError: () => {},
      },
      this.deps.socket,
    );
    const held: IndexFeed = { feed, history: null, failed: false, pages: 0 };
    feed.open(key);
    return held;
  }

  private coverIndex(held: IndexFeed): void {
    const left = this.host.bars()[0]?.t;
    const first = held.history?.bars[0];
    if (left === undefined || !first || held.failed || held.feed.filling) return;
    if (first.t <= left || held.history!.nextBefore === null) {
      held.pages = 0;
    } else if (held.pages < MAX_OLDER_PAGES) {
      held.pages++;
      held.feed.needOlder();
    }
  }

  private coverVi(state: Opened): void {
    const bars = this.host.bars();
    if (state.vi !== "idle" || bars.length === 0) return;
    const end = Math.min(kstDay(this.now()), kstDay(barWindow(state.key.period, bars.at(-1)!.t)[1] - 1));
    const [next] = missingFromRanges({ from: kstIsoDate(bars[0]!.t), to: kstIsoDateOf(end) }, state.viAsked, VI_RANGE_DAYS);
    if (!next) return;
    state.vi = "loading";
    this.fetchVi(state.key.symbol, next.from, next.to, state.abort.signal).then(
      (page) => {
        if (this.opened !== state) return;
        state.vi = "idle";
        state.viAsked = mergeRanges(state.viAsked, next);
        for (const date of page.covered) state.viCovered.add(kstDay(kstDayStartOfIsoDate(date)));
        for (const day of page.days) for (const [start] of day.intervals) state.viRecorded.add(start);
        this.host.changed(false);
        this.coverVi(state);
      },
      () => {
        if (this.opened === state) state.vi = "failed";
      },
    );
  }

  private syncFrame(state: Opened, code: FramePeriod, retry: boolean): void {
    const bars = this.host.bars();
    const reach = beforePeriodOf(code, bars[0]!.t);
    const boundary = frameBoundary(code, state.key.period, bars.at(-1)!.t, kstDay(this.now()));
    if (state.frameAsked.get(code) === boundary || (!retry && state.frameFailed.get(code) === boundary)) return;
    const held = state.frames.get(code);
    if (held?.boundary === boundary && (held.nextBefore === null || (held.bars[0]?.t ?? Infinity) <= reach)) return;
    state.frameAsked.set(code, boundary);
    const current = () => this.opened === state && state.frameAsked.get(code) === boundary;
    this.fetchFrame(state, code, reach).then(
      (frame) => {
        if (!current()) return;
        state.frameAsked.delete(code);
        state.frameFailed.delete(code);
        state.frames.set(code, { ...frame, boundary });
        this.host.changed(true);
        const left = this.host.bars()[0]?.t;
        if (left !== undefined && beforePeriodOf(code, left) < reach) this.syncFrame(state, code, false);
      },
      () => {
        if (!current()) return;
        state.frameAsked.delete(code);
        state.frameFailed.set(code, boundary);
        if (state.frames.delete(code)) this.host.changed(true);
      },
    );
  }

  private async fetchFrame(state: Opened, code: FramePeriod, reach: UnixSeconds): Promise<Frame> {
    const period = framePeriodOf(code);
    const query = { ...(this.host.series(period) ?? state.key), period, limit: OLDER_PAGE_MAX };
    let history = historyFromLatest(await this.fetchPage(query, state.abort.signal));
    let bars = displayBars(history);
    let before = history.nextBefore;
    for (let pages = 0; pages < MAX_OLDER_PAGES && before !== null && bars.length > 0 && bars[0]!.t > reach; pages++) {
      const older = prependOlder({ bars, current: null, nextBefore: before }, await this.fetchPage({ ...query, before }, state.abort.signal));
      bars = older.history.bars;
      before = older.added === 0 ? null : older.history.nextBefore;
    }
    return { bars: completeFrameBars(bars, code, kstDay(this.now())), nextBefore: (bars[0]?.t ?? Infinity) <= reach ? before : null };
  }
}
