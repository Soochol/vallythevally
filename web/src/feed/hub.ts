import type { FeedBody } from "../api/generated/contract/FeedBody";
import type { FeedChannel } from "../api/generated/contract/FeedChannel";
import type { FeedClientMessage } from "../api/generated/contract/FeedClientMessage";
import type { FeedCloseReason } from "../api/generated/contract/FeedCloseReason";
import type { FeedRejectReason } from "../api/generated/contract/FeedRejectReason";
import type { FeedServerMessage } from "../api/generated/contract/FeedServerMessage";
import type { IndexState } from "../api/generated/contract/IndexState";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import type { MinuteBars } from "../api/generated/contract/MinuteBars";
import type { ProgramRow } from "../api/generated/contract/ProgramRow";
import type { TradePrint } from "../api/generated/contract/TradePrint";
import type { ViFrame } from "../api/generated/contract/ViFrame";
import type { ViRow } from "../api/generated/contract/ViRow";
import type { WhaleFrame } from "../api/generated/contract/WhaleFrame";
import { kstDay } from "../lib/kst";
import { decodeFeedFrame, MAX_MINUTE_BARS, UnknownFrameVersionError } from "./frame";
import { CONNECTION_LIMIT_CLOSE_CODE, CONNECTION_LIMIT_RETRY_MS, keptWhileHidden, type HubEvent, type HubFrame, type HubFrameKind, type HubLinkState, type QuoteTier, RECENT_PRINTS, RECENT_PROGRAM_ROWS, RECONNECT_DELAYS_MS, SOCKET_OPEN_WAIT_MS, spreadDelay, SYMBOL_LIMIT_WAIT_MS, type StreamId, type StreamRef, TAB_SILENCE_MS, type TabMessage, TICKET_WAIT_MS, type TicketHolder, type TicketReply, type WorkerMessage, streamId } from "./protocol";
import { mergeWhaleFrame } from "./whale";

export interface TabPort {
  post(message: WorkerMessage): void;
}

export interface HubSocket {
  send(text: string): void;
  close(): void;
}

export interface HubSocketEvents {
  open(): void;
  text(text: string): void;
  binary(data: ArrayBuffer): void;
  close(code?: number, reason?: string): void;
}

export interface HubDeps {
  connect(url: string, on: HubSocketEvents): HubSocket;
  now(): number;
  later(run: () => void, ms: number): () => void;
  random(): number;
}

interface Tab {
  visible: boolean;
  wants: Map<StreamId, StreamRef>;
  tiers: Map<StreamId, QuoteTier>;
  kept: ReadonlySet<StreamId>;
  delivered: Map<StreamId, Cursor>;
  limitNotified: Set<StreamId>;
  seenAt: number;
}

interface Cursor {
  readonly epoch: number;
  readonly sequence: number;
}

interface Upstream {
  readonly ref: StreamRef;
  watchers: number;
  sent: boolean;
  held: boolean;
  epoch: number | null;
  rejected: FeedRejectReason | null;
  cursor: Cursor | null;
  cache: StreamCache | null;
  symbolId: number | null;
}

type Link =
  | { readonly kind: "idle" }
  | { readonly kind: "waiting_ticket"; readonly from: TabPort; readonly cancel: () => void }
  | { readonly kind: "backoff"; readonly cancel: () => void; readonly reason?: FeedCloseReason }
  | { readonly kind: "socket"; readonly socket: HubSocket; readonly holder: TicketHolder; phase: "connecting" | "awaiting_limit" | "open" };

export const ACCOUNT_SYMBOL_QUOTA = 100;
const HIDDEN_QUOTA_OFFSET = 100;

export const QUOTE_TIER_PRIORITY: Readonly<Record<QuoteTier, number>> = {
  watch: 4,
  heatmap: 5,
};

export const CHANNEL_QUOTA_PRIORITY: Readonly<Record<FeedChannel, number | null>> = {
  book: 0,
  bars: 1,
  trades: 2,
  program: 3,
  brokers: 3,
  after_hours: 3,
  quote: QUOTE_TIER_PRIORITY.watch,
  expected: QUOTE_TIER_PRIORITY.watch,
  index: null,
  vi: null,
  whales: null,
};

function sameTiers(a: ReadonlyMap<StreamId, QuoteTier>, b: ReadonlyMap<StreamId, QuoteTier>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, tier] of a) if (b.get(id) !== tier) return false;
  return true;
}

const receives = (tab: Pick<Tab, "visible" | "kept">, id: StreamId, ref: StreamRef): boolean => tab.visible || keptWhileHidden(ref.channel) || tab.kept.has(id);

function activeWants(tab: Pick<Tab, "visible" | "wants" | "kept">): Map<StreamId, StreamRef> {
  return new Map([...tab.wants].filter(([id, ref]) => receives(tab, id, ref)));
}

function tabWatches(tab: Tab, id: StreamId): boolean {
  const ref = tab.wants.get(id);
  return ref !== undefined && receives(tab, id, ref);
}

const wireKey = (channel: string, venue: string, symbolId: number) => `${channel}|${venue}|#${symbolId}`;

const sameCursor = (a: Cursor | undefined, b: Cursor): boolean => a !== undefined && a.epoch === b.epoch && a.sequence === b.sequence;

function cachedFrame(stream: Upstream, kind: "snapshot" | "cache"): HubFrame | null {
  if (!stream.cache || !stream.cursor || stream.symbolId === null) return null;
  const body = stream.cache.materialize();
  if (body === null) return null;
  return { kind, venue: stream.ref.venue, symbol: stream.symbolId, sequence: stream.cursor.sequence, body };
}

export class RingCache<T> {
  private readonly buffer: (T | undefined)[];
  private head = 0;
  private count = 0;

  constructor(readonly capacity: number) {
    this.buffer = new Array<T | undefined>(capacity);
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
  }

  push(item: T): void {
    if (this.capacity === 0) return;
    if (this.count < this.capacity) {
      this.buffer[(this.head + this.count) % this.capacity] = item;
      this.count += 1;
    } else {
      this.buffer[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  pushMany(items: readonly T[]): void {
    if (items.length >= this.capacity) {
      this.clear();
      const start = items.length - this.capacity;
      for (let i = start; i < items.length; i++) this.push(items[i]!);
      return;
    }
    for (let i = 0; i < items.length; i++) this.push(items[i]!);
  }

  toArray(): T[] {
    const out = new Array<T>(this.count);
    for (let i = 0; i < this.count; i++) {
      out[i] = this.buffer[(this.head + i) % this.capacity]!;
    }
    return out;
  }
}

function upsertMinuteBar(bars: MinuteBar[], incoming: MinuteBar): void {
  const len = bars.length;
  if (len === 0) {
    bars.push(incoming);
    return;
  }
  const last = bars[len - 1]!;
  if (incoming.startMs === last.startMs) {
    bars[len - 1] = incoming;
    return;
  }
  if (incoming.startMs > last.startMs) {
    bars.push(incoming);
    if (bars.length > MAX_MINUTE_BARS) bars.shift();
    return;
  }
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid]!.startMs < incoming.startMs) lo = mid + 1;
    else hi = mid;
  }
  if (lo < len && bars[lo]!.startMs === incoming.startMs) {
    bars[lo] = incoming;
  } else {
    bars.splice(lo, 0, incoming);
    if (bars.length > MAX_MINUTE_BARS) bars.shift();
  }
}

function applyBarsCache(existing: MinuteBars | null, reset: boolean, delta: MinuteBars): MinuteBars {
  if (reset || existing === null || existing.coveredFromMs !== delta.coveredFromMs) {
    const bars: MinuteBar[] = [];
    for (const bar of delta.bars) upsertMinuteBar(bars, bar);
    return { coveredFromMs: delta.coveredFromMs, bars };
  }
  for (const bar of delta.bars) upsertMinuteBar(existing.bars, bar);
  return existing;
}

function nextBars(cache: MinuteBars, delta: MinuteBars): MinuteBars {
  const kept = cache.coveredFromMs === delta.coveredFromMs ? cache.bars : [];
  const bars = kept.slice();
  for (const bar of delta.bars) upsertMinuteBar(bars, bar);
  return { coveredFromMs: delta.coveredFromMs, bars };
}

function nextVi(cache: ViFrame | null, incoming: ViFrame): ViFrame {
  const byKey = new Map<string, ViRow>();
  if (!incoming.reset && cache !== null) {
    for (const row of cache.rows) byKey.set(`${row.code}|${row.market}`, row);
  }
  for (const row of incoming.rows) byKey.set(`${row.code}|${row.market}`, row);
  return { reset: true, rows: [...byKey.values()] };
}

export function indexBaseCenti(state: IndexState, fallbackBaseCenti?: number): number | null {
  const base = state.changeCenti !== null ? state.levelCenti - state.changeCenti : fallbackBaseCenti;
  return base !== undefined && base > 0 ? base : null;
}

function nextIndex(cache: IndexState | null, kind: HubFrameKind, incoming: IndexState): IndexState {
  if (kind !== "delta" || cache === null || incoming.changeCenti !== null) return incoming;
  if (kstDay(Math.floor(cache.atMs / 1000)) !== kstDay(Math.floor(incoming.atMs / 1000))) return incoming;
  const baseCenti = indexBaseCenti(cache);
  return baseCenti === null ? incoming : { ...incoming, changeCenti: incoming.levelCenti - baseCenti };
}

type StoredStreamState =
  | { readonly channel: "trades"; readonly ring: RingCache<TradePrint> }
  | { readonly channel: "program"; readonly ring: RingCache<ProgramRow> }
  | { readonly channel: "bars"; data: MinuteBars }
  | { readonly channel: "vi"; readonly rows: Map<string, ViRow> }
  | { readonly channel: "whales"; data: WhaleFrame }
  | { readonly channel: "single"; body: FeedBody };

export class StreamCache {
  private state: StoredStreamState | null = null;

  apply(frame: { kind: HubFrameKind; body: FeedBody }): void {
    const { body } = frame;
    const reset = frame.kind !== "delta";
    switch (body.channel) {
      case "trades": {
        let state = this.state?.channel === "trades" ? this.state : null;
        if (state === null) {
          state = { channel: "trades", ring: new RingCache<TradePrint>(RECENT_PRINTS) };
          this.state = state;
        } else if (reset) {
          state.ring.clear();
        }
        state.ring.pushMany(body.data);
        return;
      }
      case "program": {
        let state = this.state?.channel === "program" ? this.state : null;
        if (state === null) {
          state = { channel: "program", ring: new RingCache<ProgramRow>(RECENT_PROGRAM_ROWS) };
          this.state = state;
        } else if (reset) {
          state.ring.clear();
        }
        state.ring.pushMany(body.data);
        return;
      }
      case "bars": {
        const current = this.state?.channel === "bars" ? this.state.data : null;
        this.state = { channel: "bars", data: applyBarsCache(current, reset, body.data) };
        return;
      }
      case "vi": {
        let state = this.state?.channel === "vi" ? this.state : null;
        if (state === null) {
          state = { channel: "vi", rows: new Map<string, ViRow>() };
          this.state = state;
        } else if (body.data.reset) {
          state.rows.clear();
        }
        for (const row of body.data.rows) state.rows.set(`${row.code}|${row.market}`, row);
        return;
      }
      case "whales": {
        const current = this.state?.channel === "whales" ? this.state.data : null;
        this.state = { channel: "whales", data: mergeWhaleFrame(current, body.data) };
        return;
      }
      case "index": {
        const current = this.state?.channel === "single" && this.state.body.channel === "index" ? this.state.body.data : null;
        this.state = { channel: "single", body: { channel: "index", data: nextIndex(current, frame.kind, body.data) } };
        return;
      }
      case "book":
      case "quote":
      case "brokers":
      case "after_hours":
      case "expected":
        this.state = { channel: "single", body };
        return;
      default: {
        const exhaustive: never = body;
        return exhaustive;
      }
    }
  }

  materialize(): FeedBody | null {
    const state = this.state;
    if (state === null) return null;
    switch (state.channel) {
      case "trades":
        return { channel: "trades", data: state.ring.toArray() };
      case "program":
        return { channel: "program", data: state.ring.toArray() };
      case "bars":
        return { channel: "bars", data: { coveredFromMs: state.data.coveredFromMs, bars: state.data.bars.slice() } };
      case "vi":
        return { channel: "vi", data: { reset: true, rows: [...state.rows.values()] } };
      case "whales":
        return { channel: "whales", data: state.data };
      case "single":
        return state.body;
    }
  }
}

export function nextFeedCache(cache: FeedBody | null, frame: { kind: HubFrameKind; body: FeedBody }): FeedBody {
  const { body } = frame;
  const reset = frame.kind !== "delta";
  switch (body.channel) {
    case "vi":
      return { channel: "vi", data: nextVi(cache?.channel === "vi" ? cache.data : null, body.data) };
    case "whales":
      return { channel: "whales", data: mergeWhaleFrame(cache?.channel === "whales" ? cache.data : null, body.data) };
    case "trades":
      if (reset || cache?.channel !== "trades") return { channel: "trades", data: body.data.slice(-RECENT_PRINTS) };
      return { channel: "trades", data: [...cache.data, ...body.data].slice(-RECENT_PRINTS) };
    case "program":
      if (reset || cache?.channel !== "program") return { channel: "program", data: body.data.slice(-RECENT_PROGRAM_ROWS) };
      return { channel: "program", data: [...cache.data, ...body.data].slice(-RECENT_PROGRAM_ROWS) };
    case "bars":
      if (reset || cache?.channel !== "bars") return body;
      return { channel: "bars", data: nextBars(cache.data, body.data) };
    case "index":
      return { channel: "index", data: nextIndex(cache?.channel === "index" ? cache.data : null, frame.kind, body.data) };
    case "book":
    case "quote":
    case "brokers":
    case "after_hours":
    case "expected":
      return body;
    default: {
      const exhaustive: never = body;
      return exhaustive;
    }
  }
}

const refusedOutsideQuota = (reason: FeedRejectReason | null): boolean => reason !== null && reason !== "subscription_limit";

export class FeedHub {
  private readonly tabs = new Map<TabPort, Tab>();
  private readonly streams = new Map<StreamId, Upstream>();
  private readonly bySymbolId = new Map<string, StreamId>();
  private link: Link = { kind: "idle" };
  private lost = false;
  private attempt = 0;
  private closingReason: FeedCloseReason | null = null;
  private outdated = false;
  private announcedLimit: number | null = null;

  constructor(private readonly deps: HubDeps) {}

  receive(port: TabPort, message: TabMessage): void {
    switch (message.type) {
      case "state":
        this.applyState(port, message.visible, message.wants, message.tiers, message.kept);
        if (message.released) this.dropUnwantedLink();
        return;
      case "replay":
        return this.replayToTab(port, message.stream);
      case "ticket":
        return this.onTicket(port, message.grant);
      case "bye":
        return this.detach(port);
    }
  }

  private replayToTab(port: TabPort, ref: StreamRef): void {
    const tab = this.tabs.get(port);
    const id = streamId(ref);
    const stream = this.streams.get(id);
    if (tab && tabWatches(tab, id) && stream && stream.epoch !== null) {
      this.deliverCached(port, tab, id, stream);
    }
  }

  sweep(): void {
    const cutoff = this.deps.now() - TAB_SILENCE_MS;
    for (const [port, tab] of [...this.tabs]) if (tab.seenAt < cutoff) this.detach(port);
  }

  tabCount(): number {
    return this.tabs.size;
  }

  upstreamCount(): number {
    let count = 0;
    for (const stream of this.streams.values()) if (stream.watchers > 0) count++;
    return count;
  }

  private applyState(port: TabPort, visible: boolean, wants: readonly StreamRef[], tiers?: Readonly<Record<StreamId, QuoteTier>>, kept?: readonly StreamId[]): void {
    const tab = this.tabs.get(port) ?? {
      visible: false,
      wants: new Map<StreamId, StreamRef>(),
      tiers: new Map<StreamId, QuoteTier>(),
      kept: new Set<StreamId>(),
      delivered: new Map<StreamId, Cursor>(),
      limitNotified: new Set<StreamId>(),
      seenAt: 0,
    };
    if (this.outdated && !this.tabs.has(port)) port.post({ type: "outdated" });
    if (this.announcedLimit !== null && !this.tabs.has(port)) port.post({ type: "symbol_limit", symbols: this.announcedLimit });
    this.tabs.set(port, tab);
    tab.seenAt = this.deps.now();
    const next = new Map(wants.map((ref) => [streamId(ref), ref] as const));
    const nextTiers = new Map<StreamId, QuoteTier>();
    if (tiers !== undefined) {
      for (const id of next.keys()) {
        const tier = tiers[id];
        if (tier !== undefined) nextTiers.set(id, tier);
      }
    }
    for (const id of tab.wants.keys()) {
      if (!next.has(id)) {
        tab.delivered.delete(id);
        tab.limitNotified.delete(id);
      }
    }
    const before = activeWants(tab);
    const nextKept = new Set(kept);
    const after = activeWants({ visible, wants: next, kept: nextKept });
    const visibilityChanged = tab.visible !== visible;
    const tiersChanged = visible && !sameTiers(tab.tiers, nextTiers);
    tab.visible = visible;
    tab.wants = next;
    tab.tiers = nextTiers;
    tab.kept = nextKept;

    const removed: StreamId[] = [];
    for (const id of before.keys()) if (!after.has(id)) removed.push(id);
    const added: [StreamId, StreamRef][] = [];
    for (const [id, ref] of after) if (!before.has(id)) added.push([id, ref]);

    for (const id of removed) this.detachWatcher(id, next.has(id));

    for (const [id, ref] of added) {
      const stream = this.streams.get(id) ?? {
        ref,
        watchers: 0,
        sent: false,
        held: false,
        epoch: null,
        rejected: null,
        cursor: null,
        cache: null,
        symbolId: null,
      };
      this.streams.set(id, stream);
      stream.watchers++;
      if (this.link.kind === "backoff" && this.link.reason === "connection_limit") {
        tab.limitNotified.add(id);
        port.post({ type: "event", event: { type: "link", stream: ref, live: false, atMs: this.deps.now(), reason: "connection_limit", cause: "socket_close" } });
      } else if (this.link.kind === "backoff" && tab.limitNotified.delete(id)) {
        port.post({ type: "event", event: { type: "link", stream: ref, live: false, atMs: this.deps.now(), cause: "socket_close" } });
      }
    }

    const newlyHeld = added.length > 0 || removed.length > 0 || tiersChanged || (visibilityChanged && after.size > 0) ? this.rebalance() : new Set<StreamId>();

    for (const [id, ref] of added) {
      const stream = this.streams.get(id);
      if (!stream) continue;
      if (stream.held) {
        if (!newlyHeld.has(id)) {
          tab.limitNotified.delete(id);
          port.post({ type: "event", event: { type: "rejected", stream: ref, reason: "subscription_limit" } });
        }
        continue;
      }
      if (stream.epoch !== null) {
        tab.limitNotified.delete(id);
        port.post({ type: "event", event: { type: "subscribed", stream: ref } });
        this.deliverCached(port, tab, id, stream);
        continue;
      }
      if (stream.rejected !== null) {
        tab.limitNotified.delete(id);
        port.post({ type: "event", event: { type: "rejected", stream: ref, reason: stream.rejected } });
        continue;
      }
      if (!stream.sent) {
        if (this.link.kind === "socket" && this.link.phase === "open") this.subscribe(stream);
        else this.ensureLink();
      }
    }

    port.post({ type: "socket", state: this.linkState() });
  }

  private detach(port: TabPort): void {
    const tab = this.tabs.get(port);
    if (!tab) return;
    this.tabs.delete(port);
    const active = activeWants(tab);
    if (active.size > 0) {
      for (const id of active.keys()) this.detachWatcher(id, true);
      this.rebalance();
    }
    if (this.link.kind === "waiting_ticket" && this.link.from === port) {
      this.link.cancel();
      this.link = { kind: "idle" };
      this.ensureLink();
    }
  }

  private deliverCached(port: TabPort, tab: Tab, id: StreamId, stream: Upstream): void {
    if (!stream.cursor) return;
    const kind = sameCursor(tab.delivered.get(id), stream.cursor) ? "cache" : "snapshot";
    const frame = cachedFrame(stream, kind);
    if (frame === null) return;
    tab.delivered.set(id, stream.cursor);
    port.post({ type: "event", event: { type: "frame", stream: stream.ref, frame } });
  }

  private deleteWireKey(id: StreamId, stream: Upstream): void {
    if (stream.symbolId === null) return;
    const key = wireKey(stream.ref.channel, stream.ref.venue, stream.symbolId);
    if (this.bySymbolId.get(key) === id) this.bySymbolId.delete(key);
  }

  private detachWatcher(id: StreamId, keepCursor: boolean): void {
    const stream = this.streams.get(id);
    if (!stream) return;
    stream.watchers = Math.max(0, stream.watchers - 1);
    if (stream.watchers > 0) return;
    if (!keepCursor) {
      stream.cursor = null;
      stream.cache = null;
    }
    if (stream.sent && this.link.kind === "socket" && this.link.phase === "open") {
      this.send({ type: "unsubscribe", channel: stream.ref.channel, venue: stream.ref.venue, symbol: stream.ref.symbol });
    }
    this.deleteWireKey(id, stream);
    stream.sent = false;
    stream.held = false;
    stream.epoch = null;
    stream.rejected = null;
    stream.symbolId = null;
    if (stream.cursor === null) this.streams.delete(id);
  }

  private rebalance(): Set<StreamId> {
    const streamRanks = new Map<StreamId, number>();
    for (const tab of this.tabs.values()) {
      for (const [id, ref] of tab.wants) {
        if (!receives(tab, id, ref)) continue;
        const baseRank = CHANNEL_QUOTA_PRIORITY[ref.channel];
        if (baseRank === null) continue;
        const rank = tab.visible
          ? (ref.channel === "quote" || ref.channel === "expected" ? QUOTE_TIER_PRIORITY[tab.tiers.get(id) ?? "watch"] : baseRank)
          : HIDDEN_QUOTA_OFFSET + baseRank;
        const prev = streamRanks.get(id);
        if (prev === undefined || rank < prev) streamRanks.set(id, rank);
      }
    }
    const ranked = new Map<string, { rank: number; order: number }>();
    let order = 0;
    for (const [id, stream] of this.streams) {
      order++;
      const baseRank = CHANNEL_QUOTA_PRIORITY[stream.ref.channel];
      if (stream.watchers === 0 || baseRank === null || refusedOutsideQuota(stream.rejected)) continue;
      const rank = streamRanks.get(id) ?? HIDDEN_QUOTA_OFFSET + baseRank;
      const known = ranked.get(stream.ref.symbol);
      if (known === undefined) ranked.set(stream.ref.symbol, { rank, order });
      else known.rank = Math.min(known.rank, rank);
    }
    const limit = this.announcedLimit ?? ACCOUNT_SYMBOL_QUOTA;
    const quotaStreams = [...this.streams].filter(([, stream]) => stream.watchers > 0 && CHANNEL_QUOTA_PRIORITY[stream.ref.channel] !== null);
    const receiving = this.receivingSymbols();
    const heldSymbols = new Set(quotaStreams.filter(([, stream]) => stream.held).map(([, stream]) => stream.ref.symbol));
    const newcomer = [...ranked.keys()].some((symbol) => !receiving.has(symbol) && !heldSymbols.has(symbol));
    const topRanked = () => [...ranked].sort(([, a], [, b]) => a.rank - b.rank || a.order - b.order).slice(0, limit).map(([symbol]) => symbol);
    const admitted = receiving.size > limit && !newcomer ? receiving : new Set(topRanked());
    const outside = (stream: Upstream) => ranked.has(stream.ref.symbol) && !admitted.has(stream.ref.symbol);
    const newlyHeld = new Set<StreamId>();
    for (const [id, stream] of quotaStreams) {
      if (outside(stream) && !stream.held) {
        this.hold(id, stream);
        newlyHeld.add(id);
      }
    }
    for (const [, stream] of quotaStreams) {
      if (!outside(stream) && stream.held) this.release(stream);
    }
    return newlyHeld;
  }

  private hold(id: StreamId, stream: Upstream): void {
    if (stream.sent) this.send({ type: "unsubscribe", channel: stream.ref.channel, venue: stream.ref.venue, symbol: stream.ref.symbol });
    this.deleteWireKey(id, stream);
    stream.held = true;
    stream.sent = false;
    stream.epoch = null;
    stream.symbolId = null;
    stream.cursor = null;
    stream.cache = null;
    stream.rejected = "subscription_limit";
    for (const [port, tab] of this.tabs) {
      tab.delivered.delete(id);
      if (!tabWatches(tab, id)) continue;
      tab.limitNotified.delete(id);
      port.post({ type: "event", event: { type: "rejected", stream: stream.ref, reason: "subscription_limit" } });
    }
  }

  private release(stream: Upstream): void {
    stream.held = false;
    stream.rejected = null;
    if (this.link.kind === "socket" && this.link.phase === "open") this.subscribe(stream);
    else this.ensureLink();
  }

  private subscribe(stream: Upstream): void {
    stream.sent = true;
    stream.rejected = null;
    const resume = stream.cursor ? { resumeAfter: stream.cursor.sequence, resumeEpoch: stream.cursor.epoch } : {};
    this.send({ type: "subscribe", channel: stream.ref.channel, venue: stream.ref.venue, symbol: stream.ref.symbol, ...resume });
  }

  private send(message: FeedClientMessage): void {
    if (this.link.kind === "socket" && this.link.phase === "open") this.link.socket.send(JSON.stringify(message));
  }

  private wanted(): boolean {
    return this.upstreamCount() > 0;
  }

  private ticketSource(): TabPort | null {
    let fallback: TabPort | null = null;
    for (const [port, tab] of this.tabs) {
      if (tab.visible) return port;
      fallback ??= port;
    }
    return fallback;
  }

  private linkState(): HubLinkState {
    if (this.link.kind === "socket" && this.link.phase === "open" && !this.lost) return "open";
    return this.lost ? "lost" : "pending";
  }

  private setLost(lost: boolean): void {
    if (this.lost === lost) return;
    this.lost = lost;
    this.broadcast({ type: "socket", state: this.linkState() });
  }

  private ensureLink(): void {
    if (this.link.kind !== "idle") return;
    if (!this.wanted()) {
      this.setLost(false);
      return;
    }
    const from = this.ticketSource();
    if (!from) return;
    const cancel = this.deps.later(() => {
      if (this.link.kind === "waiting_ticket" && this.link.from === from) this.retry();
    }, TICKET_WAIT_MS);
    this.link = { kind: "waiting_ticket", from, cancel };
    from.post({ type: "need_ticket" });
  }

  private onTicket(port: TabPort, grant: TicketReply | null): void {
    if (this.link.kind !== "waiting_ticket" || this.link.from !== port) return;
    this.link.cancel();
    if (!grant || !this.wanted()) {
      if (grant) {
        this.link = { kind: "idle" };
        this.setLost(false);
      } else this.retry();
      return;
    }
    this.closingReason = null;
    const url = `${grant.url}${grant.url.includes("?") ? "&" : "?"}ticket=${encodeURIComponent(grant.ticket)}`;
    const holder: { socket: HubSocket | null } = { socket: null };
    const mine = () => this.link.kind === "socket" && this.link.socket === holder.socket;
    holder.socket = this.deps.connect(url, {
      open: () => {
        if (mine()) this.onSocketOpen();
      },
      text: (text) => {
        if (mine()) this.onText(text);
      },
      binary: (data) => {
        if (mine()) this.onBinary(data);
      },
      close: (code, reason) => {
        if (mine()) this.onClose(code, reason);
      },
    });
    this.link = { kind: "socket", socket: holder.socket, holder: grant.holder, phase: "connecting" };
    this.deps.later(() => {
      if (!mine() || (this.link.kind === "socket" && this.link.phase !== "connecting")) return;
      holder.socket?.close();
      this.onClose();
    }, SOCKET_OPEN_WAIT_MS);
  }

  private dropUnwantedLink(): void {
    if (this.link.kind === "idle" || this.wanted()) return;
    if (this.link.kind === "socket") this.link.socket.close();
    else this.link.cancel();
    this.link = { kind: "idle" };
    this.attempt = 0;
    this.lost = false;
    this.broadcast({ type: "socket", state: this.linkState() });
  }

  private retry(): void {
    const atMs = this.deps.now();
    for (const [port, tab] of this.tabs) {
      for (const id of [...tab.limitNotified]) {
        const ref = tab.wants.get(id);
        if (!ref || !tabWatches(tab, id)) continue;
        tab.limitNotified.delete(id);
        port.post({ type: "event", event: { type: "link", stream: ref, live: false, atMs, cause: "socket_close" } });
      }
    }
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)]!;
    this.attempt++;
    this.retryAfter(delay);
  }

  private retryAfter(delayMs: number, reason?: FeedCloseReason): void {
    if (this.link.kind === "socket") this.link.socket.close();
    if (this.link.kind === "waiting_ticket" || this.link.kind === "backoff") this.link.cancel();
    this.link = { kind: "idle" };
    this.setLost(this.wanted());
    if (!this.lost) return;
    const cancel = this.deps.later(() => {
      if (this.link.kind !== "backoff") return;
      this.link = { kind: "idle" };
      this.ensureLink();
    }, spreadDelay(delayMs, this.deps.random()));
    this.link = reason !== undefined ? { kind: "backoff", cancel, reason } : { kind: "backoff", cancel };
  }

  private onSocketOpen(): void {
    if (this.link.kind !== "socket") return;
    if (this.link.holder === "account") return this.onOpen();
    this.link.phase = "awaiting_limit";
    const { socket } = this.link;
    this.deps.later(() => {
      if (this.link.kind === "socket" && this.link.socket === socket && this.link.phase === "awaiting_limit") this.onOpen();
    }, SYMBOL_LIMIT_WAIT_MS);
  }

  private onSymbolLimit(symbols: number): void {
    if (this.link.kind !== "socket" || this.link.holder !== "visitor") return;
    this.announcedLimit = symbols;
    this.broadcast({ type: "symbol_limit", symbols });
    if (this.link.phase === "awaiting_limit") this.onOpen();
    else this.rebalance();
  }

  private onSymbolRefused(stream: Upstream): void {
    if (this.link.kind !== "socket" || this.link.holder !== "visitor" || CHANNEL_QUOTA_PRIORITY[stream.ref.channel] === null) return;
    stream.held = true;
    const receiving = this.receivingSymbols();
    if (!receiving.has(stream.ref.symbol) && receiving.size === this.announcedLimit) this.rebalance();
  }

  private receivingSymbols(): Set<string> {
    const symbols = new Set<string>();
    for (const stream of this.streams.values()) {
      if (stream.sent && CHANNEL_QUOTA_PRIORITY[stream.ref.channel] !== null) symbols.add(stream.ref.symbol);
    }
    return symbols;
  }

  private onOpen(): void {
    if (this.link.kind !== "socket") return;
    this.rebalance();
    this.link.phase = "open";
    this.closingReason = null;
    this.broadcast({ type: "socket", state: this.linkState() });
    for (const stream of this.streams.values()) if (stream.watchers > 0 && !stream.held) this.subscribe(stream);
  }

  private onAnswered(): void {
    this.attempt = 0;
    this.setLost(false);
  }

  private resolveCloseReason(code?: number, reason?: string): FeedCloseReason | null {
    if (code === CONNECTION_LIMIT_CLOSE_CODE || reason === "connection_limit") return "connection_limit";
    return this.closingReason;
  }

  private onClose(code?: number, reason?: string): void {
    const atMs = this.deps.now();
    const closeReason = this.resolveCloseReason(code, reason);
    const notifyLimit = closeReason === "connection_limit";
    this.closingReason = null;
    this.bySymbolId.clear();
    const liveIds = new Set<StreamId>();
    for (const [id, stream] of [...this.streams]) {
      if (stream.sent && stream.epoch !== null) liveIds.add(id);
      stream.sent = false;
      stream.epoch = null;
      stream.rejected = stream.held ? "subscription_limit" : null;
      stream.symbolId = null;
      if (stream.watchers === 0) this.streams.delete(id);
    }
    for (const [port, tab] of this.tabs) {
      for (const [id, ref] of tab.wants) {
        if (!tabWatches(tab, id)) continue;
        const wasLive = liveIds.has(id);
        const clearLimit = !notifyLimit && tab.limitNotified.delete(id);
        if (!wasLive && !notifyLimit && !clearLimit) continue;
        if (notifyLimit) tab.limitNotified.add(id);
        const event: HubEvent = notifyLimit
          ? { type: "link", stream: ref, live: false, atMs, reason: "connection_limit", cause: "socket_close" }
          : { type: "link", stream: ref, live: false, atMs, cause: "socket_close" };
        port.post({ type: "event", event });
      }
    }
    this.link = { kind: "idle" };
    this.lost = this.wanted();
    this.broadcast({ type: "socket", state: this.linkState() });
    if (notifyLimit) {
      this.attempt = 0;
      this.retryAfter(CONNECTION_LIMIT_RETRY_MS, "connection_limit");
      return;
    }
    this.retry();
  }

  private onText(text: string): void {
    let message: FeedServerMessage;
    try {
      message = JSON.parse(text) as FeedServerMessage;
    } catch {
      return;
    }
    if (message.type !== "closing" && message.type !== "symbol_limit") this.onAnswered();
    switch (message.type) {
      case "symbol_limit":
        return this.onSymbolLimit(message.symbols);
      case "subscribed": {
        const id = streamId(message);
        const stream = this.streams.get(id);
        if (!stream || !stream.sent) return;
        if (stream.cursor && stream.cursor.epoch !== message.epoch) {
          stream.cursor = null;
          stream.cache = null;
        }
        this.deleteWireKey(id, stream);
        stream.epoch = message.epoch;
        stream.rejected = null;
        stream.symbolId = message.symbolId;
        this.bySymbolId.set(wireKey(message.channel, message.venue, message.symbolId), id);
        for (const [port, tab] of this.tabs) {
          if (!tabWatches(tab, id)) continue;
          tab.limitNotified.delete(id);
          port.post({ type: "event", event: { type: "subscribed", stream: stream.ref } });
          this.deliverCached(port, tab, id, stream);
        }
        return;
      }
      case "rejected": {
        const id = streamId(message);
        const stream = this.streams.get(id);
        if (!stream || !stream.sent) return;
        this.deleteWireKey(id, stream);
        stream.sent = false;
        stream.epoch = null;
        stream.rejected = message.reason;
        stream.symbolId = null;
        stream.cursor = null;
        stream.cache = null;
        for (const [port, tab] of this.tabs) {
          tab.delivered.delete(id);
          if (!tabWatches(tab, id)) continue;
          tab.limitNotified.delete(id);
          port.post({ type: "event", event: { type: "rejected", stream: stream.ref, reason: message.reason } });
        }
        if (refusedOutsideQuota(message.reason)) this.rebalance();
        else this.onSymbolRefused(stream);
        return;
      }
      case "source": {
        const id = this.bySymbolId.get(wireKey(message.channel, message.venue, message.symbolId));
        const stream = id === undefined ? undefined : this.streams.get(id);
        if (stream?.sent) {
          const event: HubEvent = message.state === "restored"
            ? { type: "link", stream: stream.ref, live: true, atMs: this.deps.now() }
            : { type: "link", stream: stream.ref, live: false, atMs: this.deps.now(), cause: "source_interrupted" };
          this.emit(stream.ref, event);
        }
        return;
      }
      case "closing":
        this.closingReason = message.reason;
        return;
    }
  }

  private onBinary(data: ArrayBuffer): void {
    let frame;
    try {
      frame = decodeFeedFrame(data);
    } catch (error) {
      if (error instanceof UnknownFrameVersionError) this.noteOutdated();
      return;
    }
    const id = this.bySymbolId.get(wireKey(frame.body.channel, frame.venue, frame.symbol));
    if (id === undefined) return;
    const stream = this.streams.get(id);
    if (!stream || !stream.sent || stream.epoch === null) return;
    const stale = frame.kind === "delta" && stream.cursor !== null && stream.cursor.epoch === stream.epoch && frame.sequence <= stream.cursor.sequence;
    if (stale) return;
    const cursor: Cursor = { epoch: stream.epoch, sequence: frame.sequence };
    stream.cursor = cursor;
    (stream.cache ??= new StreamCache()).apply(frame);
    for (const [port, tab] of this.tabs) {
      if (!tabWatches(tab, id)) continue;
      tab.delivered.set(id, cursor);
      port.post({ type: "event", event: { type: "frame", stream: stream.ref, frame } });
    }
  }

  private emit(ref: StreamRef, event: HubEvent): void {
    const id = streamId(ref);
    for (const [port, tab] of this.tabs) if (tabWatches(tab, id)) port.post({ type: "event", event });
  }

  private noteOutdated(): void {
    if (this.outdated) return;
    this.outdated = true;
    this.broadcast({ type: "outdated" });
  }

  private broadcast(message: WorkerMessage): void {
    for (const port of this.tabs.keys()) port.post(message);
  }
}
