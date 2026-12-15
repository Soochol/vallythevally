import { classifyMarketRequest } from "../../api/directMarketRoute";
import type { MarketRoute } from "../../api/http";
import type { EngineMarketQueryOutcome } from "../../vault/engine/types";
import type { EnginePort, EngineReply, EngineState } from "../enginePort";

export const MARKET_QUERY_TIMEOUT_MS = 25_000;

export type MarketEngineChannel = Pick<EnginePort, "request" | "cancelMarketQuery" | "subscribe">;

export interface DirectMarketClientDeps {
  readonly usable: () => boolean;
  readonly nowSec: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly timeoutMs?: number;
}

interface PendingQuery {
  readonly resolve: (response: Response | null) => void;
  readonly reject: (reason: unknown) => void;
  readonly timer: unknown;
  readonly cleanupAbort: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function isOkOutcome(value: unknown): value is Extract<EngineMarketQueryOutcome, { status: "ok" }> {
  return isRecord(value) && value.status === "ok" && typeof value.json === "string";
}

function abortReasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

export class DirectMarketClient implements MarketRoute {
  private readonly pending = new Map<number, PendingQuery>();
  private readonly unsubscribe: () => void;
  private readonly timeoutMs: number;
  private disposed = false;

  constructor(
    private readonly channel: MarketEngineChannel,
    private readonly deps: DirectMarketClientDeps,
  ) {
    this.timeoutMs = deps.timeoutMs ?? MARKET_QUERY_TIMEOUT_MS;
    this.unsubscribe = channel.subscribe({
      state: (state) => this.onState(state),
      keys: (keys) => {
        if (keys.length === 0) this.failAll();
      },
      reply: (reply) => this.receive(reply),
    });
  }

  tryFetch(method: string, path: string, signal?: AbortSignal): Promise<Response | null> {
    if (signal?.aborted) return Promise.reject(abortReasonOf(signal));
    if (this.disposed || !this.deps.usable()) return Promise.resolve(null);
    const decision = classifyMarketRequest(method, path, this.deps.nowSec());
    if (decision.route !== "direct") return Promise.resolve(null);
    const id = this.channel.request({ type: "market_query", query: decision.query });
    if (id === null) return Promise.resolve(null);
    return new Promise<Response | null>((resolve, reject) => {
      const onAbort = () => {
        const entry = this.take(id);
        if (!entry) return;
        this.channel.cancelMarketQuery(id);
        entry.reject(abortReasonOf(signal!));
      };
      const cleanupAbort = signal
        ? () => signal.removeEventListener("abort", onAbort)
        : () => {};
      const timer = this.deps.setTimer(() => {
        const entry = this.take(id);
        if (!entry) return;
        this.channel.cancelMarketQuery(id);
        entry.resolve(null);
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, cleanupAbort });
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    this.failAll();
  }

  private take(id: number): PendingQuery | undefined {
    const entry = this.pending.get(id);
    if (!entry) return undefined;
    this.pending.delete(id);
    this.deps.clearTimer(entry.timer);
    entry.cleanupAbort();
    return entry;
  }

  private failAll(): void {
    for (const id of [...this.pending.keys()]) {
      this.take(id)?.resolve(null);
    }
  }

  private onState(state: EngineState): void {
    if (state !== "ready") this.failAll();
  }

  private receive(reply: EngineReply): void {
    if (typeof reply.id !== "number") return;
    if (reply.type === "market_query_result") {
      const entry = this.take(reply.id);
      if (!entry) return;
      if (isOkOutcome(reply.outcome)) {
        entry.resolve(new Response(reply.outcome.json, { status: 200, headers: { "Content-Type": "application/json" } }));
      } else {
        entry.resolve(null);
      }
      return;
    }
    if (reply.type === "failed") {
      this.take(reply.id)?.resolve(null);
    }
  }
}
