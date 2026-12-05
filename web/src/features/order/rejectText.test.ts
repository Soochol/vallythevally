import { expect, test } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderRejectReason } from "../../api/generated/OrderRejectReason";
import { DISCONNECTED_REASON } from "./useOrderData";
import { REJECT_TEXT, statusOfCommand } from "./statusText";

const rejected = (reason: OrderRejectReason) => ({ kind: "buy", state: "rejected", reason, quantity: 1, price: 70_000, orderNo: null }) as OrderCommand;
const VENDOR_NAME = /키움|한투|증권사|ka\d{5}|\[?\d{4}\]?/;

test("주문 거절·연결 문구에는 증권사 이름이 없다", () => {
  const reasons = Object.keys(REJECT_TEXT) as OrderRejectReason[];
  expect(reasons.length).toBeGreaterThan(0);
  for (const reason of reasons) {
    expect(statusOfCommand(rejected(reason)).text, reason).not.toMatch(VENDOR_NAME);
    expect(REJECT_TEXT[reason], reason).not.toMatch(VENDOR_NAME);
  }
  expect(DISCONNECTED_REASON).not.toMatch(VENDOR_NAME);
});

test("증권사가 알려 준 사유별 문구", () => {
  expect(statusOfCommand(rejected("not_connected")).text).toBe("거절 · 연결되지 않았습니다");
  expect(statusOfCommand(rejected("kiwoom_rejected")).text).toBe("거절 · 주문이 받아들여지지 않았습니다");
  expect(statusOfCommand(rejected("off_tick")).text).toBe("거절 · 호가 단위에 맞지 않는 가격입니다");
});
