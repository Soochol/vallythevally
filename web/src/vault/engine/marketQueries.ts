import type { EngineMarketEvent, EngineMarketQuery, EngineMarketQueryOutcome, EngineMarketWire } from "./types";

export interface MarketQueryTarget {
  marketQueryResult(id: number, outcome: EngineMarketQueryOutcome): void;
}

export interface MarketQueryDeskDeps {
  readonly engineReady: () => boolean;
  readonly send: (command: EngineMarketWire) => void;
}

const NOT_CONNECTED: EngineMarketQueryOutcome = { status: "err", reason: "not_connected" };
const CANCELLED: EngineMarketQueryOutcome = { status: "err", reason: "cancelled" };

export class MarketQueryDesk<TPort extends MarketQueryTarget = MarketQueryTarget> {
  private readonly pending = new Map<number, { readonly port: TPort; readonly id: number }>();
  private counter = 0;

  constructor(private readonly deps: MarketQueryDeskDeps) {}

  ask(port: TPort, id: number, query: EngineMarketQuery): void {
    if (!this.deps.engineReady()) return port.marketQueryResult(id, NOT_CONNECTED);
    this.counter += 1;
    const request = this.counter;
    this.pending.set(request, { port, id });
    this.deps.send({ type: "query_market", request, query });
  }

  cancel(port: TPort, id: number): void {
    for (const [request, waiter] of this.pending) {
      if (waiter.port !== port || waiter.id !== id) continue;
      this.pending.delete(request);
      if (this.deps.engineReady()) this.deps.send({ type: "cancel_market_query", request });
      waiter.port.marketQueryResult(waiter.id, CANCELLED);
      return;
    }
  }

  onEvent(event: EngineMarketEvent): boolean {
    if (event.type !== "market_query_result") return false;
    const waiter = this.pending.get(event.request);
    if (waiter === undefined) return true;
    this.pending.delete(event.request);
    waiter.port.marketQueryResult(waiter.id, event.outcome);
    return true;
  }

  drop(port: TPort): void {
    const ready = this.deps.engineReady();
    for (const [request, waiter] of [...this.pending]) {
      if (waiter.port !== port) continue;
      this.pending.delete(request);
      if (ready) this.deps.send({ type: "cancel_market_query", request });
    }
  }

  lock(): void {
    const waiters = [...this.pending.values()];
    this.pending.clear();
    for (const waiter of waiters) waiter.port.marketQueryResult(waiter.id, NOT_CONNECTED);
  }
}
