// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderModifyInput } from "../../api/generated/OrderModifyInput";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { ApiRequestError } from "../../api/http";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { CurrentAccount } from "./orderAccount";
import { reportOrderFill } from "../../stores/orderSound";
import { ACCOUNT, CODE, openOrder, setupOrderEnv } from "./orderTestHarness";
import { type OrderWrites, useOrderWrites } from "./useOrderWrites";

const broker = vi.hoisted(() => ({
  listed: [] as TradingOpenOrder[],
  executions: [] as TradingExecution[],
  sent: [] as OrderModifyInput[],
  answer: null as null | ((input: OrderModifyInput) => Promise<OrderCommand>),
}));

vi.mock("./orderApi", async (original) => ({
  ...(await original<typeof import("./orderApi")>()),
  fetchOpenOrders: async () => ({ accountRef: "ref-k1", orders: broker.listed }),
  fetchExecutions: async () => ({ accountRef: "ref-k1", day: "2026-11-18", executions: broker.executions }),
  modifyOrder: (input: OrderModifyInput) => {
    broker.sent.push(input);
    return broker.answer!(input);
  },
}));

afterEach(() => {
  marketSocket.stop();
});

resetDomAfterEach();

const ACCOUNT_INFO: CurrentAccount = { keyId: "k1", broker: "kiwoom", brokerTag: null, state: "on", ref: ACCOUNT, tail: "12", message: "" };

const accepted = (input: OrderModifyInput): OrderCommand =>
  ({ commandId: input.commandId, accountRef: ACCOUNT, kind: "modify", code: CODE, venue: "krx", quantity: 1, price: input.price, targetOrderNo: input.orderNo, state: "accepted", reason: null, orderNo: `9${input.orderNo.slice(1)}`, reconciled: false, createdAt: 1, updatedAt: 1 });

const lost = async (): Promise<OrderCommand> => {
  throw new ApiRequestError("network", "끊김");
};

function mount(windowId: string) {
  const seen: { writes: OrderWrites | null } = { writes: null };
  function Harness() {
    seen.writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", windowId);
    return null;
  }
  const view = renderWithProviders(<Harness />);
  return { writes: () => seen.writes!, done: () => { view.unmount(); view.client.clear(); } };
}

const sentNumbers = () => broker.sent.map((input) => input.orderNo);

beforeEach(() => {
  setupOrderEnv();
  broker.sent.length = 0;
  broker.executions = [];
  broker.answer = async (input) => accepted(input);
});

test("같은 가격 전체 정정이 진행 중일 때 다른 주문의 전체 정정도 나간다", async () => {
  const [a, b, c] = [openOrder("0000201", "buy", 70_000, 5), openOrder("0000202", "buy", 70_000, 5), openOrder("0000203", "buy", 70_500, 5)];
  broker.listed = [a, b, c];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  broker.answer = async (input) => { await gate; return accepted(input); };
  const { writes, done } = mount("amend-two-sets");
  act(() => writes().amendAll({ side: "buy", price: 69_000, orders: [a, b], retry: vi.fn() }));
  await waitFor(() => expect(sentNumbers()).toEqual(["0000201"]));
  act(() => writes().amendAll({ side: "buy", price: 69_000, orders: [c], retry: vi.fn() }));
  expect(writes().queued).toBe(2);
  await act(async () => release());
  await waitFor(() => expect(sentNumbers()).toEqual(["0000201", "0000202", "0000203"]));
  done();
});

test("답을 받지 못한 정정은 다시 보내기와 다시 끌기 모두 같은 명령 번호로 나간다", async () => {
  const [a, b] = [openOrder("0000301", "buy", 70_000, 5), openOrder("0000302", "buy", 70_000, 5)];
  broker.listed = [a, b];
  broker.answer = async (input) => (input.orderNo === a.orderNo ? lost() : accepted(input));
  const { writes, done } = mount("amend-unanswered");
  act(() => writes().amendAll({ side: "buy", price: 69_100, orders: [a, b], retry: vi.fn() }));
  await waitFor(() => expect(writes().status?.action?.label).toContain("다시 보내기"));
  expect(writes().status?.text).toContain("1건은 서버의 답을 받지 못했습니다. 다시 보내면 같은 명령으로 보냅니다");
  const first = broker.sent[0]!.commandId;

  broker.listed = [a];
  act(() => writes().status!.action!.run());
  await waitFor(() => expect(sentNumbers()).toEqual(["0000301", "0000302", "0000301"]));
  expect(broker.sent[2]!.commandId).toBe(first);
  await waitFor(() => expect(writes().status?.action?.label).toContain("다시 보내기"));

  broker.answer = async (input) => accepted(input);
  act(() => writes().amendAll({ side: "buy", price: 69_100, orders: [a], retry: vi.fn() }));
  await waitFor(() => expect(broker.sent).toHaveLength(4));
  expect(broker.sent[3]!.commandId).toBe(first);
  await waitFor(() => expect(writes().status?.tone).toBe("ok"));

  act(() => writes().amendAll({ side: "buy", price: 69_100, orders: [a], retry: vi.fn() }));
  await waitFor(() => expect(broker.sent).toHaveLength(5));
  expect(broker.sent[4]!.commandId).not.toBe(first);
  done();
});

test("답을 받지 못한 전체 정정의 명령 번호는 한 건 정정이 이어받는다", async () => {
  const a = openOrder("0000401", "buy", 70_000, 5);
  broker.listed = [a];
  broker.answer = lost;
  const { writes, done } = mount("amend-then-single");
  act(() => writes().amendAll({ side: "buy", price: 69_200, orders: [a], retry: vi.fn() }));
  await waitFor(() => expect(writes().status?.action).toBeDefined());
  broker.answer = async (input) => accepted(input);
  act(() => writes().modifyAll([a], 69_200));
  await waitFor(() => expect(broker.sent).toHaveLength(2));
  expect(broker.sent[1]!.commandId).toBe(broker.sent[0]!.commandId);
  done();
});

test("반영됐지만 답을 받지 못한 정정은 원주문이 목록에서 사라져도 같은 명령으로 다시 보내 접수를 확인한다", async () => {
  const a = openOrder("0000501", "buy", 70_000, 5);
  broker.listed = [a];
  broker.answer = lost;
  const { writes, done } = mount("amend-applied");
  act(() => writes().amendAll({ side: "buy", price: 69_300, orders: [a], retry: vi.fn() }));
  await waitFor(() => expect(writes().status?.action).toBeDefined());
  broker.listed = [];
  broker.answer = async (input) => accepted(input);
  act(() => writes().status!.action!.run());
  await waitFor(() => expect(writes().status).toEqual({ tone: "ok", text: "매수 1건 정정 접수 → 69,300" }));
  expect(broker.sent.map((input) => input.commandId)).toEqual([broker.sent[0]!.commandId, broker.sent[0]!.commandId]);
  done();
});

test("그사이 체결되어 제외한 주문의 체결 알림은 정정 요약을 덮지 않고 다른 주문의 체결 알림은 보인다", async () => {
  const [a, b] = [openOrder("0000401", "buy", 70_000, 5), openOrder("0000402", "buy", 70_000, 7)];
  broker.listed = [a];
  broker.executions = [{ orderNo: b.orderNo, code: CODE, name: "삼성전자", side: "buy", quantity: 7, price: 70_000, time: "100100", venue: "krx" }];
  const { writes, done } = mount("amend-filled-notice");
  const summary = "매수 1건 정정 접수 → 69,000 · 1건은 그사이 체결되어 제외";
  act(() => writes().amendAll({ side: "buy", price: 69_000, orders: [a, b], retry: vi.fn() }));
  await waitFor(() => expect(writes().status?.text).toBe(summary));
  act(() => reportOrderFill({ orderNo: b.orderNo, code: CODE, side: "buy", price: 70_000, filledQuantity: 7, remaining: 0 }));
  expect(writes().status?.text).toBe(summary);
  act(() => reportOrderFill({ orderNo: "0000499", code: CODE, side: "buy", price: 69_000, filledQuantity: 2, remaining: 0 }));
  expect(writes().status?.text).toBe("체결 · 매수 2 · 69,000원");
  done();
});
