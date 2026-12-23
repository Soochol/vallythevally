import { isDesktopApp, readShellInfo } from "../shell";
import { isBroker, isBrokerAccount } from "../vault/brokerKeys";
import type { AppOnlyAccountListing } from "../vault/engine/keys";
import type { KisBridgeConfig } from "../vault/engine/kisBridge";
import { decodeMarketBatch } from "../vault/engine/marketWire";
import type { MarketTiming, OrderTiming } from "../vault/engine/portProtocol";
import type { EngineAppEvent, EngineMarketData } from "../vault/engine/types";
import { ENGINE_VERSION, type EngineAppCommand, type EngineKeyListing, type EnginePlace, type EngineUnavailableReason, type VaultStatus, type VenueBookWant } from "../vault/protocol";
import type { VaultLocation } from "../vault-client/config";
import { sameSymbols, sameVenueBooks } from "./seats";

export type EngineState = "off" | "starting" | "ready" | "unavailable";

export type VaultReport = { readonly type: "unknown" } | { readonly type: "silent" } | { readonly type: "keys"; readonly count: number };

export const VAULT_UNKNOWN: VaultReport = { type: "unknown" };

export const ENGINE_READY_WAIT_MS = 10_000;
const OTHER_ENGINE_RETRY_MS = 2_000;
const LOAD_FAILED_RETRY_MS = 10_000;
const MAX_LOAD_RETRIES = 3;

type UnavailableCause = EngineUnavailableReason | "timeout" | "protocol";

export interface ShellBridgeConfig extends KisBridgeConfig {
  readonly tossPort?: number;
  readonly tossTicket?: string;
}

interface SentWants {
  readonly symbols: readonly string[];
  readonly held: readonly string[];
  readonly bookSymbols: readonly string[];
  readonly venueBooks: readonly VenueBookWant[];
  readonly windows: number;
  readonly hidden: boolean;
}

const NO_WANTS: SentWants = { symbols: [], held: [], bookSymbols: [], venueBooks: [], windows: 0, hidden: false };

const KEY_ID = /^[A-Za-z0-9_-]{43}$/;

export interface EngineSink {
  vault?(report: VaultReport): void;
  state?(state: EngineState): void;
  keys?(keys: readonly EngineKeyListing[], appOnly?: readonly AppOnlyAccountListing[]): void;
  event?(event: EngineAppEvent): void;
  locked?(): void;
  allKeysRemoved?(): void;
  market?(data: readonly EngineMarketData[]): void;
  reply?(reply: EngineReply): void;
}

export type EngineReply = { readonly type: string; readonly id?: number; readonly [field: string]: unknown };

export interface MarketMeasureEntry extends MarketTiming {
  readonly t4: number;
  readonly t5: number;
  readonly markers: readonly (
    | { readonly kind: "book"; readonly symbol: string; readonly totalAskQuantity: number }
    | { readonly kind: "trades"; readonly symbol: string; readonly prices: readonly number[] }
  )[];
}

export interface OrderMeasureEntry extends OrderTiming {
  readonly key: string;
  readonly tAppResult: number;
}

export interface MeasureBuffer {
  readonly market: MarketMeasureEntry[];
  readonly orders: OrderMeasureEntry[];
}

const WORKER_ROUTED_REPLIES: ReadonlySet<string> = new Set(["query_result", "market_query_result", "order_result", "order_event", "done", "failed"]);
const FRAME_ROUTED_REPLIES: ReadonlySet<string> = new Set(["public_ip", "result", "failed"]);

export interface WorkerPort {
  postMessage(message: unknown): void;
  set onmessage(handler: ((event: { readonly data: unknown }) => void) | null);
  start(): void;
  close(): void;
}

export interface VaultFrame {
  readonly contentWindow: { postMessage(message: unknown, targetOrigin: string): void } | null;
  remove(): void;
}

export interface PageVisibility {
  hidden(): boolean;
  onChange(handler: () => void): () => void;
}

export type FrameMessageEvent = Pick<MessageEvent, "origin" | "source" | "data"> & { readonly ports?: readonly WorkerPort[] };

export interface EnginePortDeps {
  readonly vault: VaultLocation;
  readonly mountFrame: (url: string) => VaultFrame;
  readonly listen: (handler: (event: FrameMessageEvent) => void) => () => void;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly visibility: PageVisibility;
  readonly measure?: boolean;
  readonly place?: EnginePlace;
  readonly readShellBridge?: () => Promise<ShellBridgeConfig | null>;
  readonly epochNow?: () => number;
  readonly recordMeasure?: (kind: "market" | "order", entry: MarketMeasureEntry | OrderMeasureEntry) => void;
}

export function listingsOf(value: unknown): EngineKeyListing[] {
  if (!Array.isArray(value)) return [];
  const listings: EngineKeyListing[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const { id, broker, alias, disabled } = item as { id?: unknown; broker?: unknown; alias?: unknown; disabled?: unknown };
    if (typeof id !== "string" || !KEY_ID.test(id) || !isBroker(broker) || typeof alias !== "string") continue;
    listings.push({ id, broker, alias, disabled: disabled === true });
  }
  return listings;
}

export function appOnlyOf(value: unknown): AppOnlyAccountListing[] {
  if (!Array.isArray(value)) return [];
  const items: AppOnlyAccountListing[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const { id, broker, brokerAccount, alias } = item as { id?: unknown; broker?: unknown; brokerAccount?: unknown; alias?: unknown };
    if (typeof id !== "string" || !KEY_ID.test(id) || !isBroker(broker) || typeof alias !== "string") continue;
    if (brokerAccount !== null && !isBrokerAccount(brokerAccount)) continue;
    items.push({ id, broker, brokerAccount, alias });
  }
  return items;
}

function marketMarkersOf(data: readonly EngineMarketData[]): MarketMeasureEntry["markers"] {
  const markers: MarketMeasureEntry["markers"][number][] = [];
  for (const item of data) {
    if (item.type === "book") markers.push({ kind: "book", symbol: item.symbol, totalAskQuantity: item.state.totalAskQuantity });
    else if (item.type === "trades" && item.prints.length > 0) markers.push({ kind: "trades", symbol: item.symbol, prices: item.prints.map((print) => print.price) });
  }
  return markers;
}

export class EnginePort {
  private readonly sinks = new Set<EngineSink>();
  private frame: VaultFrame | null = null;
  private workerPort: WorkerPort | null = null;
  private stopListening: (() => void) | null = null;
  private stopVisibility: (() => void) | null = null;
  private current: EngineState = "off";
  private nextId = 1;
  private clearKeysRequestId: number | null = null;
  private lastWants: SentWants = NO_WANTS;
  private lastSentWants: SentWants = NO_WANTS;
  private readyTimer: unknown = null;
  private vaultTimer: unknown = null;
  private retryTimer: unknown = null;
  private retryCount = 0;
  private vaultKeys = 0;
  private vaultReport: VaultReport = VAULT_UNKNOWN;
  private bridgePromise: Promise<ShellBridgeConfig | null> | null = null;
  private bridgeResolved = false;
  private bridgeValue: ShellBridgeConfig | null = null;
  private startEpoch = 0;

  constructor(private readonly deps: EnginePortDeps) {}

  get state(): EngineState {
    return this.current;
  }

  get isMeasuring(): boolean {
    return this.deps.measure === true;
  }

  subscribe(sink: EngineSink): () => void {
    this.sinks.add(sink);
    sink.vault?.(this.vaultReport);
    sink.state?.(this.current);
    return () => this.sinks.delete(sink);
  }

  start(): void {
    if (this.frame !== null) return;
    this.startEpoch += 1;
    if (this.deps.readShellBridge && !this.bridgeResolved && this.bridgePromise === null) {
      const pending = this.deps
        .readShellBridge()
        .catch(() => null)
        .then((bridge) => {
          this.bridgeValue = bridge;
          this.bridgeResolved = true;
          return bridge;
        });
      this.bridgePromise = pending;
    }
    this.stopListening = this.deps.listen((event) => this.receiveFrame(event));
    this.stopVisibility = this.deps.visibility.onChange(() => this.syncWants());
    this.frame = this.deps.mountFrame(this.deps.vault.url);
    this.vaultTimer = this.deps.setTimer(() => {
      this.vaultTimer = null;
      this.reportVault({ type: "silent" });
    }, ENGINE_READY_WAIT_MS);
  }

  stop(): void {
    this.startEpoch += 1;
    this.stopListening?.();
    this.stopVisibility?.();
    this.stopListening = null;
    this.stopVisibility = null;
    this.clearTimers();
    this.closeWorkerPort();
    this.frame?.remove();
    this.frame = null;
    this.lastWants = NO_WANTS;
    this.lastSentWants = NO_WANTS;
    this.retryCount = 0;
    this.vaultKeys = 0;
    this.clearKeysRequestId = null;
    this.reportVault(VAULT_UNKNOWN);
    this.setState("off");
  }

  setWants(
    symbols: readonly string[],
    held: readonly string[] = [],
    windows = 0,
    bookSymbols: readonly string[] = [],
    venueBooks: readonly VenueBookWant[] = [],
  ): void {
    this.lastWants = { symbols, held, bookSymbols, venueBooks, windows, hidden: false };
    this.syncWants();
  }

  command(command: EngineAppCommand): void {
    if (command.type === "want_symbols") {
      this.setWants(command.symbols, command.held, command.windows, command.bookSymbols, command.venueBooks);
      return;
    }
    if ((this.current !== "starting" && this.current !== "ready") || this.workerPort === null) return;
    this.workerPort.postMessage({ type: "command", id: this.nextId++, command });
  }

  request(message: Record<string, unknown>): number | null {
    if (message.type === "clear_keys" || message.type === "public_ip") {
      if (this.frame === null || this.frame.contentWindow === null || this.vaultReport.type !== "keys") return null;
      const id = this.nextId++;
      if (message.type === "clear_keys") this.clearKeysRequestId = id;
      this.frame.contentWindow.postMessage({ ...message, id }, this.deps.vault.origin);
      return id;
    }
    if (this.current !== "ready") return null;
    if (this.workerPort === null) return null;
    const id = this.nextId++;
    this.workerPort.postMessage({ ...message, id });
    return id;
  }

  cancelMarketQuery(id: number): void {
    if (this.current !== "ready" || this.workerPort === null) return;
    this.workerPort.postMessage({ type: "market_query_cancel", id });
  }

  private postFrame(message: Record<string, unknown>): void {
    this.frame?.contentWindow?.postMessage({ ...message, id: this.nextId++ }, this.deps.vault.origin);
  }

  private activeWants(): SentWants {
    return { ...this.lastWants, hidden: this.deps.visibility.hidden() };
  }

  private syncWants(): void {
    const next = this.activeWants();
    const sent = this.lastSentWants;
    if (
      sameSymbols(next.symbols, sent.symbols) &&
      sameSymbols(next.held, sent.held) &&
      sameSymbols(next.bookSymbols, sent.bookSymbols) &&
      sameVenueBooks(next.venueBooks, sent.venueBooks) &&
      next.windows === sent.windows &&
      next.hidden === sent.hidden
    ) return;
    this.postWants(next);
  }

  private postWants(wants: SentWants): void {
    if ((this.current !== "starting" && this.current !== "ready") || this.workerPort === null) return;
    this.lastSentWants = wants;
    const { symbols, held, bookSymbols, venueBooks, windows, hidden } = wants;
    this.workerPort.postMessage({
      type: "command",
      id: this.nextId++,
      command: {
        type: "want_symbols",
        symbols,
        ...(held.length > 0 ? { held } : {}),
        ...(bookSymbols.length > 0 ? { bookSymbols } : {}),
        ...(venueBooks.length > 0 ? { venueBooks } : {}),
        ...(windows > 0 ? { windows } : {}),
        ...(hidden ? { hidden } : {}),
      },
    });
  }

  private closeWorkerPort(): void {
    this.lastSentWants = NO_WANTS;
    const port = this.workerPort;
    if (!port) return;
    this.workerPort = null;
    port.onmessage = null;
    try {
      port.postMessage({ type: "bye" });
    } finally {
      port.close();
    }
  }

  private setState(next: EngineState): void {
    if (this.current === next) return;
    this.current = next;
    for (const sink of [...this.sinks]) sink.state?.(next);
  }

  private reportVault(next: VaultReport): void {
    const previous = this.vaultReport;
    if (previous.type === next.type && (previous.type !== "keys" || (next.type === "keys" && previous.count === next.count))) return;
    this.vaultReport = next;
    for (const sink of [...this.sinks]) sink.vault?.(next);
  }

  private clearVaultTimer(): void {
    if (this.vaultTimer !== null) this.deps.clearTimer(this.vaultTimer);
    this.vaultTimer = null;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) this.deps.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }

  private clearTimers(): void {
    this.clearVaultTimer();
    this.clearRetryTimer();
    if (this.readyTimer !== null) this.deps.clearTimer(this.readyTimer);
    this.readyTimer = null;
  }

  private receiveFrame(event: FrameMessageEvent): void {
    const frame = this.frame;
    if (frame === null || event.origin !== this.deps.vault.origin || event.source === null || event.source !== frame.contentWindow) return;
    const reply = event.data as { type?: unknown; version?: unknown; id?: unknown; reason?: unknown; status?: VaultStatus } | null;
    if (typeof reply !== "object" || reply === null) return;
    if (typeof reply.type === "string" && FRAME_ROUTED_REPLIES.has(reply.type)) {
      if (reply.type === "result" && reply.status !== undefined) this.vaultStatus(reply.status);
      if (this.clearKeysRequestId !== null && reply.id === this.clearKeysRequestId) {
        this.clearKeysRequestId = null;
        if (reply.type === "result" && reply.status?.keys === 0) this.reportAllKeysRemoved();
      }
      for (const sink of [...this.sinks]) sink.reply?.(reply as EngineReply);
      return;
    }
    switch (reply.type) {
      case "ready":
        return this.vaultStatus(reply.status);
      case "changed":
        this.vaultStatus(reply.status);
        if (reply.reason === "key_removed" && reply.status?.keys === 0) this.reportAllKeysRemoved();
        return;
      case "unavailable":
        this.clearVaultTimer();
        return this.reportVault({ type: "silent" });
      case "engine_port": {
        const port = event.ports?.[0];
        if (!port || reply.version !== ENGINE_VERSION) return this.unavailable("version");
        this.bindWorkerPort(port);
        return;
      }
      case "engine_unavailable": {
        const reason = (reply as { reason?: unknown }).reason;
        const cause: UnavailableCause =
          reason === "other_engine" || reason === "load_failed" || reason === "version" || reason === "no_shared_worker" || reason === "session_unavailable"
            ? reason
            : "protocol";
        return this.unavailable(cause);
      }
    }
  }

  private bindWorkerPort(port: WorkerPort): void {
    this.closeWorkerPort();
    this.workerPort = port;
    port.onmessage = (event) => this.receiveWorker(event.data);
    port.start();
  }

  private receiveWorker(raw: unknown): void {
    const reply = raw as { type?: unknown; version?: unknown; keys?: unknown; appOnly?: unknown; event?: unknown; buffer?: unknown; timing?: unknown; key?: unknown } | null;
    if (typeof reply !== "object" || reply === null) return;
    if (typeof reply.type === "string" && WORKER_ROUTED_REPLIES.has(reply.type)) {
      if (this.deps.measure && this.deps.recordMeasure && this.deps.epochNow && reply.type === "order_result" && typeof reply.key === "string" && typeof reply.timing === "object" && reply.timing !== null) {
        this.deps.recordMeasure("order", { ...(reply.timing as OrderTiming), key: reply.key, tAppResult: this.deps.epochNow() });
      }
      for (const sink of [...this.sinks]) sink.reply?.(reply as EngineReply);
      return;
    }
    switch (reply.type) {
      case "ready":
        if (reply.version !== ENGINE_VERSION) return this.unavailable("version");
        return this.engineReady();
      case "unavailable": {
        const reason = (reply as { reason?: unknown }).reason;
        const cause: UnavailableCause = reason === "other_engine" || reason === "load_failed" ? reason : "protocol";
        return this.unavailable(cause);
      }
      case "locked":
        if (this.readyTimer !== null) this.deps.clearTimer(this.readyTimer);
        this.readyTimer = null;
        this.clearRetryTimer();
        this.closeWorkerPort();
        for (const sink of [...this.sinks]) sink.locked?.();
        this.setState("off");
        return;
      case "keys": {
        const keys = listingsOf(reply.keys);
        const appOnly = appOnlyOf(reply.appOnly);
        for (const sink of [...this.sinks]) sink.keys?.(keys, appOnly);
        return;
      }
      case "event": {
        const body = reply.event as EngineAppEvent | undefined;
        if (typeof body !== "object" || body === null) return;
        for (const sink of [...this.sinks]) sink.event?.(body);
        return;
      }
      case "market_bin": {
        if (!(reply.buffer instanceof ArrayBuffer)) return;
        const { measure, recordMeasure, epochNow } = this.deps;
        const timing = measure && recordMeasure && epochNow && typeof reply.timing === "object" && reply.timing !== null ? (reply.timing as MarketTiming) : null;
        const t4 = timing !== null && epochNow ? epochNow() : undefined;
        const market = decodeMarketBatch(reply.buffer);
        if (market === null) return;
        for (const sink of [...this.sinks]) sink.market?.(market);
        if (timing !== null && t4 !== undefined && recordMeasure && epochNow) {
          recordMeasure("market", { ...timing, t4, t5: epochNow(), markers: marketMarkersOf(market) });
        }
        return;
      }
    }
  }

  private reportAllKeysRemoved(): void {
    for (const sink of [...this.sinks]) sink.allKeysRemoved?.();
  }

  private vaultStatus(status: VaultStatus | undefined): void {
    if (!status) return;
    this.clearVaultTimer();
    this.vaultKeys = status.keys;
    this.reportVault({ type: "keys", count: status.keys });
    if (!(status.keys > 0)) {
      this.clearRetryTimer();
      this.retryCount = 0;
      if (this.current === "unavailable") this.setState("off");
      return;
    }
    if (this.current !== "off") return;
    this.beginStart();
  }

  private beginStart(): void {
    this.clearRetryTimer();
    this.setState("starting");
    this.readyTimer = this.deps.setTimer(() => {
      this.readyTimer = null;
      if (this.current === "starting") this.unavailable("timeout");
    }, ENGINE_READY_WAIT_MS);
    const sendHello = (bridge: ShellBridgeConfig | null) => {
      if (bridge !== null) {
        this.postFrame({
          type: "shell_bridge",
          port: bridge.port,
          ticket: bridge.ticket,
          ...(bridge.tossPort !== undefined && bridge.tossTicket !== undefined
            ? { tossPort: bridge.tossPort, tossTicket: bridge.tossTicket }
            : {}),
        });
      }
      this.postFrame({
        type: "engine_hello",
        version: ENGINE_VERSION,
        claimFirst: true,
        ...(this.deps.place === "app" ? { place: "app" } : {}),
        ...(this.deps.measure ? { measure: true } : {}),
      });
    };
    if (!this.deps.readShellBridge) {
      sendHello(null);
      return;
    }
    if (this.bridgeResolved) {
      sendHello(this.bridgeValue);
      return;
    }
    const epoch = this.startEpoch;
    const pending = this.bridgePromise ?? this.deps.readShellBridge().catch(() => null);
    void pending.then((bridge) => {
      if (this.startEpoch !== epoch || this.current !== "starting") return;
      this.bridgeValue = bridge;
      this.bridgeResolved = true;
      sendHello(bridge);
    });
  }

  private engineReady(): void {
    if (this.current !== "starting") return;
    if (this.readyTimer !== null) this.deps.clearTimer(this.readyTimer);
    this.readyTimer = null;
    this.clearRetryTimer();
    this.retryCount = 0;
    this.setState("ready");
    const active = this.activeWants();
    if (active.symbols.length > 0 || active.held.length > 0) this.postWants(active);
  }

  private retryDelayFor(cause: UnavailableCause): number | null {
    if (cause === "other_engine") return OTHER_ENGINE_RETRY_MS;
    if (cause === "load_failed" || cause === "timeout") {
      if (this.retryCount >= MAX_LOAD_RETRIES) return null;
      this.retryCount += 1;
      return LOAD_FAILED_RETRY_MS;
    }
    return null;
  }

  private unavailable(cause: UnavailableCause = "protocol"): void {
    if (this.readyTimer !== null) this.deps.clearTimer(this.readyTimer);
    this.readyTimer = null;
    this.clearRetryTimer();
    this.closeWorkerPort();
    this.setState("unavailable");
    const delay = this.frame !== null && this.vaultKeys > 0 ? this.retryDelayFor(cause) : null;
    if (delay === null) return;
    const epoch = this.startEpoch;
    this.retryTimer = this.deps.setTimer(() => {
      this.retryTimer = null;
      if (this.startEpoch !== epoch || this.frame === null || this.current !== "unavailable" || !(this.vaultKeys > 0)) return;
      this.beginStart();
    }, delay);
  }
}

export function measureMetaOn(doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): boolean {
  return doc?.querySelector('meta[name="tikk-measure"]')?.getAttribute("content") === "on";
}

export function browserEnginePortDeps(vault: VaultLocation): EnginePortDeps {
  const measure = measureMetaOn();
  const desktop = isDesktopApp();
  const buffer: MeasureBuffer | null = measure ? { market: [], orders: [] } : null;
  if (buffer) (window as unknown as { __tikkMeasure?: MeasureBuffer }).__tikkMeasure = buffer;
  return {
    vault,
    ...(desktop
      ? {
          place: "app" as const,
          readShellBridge: async () => {
            const info = await readShellInfo();
            if (info === null) return null;
            return {
              port: info.kisBridgePort,
              ticket: info.kisBridgeTicket,
              ...(info.tossBridgePort !== undefined && info.tossBridgeTicket !== undefined
                ? { tossPort: info.tossBridgePort, tossTicket: info.tossBridgeTicket }
                : {}),
            };
          },
        }
      : {}),
    mountFrame: (url) => {
      const frame = document.createElement("iframe");
      frame.hidden = true;
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.src = url;
      document.body.append(frame);
      return { get contentWindow() { return frame.contentWindow; }, remove: () => frame.remove() };
    },
    listen: (handler) => {
      const wrapped = (event: MessageEvent) =>
        handler({
          origin: event.origin,
          source: event.source,
          data: event.data,
          ports: event.ports.map((port) => ({
            postMessage: (message) => port.postMessage(message),
            set onmessage(listener: ((event: { readonly data: unknown }) => void) | null) {
              port.onmessage = listener;
            },
            start: () => port.start(),
            close: () => port.close(),
          })),
        });
      window.addEventListener("message", wrapped);
      return () => window.removeEventListener("message", wrapped);
    },
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (handle) => clearTimeout(handle as number),
    visibility: {
      hidden: () => document.visibilityState === "hidden",
      onChange: (handler) => {
        document.addEventListener("visibilitychange", handler);
        return () => document.removeEventListener("visibilitychange", handler);
      },
    },
    ...(measure
      ? {
          measure: true,
          epochNow: () => performance.timeOrigin + performance.now(),
          recordMeasure: (kind: "market" | "order", entry: MarketMeasureEntry | OrderMeasureEntry) => {
            if (!buffer) return;
            if (kind === "market") buffer.market.push(entry as MarketMeasureEntry);
            else buffer.orders.push(entry as OrderMeasureEntry);
          },
        }
      : {}),
  };
}
