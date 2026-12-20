import { describe, expect, test } from "vitest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentOpen } from "../../api/generated/contract/OrderIntentOpen";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import { ORDER_ANSWER_LATEST_MS } from "../../api/generated/orderAnswerLimit";
import { ENGINE_ANSWER_LATEST_MS } from "./orderBudget";
import { engineSyncOf, holdsOrders, OrderLedgerCache, takesLedger } from "./orderLedger";

const target = (brokerAccount: string) => ({ broker: "kiwoom", brokerAccount }) as const;
const place = (account = "5000000100"): OrderCommand => ({ type: "place", target: target(account), symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70000 }, quantity: 3 });
const cancel = (account = "5000000100"): OrderCommand => ({ type: "cancel", target: target(account), symbol: "005930", originalOrderNo: "0000123" });
const row = (key: string, command: OrderCommand = place(), origin: OrderIntentOpen["origin"] = "web"): OrderIntentOpen => ({ origin, idempotencyKey: key, command, atMs: 10, sendStarted: true, unknownReported: true });
const snap = (version: number, ...open: OrderIntentOpen[]): OrderLedgerSnapshot => ({ version, open, claimed: [] });

describe("ledger cache", () => {
  test("holds the last snapshot with the highest version whatever order they arrive in (invariant a)", () => {
    const snapshots = [snap(1, row("a")), snap(2), snap(3, row("b")), snap(3, row("b"), row("c")), snap(5)];
    const orders = [
      [0, 1, 2, 3, 4],
      [4, 3, 2, 1, 0],
      [2, 0, 4, 1, 3],
      [3, 4, 0, 2, 1],
    ];
    for (const order of orders) {
      const cache = new OrderLedgerCache();
      let best: OrderLedgerSnapshot | null = null;
      for (const index of order) {
        const next = snapshots[index]!;
        cache.apply(next);
        if (best === null || next.version >= best.version) best = next;
      }
      expect(cache.snapshot).toBe(best);
    }
  });

  test("a lower version answer is ignored, an equal one replaces (invariant f)", () => {
    const cache = new OrderLedgerCache();
    expect(cache.apply(snap(4, row("a")))).toBe(true);
    expect(cache.apply(snap(3))).toBe(false);
    expect(cache.isOpen("a")).toBe(true);
    expect(cache.apply(snap(4))).toBe(true);
    expect(cache.isOpen("a")).toBe(false);
    expect(takesLedger(null, snap(0))).toBe(true);
  });

  test("a late answer from an older read cannot clear a newer order (F74)", () => {
    const cache = new OrderLedgerCache();
    const readStarted = snap(6);
    cache.apply(snap(7, row("fresh")));
    cache.apply(readStarted);
    expect(cache.isOpen("fresh")).toBe(true);
    expect(holdsOrders(cache.snapshot, "kiwoom:5000000100", 10)).toBe(true);
  });

  test("a closed row leaves only through a newer snapshot (F26)", () => {
    const cache = new OrderLedgerCache();
    cache.apply(snap(2, row("a")));
    expect(holdsOrders(cache.snapshot, "kiwoom:5000000100", 10)).toBe(true);
    cache.apply(snap(3));
    expect(holdsOrders(cache.snapshot, "kiwoom:5000000100", 10)).toBe(false);
  });

  test("listeners hear only snapshots the cache took", () => {
    const cache = new OrderLedgerCache();
    const heard: number[] = [];
    const stop = cache.listen((next) => heard.push(next.version));
    cache.apply(snap(2));
    cache.apply(snap(1));
    cache.apply(snap(2));
    stop();
    cache.apply(snap(9));
    expect(heard).toEqual([2, 2]);
  });

  test("a beat version only asks for a read when it is ahead of the cache", () => {
    const cache = new OrderLedgerCache();
    expect(cache.behind(0)).toBe(true);
    cache.apply(snap(5));
    expect(cache.behind(5)).toBe(false);
    expect(cache.behind(4)).toBe(false);
    expect(cache.behind(6)).toBe(true);
  });
});

describe("fence", () => {
  test("only open places of the same account hold new orders", () => {
    const ledger = snap(3, row("a"), row("b", cancel("5000000200")), row("c", place("5000000300"), "app"));
    expect(holdsOrders(ledger, "kiwoom:5000000100", 10)).toBe(true);
    expect(holdsOrders(ledger, "kiwoom:5000000100", 10, "a")).toBe(false);
    expect(holdsOrders(ledger, "kiwoom:5000000200", 10)).toBe(false);
    expect(holdsOrders(ledger, "kiwoom:5000000300", 10)).toBe(true);
    expect(holdsOrders(null, "kiwoom:5000000100", 10)).toBe(false);
  });

  test("an order still on its way holds nothing until the engine calls it unknown or its answer is overdue", () => {
    const flying = snap(1, { ...row("a"), unknownReported: false });
    const due = 10 + ORDER_ANSWER_LATEST_MS;
    expect(holdsOrders(flying, "kiwoom:5000000100", due - 1)).toBe(false);
    expect(holdsOrders(flying, "kiwoom:5000000100", due)).toBe(true);
    expect(holdsOrders(flying, "kiwoom:5000000100", due - 1, null, (key) => key === "a")).toBe(true);
  });

  test("the server's deadline is the latest the engine can still answer", () => {
    expect(ORDER_ANSWER_LATEST_MS).toBe(ENGINE_ANSWER_LATEST_MS);
  });
});

describe("engine sync", () => {
  test("syncs web places only and leaves out the key about to be sent", () => {
    const ledger = snap(4, row("a"), row("b", cancel()), row("c", place(), "app"), row("sending"));
    expect(engineSyncOf({ ...ledger, claimed: ["0000001"] }, (key) => key === "sending")).toEqual({ orders: [{ key: "a", command: place(), atMs: 10, sendStarted: true }], claimed: ["0000001"] });
    expect(engineSyncOf(snap(5)).orders).toEqual([]);
  });

  test("preserves confirmHighValue only when true on open rows", () => {
    const high: OrderIntentOpen = { ...row("high"), confirmHighValue: true };
    const low: OrderIntentOpen = { ...row("low"), confirmHighValue: false };
    const omitted: OrderIntentOpen = row("omitted");
    const sync = engineSyncOf(snap(6, high, low, omitted));
    expect(sync.orders).toEqual([
      { key: "high", command: place(), atMs: 10, sendStarted: true, confirmHighValue: true },
      { key: "low", command: place(), atMs: 10, sendStarted: true },
      { key: "omitted", command: place(), atMs: 10, sendStarted: true },
    ]);
    expect("confirmHighValue" in sync.orders[1]!).toBe(false);
    expect("confirmHighValue" in sync.orders[2]!).toBe(false);
  });
});
