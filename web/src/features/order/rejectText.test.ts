import { expect, test } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderRejectReason } from "../../api/generated/OrderRejectReason";
import { REJECT_TEXT, statusOfCommand } from "./statusText";
import { DISCONNECTED_REASON } from "./useOrderData";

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

test("실패·끊김 거절 문구는 증권사 이름도 점검·장애 표현도 쓰지 않는다", () => {
  const failures: [OrderRejectReason, string][] = [
    ["not_connected", "거절 · 연결되지 않았습니다"],
    ["auth_blocked", "거절 · 인증이 막혀 있습니다"],
    ["not_sent", "거절 · 주문을 보내지 못했습니다"],
    ["kiwoom_rejected", "거절 · 주문이 받아들여지지 않았습니다"],
    ["kiwoom_unavailable", "거절 · 주문 연결이 응답하지 않습니다"],
  ];
  for (const [reason, text] of failures) expect(statusOfCommand(rejected(reason)).text).toBe(text);
  for (const text of Object.values(REJECT_TEXT)) expect(text).not.toMatch(/키움|한투|한국투자|점검|장애/);
  expect(statusOfCommand(rejected("off_tick")).text).toBe("거절 · 호가 단위에 맞지 않는 가격입니다");
});

test("엔진의 중립 거절 문구에도 증권사 이름·원문 코드·점검·장애 표현이 없다", () => {
  const neutral = ["주문할 수 없는 종목입니다", "이 종목은 지금 주문할 수 없습니다"];
  for (const note of neutral) {
    const text = statusOfCommand({ ...rejected("kiwoom_rejected"), note }).text;
    expect(text).toBe(`거절 · ${note}`);
    expect(text).not.toMatch(VENDOR_NAME);
    expect(text).not.toMatch(/점검|장애|NXT 주문 불가 종목입니다\. 종목코드/);
  }
});
