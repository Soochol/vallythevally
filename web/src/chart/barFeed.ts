import { type BarsQuery, type SeriesKey, seriesKeyId } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { ApiRequestError } from "../api/http";
import { wallNow } from "../api/serverClock";
import { barEndsAt, sameBar, samePrices } from "../lib/barClose";
import { withHeldTraded } from "../lib/barTraded";
import { isIndexCode } from "../lib/symbol";
import type { MarketSocketLike, SubEvent } from "../feed/marketSocket";
import { FILL_PARTIAL_MS, MAX_FILL_PAGES, OLDER_PAGE_MAX, olderPageLimit } from "./olderCover";
import { type TradingHoursByDate, tradingHoursForTime } from "../lib/marketSession";
import { isRegularHoursBar } from "../lib/time";

/** 칸 하나가 지금 가진 봉. bars는 확정 봉(t 오름차순), current는 진행 중 구간의 봉. */
export interface History {
  bars: Bar[];
  current: Bar | null;
  nextBefore: UnixSeconds | null;
}

const regularBarsCache = new WeakMap<
  readonly Bar[],
  { readonly tradingHours: TradingHoursByDate | undefined; readonly periodMinutes: number; readonly bars: Bar[] }
>();

function regularBarsOf(bars: Bar[], tradingHours: TradingHoursByDate | undefined, periodMinutes: number): Bar[] {
  const cached = regularBarsCache.get(bars);
  if (cached && cached.tradingHours === tradingHours && cached.periodMinutes === periodMinutes) return cached.bars;
  const filtered = bars.filter((b) => isRegularHoursBar(b.t, periodMinutes, tradingHoursForTime(b.t, tradingHours)));
  const next = filtered.length === bars.length ? bars : filtered;
  regularBarsCache.set(bars, { tradingHours, periodMinutes, bars: next });
  return next;
}

export function filterRegularHistory(h: History, tradingHours?: TradingHoursByDate, periodMinutes = 1): History {
  const bars = regularBarsOf(h.bars, tradingHours, periodMinutes);
  const current =
    h.current && isRegularHoursBar(h.current.t, periodMinutes, tradingHoursForTime(h.current.t, tradingHours))
      ? h.current
      : null;
  if (bars === h.bars && current === h.current) return h;
  return {
    bars,
    current,
    nextBefore: h.nextBefore,
  };
}

export function historyFromLatest(page: BarsPage): History {
  return { bars: page.bars, current: page.current, nextBefore: page.nextBefore };
}

/**
 * 과거 페이지를 앞에 붙인다. 이미 가진 첫 봉보다 이른 봉만 받는다.
 * 이미 가진 봉과 같거나 늦은 t는 덮어쓰지 않는다(D1).
 */
export function prependOlder(h: History, page: Pick<BarsPage, "bars" | "nextBefore">): { history: History; added: number } {
  const older = barsBefore(page.bars, h.bars[0] ?? h.current);
  return {
    history: { bars: older.concat(h.bars), current: h.current, nextBefore: page.nextBefore },
    added: older.length,
  };
}

function barsBefore(bars: Bar[], first: Bar | null | undefined): Bar[] {
  return first ? bars.filter((b) => b.t < first.t) : bars;
}

const displayCache = new WeakMap<History, Bar[]>();

export function hasDisplayCurrent(h: History): boolean {
  if (!h.current) return false;
  const last = h.bars[h.bars.length - 1];
  return !last || h.current.t > last.t;
}

export function displayLength(h: History): number {
  return h.bars.length + (hasDisplayCurrent(h) ? 1 : 0);
}

export function displayBarAt(h: History, index: number): Bar | undefined {
  if (index < 0) return undefined;
  if (index < h.bars.length) return h.bars[index];
  if (index === h.bars.length && hasDisplayCurrent(h)) return h.current!;
  return undefined;
}

export function copyDisplayBars(h: History): Bar[] {
  return hasDisplayCurrent(h) ? h.bars.concat(h.current!) : h.bars.slice();
}

/** 차트에 넘길 봉 열: 확정 봉 뒤에 현재 봉. */
export function displayBars(h: History): Bar[] {
  if (!hasDisplayCurrent(h)) return h.bars;
  const cached = displayCache.get(h);
  if (cached) return cached;
  const next = h.bars.concat(h.current!);
  displayCache.set(h, next);
  return next;
}

function newestT(h: History): UnixSeconds | null {
  const last = h.bars[h.bars.length - 1];
  if (!last) return h.current?.t ?? null;
  return h.current && h.current.t > last.t ? h.current.t : last.t;
}

/** 가진 봉보다 이른 봉. Lightweight Charts의 `update()`는 이른 시각을 받으면 예외를 던진다. */
function isOlderThanHeld(h: History, b: Bar): boolean {
  const newest = newestT(h);
  return newest !== null && b.t < newest;
}

function leftOpenBy(h: History, b: Bar): Bar | null {
  return h.current !== null && hasDisplayCurrent(h) && h.current.t < b.t ? h.current : null;
}

const isNewestClosed = (h: History, b: Bar): boolean => h.bars[h.bars.length - 1]?.t === b.t;

function replaceLast(bars: Bar[], b: Bar): Bar[] {
  const next = bars.slice();
  next[next.length - 1] = b;
  return next;
}

function withLive(h: History, b: Bar): History {
  const last = h.bars[h.bars.length - 1];
  if (last?.t === b.t) return { ...h, bars: replaceLast(h.bars, b), current: h.current && h.current.t <= b.t ? null : h.current };
  return { ...h, current: b };
}

function withConfirmed(h: History, b: Bar): History {
  const last = h.bars[h.bars.length - 1];
  const bars = last?.t === b.t ? replaceLast(h.bars, b) : h.bars.concat(b);
  return { ...h, bars, current: h.current && h.current.t <= b.t ? null : h.current };
}

const SETTLE_PAGE_BARS = 10;

export type FetchedPage = BarsPage & { readonly seeking?: boolean };

export type FetchPage = (q: BarsQuery, signal: AbortSignal) => Promise<FetchedPage>;

export interface FeedListener {
  /** 새 세대의 최신 페이지가 왔다. */
  reset(history: History): void;
  /** 과거 페이지를 앞에 붙였다. added는 실제로 붙은 봉 수. */
  prepended(history: History, added: number, more?: boolean): void;
  /** 최신 페이지를 받지 못했다. */
  failed(error: ApiRequestError): void;
  /** 과거 페이지를 받지 못했다. 가진 봉은 그대로다. `retryOlder`나 다시 열기 전까지 과거 페이지를 받지 않는다. */
  olderFailed(error: ApiRequestError): void;
  olderLoading?(): void;
  reloadCoverFrom?(): UnixSeconds | null;
  /** 실시간으로 현재 봉이 바뀌었다. bar의 t는 가진 봉의 마지막 t보다 이르지 않다. */
  live(history: History, bar: Bar): void;
  confirmed(history: History, bar: Bar): void;
  closing?(bar: Bar): void;
  closed?(history: History, bar: Bar): void;
  /** 구독이 거절되었다. 나중에 `subscribed`가 오면 null로 다시 부른다. */
  subError(code: SubErrorCode | null): void;
}

type StreamMessage = Extract<SubEvent, { seq: number }>;

interface OlderFill {
  wanted: number;
  bars: Bar[];
  nextBefore: UnixSeconds;
  pages: number;
  partial: ReturnType<typeof setTimeout> | null;
}

/**
 * 칸 하나의 봉 받기. 종목·거래소·봉 주기를 열 때마다 세대를 올리고, 이전 세대의 응답은 버린다(D1).
 * 과거 페이지는 한 번에 하나만 받는다. 실패하면 스크롤로 다시 보내지 않는다.
 * HTTP와 WebSocket은 다른 연결이라 페이지보다 옛 메시지가 페이지 뒤에 올 수 있다.
 */
export class BarFeed {
  private generation = 0;
  private key: SeriesKey | null = null;
  private history: History | null = null;
  private buffer: StreamMessage[] | null = null;
  private seqFloor: number | null = null;
  private unsubscribe: (() => void) | null = null;
  private fill: OlderFill | null = null;
  private olderFailed = false;
  private abort = new AbortController();
  private readonly olderWaiters = new Set<(failed: boolean) => void>();
  private openedKeyId: string | null = null;
  private openedAtMs = 0;
  private readonly awaited = new Set<UnixSeconds>();
  private readonly fired = new Set<UnixSeconds>();

  constructor(
    private readonly fetchPage: FetchPage,
    private readonly listener: FeedListener,
    private readonly socket?: Pick<MarketSocketLike, "subscribe">,
  ) {}

  open(key: SeriesKey): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.key = key;
    const keyId = seriesKeyId(key);
    if (keyId !== this.openedKeyId) this.fired.clear();
    this.openedKeyId = keyId;
    this.reload();
  }

  /** 같은 봉 열을 처음부터 다시 받는다. 구독은 그대로 둔다. */
  reload(): void {
    this.openedAtMs = wallNow();
    this.awaited.clear();
    this.refetch();
  }

  private refetch(): void {
    const key = this.key;
    if (!key) return;
    this.abort.abort();
    this.abort = new AbortController();
    const gen = ++this.generation;
    this.dropFill();
    this.settleOlder([...this.olderWaiters], false);
    this.history = null;
    this.buffer = [];
    this.seqFloor = null;
    this.olderFailed = false;
    if (this.socket && !this.unsubscribe) this.unsubscribe = this.socket.subscribe(key, (m) => this.onSocket(m));
    this.fetchLatestCovering(key, gen, this.abort.signal).then(
      (page) => {
        if (gen !== this.generation) return;
        const buffered = this.buffer ?? [];
        this.buffer = null;
        this.history = historyFromLatest(page);
        this.seqFloor = page.seq;
        this.listener.reset(this.history);
        this.closeAwaitedIn(page.bars, gen);
        if (gen !== this.generation) return;
        for (const m of buffered) {
          this.applyStream(m);
          if (gen !== this.generation) return;
        }
      },
      (e: unknown) => {
        if (gen !== this.generation) return;
        this.buffer = null;
        this.listener.failed(e instanceof ApiRequestError ? e : new ApiRequestError("internal", String(e)));
      },
    );
  }

  private async fetchLatestCovering(key: SeriesKey, gen: number, signal: AbortSignal): Promise<FetchedPage> {
    let page = await this.fetchPage(key, signal);
    for (let pages = 0; pages < MAX_FILL_PAGES && gen === this.generation; pages++) {
      const coverFrom = this.listener.reloadCoverFrom?.() ?? null;
      const first = page.bars[0];
      if (coverFrom === null || !first || first.t <= coverFrom || page.nextBefore === null) break;
      const older = await this.fetchPage({ ...key, before: page.nextBefore, limit: OLDER_PAGE_MAX }, signal);
      const bars = barsBefore(older.bars, first);
      if (bars.length === 0 && older.nextBefore === page.nextBefore) break;
      page = { ...page, bars: bars.concat(page.bars), nextBefore: older.nextBefore };
    }
    return page;
  }

  get filling(): boolean {
    return this.fill !== null;
  }

  /** 왼쪽 끝이 가까워졌다. 받을 수 있으면 과거 페이지 하나를 받는다. */
  needOlder(): void {
    this.fillOlder(1);
  }

  fillOlder(need: number): void {
    if (need <= 0) return;
    if (this.fill) {
      this.fill.wanted = Math.max(this.fill.wanted, need);
      return;
    }
    const { key, history } = this;
    if (!key || !history || history.nextBefore === null || this.olderFailed) return;
    const fill: OlderFill = { wanted: need, bars: [], nextBefore: history.nextBefore, pages: 0, partial: null };
    this.fill = fill;
    this.listener.olderLoading?.();
    this.fetchOlder(key, fill);
  }

  /** 실패한 과거 페이지를 다시 받는다(`다시 시도`). */
  retryOlder(): void {
    this.olderFailed = false;
    this.needOlder();
  }

  olderUntil(reached: (history: History) => boolean): Promise<"reached" | "exhausted" | "failed" | "stale"> {
    return new Promise((resolve) => {
      const gen = this.generation;
      let requested = false;
      const step = (failed: boolean): void => {
        const h = this.history;
        if (gen !== this.generation || !h) return resolve("stale");
        if (requested && (failed || this.olderFailed)) return resolve("failed");
        if (reached(h)) return resolve("reached");
        if (h.nextBefore === null) return resolve("exhausted");
        if (!requested) {
          requested = true;
          this.olderFailed = false;
        }
        this.olderWaiters.add(step);
        this.needOlder();
      };
      step(false);
    });
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.generation++;
    this.dropFill();
    this.settleOlder([...this.olderWaiters], false);
    this.key = null;
    this.history = null;
    this.buffer = null;
    this.olderFailed = false;
    this.awaited.clear();
    this.abort.abort();
  }

  private fetchOlder(key: SeriesKey, fill: OlderFill): void {
    if (this.fill !== fill) return;
    const limit = olderPageLimit(fill.wanted - fill.bars.length);
    this.fetchPage({ ...key, before: fill.nextBefore, limit }, this.abort.signal).then(
      (page) => {
        if (this.fill !== fill || !this.history) return;
        const older = barsBefore(page.bars, fill.bars[0] ?? this.history.bars[0] ?? this.history.current);
        const stalled = older.length === 0 && page.nextBefore === fill.nextBefore;
        const nextBefore = stalled && !page.seeking ? null : page.nextBefore;
        fill.bars = older.concat(fill.bars);
        fill.pages++;
        if (nextBefore !== null) fill.nextBefore = nextBefore;
        if (stalled || nextBefore === null || fill.pages >= MAX_FILL_PAGES || fill.bars.length >= fill.wanted) {
          this.dropFill();
          this.settleOlderAfter(() => this.deliver(fill, nextBefore, false));
          return;
        }
        fill.partial ??= setTimeout(() => this.deliverPartial(fill), FILL_PARTIAL_MS);
        this.fetchOlder(key, fill);
      },
      (e: unknown) => {
        if (this.fill !== fill) return;
        this.dropFill();
        this.olderFailed = true;
        this.settleOlderAfter(() => {
          const gen = this.generation;
          if (fill.bars.length > 0) this.deliver(fill, fill.nextBefore, false);
          if (gen !== this.generation || this.fill !== null || !this.olderFailed) return;
          this.listener.olderFailed(e instanceof ApiRequestError ? e : new ApiRequestError("internal", String(e)));
        }, true);
      },
    );
  }

  private deliverPartial(fill: OlderFill): void {
    if (this.fill !== fill || fill.bars.length === 0) return;
    this.settleOlderAfter(() => this.deliver(fill, fill.nextBefore, true));
  }

  private deliver(fill: OlderFill, nextBefore: UnixSeconds | null, more: boolean): void {
    if (!this.history) return;
    const { history, added } = prependOlder(this.history, { bars: fill.bars, nextBefore });
    this.history = history;
    fill.wanted = Math.max(0, fill.wanted - fill.bars.length);
    fill.bars = [];
    this.listener.prepended(history, added, more);
  }

  private dropFill(): void {
    if (this.fill?.partial != null) clearTimeout(this.fill.partial);
    this.fill = null;
  }

  private settleOlderAfter(notify: () => void, failed = false): void {
    const waiters = [...this.olderWaiters];
    notify();
    this.settleOlder(waiters, failed);
  }

  private settleOlder(waiters: readonly ((failed: boolean) => void)[], failed: boolean): void {
    for (const step of waiters) {
      if (!this.olderWaiters.delete(step)) continue;
      step(failed);
    }
  }

  private onSocket(m: SubEvent): void {
    switch (m.type) {
      case "resync":
        return this.reload();
      case "sub_error":
        return this.listener.subError(m.code);
      case "subscribed":
        this.listener.subError(null);
        return this.receive(m);
      case "bar":
      case "confirmed":
      case "reload":
        return this.receive(m);
      default: {
        const _exhaustive: never = m;
        return _exhaustive;
      }
    }
  }

  private receive(m: StreamMessage): void {
    if (this.buffer) this.buffer.push(m);
    else if (this.history) this.applyStream(m);
  }

  private applyStream(m: StreamMessage): void {
    const h = this.history;
    if (!h) return;
    if (this.seqFloor !== null && m.seq <= this.seqFloor) return;
    switch (m.type) {
      case "reload":
        return m.reason === "replaced" ? this.refetch() : this.reload();
      case "subscribed":
        if (m.current) this.applyLive(h, m.current);
        return;
      case "bar":
        return this.applyLive(h, m.bar);
      case "confirmed":
        return this.applyConfirmed(h, m.bar, m.incomplete !== true);
      default: {
        const _exhaustive: never = m;
        return _exhaustive;
      }
    }
  }

  private keptTraded(h: History, b: Bar): Bar {
    if (!this.key || !isIndexCode(this.key.symbol)) return b;
    return withHeldTraded(h.current?.t === b.t ? h.current : h.bars.findLast((bar) => bar.t === b.t), b);
  }

  private applyConfirmed(h: History, incoming: Bar, complete: boolean): void {
    const b = this.keptTraded(h, incoming);
    const held = h.bars.findLast((bar) => bar.t === b.t);
    if (isOlderThanHeld(h, b) && !isNewestClosed(h, b)) {
      if (!complete || !this.awaited.has(b.t)) return;
      if (held && samePrices(held, b)) return this.noteEnded(held, true);
      return this.refetch();
    }
    const gen = this.generation;
    if (!held || !sameBar(held, b)) {
      this.history = withConfirmed(h, b);
      this.listener.confirmed(this.history, b);
      if (gen !== this.generation) return;
    }
    this.noteEnded(b, complete);
  }

  private closeAwaitedIn(bars: readonly Bar[], gen: number): void {
    for (const t of [...this.awaited]) {
      const bar = bars.findLast((held) => held.t === t);
      if (bar) this.noteEnded(bar, true);
      if (gen !== this.generation) return;
    }
  }

  private noteEnded(bar: Bar, complete: boolean): void {
    const { key, generation: gen } = this;
    if (!key || !this.history || this.fired.has(bar.t) || barEndsAt(bar.t, key.period) * 1000 <= this.openedAtMs) return;
    if (!this.awaited.has(bar.t)) {
      this.awaited.add(bar.t);
      this.listener.closing?.(bar);
      if (gen !== this.generation) return;
    }
    if (!complete) return;
    this.awaited.delete(bar.t);
    this.fired.add(bar.t);
    this.listener.closed?.(this.history, bar);
  }

  private applyLive(h: History, incoming: Bar): void {
    if (isOlderThanHeld(h, incoming)) return;
    const b = this.keptTraded(h, incoming);
    const left = leftOpenBy(h, b);
    if (left === null) {
      this.history = withLive(h, b);
      this.listener.live(this.history, b);
      return;
    }
    const gen = this.generation;
    const kept = withConfirmed(h, left);
    this.history = kept;
    this.listener.confirmed(kept, left);
    if (gen !== this.generation) return;
    this.noteEnded(left, false);
    if (gen !== this.generation) return;
    this.history = withLive(kept, b);
    this.listener.live(this.history, b);
    if (gen === this.generation) this.settleLeft(left);
  }

  private settleLeft(left: Bar): void {
    const { key, generation: gen } = this;
    if (!key) return;
    this.fetchPage({ ...key, limit: SETTLE_PAGE_BARS }, this.abort.signal).then(
      (page) => {
        const h = this.history;
        if (gen !== this.generation || !h) return;
        const settled = page.bars.find((bar) => bar.t === left.t);
        if (!settled) return;
        const held = new Set(displayBars(h).map((bar) => bar.t));
        const missed = page.bars.some((bar) => bar.t > left.t && isOlderThanHeld(h, bar) && !held.has(bar.t));
        if (missed || !isNewestClosed(h, settled)) return this.reload();
        if (!sameBar(h.bars[h.bars.length - 1]!, settled)) {
          this.history = withConfirmed(h, settled);
          this.listener.confirmed(this.history, settled);
          if (gen !== this.generation) return;
        }
        this.noteEnded(settled, true);
      },
      () => {},
    );
  }
}
