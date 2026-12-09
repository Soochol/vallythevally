import { beforeEach, expect, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";

const http = vi.hoisted(() => ({
  commands: [] as OrderCommand[],
  listed: [] as string[],
}));

vi.mock("../../gateway/start", () => ({ gatewayRuntime: () => null }));
vi.mock("../../api/http", async (original) => ({
  ...(await original<typeof import("../../api/http")>()),
  sendJson: async (_method: string, path: string) =>
    path.endsWith("/cancel-batch") ? { accountRef: "kiwoom:1234567890", blocked: false, commands: http.commands } : http.commands[0],
  getJson: async () => ({ orders: http.listed.map((orderNo) => ({ orderNo }) as TradingOpenOrder) }),
}));

const { cancelAccepted, cancelOrdersAtPrice } = await import("./orderApi");

const cancelled = (state: OrderCommand["state"], reason: OrderCommand["reason"], targetOrderNo: string): OrderCommand =>
  ({ commandId: `cmd-${targetOrderNo}`, accountRef: "kiwoom:1234567890", kind: "cancel", code: "005930", venue: null, quantity: 1, price: null, targetOrderNo, state, reason, orderNo: null, reconciled: false, createdAt: 1, updatedAt: 1 }) as OrderCommand;

const FOLLOW = { batchId: "batch-0000000001", code: "005930", orderNo: "0000001", quantity: 1 } as const;
const AT_PRICE = { batchId: "batch-0000000002", code: "005930", side: "buy", price: 70_000 } as const;

beforeEach(() => {
  http.commands = [];
  http.listed = [];
});

test("증권사가 거절한 취소도 미체결에 없으면 이미 끝난 주문으로 본다 — 이어서 취소와 가격 일괄이 같은 판정을 쓴다", async () => {
  http.commands = [cancelled("rejected", "kiwoom_rejected", "0000001")];
  expect((await cancelAccepted(FOLLOW)).alreadyDone).toEqual(["0000001"]);
  expect((await cancelOrdersAtPrice(AT_PRICE)).alreadyDone).toEqual(["0000001"]);
});

test("미체결에 아직 남아 있는 주문의 거절은 이미 끝난 주문이 아니다", async () => {
  http.commands = [cancelled("rejected", "kiwoom_rejected", "0000001")];
  http.listed = ["0000001"];
  expect((await cancelAccepted(FOLLOW)).alreadyDone).toEqual([]);
  expect((await cancelOrdersAtPrice(AT_PRICE)).alreadyDone).toEqual([]);
});

test("주문을 찾지 못한 취소도 두 경로가 같은 판정을 쓴다", async () => {
  http.commands = [cancelled("rejected", "order_not_found", "0000001")];
  expect((await cancelAccepted(FOLLOW)).alreadyDone).toEqual(["0000001"]);
  expect((await cancelOrdersAtPrice(AT_PRICE)).alreadyDone).toEqual(["0000001"]);
});

test("접수된 취소는 미체결을 다시 읽지 않는다", async () => {
  http.commands = [cancelled("accepted", null, "0000001")];
  expect((await cancelAccepted(FOLLOW)).alreadyDone).toEqual([]);
});
