import { describe, expect, it } from "vitest";
import { ORDER_NO_PATTERN } from "../features/order/unresolvedText";
import { parseOrderCommand, parseSignedResolution } from "./protocol";

const SIGNED = { deviceKey: "A".repeat(43), signedAtMs: 1_800_000_000_000, signature: "B".repeat(86), idempotencyKey: "order-key-000000000001" };
const TARGET = { broker: "kiwoom", brokerAccount: "12345678" };

describe("order number length", () => {
  it("is accepted or refused identically by the manual-resolve form and the vault protocol", () => {
    for (const length of [1, 7, 9, 10, 11, 20, 32, 64, 128, 129]) {
      const orderNo = "1".repeat(length);
      const typed = ORDER_NO_PATTERN.test(orderNo);
      const cancel = parseOrderCommand({ type: "cancel", target: TARGET, symbol: "005930", originalOrderNo: orderNo }) !== null;
      const resolution = parseSignedResolution({ ...SIGNED, orderNo }) !== null;
      expect([length, cancel, resolution]).toEqual([length, typed, typed]);
    }
    for (const sample of ["ord_123-ABC", "bAGzNvMOOTa5Uy0xVzYNbxDJ3Qpobwau4jDF3hyZZGWbpHm7wha8CFZc7aXVOWAl", "bad space", "bad/slash"]) {
      const typed = ORDER_NO_PATTERN.test(sample);
      const cancel = parseOrderCommand({ type: "cancel", target: TARGET, symbol: "005930", originalOrderNo: sample }) !== null;
      const resolution = parseSignedResolution({ ...SIGNED, orderNo: sample }) !== null;
      expect([sample, cancel, resolution]).toEqual([sample, typed, typed]);
    }
  });
});
