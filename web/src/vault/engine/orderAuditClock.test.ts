import { describe, expect, it } from "vitest";

import { HttpOrderAudit } from "./orderAudit";
import { holdsOrders } from "./orderLedger";

const SERVER_NOW = 1_800_000_000_000;
const ACCOUNT = "kiwoom:12345678";
const command = { type: "place", target: { broker: "kiwoom", brokerAccount: "12345678" }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 70_000 }, quantity: 1 };

const openRow = (ageMs: number) => ({ origin: "web", idempotencyKey: "order-key-000000001", command, atMs: SERVER_NOW - ageMs, sendStarted: true, unknownReported: false, answerLeftMs: Math.max(0, 22_150 - ageMs) });

const auditOn = (localNow: number, body: unknown, status = 200) =>
  new HttpOrderAudit({
    baseUrl: "",
    fetch: async () => ({ status, text: async () => JSON.stringify(body) }),
    setTimer: () => 0,
    clearTimer: () => undefined,
    now: () => localNow,
  });

describe.each([
  ["PC 시계가 25초 빠름", 25_000],
  ["PC 시계가 25초 느림", -25_000],
  ["PC 시계가 맞음", 0],
])("%s", (_name, skewMs) => {
  const localNow = SERVER_NOW + skewMs;
  const snapshotOf = (ageMs: number) => ({ version: 3, open: [openRow(ageMs)], claimed: [] });

  it.each([
    ["방금 연 진행 중 주문은 막지 않는다", 100, false],
    ["서버에서 마감이 지난 주문은 막는다", 23_000, true],
  ])("%s", async (_case, ageMs, held) => {
    const view = await auditOn(localNow, { ...snapshotOf(ageMs), results: [] }).ledger();
    expect(holdsOrders(view, ACCOUNT, localNow)).toBe(held);
  });

  it("주문 기록과 결과 보고의 장부도 같은 시계로 잰다", async () => {
    const intent = await auditOn(localNow, { state: "recorded", ledger: snapshotOf(100) }).intent({} as never);
    const result = await auditOn(localNow, { result: { result: "unknown" }, ledger: snapshotOf(100) }).result({} as never);
    for (const verdict of [intent, result]) {
      if (!("ledger" in verdict) || verdict.ledger === null) throw new Error(verdict.kind);
      expect(holdsOrders(verdict.ledger, ACCOUNT, localNow)).toBe(false);
      expect(holdsOrders(verdict.ledger, ACCOUNT, localNow + 22_050)).toBe(true);
    }
  });
});
