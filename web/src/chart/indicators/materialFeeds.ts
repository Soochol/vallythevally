import { fetchBacktestVi } from "../../api/backtest";
import { effectiveRegularHours, fetchBarsPage, type SeriesKey, seriesKeyId } from "../../api/bars";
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
import { isIndexCode, isMinutePeriod, isStockCode, MINUTE_PERIOD_MINUTES, minutePeriodMinutes } from "../../lib/symbol";
import type { ShownVenue } from "../../lib/venue";
import { BarFeed, displayBars, type FetchPage, hasDisplayCurrent, type History, historyFromLatest, prependOlder } from "../barFeed";
import { compareVenue } from "../compare";
import { OLDER_PAGE_MAX } from "../olderCover";
import { type DateRange, mergeRanges, missingFromRanges } from "../quotes/coverage";
import type { IndicatorConfig } from "../settings";
import { type CustomSpec, isCustom } from "./custom";
import { type FeedMaterial, materialsOf, readCodes } from "./materials";
import { alignedCloses, barWindow, completeFrameBars, frameBoundary, framePeriodOf, type FramePeriod, isLongerThan, periodSpan, sessionColumn, viCountColumn } from "./materialSeries";
import type { Frames } from "./protocol";
import { columnsOf, firstAtOrAfter, sameBar, sameBarListValues } from "./replayFuture";
import { type BarLease, type BarSource, leaseBars, MAX_OLDER_PAGES, OLDER_PAUSE_MS } from "./sharedBars";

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
  committedT(): UnixSeconds | null;
  replayCursor(): number | null;
  tick(symbol: string, kind: Step["kind"], bar: Bar): void;
  changed(codes: readonly string[] | null): void;
}

const INDEXES = [["kospi", "IDX:001"], ["kosdaq", "IDX:101"]] as const satisfies readonly (readonly [FeedMaterial, SymbolCode])[];
const VI_RANGE_DAYS = 366;

interface IndexFeed {
  readonly feed: BarFeed;
  history: History | null;
  failed: boolean;
  pages: number;
  pause: ReturnType<typeof setTimeout> | undefined;
}

function closeIndex({ feed, pause }: IndexFeed): void {
  clearTimeout(pause);
  feed.dispose();
}

interface Frame {
  readonly bars: readonly Bar[];
  readonly nextBefore: UnixSeconds | null;
}

interface Snapshot {
  readonly bars: readonly Bar[];
  readonly current: Bar | null;
}

interface Step {
  readonly kind: "preview" | "confirm";
  readonly bar: Bar;
}

interface Read {
  readonly id: string;
  readonly minute: boolean;
  readonly lease: BarLease;
  sent: Snapshot | null;
  cut: { readonly of: readonly Bar[]; readonly bars: readonly Bar[] } | null;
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
    for (const held of this.indexes.values()) closeIndex(held);
    this.indexes.clear();
  }
}

const beforePeriodOf = (code: FramePeriod, t: UnixSeconds): UnixSeconds => kstDayStartOf(periodSpan(framePeriodOf(code), kstDay(t))[0]) - 1;

const missing = (bars: readonly Bar[]) => new Float64Array(bars.length).fill(Number.NaN);

function readKey(code: string, chart: SeriesKey, series: (period: Period) => SeriesKey | null): SeriesKey | null {
  if (isMinutePeriod(code)) {
    const base = minutePeriodMinutes(chart.period);
    const own = MINUTE_PERIOD_MINUTES[code];
    return base !== null && own > base && own % base === 0 ? series(code) : null;
  }
  if (!isStockCode(code)) return null;
  const venue = compareVenue(code, { symbol: chart.symbol, venue: chart.venue as ShownVenue | null });
  return { symbol: code, venue, period: chart.period, ...(effectiveRegularHours(venue, Boolean(chart.regularHours)) ? { regularHours: true } : {}) };
}

const coverFrom = (code: string, chartFirst: UnixSeconds): UnixSeconds => (isMinutePeriod(code) ? chartFirst - MINUTE_PERIOD_MINUTES[code] * 60 : chartFirst);

function symbolSteps(sent: Snapshot, next: Snapshot, committed: number): Step[] | null {
  const kept = sent.bars.length;
  if (next.bars.length < kept || (next.bars !== sent.bars && !sent.bars.every((bar, i) => sameBar(bar, next.bars[i]!)))) return null;
  const steps: Step[] = [];
  let open = sent.current;
  for (const bar of next.bars.slice(kept)) {
    if ((open && open.t !== bar.t) || (bar.t <= committed && !(open && sameBar(open, bar)))) return null;
    steps.push({ kind: "confirm", bar });
    open = null;
  }
  const forming = next.current;
  if (!forming) return open ? null : steps;
  if (open && sameBar(open, forming)) return steps;
  if (forming.t <= committed || (open && open.t !== forming.t)) return null;
  steps.push({ kind: "preview", bar: forming });
  return steps;
}

export class MaterialFeeds {
  private opened: Opened | null = null;
  private readonly reads = new Map<string, Read>();
  private readonly source: BarSource;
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
    this.source = { fetchPage: this.fetchPage, socket: deps.socket };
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
    const specs = this.host.configs().flatMap((config) => (config.visible && isCustom(config.spec) ? [config.spec] : []));
    this.syncReads(specs, retry);
    if (state === null || bars.length === 0) return;
    const used = new Set(specs.flatMap(materialsOf));
    for (const [name, symbol] of INDEXES) this.syncIndex(state, name, symbol, used.has(name), retry);
    if (used.has("vi_count") && !isIndexCode(state.key.symbol)) {
      if (retry && state.vi === "failed") state.vi = "idle";
      this.coverVi(state);
    }
    for (const code of new Set(specs.flatMap((spec) => (spec.definition?.frames ?? []).filter((frame) => !isMinutePeriod(frame)) as FramePeriod[]))) {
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

  frames(configs: readonly IndicatorConfig[], sending = false): Frames {
    const out: Frames = {};
    for (const code of new Set(configs.flatMap(({ spec }) => readCodes(spec)))) {
      const held = this.opened?.frames.get(code as FramePeriod);
      if (held) out[code] = columnsOf(held.bars);
      const read = this.reads.get(code);
      const next = read && this.snapshot(read);
      if (!next) continue;
      out[code] = next.current ? { ...columnsOf([...next.bars, next.current]), forming: true } : columnsOf(next.bars);
      if (sending) read.sent = next;
    }
    return out;
  }

  flush(): void {
    const stale: string[] = [];
    for (const [code, read] of this.reads) {
      const next = this.snapshot(read);
      if (!next) continue;
      const steps = read.sent && (read.minute ? (sameBarListValues(read.sent.bars, next.bars) ? [] : null) : symbolSteps(read.sent, next, this.host.committedT() ?? Number.NEGATIVE_INFINITY));
      if (!steps) {
        stale.push(code);
        continue;
      }
      read.sent = next;
      for (const { kind, bar } of steps) this.host.tick(code, kind, bar);
    }
    if (stale.length > 0) this.host.changed(stale);
  }

  reason(spec: CustomSpec): string | null {
    const unknown = readCodes(spec).filter((code) => this.reads.get(code)?.lease.unknownSymbol());
    return unknown.length > 0 ? `없는 종목: ${unknown.join(", ")}` : null;
  }

  dispose(): void {
    this.opened?.close();
    this.opened = null;
    for (const { lease } of this.reads.values()) lease.release();
    this.reads.clear();
  }

  private syncReads(specs: readonly CustomSpec[], retry: boolean): void {
    const chart = this.opened?.key;
    const wanted = new Map<string, SeriesKey>();
    if (chart) {
      for (const code of specs.flatMap(readCodes)) {
        const key = readKey(code, chart, (period) => this.host.series(period));
        if (key) wanted.set(code, key);
      }
    }
    for (const [code, read] of this.reads) {
      const key = wanted.get(code);
      if (key && seriesKeyId(key) === read.id) continue;
      read.lease.release();
      this.reads.delete(code);
    }
    const first = this.host.bars()[0]?.t;
    for (const [code, key] of wanted) {
      const read = this.reads.get(code) ?? this.openRead(code, key);
      if (retry) read.lease.resume();
      if (first !== undefined) read.lease.cover(coverFrom(code, first));
    }
  }

  private openRead(code: string, key: SeriesKey): Read {
    const read: Read = {
      id: seriesKeyId(key),
      minute: isMinutePeriod(code),
      lease: leaseBars(this.source, key, () => {
        if (read.lease.unknownSymbol()) this.host.changed([]);
        else this.flush();
      }),
      sent: null,
      cut: null,
    };
    this.reads.set(code, read);
    return read;
  }

  private snapshot(read: Read): Snapshot | null {
    const history = read.lease.history();
    if (!history) return null;
    if (read.minute) return { bars: history.bars, current: null };
    const cursor = this.host.replayCursor();
    if (cursor === null) return { bars: history.bars, current: hasDisplayCurrent(history) ? history.current : null };
    const period = this.host.period();
    let count = firstAtOrAfter(history.bars, cursor);
    while (count > 0 && barWindow(period, history.bars[count - 1]!.t)[1] > cursor) count--;
    if (read.cut?.of !== history.bars || read.cut.bars.length !== count) read.cut = { of: history.bars, bars: history.bars.slice(0, count) };
    return { bars: read.cut.bars, current: null };
  }

  private syncIndex(state: Opened, name: FeedMaterial, symbol: SymbolCode, wanted: boolean, retry: boolean): void {
    const held = state.indexes.get(name);
    if (!wanted) {
      if (held) closeIndex(held);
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
      this.host.changed(null);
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
          this.host.changed(null);
        },
        olderFailed: () => {
          held.failed = true;
        },
        subError: () => {},
      },
      this.deps.socket,
    );
    const held: IndexFeed = { feed, history: null, failed: false, pages: 0, pause: undefined };
    feed.open(key);
    return held;
  }

  private coverIndex(held: IndexFeed): void {
    const left = this.host.bars()[0]?.t;
    const first = held.history?.bars[0];
    if (left === undefined || !first || held.failed || held.feed.filling || held.pause !== undefined) return;
    if (first.t <= left || held.history!.nextBefore === null) {
      held.pages = 0;
    } else if (held.pages < MAX_OLDER_PAGES) {
      held.pages++;
      held.feed.needOlder();
    } else {
      held.pages = 0;
      held.pause = setTimeout(() => {
        held.pause = undefined;
        this.coverIndex(held);
      }, OLDER_PAUSE_MS);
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
        this.host.changed(null);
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
        this.host.changed([code]);
        const left = this.host.bars()[0]?.t;
        if (left !== undefined && beforePeriodOf(code, left) < reach) this.syncFrame(state, code, false);
      },
      () => {
        if (!current()) return;
        state.frameAsked.delete(code);
        state.frameFailed.set(code, boundary);
        if (state.frames.delete(code)) this.host.changed([code]);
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
