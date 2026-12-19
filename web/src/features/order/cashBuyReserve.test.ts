import { expect, test, vi } from "vitest";
import {
  ACCEPTED_RESERVE_TTL_MS,
  createCashBuyReserve,
  MAX_ACCEPTED_RESERVES,
  reservedCashFor,
} from "./cashBuyReserve";

test("markRead returns strictly increasing sequence numbers", () => {
  const reserve = createCashBuyReserve();
  expect(reserve.markRead()).toBe(1);
  expect(reserve.markRead()).toBe(2);
  expect(reserve.markRead()).toBe(3);
});

test("sending and accepted reservations are scoped by account and cleared once orderable is fetched after accept", () => {
  const reserve = createCashBuyReserve(() => 1_000);
  const beforeBuy = reserve.markRead();

  reserve.begin("cmd-1", "kiwoom:1", 7_200_000);
  reserve.begin("cmd-other", "kiwoom:2", 5_000_000);
  reserve.begin("cmd-null", null, 300_000);
  reserve.begin("cmd-zero", "kiwoom:1", 0);
  reserve.begin("cmd-neg", "kiwoom:1", -100);
  reserve.begin("cmd-nan", "kiwoom:1", Number.NaN);

  expect(reservedCashFor(reserve.snapshot(), "kiwoom:1", beforeBuy)).toBe(7_200_000);
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:2", beforeBuy)).toBe(5_000_000);
  expect(reservedCashFor(reserve.snapshot(), null, beforeBuy)).toBe(300_000);

  const readDuringFlight = reserve.markRead();
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:1", readDuringFlight)).toBe(7_200_000);

  reserve.accept("cmd-1");
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:1", beforeBuy)).toBe(7_200_000);
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:1", readDuringFlight)).toBe(7_200_000);

  const readAfterAccept = reserve.markRead();
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:1", readAfterAccept)).toBe(0);
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:2", readAfterAccept)).toBe(5_000_000);
});

test("release removes a reservation and clear removes either one account or all accounts", () => {
  const reserve = createCashBuyReserve(() => 1_000);
  const listener = vi.fn();
  const unsubscribe = reserve.subscribe(listener);

  reserve.begin("cmd-1", "kiwoom:1", 1_000_000);
  reserve.begin("cmd-2", "kiwoom:1", 2_000_000);
  reserve.begin("cmd-3", "kiwoom:2", 3_000_000);
  expect(listener).toHaveBeenCalledTimes(3);

  reserve.release("missing");
  expect(listener).toHaveBeenCalledTimes(3);

  reserve.release("cmd-1");
  expect(listener).toHaveBeenCalledTimes(4);
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:1", 0)).toBe(2_000_000);

  reserve.clear("kiwoom:1");
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:1", 0)).toBe(0);
  expect(reservedCashFor(reserve.snapshot(), "kiwoom:2", 0)).toBe(3_000_000);

  reserve.clear();
  expect(reserve.snapshot()).toEqual([]);

  unsubscribe();
  reserve.begin("cmd-4", "kiwoom:1", 500_000);
  expect(listener).toHaveBeenCalledTimes(6);
});

test("accept is idempotent and prunes expired or excess accepted entries while keeping sending entries", () => {
  let clock = 10_000;
  const reserve = createCashBuyReserve(() => clock);

  reserve.begin("in-flight", "kiwoom:1", 100_000);
  reserve.begin("old-accepted", "kiwoom:1", 200_000);
  reserve.accept("old-accepted");
  reserve.accept("old-accepted");
  expect(reserve.snapshot().find((entry) => entry.id === "old-accepted")?.state).toBe("accepted");

  clock += ACCEPTED_RESERVE_TTL_MS + 1;
  reserve.begin("fresh-accepted", "kiwoom:1", 300_000);
  reserve.accept("fresh-accepted");

  const idsAfterTtl = reserve.snapshot().map((entry) => entry.id);
  expect(idsAfterTtl).toContain("in-flight");
  expect(idsAfterTtl).toContain("fresh-accepted");
  expect(idsAfterTtl).not.toContain("old-accepted");

  for (let i = 0; i < MAX_ACCEPTED_RESERVES + 10; i += 1) {
    const id = `bulk-${i}`;
    reserve.begin(id, "kiwoom:1", 10_000);
    reserve.accept(id);
  }

  const snap = reserve.snapshot();
  const accepted = snap.filter((entry) => entry.state === "accepted");
  const sending = snap.filter((entry) => entry.state === "sending");
  expect(accepted).toHaveLength(MAX_ACCEPTED_RESERVES);
  expect(sending.map((entry) => entry.id)).toEqual(["in-flight"]);
  expect(accepted[accepted.length - 1]?.id).toBe(`bulk-${MAX_ACCEPTED_RESERVES + 9}`);
});
