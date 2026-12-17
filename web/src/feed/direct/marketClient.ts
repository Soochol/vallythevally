import { classifyMarketRequest, type EngineMarketQuery } from "../../api/directMarketRoute";
import type { MarketRoute } from "../../api/http";
import type { EngineMarketQueryError, EngineMarketQueryOutcome } from "../../vault/engine/types";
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
  readonly resolve: (outcome: EngineMarketQueryOutcome) => void;
  readonly reject: (reason: unknown) => void;
  readonly timer: unknown;
  readonly cleanupAbort: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const QUERY_ERRORS: ReadonlySet<string> = new Set<EngineMarketQueryError>([
  "not_connected",
  "rate_limited",
  "broker_unavailable",
  "beyond_direct_range",
  "invalid_request",
  "unknown_symbol",
  "cancelled",
]);

function isOkOutcome(value: unknown): value is Extract<EngineMarketQueryOutcome, { status: "ok" }> {
  return isRecord(value) && value.status === "ok" && typeof value.json === "string";
}

function isErrOutcome(value: unknown): value is Extract<EngineMarketQueryOutcome, { status: "err" }> {
  return isRecord(value) && value.status === "err" && typeof value.reason === "string" && QUERY_ERRORS.has(value.reason);
}

const NOT_CONNECTED: EngineMarketQueryOutcome = { status: "err", reason: "not_connected" };
const BROKER_UNAVAILABLE: EngineMarketQueryOutcome = { status: "err", reason: "broker_unavailable" };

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

  query(query: EngineMarketQuery, signal?: AbortSignal): Promise<EngineMarketQueryOutcome> {
    if (signal?.aborted) return Promise.reject(abortReasonOf(signal));
    if (this.disposed || !this.deps.usable()) return Promise.resolve(NOT_CONNECTED);
    const id = this.channel.request({ type: "market_query", query });
    if (id === null) return Promise.resolve(NOT_CONNECTED);
    return new Promise<EngineMarketQueryOutcome>((resolve, reject) => {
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
        entry.resolve(BROKER_UNAVAILABLE);
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, cleanupAbort });
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async tryFetch(method: string, path: string, signal?: AbortSignal): Promise<Response | null> {
    if (signal?.aborted) throw abortReasonOf(signal);
    if (this.disposed || !this.deps.usable()) return null;
    const decision = classifyMarketRequest(method, path, this.deps.nowSec());
    if (decision.route !== "direct") return null;
    const outcome = await this.query(decision.query, signal);
    if (outcome.status !== "ok") return null;
    return new Response(outcome.json, { status: 200, headers: { "Content-Type": "application/json" } });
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
      this.take(id)?.resolve(NOT_CONNECTED);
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
      if (isOkOutcome(reply.outcome) || isErrOutcome(reply.outcome)) {
        entry.resolve(reply.outcome);
      } else {
        entry.resolve(BROKER_UNAVAILABLE);
      }
      return;
    }
    if (reply.type === "failed") {
      this.take(reply.id)?.resolve(BROKER_UNAVAILABLE);
    }
  }
}
