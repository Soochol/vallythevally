import type { FeedChannel } from "../api/generated/contract/FeedChannel";
import { nextFeedCache, StreamCache } from "./hub";
import { type HubEvent, type HubFrame, type StreamId, type StreamRef, TAB_HEARTBEAT_MS, type TabMessage, type TicketReply, type WorkerMessage, streamId } from "./protocol";

export interface WorkerLink {
  post(message: TabMessage): void;
  listen(handler: (message: WorkerMessage) => void): void;
}

export interface PageLife {
  visible(): boolean;
  onChange(handler: () => void): void;
  onLeave(handler: () => void): void;
  every(run: () => void, ms: number): void;
}

interface Want {
  readonly ref: StreamRef;
  readonly handlers: Set<(event: HubEvent) => void>;
  subscribed: boolean;
  rejected: Extract<HubEvent, { type: "rejected" }> | null;
  link: Extract<HubEvent, { type: "link" }> | null;
  snapshot: HubFrame | null;
  cache: StreamCache | null;
}

const ACCUMULATED_CHANNELS: ReadonlySet<FeedChannel> = new Set<FeedChannel>(["trades", "program", "bars", "vi", "whales"]);

export class HubFeed {
  private readonly wants = new Map<StreamId, Want>();
  private readonly socketWatchers = new Set<(open: boolean) => void>();
  private socketOpen = false;
  private gone = false;
  private pending: Promise<void> | null = null;

  constructor(
    private readonly worker: WorkerLink,
    private readonly ticket: () => Promise<TicketReply>,
    private readonly page: PageLife,
  ) {
    worker.listen((message) => this.onWorker(message));
    page.onChange(() => {
      this.gone = false;
      this.postState();
    });
    page.onLeave(() => {
      this.gone = true;
      this.clearCache();
      worker.post({ type: "bye" });
    });
    page.every(() => {
      if (!this.gone && this.page.visible()) this.postState();
    }, TAB_HEARTBEAT_MS);
    this.postState();
  }

  subscribe(ref: StreamRef, handler: (event: HubEvent) => void): () => void {
    const id = streamId(ref);
    const want = this.wants.get(id) ?? { ref, handlers: new Set(), subscribed: false, rejected: null, link: null, snapshot: null, cache: null };
    const fresh = want.handlers.size === 0;
    want.handlers.add(handler);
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
    }
    return () => {
      if (!want.handlers.delete(handler)) return;
      if (want.handlers.size <= 1 && ACCUMULATED_CHANNELS.has(ref.channel)) {
        want.cache = null;
        want.snapshot = null;
      }
      if (want.handlers.size > 0) return;
      this.wants.delete(id);
      this.postState();
    };
  }

  watchSocket(listener: (open: boolean) => void): () => void {
    this.socketWatchers.add(listener);
    listener(this.socketOpen);
    return () => this.socketWatchers.delete(listener);
  }

  private replay(want: Want, handler: (event: HubEvent) => void): void {
    if (want.rejected !== null && want.handlers.has(handler)) handler(want.rejected);
    if (want.subscribed && want.handlers.has(handler)) handler({ type: "subscribed", stream: want.ref });
    if (want.snapshot !== null && want.handlers.has(handler)) handler({ type: "frame", stream: want.ref, frame: want.snapshot });
    if (want.link !== null && !want.link.live && want.handlers.has(handler)) handler(want.link);
  }

  private clearCache(): void {
    for (const want of this.wants.values()) {
      want.subscribed = false;
      want.rejected = null;
      want.link = null;
      want.snapshot = null;
      want.cache = null;
    }
  }

  private postState(): void {
    if (this.gone) return;
    const visible = this.page.visible();
    if (!visible) this.clearCache();
    this.worker.post({ type: "state", visible, wants: [...this.wants.values()].map((want) => want.ref) });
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
        for (const handler of [...want.handlers]) handler(event);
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
      case "socket":
        if (!message.open) {
          for (const want of this.wants.values()) {
            want.subscribed = false;
            want.snapshot = null;
            want.cache = null;
          }
        }
        if (this.socketOpen === message.open) return;
        this.socketOpen = message.open;
        for (const listener of this.socketWatchers) listener(message.open);
        return;
    }
  }
}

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
