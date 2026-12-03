import type { FeedBody } from "../api/generated/contract/FeedBody";
import type { FeedClientMessage } from "../api/generated/contract/FeedClientMessage";
import type { FeedCloseReason } from "../api/generated/contract/FeedCloseReason";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedServerMessage } from "../api/generated/contract/FeedServerMessage";
import type { FrameKind } from "../api/generated/contract/FrameKind";
import type { IndexState } from "../api/generated/contract/IndexState";
import type { MinuteBars } from "../api/generated/contract/MinuteBars";
import type { ViFrame } from "../api/generated/contract/ViFrame";
import type { ViRow } from "../api/generated/contract/ViRow";
import { kstDay } from "../lib/kst";
import { decodeFeedFrame, MAX_MINUTE_BARS } from "./frame";
import { CONNECTION_LIMIT_CLOSE_CODE, CONNECTION_LIMIT_RETRY_MS, type HubEvent, RECENT_PRINTS, RECENT_PROGRAM_ROWS, RECONNECT_DELAYS_MS, type StreamId, type StreamRef, TAB_SILENCE_MS, type TabMessage, TICKET_WAIT_MS, type TicketReply, type WorkerMessage, streamId } from "./protocol";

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
}

interface Tab {
  visible: boolean;
  wants: Map<StreamId, StreamRef>;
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
  epoch: number | null;
  cursor: Cursor | null;
  cache: FeedBody | null;
  symbolId: number | null;
  limitNotified: boolean;
}

type Link =
  | { readonly kind: "idle" }
  | { readonly kind: "waiting_ticket"; readonly from: TabPort; readonly cancel: () => void }
  | { readonly kind: "backoff"; readonly cancel: () => void; readonly reason?: FeedCloseReason }
  | { readonly kind: "socket"; readonly socket: HubSocket; open: boolean };

const wireKey = (channel: string, venue: string, symbolId: number) => `${channel}|${venue}|#${symbolId}`;

function cachedFrame(stream: Upstream): FeedFrame | null {
  if (!stream.cache || !stream.cursor || stream.symbolId === null) return null;
  return { kind: "snapshot", venue: stream.ref.venue, symbol: stream.symbolId, sequence: stream.cursor.sequence, body: stream.cache };
}

function nextBars(cache: MinuteBars, delta: MinuteBars): MinuteBars {
  const kept = cache.coveredFromMs === delta.coveredFromMs ? cache.bars : [];
  const byStart = new Map(kept.map((bar) => [bar.startMs, bar] as const));
  for (const bar of delta.bars) byStart.set(bar.startMs, bar);
  const bars = [...byStart.values()].sort((a, b) => a.startMs - b.startMs).slice(-MAX_MINUTE_BARS);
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

function nextIndex(cache: IndexState | null, kind: FrameKind, incoming: IndexState): IndexState {
  if (kind === "snapshot" || cache === null || incoming.changeCenti !== null || cache.changeCenti === null) return incoming;
  if (kstDay(Math.floor(cache.atMs / 1000)) !== kstDay(Math.floor(incoming.atMs / 1000))) return incoming;
  const baseCenti = cache.levelCenti - cache.changeCenti;
  if (baseCenti <= 0) return incoming;
  return { ...incoming, changeCenti: incoming.levelCenti - baseCenti };
}

export function nextFeedCache(cache: FeedBody | null, frame: { kind: FrameKind; body: FeedBody }): FeedBody {
  const { body } = frame;
  switch (body.channel) {
    case "vi":
      return { channel: "vi", data: nextVi(cache?.channel === "vi" ? cache.data : null, body.data) };
    case "trades":
      if (frame.kind === "snapshot" || cache?.channel !== "trades") return { channel: "trades", data: body.data.slice(-RECENT_PRINTS) };
      return { channel: "trades", data: [...cache.data, ...body.data].slice(-RECENT_PRINTS) };
    case "program":
      if (frame.kind === "snapshot" || cache?.channel !== "program") return { channel: "program", data: body.data.slice(-RECENT_PROGRAM_ROWS) };
      return { channel: "program", data: [...cache.data, ...body.data].slice(-RECENT_PROGRAM_ROWS) };
    case "bars":
      if (frame.kind === "snapshot" || cache?.channel !== "bars") return body;
      return { channel: "bars", data: nextBars(cache.data, body.data) };
    case "index":
      return { channel: "index", data: nextIndex(cache?.channel === "index" ? cache.data : null, frame.kind, body.data) };
    case "book":
    case "quote":
    case "brokers":
    case "after_hours":
      return body;
    default: {
      const exhaustive: never = body;
      return exhaustive;
    }
  }
}

export class FeedHub {
  private readonly tabs = new Map<TabPort, Tab>();
  private readonly streams = new Map<StreamId, Upstream>();
  private readonly bySymbolId = new Map<string, StreamId>();
  private link: Link = { kind: "idle" };
  private attempt = 0;
  private closingReason: FeedCloseReason | null = null;

  constructor(private readonly deps: HubDeps) {}

  receive(port: TabPort, message: TabMessage): void {
    switch (message.type) {
      case "state":
        return this.applyState(port, message.visible, message.wants);
      case "ticket":
        return this.onTicket(port, message.grant);
      case "bye":
        return this.detach(port);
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

  private applyState(port: TabPort, visible: boolean, wants: readonly StreamRef[]): void {
    const tab = this.tabs.get(port) ?? { visible: false, wants: new Map<StreamId, StreamRef>(), seenAt: 0 };
    this.tabs.set(port, tab);
    tab.seenAt = this.deps.now();
    const next = new Map(wants.map((ref) => [streamId(ref), ref] as const));
    const before = tab.visible ? tab.wants : new Map<StreamId, StreamRef>();
    const after = visible ? next : new Map<StreamId, StreamRef>();
    tab.visible = visible;
    tab.wants = next;
    for (const [id, ref] of after) if (!before.has(id)) this.watch(port, id, ref);
    for (const id of before.keys()) if (!after.has(id)) this.unwatch(id, next.has(id));
    port.post({ type: "socket", open: this.link.kind === "socket" && this.link.open });
  }

  private detach(port: TabPort): void {
    const tab = this.tabs.get(port);
    if (!tab) return;
    this.tabs.delete(port);
    if (tab.visible) for (const id of tab.wants.keys()) this.unwatch(id, true);
    if (this.link.kind === "waiting_ticket" && this.link.from === port) {
      this.link.cancel();
      this.link = { kind: "idle" };
      this.ensureLink();
    }
  }

  private watch(port: TabPort, id: StreamId, ref: StreamRef): void {
    const stream = this.streams.get(id) ?? { ref, watchers: 0, sent: false, epoch: null, cursor: null, cache: null, symbolId: null, limitNotified: false };
    this.streams.set(id, stream);
    stream.watchers++;
    if (this.link.kind === "backoff" && this.link.reason === "connection_limit") {
      stream.limitNotified = true;
      port.post({ type: "event", event: { type: "link", stream: ref, live: false, atMs: this.deps.now(), reason: "connection_limit" } });
    }
    if (stream.watchers === 1) {
      if (this.link.kind === "socket" && this.link.open) this.subscribe(stream);
      else this.ensureLink();
      return;
    }
    if (stream.epoch !== null) {
      port.post({ type: "event", event: { type: "subscribed", stream: ref } });
      const frame = cachedFrame(stream);
      if (frame !== null) port.post({ type: "event", event: { type: "cache", stream: ref, frame } });
    }
  }

  private anyTabWants(id: StreamId): boolean {
    for (const tab of this.tabs.values()) if (tab.wants.has(id)) return true;
    return false;
  }

  private deleteWireKey(id: StreamId, stream: Upstream): void {
    if (stream.symbolId === null) return;
    const key = wireKey(stream.ref.channel, stream.ref.venue, stream.symbolId);
    if (this.bySymbolId.get(key) === id) this.bySymbolId.delete(key);
  }

  private unwatch(id: StreamId, keepCursor: boolean): void {
    const stream = this.streams.get(id);
    if (!stream) return;
    stream.watchers = Math.max(0, stream.watchers - 1);
    if (stream.watchers > 0) return;
    if (!keepCursor) {
      stream.cursor = null;
      stream.cache = null;
      stream.limitNotified = false;
    } else if (!this.anyTabWants(id)) {
      stream.limitNotified = false;
    }
    if (stream.sent && this.link.kind === "socket" && this.link.open) this.send({ type: "unsubscribe", channel: stream.ref.channel, venue: stream.ref.venue, symbol: stream.ref.symbol });
    this.deleteWireKey(id, stream);
    stream.sent = false;
    stream.epoch = null;
    stream.symbolId = null;
    if (stream.cursor === null && !stream.limitNotified) this.streams.delete(id);
  }

  private subscribe(stream: Upstream): void {
    stream.sent = true;
    const resume = stream.cursor ? { resumeAfter: stream.cursor.sequence, resumeEpoch: stream.cursor.epoch } : {};
    this.send({ type: "subscribe", channel: stream.ref.channel, venue: stream.ref.venue, symbol: stream.ref.symbol, ...resume });
  }

  private send(message: FeedClientMessage): void {
    if (this.link.kind === "socket" && this.link.open) this.link.socket.send(JSON.stringify(message));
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

  private ensureLink(): void {
    if (this.link.kind !== "idle" || !this.wanted()) return;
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
      if (grant) this.link = { kind: "idle" };
      else this.retry();
      return;
    }
    this.closingReason = null;
    const url = `${grant.url}${grant.url.includes("?") ? "&" : "?"}ticket=${encodeURIComponent(grant.ticket)}`;
    const holder: { socket: HubSocket | null } = { socket: null };
    const mine = () => this.link.kind === "socket" && this.link.socket === holder.socket;
    holder.socket = this.deps.connect(url, {
      open: () => {
        if (mine()) this.onOpen();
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
    this.link = { kind: "socket", socket: holder.socket, open: false };
  }

  private retry(): void {
    const atMs = this.deps.now();
    for (const stream of this.streams.values()) {
      if (stream.watchers > 0 && stream.limitNotified) {
        stream.limitNotified = false;
        this.emit(stream.ref, { type: "link", stream: stream.ref, live: false, atMs });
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
    if (!this.wanted()) return;
    const cancel = this.deps.later(() => {
      if (this.link.kind !== "backoff") return;
      this.link = { kind: "idle" };
      this.ensureLink();
    }, delayMs);
    this.link = reason !== undefined ? { kind: "backoff", cancel, reason } : { kind: "backoff", cancel };
  }

  private onOpen(): void {
    if (this.link.kind !== "socket") return;
    this.link.open = true;
    this.attempt = 0;
    this.closingReason = null;
    this.broadcast({ type: "socket", open: true });
    for (const stream of this.streams.values()) if (stream.watchers > 0) this.subscribe(stream);
  }

  private resolveCloseReason(code?: number, reason?: string): FeedCloseReason | null {
    if (code === CONNECTION_LIMIT_CLOSE_CODE || reason === "connection_limit") return "connection_limit";
    return this.closingReason;
  }

  private onClose(code?: number, reason?: string): void {
    const atMs = this.deps.now();
    const closeReason = this.resolveCloseReason(code, reason);
    this.closingReason = null;
    this.bySymbolId.clear();
    for (const [id, stream] of [...this.streams]) {
      const wasLive = stream.sent && stream.epoch !== null;
      const notifyLimit = closeReason === "connection_limit";
      const clearLimit = !notifyLimit && stream.limitNotified;
      stream.sent = false;
      stream.epoch = null;
      stream.symbolId = null;
      if (stream.watchers > 0 && (wasLive || notifyLimit || clearLimit)) {
        stream.limitNotified = notifyLimit;
        const event: HubEvent = notifyLimit
          ? { type: "link", stream: stream.ref, live: false, atMs, reason: "connection_limit" }
          : { type: "link", stream: stream.ref, live: false, atMs };
        this.emit(stream.ref, event);
      } else if (stream.watchers > 0 || !this.anyTabWants(id)) {
        stream.limitNotified = false;
      }
      if (stream.watchers === 0 && !stream.limitNotified) this.streams.delete(id);
    }
    this.link = { kind: "idle" };
    this.broadcast({ type: "socket", open: false });
    if (closeReason === "connection_limit") {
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
    switch (message.type) {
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
        stream.symbolId = message.symbolId;
        stream.limitNotified = false;
        this.bySymbolId.set(wireKey(message.channel, message.venue, message.symbolId), id);
        this.emit(stream.ref, { type: "subscribed", stream: stream.ref });
        const frame = cachedFrame(stream);
        if (frame !== null) this.emit(stream.ref, { type: "cache", stream: stream.ref, frame });
        return;
      }
      case "rejected": {
        const id = streamId(message);
        const stream = this.streams.get(id);
        if (!stream || !stream.sent) return;
        this.deleteWireKey(id, stream);
        stream.sent = false;
        stream.epoch = null;
        stream.symbolId = null;
        stream.cursor = null;
        stream.cache = null;
        stream.limitNotified = false;
        this.emit(stream.ref, { type: "rejected", stream: stream.ref, reason: message.reason });
        return;
      }
      case "source": {
        const id = this.bySymbolId.get(wireKey(message.channel, message.venue, message.symbolId));
        const stream = id === undefined ? undefined : this.streams.get(id);
        if (stream?.sent) this.emit(stream.ref, { type: "link", stream: stream.ref, live: message.state === "restored", atMs: this.deps.now() });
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
    } catch {
      return;
    }
    const id = this.bySymbolId.get(wireKey(frame.body.channel, frame.venue, frame.symbol));
    const stream = id === undefined ? undefined : this.streams.get(id);
    if (!stream || !stream.sent || stream.epoch === null) return;
    const stale = frame.kind === "delta" && stream.cursor !== null && stream.cursor.epoch === stream.epoch && frame.sequence <= stream.cursor.sequence;
    if (stale) return;
    stream.cursor = { epoch: stream.epoch, sequence: frame.sequence };
    stream.cache = nextFeedCache(stream.cache, frame);
    this.emit(stream.ref, { type: "frame", stream: stream.ref, frame });
  }

  private emit(ref: StreamRef, event: HubEvent): void {
    const id = streamId(ref);
    for (const [port, tab] of this.tabs) if (tab.visible && tab.wants.has(id)) port.post({ type: "event", event });
  }

  private broadcast(message: WorkerMessage): void {
    for (const port of this.tabs.keys()) port.post(message);
  }
}
