import type { MicroSeriesState } from "../../api/generated/MicroSeriesState";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { MicroRange } from "../../api/microSeries";
import { withReadRetry } from "../../api/retry";
import { DAY_SECONDS, KST_OFFSET_SECONDS, kstBucketStartSec } from "../../lib/kst";
import { minutePeriodMinutes } from "../../lib/symbol";
import { microRangeDays } from "../../session/sharedLimits";
import { kstDateOf } from "../barJump";
import { type DateRange, dateInRange, expandRange, mergeRanges, missingFromRanges, rangesContain } from "../quotes/coverage";

export type MicroFeedState = "loading" | MicroSeriesState | "unsupported" | "failed";

export interface MicroTarget {
  readonly symbol: SymbolCode;
  readonly period: Period;
}

interface Timed {
  readonly t: UnixSeconds;
}

interface MicroPage<Point> {
  readonly points: readonly Point[];
  readonly state: MicroSeriesState;
}

export interface MicroSource<Point extends Timed, Row extends Timed, Page extends MicroPage<Point>> {
  readonly fetch: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<Page>;
  readonly apply: (points: Map<UnixSeconds, Point>, row: Row, period: Period) => Point | null;
  readonly changed: (from: UnixSeconds | null) => void;
  readonly missing?: (need: DateRange, have: readonly DateRange[], period: Period) => DateRange[];
  readonly onReset?: () => void;
  readonly onFetchStarted?: (range: DateRange) => void;
  readonly onPageMerged?: (page: Page, range: DateRange, period: Period, points: ReadonlyMap<UnixSeconds, Point>) => void;
  readonly onFetchFailed?: () => void;
}

const SESSION_CLOSE_SEC = 20 * 3600;
const CLOSE_GRACE_SEC = 10;
const MAX_PENDING_LIVE = 4_000;

export function bucketStartSec(unixSec: UnixSeconds, period: Period): UnixSeconds | null {
  const minutes = minutePeriodMinutes(period);
  if (minutes === null) return null;
  const kstTod = (((unixSec + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  const effectiveSec = kstTod >= SESSION_CLOSE_SEC && kstTod < SESSION_CLOSE_SEC + CLOSE_GRACE_SEC
    ? unixSec - (kstTod - SESSION_CLOSE_SEC) - 1
    : unixSec;
  return kstBucketStartSec(effectiveSec, minutes);
}

function kstDayStartSec(date: string): UnixSeconds {
  return Date.parse(`${date}T00:00:00+09:00`) / 1000;
}

function kstDayEndSec(date: string): UnixSeconds {
  return kstDayStartSec(date) + DAY_SECONDS - 1;
}

function targetKey(target: MicroTarget): string {
  return `${target.symbol}:${target.period}`;
}

export function sameTarget(a: MicroTarget | null, b: MicroTarget | null): boolean {
  return (a === null ? null : targetKey(a)) === (b === null ? null : targetKey(b));
}

export class MicroSeries<Point extends Timed, Row extends Timed, Page extends MicroPage<Point>> {
  private readonly pointsByTime = new Map<UnixSeconds, Point>();
  private key: string | null = null;
  private feedState: MicroFeedState = "loading";
  private rev = 0;
  private have: DateRange[] = [];
  private need: DateRange | null = null;
  private latestT: UnixSeconds | null = null;
  private latestRegularT: UnixSeconds | null = null;
  private pending: Row[] = [];
  private fetchFailed = false;
  private abort: AbortController | null = null;

  constructor(
    private readonly source: MicroSource<Point, Row, Page>,
    private readonly isRegular: (t: UnixSeconds) => boolean,
  ) {}

  get active(): boolean {
    return this.key !== null;
  }

  get state(): MicroFeedState {
    return this.feedState;
  }

  get points(): ReadonlyMap<UnixSeconds, Point> {
    return this.pointsByTime;
  }

  get revision(): number {
    return this.rev;
  }

  get hasCoverage(): boolean {
    return this.have.length > 0;
  }

  liveLatestT(regularOnly: boolean): UnixSeconds | null {
    return regularOnly ? this.latestRegularT : this.latestT;
  }

  isFetchingDay(day: string): boolean {
    return this.abort !== null && !rangesContain(this.have, day);
  }

  sync(wanted: boolean, target: MicroTarget | null): void {
    if (!wanted) {
      if (this.key !== null || this.pointsByTime.size > 0) this.reset(null, "loading");
      return;
    }
    const key = target === null ? null : targetKey(target);
    if (key === this.key && (key !== null || this.feedState === "unsupported")) return;
    this.reset(key, key === null ? "unsupported" : "loading");
    this.source.changed(null);
  }

  restart(): void {
    if (this.key !== null) this.reset(this.key, "loading");
  }

  dispose(): void {
    this.reset(null, "loading");
  }

  forgetLive(): void {
    this.latestT = null;
    this.latestRegularT = null;
    this.pending = [];
    this.rev++;
  }

  cover(target: MicroTarget, need: DateRange): void {
    if (this.key === null) return;
    this.need = expandRange(this.need, need);
    this.pump(target);
  }

  keepUntilFetched(row: Row, day: string): void {
    if (this.fetchFailed || rangesContain(this.have, day) || this.pending.length >= MAX_PENDING_LIVE) return;
    this.pending.push(row);
  }

  applyLive(row: Row, period: Period, isRegular: boolean): Point | null {
    const updated = this.source.apply(this.pointsByTime, row, period);
    if (updated === null) return null;
    this.feedState = "ready";
    this.recordLatest(updated.t, isRegular);
    this.rev++;
    return updated;
  }

  private reset(key: string | null, state: MicroFeedState): void {
    this.abort?.abort();
    this.abort = null;
    this.fetchFailed = false;
    this.key = key;
    this.feedState = state;
    this.pointsByTime.clear();
    this.have = [];
    this.need = null;
    this.latestT = null;
    this.latestRegularT = null;
    this.pending = [];
    this.rev++;
    this.source.onReset?.();
  }

  private recordLatest(t: UnixSeconds, isRegular: boolean): void {
    if (this.latestT === null || t > this.latestT) this.latestT = t;
    if (isRegular && (this.latestRegularT === null || t > this.latestRegularT)) this.latestRegularT = t;
  }

  private pump(target: MicroTarget): void {
    if (this.key === null || this.abort !== null || this.need === null) return;
    const range = (this.source.missing?.(this.need, this.have, target.period) ?? missingFromRanges(this.need, this.have, microRangeDays()))[0];
    if (range === undefined) return;
    const abort = new AbortController();
    this.abort = abort;
    this.source.onFetchStarted?.(range);
    withReadRetry(
      (signal) => this.source.fetch(target.symbol, target.period, { from: kstDayStartSec(range.from), to: kstDayEndSec(range.to) }, signal ?? abort.signal),
      abort.signal,
    ).then(
      (page) => {
        if (this.abort !== abort) return;
        this.abort = null;
        this.merge(page, range, target.period);
        if (this.pointsByTime.size > 0 || (page.state !== "disabled" && page.state !== "not_collected")) this.pump(target);
      },
      () => {
        if (this.abort !== abort) return;
        this.abort = null;
        this.fail();
      },
    );
  }

  private merge(page: Page, range: DateRange, period: Period): void {
    this.have = mergeRanges(this.have, range);
    const replayed: Row[] = [];
    const kept: Row[] = [];
    for (const row of this.pending) {
      const bucketT = bucketStartSec(row.t, period);
      (bucketT !== null && dateInRange(kstDateOf(bucketT), range) ? replayed : kept).push(row);
    }
    this.pending = kept;
    for (const t of [...this.pointsByTime.keys()]) {
      if (dateInRange(kstDateOf(t), range)) this.pointsByTime.delete(t);
    }
    for (const point of page.points) this.pointsByTime.set(point.t, point);
    this.source.onPageMerged?.(page, range, period, this.pointsByTime);
    for (const row of replayed) {
      const updated = this.source.apply(this.pointsByTime, row, period);
      if (updated !== null) this.recordLatest(updated.t, this.isRegular(row.t));
    }
    this.feedState = this.pointsByTime.size > 0 ? "ready" : page.state;
    this.rev++;
    this.source.changed(null);
  }

  private fail(): void {
    this.fetchFailed = true;
    this.pending = [];
    this.source.onFetchFailed?.();
    if (this.pointsByTime.size > 0 || this.feedState !== "loading") return;
    this.feedState = "failed";
    this.rev++;
    this.source.changed(null);
  }
}
