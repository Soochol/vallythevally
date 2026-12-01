import { type HubEvent, type StreamId, type StreamRef, TAB_HEARTBEAT_MS, type TabMessage, type TicketReply, type WorkerMessage, streamId } from "./protocol";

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
}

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
      worker.post({ type: "bye" });
    });
    page.every(() => {
      if (!this.gone && this.page.visible()) this.postState();
    }, TAB_HEARTBEAT_MS);
    this.postState();
  }

  subscribe(ref: StreamRef, handler: (event: HubEvent) => void): () => void {
    const id = streamId(ref);
    const want = this.wants.get(id) ?? { ref, handlers: new Set() };
    const fresh = want.handlers.size === 0;
    want.handlers.add(handler);
    this.wants.set(id, want);
    if (fresh) this.postState();
    return () => {
      if (!want.handlers.delete(handler) || want.handlers.size > 0) return;
      this.wants.delete(id);
      this.postState();
    };
  }

  watchSocket(listener: (open: boolean) => void): () => void {
    this.socketWatchers.add(listener);
    listener(this.socketOpen);
    return () => this.socketWatchers.delete(listener);
  }

  private postState(): void {
    if (this.gone) return;
    this.worker.post({ type: "state", visible: this.page.visible(), wants: [...this.wants.values()].map((want) => want.ref) });
  }

  private onWorker(message: WorkerMessage): void {
    switch (message.type) {
      case "event": {
        const want = this.wants.get(streamId(message.event.stream));
        if (want) for (const handler of [...want.handlers]) handler(message.event);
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
