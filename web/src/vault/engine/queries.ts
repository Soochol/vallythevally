import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { VaultReply } from "../protocol";
import type { EngineAccountQuery, EngineAccountTarget, EngineOrderEvent, EngineOrderWire } from "./types";

const REQUEST_SALT_SPAN = 1 << 20;
const REQUEST_SALT_STRIDE = 2 ** 32;

export interface QueryDeskDeps {
  readonly engineReady: () => boolean;
  readonly send: (command: EngineOrderWire) => void;
  readonly reply: (message: VaultReply) => void;
  readonly salt: () => number;
}

const NOT_CONNECTED: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };

export class QueryDesk {
  private readonly pending = new Map<number, number>();
  private counter = 0;
  private readonly base: number;

  constructor(private readonly deps: QueryDeskDeps) {
    this.base = (Math.floor(deps.salt() * REQUEST_SALT_SPAN) % REQUEST_SALT_SPAN) * REQUEST_SALT_STRIDE;
  }

  ask(id: number, target: EngineAccountTarget, query: EngineAccountQuery): void {
    if (!this.deps.engineReady()) return this.deps.reply({ type: "engine_query_result", id, outcome: NOT_CONNECTED });
    this.counter = (this.counter + 1) % REQUEST_SALT_STRIDE;
    const request = this.base + this.counter;
    this.pending.set(request, id);
    this.deps.send({ type: "query_account", request, target, query });
  }

  onEvent(event: EngineOrderEvent): boolean {
    if (event.type !== "account_query_result") return false;
    const id = this.pending.get(event.request);
    if (id === undefined) return true;
    this.pending.delete(event.request);
    this.deps.reply({ type: "engine_query_result", id, outcome: event.outcome });
    return true;
  }

  lock(): void {
    this.pending.clear();
  }
}
