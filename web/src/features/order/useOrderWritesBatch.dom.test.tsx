// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderPlaceInput } from "../../api/generated/OrderPlaceInput";
import type { CancelBatchResult, CancelBatchWatch, CancelPricesInput } from "../../orders/orders";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { CurrentAccount } from "./orderAccount";
import { groupOpenOrders, type PriceGroup } from "./orderRules";
import { ACCOUNT, BASE, CODE, openOrder, setupOrderEnv } from "./orderTestHarness";
import { pendingWrites } from "./pendingWrites";
import { type OrderWrites, useOrderWrites } from "./useOrderWrites";

const broker = vi.hoisted(() => ({
  batches: [] as { input: CancelPricesInput; watch: CancelBatchWatch; answer: (result: CancelBatchResult) => void }[],
  places: [] as OrderPlaceInput[],
  cancels: [] as string[],
}));

vi.mock("./orderApi", async (original) => ({
  ...(await original<typeof import("./orderApi")>()),
  cancelRoute: () => ({
    kind: "engine",
    cancelPrices: (input: CancelPricesInput, watch: CancelBatchWatch) => new Promise<CancelBatchResult>((answer) => broker.batches.push({ input, watch, answer })),
  }),
  placeOrder: (input: OrderPlaceInput) => {
    broker.places.push(input);
    return new Promise<OrderCommand>(() => undefined);
  },
  cancelOrder: (input: { orderNo: string }) => {
    broker.cancels.push(input.orderNo);
    return new Promise<OrderCommand>(() => undefined);
  },
}));

afterEach(() => {
  marketSocket.stop();
});

resetDomAfterEach();

const ACCOUNT_INFO: CurrentAccount = { keyId: "k1", broker: "kiwoom", brokerTag: null, state: "on", ref: ACCOUNT, tail: "12", message: "" };

const cancelled = (orderNo: string): OrderCommand =>
  ({ commandId: `batch-${orderNo}`, accountRef: ACCOUNT, kind: "cancel", code: CODE, venue: null, quantity: 1, price: null, targetOrderNo: orderNo, state: "accepted", reason: null, orderNo: `9${orderNo.slice(1)}`, reconciled: false, createdAt: 1, updatedAt: 1 });

const groupsOf = (...orders: ReturnType<typeof openOrder>[]): readonly PriceGroup[] => [...groupOpenOrders(orders, CODE).values()];

function mount(windowId: string) {
  const seen: { writes: OrderWrites | null } = { writes: null };
  function Harness() {
    seen.writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", windowId);
    return null;
  }
  const view = renderWithProviders(<Harness />);
  return { writes: () => seen.writes!, done: () => { view.unmount(); view.client.clear(); } };
}

const goneNumbers = () => pendingWrites.snapshot().flatMap((write) => (write.kind === "gone" ? [write.orderNo] : []));
const cancelingPrices = () => pendingWrites.snapshot().flatMap((write) => (write.kind === "canceling-price" ? [write.price] : []));

beforeEach(() => {
  setupOrderEnv();
  Object.assign(broker, { batches: [], places: [], cancels: [] });
});

test("여러 가격의 모두 취소는 묶음 하나로 나가고 진행 수를 보이며 접수된 주문부터 지운다", async () => {
  const view = mount("batch-progress");
  const one = openOrder("0000001", "buy", BASE, 1);
  const two = openOrder("0000002", "buy", BASE - 100, 1);

  act(() => view.writes().cancelPrices(groupsOf(one, two)));
  await waitFor(() => expect(broker.batches).toHaveLength(1));
  const [batch] = broker.batches;
  expect(batch!.input.prices).toEqual([{ side: "buy", price: BASE }, { side: "buy", price: BASE - 100 }]);
  expect(batch!.input.batchId).toMatch(/^batch-[0-9a-f-]{36}$/);
  expect(view.writes().queued).toBe(1);
  expect(cancelingPrices()).toEqual([BASE, BASE - 100]);

  act(() => {
    batch!.watch.claim("0000001");
    batch!.watch.claim("0000002");
    batch!.watch.progress(cancelled("0000001"), 1, 2);
  });
  expect(view.writes().status?.text).toBe("취소 중 1/2");
  expect(goneNumbers()).toEqual(["0000001"]);

  act(() => {
    batch!.watch.progress(cancelled("0000002"), 2, 2);
    batch!.answer({ accountRef: ACCOUNT, blocked: false, commands: [cancelled("0000001"), cancelled("0000002")], alreadyDone: [] });
  });
  await waitFor(() => expect(view.writes().status?.text).toBe("취소 접수 · 2건"));
  expect(cancelingPrices()).toEqual([]);
  expect(goneNumbers().sort()).toEqual(["0000001", "0000002"]);
  view.done();
});

test("취소 중인 주문은 겹치는 모두 취소가 다시 잡지 않고, 다른 주문의 쓰기는 기다리지 않는다", async () => {
  const view = mount("batch-overlap");
  const one = openOrder("0000011", "buy", BASE, 1);
  const two = openOrder("0000012", "buy", BASE - 100, 1);

  act(() => view.writes().cancelPrices(groupsOf(one)));
  act(() => {
    view.writes().cancelPrices(groupsOf(one));
    view.writes().cancelPrices(groupsOf(one, two));
    view.writes().place({ side: "buy", price: BASE, quantity: 1, confirmHighValue: false, listedWhenIn: 0, requiredAmount: BASE });
    view.writes().place({ side: "buy", price: BASE, quantity: 1, confirmHighValue: false, listedWhenIn: 0, requiredAmount: BASE });
  });

  await waitFor(() => expect(broker.places).toHaveLength(2));
  expect(broker.batches.map((batch) => batch.input.prices.map((at) => at.price))).toEqual([[BASE], [BASE - 100]]);
  expect(broker.batches[1]!.watch.claim("0000011")).toBe(false);
  expect(broker.batches[1]!.watch.claim("0000012")).toBe(true);
  view.done();
});

test("취소를 보낸 뒤 같은 가격에 새로 걸린 주문은 다시 누른 모두 취소가 놓치지 않는다", async () => {
  const view = mount("batch-late");
  const one = openOrder("0000041", "buy", BASE, 1);

  act(() => view.writes().cancelPrices(groupsOf(one)));
  act(() => view.writes().cancelPrices(groupsOf(one, openOrder("0000042", "buy", BASE, 1))));

  await waitFor(() => expect(broker.batches).toHaveLength(2));
  expect(broker.batches[1]!.input.batchId).not.toBe(broker.batches[0]!.input.batchId);
  expect(broker.batches[1]!.watch.claim("0000041")).toBe(false);
  expect(broker.batches[1]!.watch.claim("0000042")).toBe(true);
  view.done();
});

test("같은 주문번호를 건드리는 쓰기는 앞 쓰기의 답을 기다린 뒤 나간다", async () => {
  const view = mount("batch-lane");
  const one = openOrder("0000021", "buy", BASE, 1);

  act(() => view.writes().cancelPrices(groupsOf(one)));
  act(() => {
    view.writes().cancelOne("0000021");
    view.writes().cancelOne("0000022");
  });
  await waitFor(() => expect(broker.cancels).toEqual(["0000022"]));

  act(() => broker.batches[0]!.answer({ accountRef: ACCOUNT, blocked: false, commands: [cancelled("0000021")], alreadyDone: [] }));
  await waitFor(() => expect(broker.cancels).toEqual(["0000022", "0000021"]));
  view.done();
});

test("거절이 모두 이미 끝난 주문이면 정보로, 일부면 접수 수와 함께 알린다", async () => {
  const view = mount("batch-done");
  const refused = (orderNo: string): OrderCommand => ({ ...cancelled(orderNo), state: "rejected", reason: "kiwoom_rejected", orderNo: null });

  act(() => view.writes().cancelPrices(groupsOf(openOrder("0000031", "buy", BASE, 1), openOrder("0000032", "buy", BASE, 1))));
  await waitFor(() => expect(broker.batches).toHaveLength(1));
  act(() => broker.batches[0]!.answer({ accountRef: ACCOUNT, blocked: false, commands: [cancelled("0000031"), refused("0000032")], alreadyDone: ["0000032"] }));
  await waitFor(() => expect(view.writes().status).toMatchObject({ tone: "ok", text: "취소 접수 · 1건 (1건은 이미 체결·취소)" }));

  act(() => view.writes().cancelPrices(groupsOf(openOrder("0000033", "buy", BASE, 1))));
  await waitFor(() => expect(broker.batches).toHaveLength(2));
  act(() => broker.batches[1]!.answer({ accountRef: ACCOUNT, blocked: false, commands: [refused("0000033")], alreadyDone: ["0000033"] }));
  await waitFor(() => expect(view.writes().status).toMatchObject({ tone: "info", text: "이미 체결·취소된 주문 · 1건" }));
  view.done();
});
