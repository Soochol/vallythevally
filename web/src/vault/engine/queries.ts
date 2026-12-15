import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { EngineAccountQuery, EngineAccountTarget, EngineOrderEvent, EngineOrderWire } from "./types";

export interface QueryTarget {
  queryResult(id: number, outcome: GatewayOutcome, text?: string): void;
}

export interface QueryDeskDeps {
  readonly engineReady: () => boolean;
  readonly send: (command: EngineOrderWire) => void;
}

const NOT_CONNECTED: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };

export class QueryDesk<TPort extends QueryTarget = QueryTarget> {
  private readonly pending = new Map<number, { readonly port: TPort; readonly id: number }>();
  private counter = 0;

  constructor(private readonly deps: QueryDeskDeps) {}

  ask(port: TPort, id: number, target: EngineAccountTarget, query: EngineAccountQuery): void {
    if (!this.deps.engineReady()) return port.queryResult(id, NOT_CONNECTED);
    this.counter += 1;
    const request = this.counter;
    this.pending.set(request, { port, id });
    this.deps.send({ type: "query_account", request, target, query });
  }

  onEvent(event: EngineOrderEvent): boolean {
    if (event.type !== "account_query_result") return false;
    const waiter = this.pending.get(event.request);
    if (waiter === undefined) return true;
    this.pending.delete(event.request);
    waiter.port.queryResult(waiter.id, event.outcome, event.text);
    return true;
  }

  drop(port: TPort): void {
    for (const [request, waiter] of [...this.pending]) {
      if (waiter.port === port) this.pending.delete(request);
    }
  }

  lock(): void {
    const waiters = [...this.pending.values()];
    this.pending.clear();
    for (const waiter of waiters) waiter.port.queryResult(waiter.id, NOT_CONNECTED);
  }
}
