import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import type { ConnectRejected } from "../api/generated/contract/ConnectRejected";
import type { ConnectReply } from "../api/generated/contract/ConnectReply";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { GatewayRequest } from "../api/generated/contract/GatewayRequest";
import type { GatewayServerMessage } from "../api/generated/contract/GatewayServerMessage";
import {
  type GatewayLink,
  type GatewayTabMessage,
  type GatewayTicket,
  type GatewayWorkerMessage,
  NO_KEYS_RETRY_MS,
  NOT_CONNECTED_CLOSE,
  RECONNECT_DELAYS_MS,
  TAB_SILENCE_MS,
  TICKET_WAIT_MS,
  targetId,
  UNSENT_CALL_WAIT_MS,
} from "./protocol";

export interface GatewayTabPort {
  post(message: GatewayWorkerMessage): void;
}

export interface GatewaySocket {
  send(text: string): void;
  close(): void;
}

export interface GatewaySocketEvents {
  text(text: string): void;
  close(code: number): void;
}

export interface GatewayHubDeps {
  connect(url: string, on: GatewaySocketEvents): GatewaySocket;
  now(): number;
  later(run: () => void, ms: number): () => void;
}

interface Tab {
  visible: boolean;
  watches: Map<string, BrokerAccountRef>;
  seenAt: number;
}

interface PendingCall {
  readonly from: GatewayTabPort | null;
  readonly callId: number;
  readonly call: GatewayCall;
  wire: number | null;
  cancel: () => void;
}

type Link =
  | { readonly kind: "closed" }
  | { readonly kind: "waiting_ticket"; readonly from: GatewayTabPort; readonly cancel: () => void }
  | { readonly kind: "backoff"; readonly cancel: () => void }
  | { readonly kind: "no_keys"; readonly cancel: () => void }
  | { readonly kind: "socket"; readonly socket: GatewaySocket; session: ConnectReply | null; refused: boolean };

const NOT_CONNECTED: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };
const MAX_WIRE_ID = 0xffff_ffff;

function isRejected(value: unknown): value is ConnectRejected {
  return typeof value === "object" && value !== null && "code" in value && !("kind" in value);
}

function isSession(value: unknown): value is ConnectReply {
  return typeof value === "object" && value !== null && "brokers" in value && "orderSwitch" in value;
}

export class GatewayHub {
  private readonly tabs = new Map<GatewayTabPort, Tab>();
  private readonly calls: PendingCall[] = [];
  private readonly watched = new Map<string, BrokerAccountRef>();
  private readonly unwatched = new Map<string, BrokerAccountRef>();
  private link: Link = { kind: "closed" };
  private attempt = 0;
  private nextWire = 1;

  constructor(private readonly deps: GatewayHubDeps) {}

  receive(port: GatewayTabPort, message: GatewayTabMessage): void {
    switch (message.type) {
      case "state":
        return this.applyState(port, message.visible, message.watches);
      case "ticket":
        return this.onTicket(port, message.grant);
      case "call":
        this.touch(port);
        return this.enqueue({ from: port, callId: message.callId, call: message.call, wire: null, cancel: () => {} });
      case "retry":
        return this.retryNow();
      case "bye":
        return this.detach(port);
    }
  }

  sweep(): void {
    const cutoff = this.deps.now() - TAB_SILENCE_MS;
    for (const [port, tab] of [...this.tabs]) if (tab.seenAt < cutoff) this.detach(port);
  }

  linkState(): GatewayLink {
    switch (this.link.kind) {
      case "socket":
        return this.link.session ? "open" : "connecting";
      case "no_keys":
        return "no_keys";
      case "backoff":
        return "backoff";
      case "closed":
        return "closed";
      case "waiting_ticket":
        return "connecting";
    }
  }

  watchedTargets(): BrokerAccountRef[] {
    return [...this.watched.values()];
  }

  private touch(port: GatewayTabPort): Tab {
    const tab = this.tabs.get(port) ?? { visible: false, watches: new Map<string, BrokerAccountRef>(), seenAt: 0 };
    tab.seenAt = this.deps.now();
    if (!this.tabs.has(port)) {
      this.tabs.set(port, tab);
      this.ensureLink();
    }
    return tab;
  }

  private applyState(port: GatewayTabPort, visible: boolean, watches: readonly BrokerAccountRef[]): void {
    const tab = this.touch(port);
    tab.visible = visible;
    tab.watches = new Map(watches.map((target) => [targetId(target), target] as const));
    this.syncWatches();
    port.post(this.linkMessage());
  }

  private detach(port: GatewayTabPort): void {
    if (!this.tabs.has(port)) return;
    for (const call of [...this.calls]) {
      if (call.from !== port) continue;
      this.drop(call);
      this.answer(call, null);
    }
    this.tabs.delete(port);
    this.syncWatches();
    if (this.link.kind === "waiting_ticket" && this.link.from === port) {
      this.link.cancel();
      this.link = { kind: "closed" };
    }
    if (this.tabs.size === 0) {
      this.shutdown();
      return;
    }
    this.ensureLink();
  }

  private shutdown(): void {
    const link = this.link;
    this.link = { kind: "closed" };
    if (link.kind === "socket") link.socket.close();
    else if (link.kind !== "closed") link.cancel();
    this.failSent(null);
  }

  private desiredWatches(): Map<string, BrokerAccountRef> {
    const union = new Map<string, BrokerAccountRef>();
    for (const tab of this.tabs.values()) if (tab.visible) for (const [id, target] of tab.watches) union.set(id, target);
    return union;
  }

  private syncWatches(): void {
    const desired = this.desiredWatches();
    for (const [id, target] of desired) {
      if (this.watched.has(id)) continue;
      this.watched.set(id, target);
      this.unwatched.delete(id);
      if (this.ready()) this.sendInternal({ type: "watch_account", target });
    }
    for (const [id, target] of [...this.watched]) {
      if (desired.has(id)) continue;
      this.watched.delete(id);
      if (this.ready()) this.sendInternal({ type: "unwatch_account", target });
      else this.unwatched.set(id, target);
    }
  }

  private ready(): boolean {
    return this.link.kind === "socket" && this.link.session !== null;
  }

  private enqueue(call: PendingCall): void {
    if (this.link.kind === "no_keys" && call.call.type !== "detach") {
      this.answer(call, NOT_CONNECTED);
      return;
    }
    if (this.link.kind === "no_keys") {
      this.link.cancel();
      this.link = { kind: "closed" };
    }
    this.calls.push(call);
    if (this.ready()) {
      this.transmit(call);
      return;
    }
    call.cancel = this.deps.later(() => {
      if (call.wire !== null || !this.calls.includes(call)) return;
      this.drop(call);
      this.answer(call, null);
    }, UNSENT_CALL_WAIT_MS);
    this.ensureLink();
  }

  private sendInternal(call: GatewayCall): void {
    const pending: PendingCall = { from: null, callId: 0, call, wire: null, cancel: () => {} };
    this.calls.push(pending);
    this.transmit(pending);
  }

  private transmit(call: PendingCall): void {
    if (this.link.kind !== "socket" || !this.link.session) return;
    call.cancel();
    call.wire = this.nextWire;
    this.nextWire = this.nextWire >= MAX_WIRE_ID ? 1 : this.nextWire + 1;
    const request: GatewayRequest = { id: call.wire, call: call.call };
    this.link.socket.send(JSON.stringify(request));
  }

  private drop(call: PendingCall): void {
    call.cancel();
    const index = this.calls.indexOf(call);
    if (index >= 0) this.calls.splice(index, 1);
  }

  private answer(call: PendingCall, outcome: GatewayOutcome | null): void {
    if (call.from && this.tabs.has(call.from)) call.from.post({ type: "reply", callId: call.callId, outcome, sent: call.wire !== null });
  }

  private failSent(outcome: GatewayOutcome | null): void {
    for (const call of [...this.calls]) {
      if (call.wire === null) continue;
      this.answer(call, outcome);
      this.drop(call);
    }
  }

  private failUnsent(outcome: GatewayOutcome): void {
    for (const call of [...this.calls]) {
      if (call.wire !== null) continue;
      this.drop(call);
      this.answer(call, outcome);
    }
  }

  private ticketSource(): GatewayTabPort | null {
    let fallback: GatewayTabPort | null = null;
    for (const [port, tab] of this.tabs) {
      if (tab.visible) return port;
      fallback ??= port;
    }
    return fallback;
  }

  private ensureLink(): void {
    if (this.link.kind !== "closed" || this.tabs.size === 0) return;
    const from = this.ticketSource();
    if (!from) return;
    const cancel = this.deps.later(() => {
      if (this.link.kind === "waiting_ticket" && this.link.from === from) this.backoff();
    }, TICKET_WAIT_MS);
    this.link = { kind: "waiting_ticket", from, cancel };
    this.broadcast(this.linkMessage());
    from.post({ type: "need_ticket" });
  }

  private onTicket(port: GatewayTabPort, grant: GatewayTicket | null): void {
    if (this.link.kind !== "waiting_ticket" || this.link.from !== port) return;
    this.link.cancel();
    this.link = { kind: "closed" };
    if (!grant) {
      this.backoff();
      return;
    }
    if (this.tabs.size === 0) return;
    const url = `${grant.url}${grant.url.includes("?") ? "&" : "?"}ticket=${encodeURIComponent(grant.ticket)}`;
    const holder: { socket: GatewaySocket | null } = { socket: null };
    const mine = () => this.link.kind === "socket" && this.link.socket === holder.socket;
    holder.socket = this.deps.connect(url, {
      text: (text) => {
        if (mine()) this.onText(text);
      },
      close: (code) => {
        if (mine()) this.onClose(code);
      },
    });
    this.link = { kind: "socket", socket: holder.socket, session: null, refused: false };
  }

  private retryNow(): void {
    if (this.ready()) {
      for (const target of this.watched.values()) this.sendInternal({ type: "watch_account", target });
      return;
    }
    if (this.link.kind === "no_keys" || this.link.kind === "backoff") {
      this.link.cancel();
      this.link = { kind: "closed" };
    }
    this.attempt = 0;
    this.ensureLink();
  }

  private backoff(): void {
    if (this.link.kind === "socket") this.link.socket.close();
    else if (this.link.kind !== "closed") this.link.cancel();
    this.link = { kind: "closed" };
    if (this.tabs.size === 0) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)]!;
    this.attempt++;
    const cancel = this.deps.later(() => {
      if (this.link.kind !== "backoff") return;
      this.link = { kind: "closed" };
      this.ensureLink();
    }, delay);
    this.link = { kind: "backoff", cancel };
    this.broadcast(this.linkMessage());
  }

  private noKeys(): void {
    this.link = { kind: "closed" };
    this.failUnsent(NOT_CONNECTED);
    const cancel = this.deps.later(() => {
      if (this.link.kind !== "no_keys") return;
      this.link = { kind: "closed" };
      this.ensureLink();
    }, NO_KEYS_RETRY_MS);
    this.link = { kind: "no_keys", cancel };
    this.broadcast(this.linkMessage());
  }

  private onClose(code: number): void {
    const refused = this.link.kind === "socket" && this.link.refused;
    this.failSent(null);
    if (refused || code === NOT_CONNECTED_CLOSE) {
      this.noKeys();
      return;
    }
    this.backoff();
  }

  private onText(text: string): void {
    if (this.link.kind !== "socket") return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!this.link.session) {
      if (isSession(message)) {
        this.link.session = message;
        this.attempt = 0;
        this.broadcast(this.linkMessage());
        for (const target of this.unwatched.values()) this.sendInternal({ type: "unwatch_account", target });
        this.unwatched.clear();
        for (const target of this.watched.values()) this.sendInternal({ type: "watch_account", target });
        for (const call of [...this.calls]) if (call.wire === null) this.transmit(call);
      } else if (isRejected(message)) {
        this.link.refused = true;
      }
      return;
    }
    const server = message as GatewayServerMessage;
    if (server.kind === "response") {
      const call = this.calls.find((pending) => pending.wire === server.id);
      if (!call) return;
      this.drop(call);
      this.answer(call, server.outcome);
      return;
    }
    if (server.kind !== "event") return;
    if (server.type === "account") {
      const id = targetId(server.target);
      for (const [port, tab] of this.tabs) if (tab.visible && tab.watches.has(id)) port.post({ type: "event", event: server });
      return;
    }
    if (server.type === "token_return") return;
    this.broadcast({ type: "event", event: server });
  }

  private linkMessage(): GatewayWorkerMessage {
    return { type: "link", link: this.linkState(), session: this.link.kind === "socket" ? this.link.session : null };
  }

  private broadcast(message: GatewayWorkerMessage): void {
    for (const port of this.tabs.keys()) port.post(message);
  }
}
