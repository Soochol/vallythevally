import { isBroker } from "../vault/brokerKeys";
import type { EngineAppEvent, EngineMarketData } from "../vault/engine/types";
import { ENGINE_VERSION, type EngineAppCommand, type EngineKeyListing, type VaultStatus } from "../vault/protocol";
import type { VaultLocation } from "../vault-client/config";

export type EngineState = "off" | "starting" | "ready" | "unavailable";

export const ENGINE_READY_WAIT_MS = 10_000;
export const HIDDEN_RELEASE_MS = 60_000;

const KEY_ID = /^[A-Za-z0-9_-]{43}$/;

export interface EngineSink {
  state?(state: EngineState): void;
  keys?(keys: readonly EngineKeyListing[]): void;
  event?(event: EngineAppEvent): void;
  market?(data: readonly EngineMarketData[]): void;
  reply?(reply: EngineReply): void;
}

export type EngineReply = { readonly type: string; readonly id?: number; readonly [field: string]: unknown };

const ROUTED_REPLIES: ReadonlySet<string> = new Set(["engine_query_result", "engine_order_result", "engine_order_event", "engine_audit", "public_ip", "result", "failed"]);

export interface VaultFrame {
  readonly contentWindow: { postMessage(message: unknown, targetOrigin: string): void } | null;
  remove(): void;
}

export interface PageVisibility {
  hidden(): boolean;
  onChange(handler: () => void): () => void;
}

export interface EnginePortDeps {
  readonly vault: VaultLocation;
  readonly mountFrame: (url: string) => VaultFrame;
  readonly listen: (handler: (event: Pick<MessageEvent, "origin" | "source" | "data">) => void) => () => void;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly visibility: PageVisibility;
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

export class EnginePort {
  private readonly sinks = new Set<EngineSink>();
  private frame: VaultFrame | null = null;
  private stopListening: (() => void) | null = null;
  private stopVisibility: (() => void) | null = null;
  private current: EngineState = "off";
  private nextId = 1;
  private lastWants: readonly string[] = [];
  private released = false;
  private readyTimer: unknown = null;
  private hiddenTimer: unknown = null;

  constructor(private readonly deps: EnginePortDeps) {}

  get state(): EngineState {
    return this.current;
  }

  subscribe(sink: EngineSink): () => void {
    this.sinks.add(sink);
    sink.state?.(this.current);
    return () => this.sinks.delete(sink);
  }

  start(): void {
    if (this.frame !== null) return;
    this.stopListening = this.deps.listen((event) => this.receive(event));
    this.stopVisibility = this.deps.visibility.onChange(() => this.visibilityChanged());
    this.frame = this.deps.mountFrame(this.deps.vault.url);
  }

  stop(): void {
    this.stopListening?.();
    this.stopVisibility?.();
    this.stopListening = null;
    this.stopVisibility = null;
    this.clearTimers();
    this.frame?.remove();
    this.frame = null;
    this.released = false;
    this.lastWants = [];
    this.setState("off");
  }

  command(command: EngineAppCommand): void {
    if (command.type === "want_symbols") {
      this.lastWants = command.symbols;
      if (this.released) return;
    }
    if (this.current !== "starting" && this.current !== "ready") return;
    this.post({ type: "engine_command", command });
  }

  request(message: Record<string, unknown>): number | null {
    if (this.current !== "ready" || this.frame === null) return null;
    const id = this.nextId++;
    this.frame.contentWindow?.postMessage({ ...message, id }, this.deps.vault.origin);
    return id;
  }

  answer(message: Record<string, unknown>): void {
    this.frame?.contentWindow?.postMessage(message, this.deps.vault.origin);
  }

  private post(message: Record<string, unknown>): void {
    this.frame?.contentWindow?.postMessage({ ...message, id: this.nextId++ }, this.deps.vault.origin);
  }

  private setState(next: EngineState): void {
    if (this.current === next) return;
    this.current = next;
    for (const sink of [...this.sinks]) sink.state?.(next);
  }

  private clearTimers(): void {
    if (this.readyTimer !== null) this.deps.clearTimer(this.readyTimer);
    if (this.hiddenTimer !== null) this.deps.clearTimer(this.hiddenTimer);
    this.readyTimer = null;
    this.hiddenTimer = null;
  }

  private receive(event: Pick<MessageEvent, "origin" | "source" | "data">): void {
    const frame = this.frame;
    if (frame === null || event.origin !== this.deps.vault.origin || event.source === null || event.source !== frame.contentWindow) return;
    const reply = event.data as { type?: unknown } | null;
    if (typeof reply !== "object" || reply === null) return;
    if (typeof reply.type === "string" && ROUTED_REPLIES.has(reply.type)) {
      for (const sink of [...this.sinks]) sink.reply?.(reply as EngineReply);
      return;
    }
    switch (reply.type) {
      case "ready":
      case "changed":
        return this.vaultStatus((reply as { status?: VaultStatus }).status);
      case "engine_ready":
        return this.engineReady();
      case "engine_unavailable":
        return this.unavailable();
      case "engine_keys": {
        const keys = listingsOf((reply as { keys?: unknown }).keys);
        for (const sink of [...this.sinks]) sink.keys?.(keys);
        return;
      }
      case "engine_event": {
        const body = (reply as { event?: EngineAppEvent }).event;
        if (typeof body !== "object" || body === null) return;
        for (const sink of [...this.sinks]) sink.event?.(body);
        return;
      }
      case "engine_market": {
        const data = (reply as { data?: unknown }).data;
        if (!Array.isArray(data)) return;
        for (const sink of [...this.sinks]) sink.market?.(data as EngineMarketData[]);
        return;
      }
    }
  }

  private vaultStatus(status: VaultStatus | undefined): void {
    if (this.current !== "off" || !status || !(status.keys > 0)) return;
    this.setState("starting");
    this.readyTimer = this.deps.setTimer(() => {
      this.readyTimer = null;
      if (this.current === "starting") this.unavailable();
    }, ENGINE_READY_WAIT_MS);
    this.post({ type: "engine_hello", version: ENGINE_VERSION, claimFirst: true });
  }

  private engineReady(): void {
    if (this.current !== "starting") return;
    if (this.readyTimer !== null) this.deps.clearTimer(this.readyTimer);
    this.readyTimer = null;
    this.setState("ready");
    if (!this.released && this.lastWants.length > 0) this.post({ type: "engine_command", command: { type: "want_symbols", symbols: this.lastWants } });
  }

  private unavailable(): void {
    if (this.readyTimer !== null) this.deps.clearTimer(this.readyTimer);
    this.readyTimer = null;
    this.setState("unavailable");
  }

  private visibilityChanged(): void {
    if (this.deps.visibility.hidden()) {
      if (this.hiddenTimer !== null || this.released) return;
      this.hiddenTimer = this.deps.setTimer(() => {
        this.hiddenTimer = null;
        if (!this.deps.visibility.hidden()) return;
        this.released = true;
        if (this.current === "ready" || this.current === "starting") this.post({ type: "engine_command", command: { type: "want_symbols", symbols: [] } });
      }, HIDDEN_RELEASE_MS);
      return;
    }
    if (this.hiddenTimer !== null) this.deps.clearTimer(this.hiddenTimer);
    this.hiddenTimer = null;
    if (!this.released) return;
    this.released = false;
    if ((this.current === "ready" || this.current === "starting") && this.lastWants.length > 0) this.post({ type: "engine_command", command: { type: "want_symbols", symbols: this.lastWants } });
  }
}

export function browserEnginePortDeps(vault: VaultLocation): EnginePortDeps {
  return {
    vault,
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
      window.addEventListener("message", handler);
      return () => window.removeEventListener("message", handler);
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
  };
}
