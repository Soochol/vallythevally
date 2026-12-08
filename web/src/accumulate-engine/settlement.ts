import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import { normalizeBrokerAccount } from "../vault/brokerKeys";
import type { AccumulateHost } from "../vault/engine/accumulateHook";
import type { PendingOrderState } from "./persistedState";
import type { AccumulateWorkerEvent } from "./protocol";
import type { AccumulateCoreBindings, SettleFillEntry } from "./wasmCore";

export type SettlementEvent = Extract<AccumulateWorkerEvent, { kind: "settlement" }>;

export interface FillsRead {
  readonly byTarget: ReadonlyMap<string, readonly SettleFillEntry[]>;
  readonly failed: boolean;
}

function targetKey(target: BrokerAccountRef): string {
  return `${target.broker}:${normalizeBrokerAccount(target.brokerAccount)}`;
}

export async function readFills(query: AccumulateHost["query"], pendingOrders: Iterable<PendingOrderState>): Promise<FillsRead> {
  const targets = new Map<string, BrokerAccountRef>();
  for (const pending of pendingOrders) targets.set(targetKey(pending.target), pending.target);
  const byTarget = new Map<string, readonly SettleFillEntry[]>();
  let failed = false;
  for (const [key, target] of targets) {
    const outcome = await query(target, { type: "fills" });
    if (outcome.status !== "ok" || outcome.reply.type !== "fills") {
      failed = true;
      continue;
    }
    byTarget.set(
      key,
      outcome.reply.items.map((item) => ({ orderNo: item.orderNo, isBuy: item.side === "buy", quantity: item.quantity, priceWon: item.price })),
    );
  }
  return { byTarget, failed };
}

export function settlePendingOrders(core: AccumulateCoreBindings, pendingOrders: Map<string, PendingOrderState>, fills: FillsRead, finalizeEod: boolean): SettlementEvent[] {
  const events: SettlementEvent[] = [];
  for (const [slotKey, pending] of [...pendingOrders]) {
    const found = fills.byTarget.get(targetKey(pending.target));
    if (!found) continue;
    const decision = core.settle({
      orderNo: pending.orderNo,
      orderedQuantity: pending.orderedQuantity,
      prevFilledQuantity: pending.filledQuantity,
      prevFilledAmountWon: pending.filledAmountWon,
      basis: pending.basis,
      carryEnabled: false,
      budgetWon: pending.budgetWon,
      fills: found,
      finalizeEod,
    });
    if (decision.kind === "no_change") continue;
    const filledQuantity = decision.kind === "unfilled" ? 0 : decision.filled_quantity;
    const filledAmountWon = decision.kind === "unfilled" ? 0 : decision.filled_amount_won;
    if (decision.kind === "progress") {
      pending.filledQuantity = filledQuantity;
      pending.filledAmountWon = filledAmountWon;
    } else {
      pendingOrders.delete(slotKey);
    }
    events.push({ kind: "settlement", ruleId: pending.ruleId, runDate: pending.runDate, filledQuantity, filledAmountWon, outcome: decision.kind });
  }
  return events;
}
