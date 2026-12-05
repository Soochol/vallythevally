import { expect, test } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderRejectReason } from "../../api/generated/OrderRejectReason";
import { REJECT_TEXT, statusOfCommand } from "./statusText";

const rejected = (reason: OrderRejectReason) => ({ kind: "buy", state: "rejected", reason, quantity: 1, price: 70_000, orderNo: null }) as OrderCommand;

test("실패·끊김 거절 문구는 증권사 이름도 점검·장애 표현도 쓰지 않는다", () => {
  const failures: [OrderRejectReason, string][] = [
    ["not_connected", "거절 · 연결되지 않았습니다"],
    ["auth_blocked", "거절 · 인증이 막혀 있습니다"],
    ["not_sent", "거절 · 주문을 보내지 못했습니다"],
    ["kiwoom_rejected", "거절 · 증권사가 주문을 거절했습니다"],
    ["kiwoom_unavailable", "거절 · 증권사가 응답하지 않습니다"],
  ];
  for (const [reason, text] of failures) expect(statusOfCommand(rejected(reason)).text).toBe(text);
  for (const text of Object.values(REJECT_TEXT)) expect(text).not.toMatch(/키움|한투|한국투자|점검|장애/);
  expect(statusOfCommand(rejected("off_tick")).text).toBe("거절 · 호가 단위에 맞지 않는 가격입니다");
});
