import type { FeedChannel } from "../api/generated/contract/FeedChannel";
import { nextFeedCache, QUOTE_TIER_PRIORITY, StreamCache } from "./hub";
import { streamKeptLive, watchKeptLive } from "./keptLive";
import { keptWhileHidden, type HubEvent, type HubFrame, type HubLinkState, type QuoteTier, type StreamId, type StreamRef, type SubscribeOptions, TAB_HEARTBEAT_MS, type TabMessage, type TicketReply, type WorkerMessage, streamId } from "./protocol";

export interface WorkerLink {
  post(message: TabMessage): void;
  listen(handler: (message: WorkerMessage) => void): void;
}

export interface HiddenRelease {
  readonly afterMs: number;
  later(run: () => void, ms: number): () => void;
}

export interface PageLife {
  visible(): boolean;
  onChange(handler: () => void): void;
  onLeave(handler: () => void): void;
  every(run: () => void, ms: number): void;
}

interface Want {
  readonly ref: StreamRef;
  readonly handlers: Map<(event: HubEvent) => void, QuoteTier | undefined>;
  tier: QuoteTier | undefined;
  subscribed: boolean;
  rejected: Extract<HubEvent, { type: "rejected" }> | null;
  link: Extract<HubEvent, { type: "link" }> | null;
  snapshot: HubFrame | null;
  cache: StreamCache | null;
}

function effectiveTier(handlers: ReadonlyMap<(event: HubEvent) => void, QuoteTier | undefined>): QuoteTier | undefined {
  let best: QuoteTier | undefined;
  let hasUndefined = false;
  for (const tier of handlers.values()) {
    if (tier === undefined) {
      hasUndefined = true;
      continue;
    }
    if (best === undefined || QUOTE_TIER_PRIORITY[tier] < QUOTE_TIER_PRIORITY[best]) best = tier;
  }
  if (best === undefined) return undefined;
  return hasUndefined ? "watch" : best;
}

const ACCUMULATED_CHANNELS: ReadonlySet<FeedChannel> = new Set<FeedChannel>(["trades", "program", "bars", "vi", "whales"]);

export class HubFeed {
  private readonly wants = new Map<StreamId, Want>();
  private readonly linkWatchers = new Set<(state: HubLinkState) => void>();
  private readonly outdatedWatchers = new Set<() => void>();
  private readonly symbolLimitWatchers = new Set<(symbols: number) => void>();
  private symbolLimit: number | null = null;
  private linkState: HubLinkState = "pending";
  private outdated = false;
  private gone = false;
  private pending: Promise<void> | null = null;
  private batchDepth = 0;
  private stateDirty = false;
  private released = false;
  private closed = false;
  private cancelRelease: (() => void) | null = null;

  constructor(
    private readonly worker: WorkerLink,
    private readonly ticket: () => Promise<TicketReply>,
    private readonly page: PageLife,
    private readonly hiddenRelease: HiddenRelease | null = null,
  ) {
    worker.listen((message) => this.onWorker(message));
    page.onChange(() => {
      if (this.gone && !this.page.visible()) return;
      this.gone = false;
      this.timeHidden();
      this.postState();
    });
    page.onLeave(() => {
      this.gone = true;
      this.stateDirty = false;
      this.clearCache(false);
      worker.post({ type: "bye" });
    });
    page.every(() => {
      if (!this.gone) this.postState();
    }, TAB_HEARTBEAT_MS);
    watchKeptLive(() => {
      if (!this.page.visible()) this.postState();
    });
    this.timeHidden();
    this.postState();
  }

  batch(run: () => void): void {
    this.batchDepth++;
    try {
      run();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0 && this.stateDirty) {
        this.stateDirty = false;
        this.postState();
      }
    }
  }

  subscribe(ref: StreamRef, handler: (event: HubEvent) => void, options?: SubscribeOptions): () => void {
    const id = streamId(ref);
    const want = this.wants.get(id) ?? { ref, handlers: new Map(), tier: undefined, subscribed: false, rejected: null, link: null, snapshot: null, cache: null };
    const fresh = want.handlers.size === 0;
    const prevTier = want.tier;
    want.handlers.set(handler, options?.tier);
    want.tier = effectiveTier(want.handlers);
    this.wants.set(id, want);
    if (fresh) {
      this.postState();
    } else {
      if (want.cache !== null && want.snapshot !== null) {
        const body = want.cache.materialize();
        if (body !== null) want.snapshot = { ...want.snapshot, kind: "cache", body };
      }
      this.replay(want, handler);
      if (ACCUMULATED_CHANNELS.has(ref.channel) && want.subscribed && want.snapshot === null && want.cache === null) {
        want.cache = new StreamCache();
        this.worker.post({ type: "replay", stream: want.ref });
      }
      if (this.wants.get(id) === want && want.tier !== prevTier) {
        this.postState();
      }
    }
    return () => {
      if (!want.handlers.delete(handler)) return;
      if (want.handlers.size <= 1 && ACCUMULATED_CHANNELS.has(ref.channel)) {
        want.cache = null;
        want.snapshot = null;
      }
      if (want.handlers.size > 0) {
        const nextTier = effectiveTier(want.handlers);
        if (nextTier !== want.tier) {
          want.tier = nextTier;
          this.postState();
        }
        return;
      }
      this.wants.delete(id);
      this.postState();
    };
  }

  watchLink(listener: (state: HubLinkState) => void): () => void {
    this.linkWatchers.add(listener);
    listener(this.linkState);
    return () => this.linkWatchers.delete(listener);
  }

  watchOutdated(listener: () => void): () => void {
    this.outdatedWatchers.add(listener);
    if (this.outdated) listener();
    return () => this.outdatedWatchers.delete(listener);
  }

  watchSymbolLimit(listener: (symbols: number) => void): () => void {
    this.symbolLimitWatchers.add(listener);
    if (this.symbolLimit !== null) listener(this.symbolLimit);
    return () => this.symbolLimitWatchers.delete(listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.postState();
  }

  open(): void {
    if (!this.closed) return;
    this.closed = false;
    this.postState();
  }

  private replay(want: Want, handler: (event: HubEvent) => void): void {
    if (want.rejected !== null && want.handlers.has(handler)) handler(want.rejected);
    if (want.subscribed && want.handlers.has(handler)) handler({ type: "subscribed", stream: want.ref });
    if (want.snapshot !== null && want.handlers.has(handler)) handler({ type: "frame", stream: want.ref, frame: want.snapshot });
    if (want.link !== null && !want.link.live && want.handlers.has(handler)) handler(want.link);
  }

  private timeHidden(): void {
    if (this.hiddenRelease === null) return;
    if (this.page.visible()) {
      this.cancelRelease?.();
      this.cancelRelease = null;
      this.released = false;
      return;
    }
    if (this.released || this.cancelRelease !== null) return;
    this.cancelRelease = this.hiddenRelease.later(() => {
      this.cancelRelease = null;
      this.released = true;
      this.postState();
    }, this.hiddenRelease.afterMs);
  }

  private clearCache(keepBackground = false): void {
    for (const want of this.wants.values()) {
      if (keepBackground && (keptWhileHidden(want.ref.channel) || streamKeptLive(want.ref))) continue;
      want.subscribed = false;
      want.rejected = null;
      want.link = null;
      want.snapshot = null;
      want.cache = null;
    }
  }

  private postState(): void {
    if (this.gone) return;
    if (this.batchDepth > 0) {
      this.stateDirty = true;
      return;
    }
    const visible = this.page.visible();
    if (this.released || this.closed) {
      this.clearCache(false);
      this.worker.post({ type: "state", visible, wants: [], released: true });
      return;
    }
    if (!visible) this.clearCache(true);
    const wants: StreamRef[] = [];
    let tiers: Record<StreamId, QuoteTier> | undefined;
    for (const [id, want] of this.wants) {
      wants.push(want.ref);
      if (want.tier !== undefined) {
        tiers ??= {};
        tiers[id] = want.tier;
      }
    }
    const kept = visible ? [] : wants.filter(streamKeptLive).map(streamId);
    this.worker.post({ type: "state", visible, wants, ...(tiers !== undefined ? { tiers } : {}), ...(kept.length > 0 ? { kept } : {}) });
  }

  private onWorker(message: WorkerMessage): void {
    switch (message.type) {
      case "event": {
        const want = this.wants.get(streamId(message.event.stream));
        if (!want) return;
        const { event } = message;
        if (event.type === "subscribed") {
          want.subscribed = true;
          want.rejected = null;
          if (want.link && !want.link.live) want.link = null;
        } else if (event.type === "rejected") {
          want.subscribed = false;
          want.rejected = event;
          want.link = null;
          want.snapshot = null;
          want.cache = null;
        } else if (event.type === "link") {
          want.link = event;
        } else if (event.type === "frame") {
          if (ACCUMULATED_CHANNELS.has(event.frame.body.channel)) {
            if (want.handlers.size > 1) {
              (want.cache ??= new StreamCache()).apply(event.frame);
              want.snapshot = { ...event.frame, kind: "cache" };
            } else {
              want.cache = null;
              want.snapshot = null;
            }
          } else {
            const body = nextFeedCache(want.snapshot?.body ?? null, event.frame);
            want.snapshot = { ...event.frame, kind: "cache", body };
          }
        }
        for (const handler of [...want.handlers.keys()]) handler(event);
        return;
      }
      case "need_ticket":
        if (this.pending) return;
        this.pending = this.ticket().then(
          (grant) => this.worker.post({ type: "ticket", grant }),
          () => this.worker.post({ type: "ticket", grant: null }),
        ).finally(() => {
          this.pending = null;
        });
        return;
      case "symbol_limit":
        this.symbolLimit = message.symbols;
        for (const listener of this.symbolLimitWatchers) listener(message.symbols);
        return;
      case "outdated":
        if (this.outdated) return;
        this.outdated = true;
        for (const listener of this.outdatedWatchers) listener();
        return;
      case "socket":
        if (message.state !== "open") {
          for (const want of this.wants.values()) {
            want.subscribed = false;
            want.snapshot = null;
            want.cache = null;
          }
        }
        if (this.linkState === message.state) return;
        this.linkState = message.state;
        for (const listener of this.linkWatchers) listener(message.state);
        return;
    }
  }
}

export type SubscribableHub = Pick<HubFeed, "subscribe"> & Partial<Pick<HubFeed, "batch">>;

export function browserPageLife(): PageLife {
  return {
    visible: () => document.visibilityState === "visible",
    onChange: (handler) => {
      document.addEventListener("visibilitychange", handler);
      window.addEventListener("pageshow", handler);
    },
    onLeave: (handler) => window.addEventListener("pagehide", handler),
    every: (run, ms) => {
      setInterval(run, ms);
    },
  };
}
