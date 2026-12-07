import type { AccountUpdate } from "../api/generated/contract/AccountUpdate";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { ConnectReply } from "../api/generated/contract/ConnectReply";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayEvent } from "../api/generated/contract/GatewayEvent";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { PageLife } from "../feed/client";
import { type GatewayLink, type GatewayTabMessage, type GatewayTicket, type GatewayWorkerMessage, TAB_HEARTBEAT_MS, targetId } from "./protocol";

export interface GatewayWorkerLink {
  post(message: GatewayTabMessage): void;
  listen(handler: (message: GatewayWorkerMessage) => void): void;
}

export class GatewayUnanswered extends Error {
  constructor(readonly sent: boolean) {
    super(sent ? "주문 서버에 보낸 뒤 답을 받지 못했다" : "주문 서버에 보내지 못했다");
    this.name = "GatewayUnanswered";
  }
}

interface Watch {
  readonly target: BrokerAccountRef;
  readonly handlers: Set<(update: AccountUpdate) => void>;
}

export interface LinkView {
  readonly link: GatewayLink;
  readonly session: ConnectReply | null;
}

export class GatewayClient {
  private readonly watches = new Map<string, Watch>();
  private readonly waiting = new Map<number, { resolve: (outcome: GatewayOutcome) => void; reject: (error: Error) => void }>();
  private readonly linkWatchers = new Set<(view: LinkView) => void>();
  private readonly eventWatchers = new Set<(event: GatewayEvent) => void>();
  private view: LinkView = { link: "closed", session: null };
  private nextCall = 1;
  private gone = false;
  private pending: Promise<void> | null = null;

  constructor(
    private readonly worker: GatewayWorkerLink,
    private readonly ticket: () => Promise<GatewayTicket>,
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
      if (!this.gone) this.postState();
    }, TAB_HEARTBEAT_MS);
    this.postState();
  }

  call(call: GatewayCall): Promise<GatewayOutcome> {
    const callId = this.nextCall++;
    return new Promise((resolve, reject) => {
      this.waiting.set(callId, { resolve, reject });
      this.worker.post({ type: "call", callId, call });
    });
  }

  watch(target: BrokerAccountRef, handler: (update: AccountUpdate) => void): () => void {
    const id = targetId(target);
    const watch = this.watches.get(id) ?? { target, handlers: new Set() };
    const fresh = watch.handlers.size === 0;
    watch.handlers.add(handler);
    this.watches.set(id, watch);
    if (fresh) this.postState();
    return () => {
      if (!watch.handlers.delete(handler) || watch.handlers.size > 0) return;
      this.watches.delete(id);
      this.postState();
    };
  }

  watchLink(listener: (view: LinkView) => void): () => void {
    this.linkWatchers.add(listener);
    listener(this.view);
    return () => this.linkWatchers.delete(listener);
  }

  watchEvents(listener: (event: GatewayEvent) => void): () => void {
    this.eventWatchers.add(listener);
    return () => this.eventWatchers.delete(listener);
  }

  retry(): void {
    this.worker.post({ type: "retry" });
  }

  private postState(): void {
    if (this.gone) return;
    this.worker.post({ type: "state", visible: this.page.visible(), watches: [...this.watches.values()].map((watch) => watch.target) });
  }

  private onWorker(message: GatewayWorkerMessage): void {
    switch (message.type) {
      case "reply": {
        const waiting = this.waiting.get(message.callId);
        if (!waiting) return;
        this.waiting.delete(message.callId);
        if (message.outcome) waiting.resolve(message.outcome);
        else waiting.reject(new GatewayUnanswered(message.sent));
        return;
      }
      case "event": {
        const event = message.event;
        if (event.type === "account") {
          const watch = this.watches.get(targetId(event.target));
          if (watch) for (const handler of [...watch.handlers]) handler(event.update);
        }
        for (const listener of [...this.eventWatchers]) listener(event);
        return;
      }
      case "need_ticket":
        if (this.pending) return;
        this.pending = this.ticket()
          .then(
            (grant) => this.worker.post({ type: "ticket", grant }),
            () => this.worker.post({ type: "ticket", grant: null }),
          )
          .finally(() => {
            this.pending = null;
          });
        return;
      case "link":
        this.view = { link: message.link, session: message.session };
        for (const listener of [...this.linkWatchers]) listener(this.view);
        return;
    }
  }
}
