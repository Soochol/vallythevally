// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderModifyInput } from "../../api/generated/OrderModifyInput";
import type { OrderPlaceInput } from "../../api/generated/OrderPlaceInput";
import { ApiRequestError } from "../../api/http";
import { type AcceptedCancelInput, type CancelBatchResult, type CancelBatchWatch, type CancelPricesInput, type PlaceHandOver } from "../../orders/orders";
import { OrderNotSent } from "../../orders/notSent";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { CurrentAccount } from "./orderAccount";
import { AMEND_CANCEL_UNKNOWN_TEXT } from "./unresolvedText";
import { groupOpenOrders, type PriceGroup } from "./orderRules";
import { ACCOUNT, BASE, CODE, openOrder, setupOrderEnv } from "./orderTestHarness";
import { pendingWrites } from "./pendingWrites";
import { type OrderWriteGuard, type OrderWrites, useOrderWrites } from "./useOrderWrites";

interface HeldPlace {
  readonly input: OrderPlaceInput;
  readonly handOver: PlaceHandOver;
  readonly answer: (command: OrderCommand) => void;
  readonly fail: (error: unknown) => void;
}

const broker = vi.hoisted(() => ({
  modifies: [] as { input: OrderModifyInput; answer: (command: OrderCommand) => void }[],
  places: [] as unknown[],
  batches: [] as { input: CancelPricesInput; answer: (result: CancelBatchResult) => void; fail: (error: unknown) => void }[],
  followUps: [] as { input: AcceptedCancelInput; answer: (result: CancelBatchResult) => void; fail: (error: unknown) => void }[],
}));

vi.mock("./orderApi", async (original) => ({
  ...(await original<typeof import("./orderApi")>()),
  cancelRoute: () => ({
    kind: "engine",
    cancelPrices: (input: CancelPricesInput, _watch: CancelBatchWatch) => new Promise<CancelBatchResult>((answer, fail) => broker.batches.push({ input, answer, fail })),
  }),
  modifyOrder: (input: OrderModifyInput) => new Promise<OrderCommand>((answer) => broker.modifies.push({ input, answer })),
  placeOrder: (input: OrderPlaceInput, handOver: PlaceHandOver) =>
    new Promise<OrderCommand>((answer, fail) => broker.places.push({ input, handOver, answer, fail })),
  cancelAccepted: (input: AcceptedCancelInput) => new Promise<CancelBatchResult>((answer, fail) => broker.followUps.push({ input, answer, fail })),
}));

afterEach(async () => {
  marketSocket.stop();
  for (const held of places()) held.answer(placed("rejected", null, "not_sent"));
  await Promise.resolve();
});

resetDomAfterEach();

const ACCOUNT_INFO: CurrentAccount = { keyId: "k1", broker: "kiwoom", brokerTag: null, state: "on", ref: ACCOUNT, tail: "12", message: "" };

const places = () => broker.places as HeldPlace[];

const placed = (state: OrderCommand["state"], orderNo: string | null = null, reason: OrderCommand["reason"] = null): OrderCommand =>
  ({ commandId: "cmd-place", accountRef: ACCOUNT, kind: "buy", code: CODE, venue: "krx", quantity: 3, price: BASE, targetOrderNo: null, state, reason, orderNo, reconciled: false, createdAt: 1, updatedAt: 1 });

const cancelResult = (targetOrderNo: string, state: OrderCommand["state"] = "accepted", alreadyDone: readonly string[] = []): CancelBatchResult => ({
  accountRef: ACCOUNT,
  blocked: false,
  commands: [{ ...placed(state, state === "accepted" ? "0000900" : null, state === "rejected" ? "kiwoom_rejected" : null), commandId: `batch-${targetOrderNo}`, kind: "cancel", targetOrderNo }],
  alreadyDone,
});

const groupsOf = (...orders: ReturnType<typeof openOrder>[]): readonly PriceGroup[] => [...groupOpenOrders(orders, CODE).values()];
const sendingAtBase: readonly PriceGroup[] = [{ side: "buy", price: BASE, quantity: 3, orders: [], pending: "sending" }];

function lockableGuard(): OrderWriteGuard & { readonly lock: () => void } {
  let blocked = false;
  return { isBlocked: () => blocked, onBlocked: () => ({ tone: "error" as const, text: "잠김" }), lock: () => { blocked = true; } };
}

function mount(windowId: string, guard?: OrderWriteGuard, venue: "krx" | "combined" = "krx") {
  const seen: { writes: OrderWrites | null } = { writes: null };
  function Harness() {
    seen.writes = useOrderWrites(ACCOUNT_INFO, CODE, venue, windowId, guard);
    return null;
  }
  const view = renderWithProviders(<Harness />);
  return {
    writes: () => seen.writes!,
    text: () => seen.writes!.status?.text,
    done: () => {
      view.unmount();
      view.client.clear();
    },
  };
}

async function sendPlaces(view: ReturnType<typeof mount>, count: number) {
  act(() => {
    for (let index = 0; index < count; index += 1) view.writes().place({ side: "buy", price: BASE, quantity: 3, confirmHighValue: false, listedWhenIn: 0, requiredAmount: BASE * 3 });
  });
  await waitFor(() => expect(places()).toHaveLength(count));
}

beforeEach(() => {
  setupOrderEnv();
  Object.assign(broker, { modifies: [], places: [], batches: [], followUps: [] });
});

test("아직 넘기지 않은 신규는 거두어 보내지 않고, 넘긴 신규는 거두기를 부른 뒤 접수되면 이어서 취소한다", async () => {
  const view = mount("sweep-two");
  await sendPlaces(view, 2);
  const [waiting, handed] = places();
  const withdraw = vi.fn();
  act(() => handed!.handOver.handedOver(withdraw));
  expect(waiting!.handOver.withdrawn()).toBe(false);

  act(() => view.writes().cancelPrices(sendingAtBase));

  expect(waiting!.handOver.withdrawn()).toBe(true);
  expect(withdraw).toHaveBeenCalledTimes(1);
  expect(view.text()).toBe("취소 중 0/2");
  expect(broker.batches).toHaveLength(0);

  await act(async () => waiting!.answer(placed("rejected", null, "not_sent")));
  expect(view.text()).toBe("취소 중 1/2");
  await act(async () => handed!.answer(placed("accepted", "0000051")));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));
  expect(broker.followUps[0]!.input).toMatchObject({ account: ACCOUNT, code: CODE, orderNo: "0000051", quantity: 3 });
  expect(broker.followUps[0]!.input.batchId).toMatch(/^batch-/);

  await act(async () => broker.followUps[0]!.answer(cancelResult("0000051")));
  await waitFor(() => expect(view.text()).toBe("취소 접수 · 1건 · 보내지 않음 · 1건"));
  expect(pendingWrites.snapshot().filter((write) => write.kind === "sending")).toEqual([]);
  view.done();
});

test("결과를 모르는 신규는 취소하지 않고 건수를 알리며 다시 보내기를 내지 않는다", async () => {
  const view = mount("sweep-unknown");
  await sendPlaces(view, 2);
  act(() => view.writes().cancelPrices(sendingAtBase));

  await act(async () => places()[0]!.answer(placed("unknown")));
  await act(async () => places()[1]!.fail(new ApiRequestError("network", "연결이 끊겼습니다")));

  await waitFor(() => expect(view.text()).toBe("결과를 모르는 주문 2건은 취소하지 못했습니다"));
  expect(view.writes().status?.action).toBeUndefined();
  expect(broker.followUps).toHaveLength(0);
  view.done();
});

test("걸린 주문과 함께 누르면 이어서 취소가 같은 묶음 ID를 쓰고, 그 사이 체결된 주문은 정보로 알린다", async () => {
  const view = mount("sweep-mixed");
  await sendPlaces(view, 1);
  const listed = openOrder("0000061", "buy", BASE, 1);
  act(() => view.writes().cancelPrices(groupsOf(listed)));
  await waitFor(() => expect(broker.batches).toHaveLength(1));

  await act(async () => places()[0]!.answer(placed("accepted", "0000062")));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));
  expect(broker.followUps[0]!.input.batchId).toBe(broker.batches[0]!.input.batchId);

  await act(async () => broker.batches[0]!.answer(cancelResult("0000061")));
  await act(async () => broker.followUps[0]!.answer(cancelResult("0000062", "rejected", ["0000062"])));

  await waitFor(() => expect(view.text()).toBe("취소 접수 · 1건 (1건은 이미 체결)"));
  view.done();
});

test("다시 눌러도 거두기와 이어서 취소는 한 번씩이고, 다른 가격의 보내는 주문은 건드리지 않는다", async () => {
  const view = mount("sweep-once");
  await sendPlaces(view, 1);
  const withdraw = vi.fn();
  act(() => places()[0]!.handOver.handedOver(withdraw));

  act(() => view.writes().cancelPrices([{ side: "buy", price: BASE - 100, quantity: 3, orders: [], pending: "sending" }]));
  expect(withdraw).not.toHaveBeenCalled();
  act(() => view.writes().cancelPrices(sendingAtBase));
  act(() => view.writes().cancelPrices(sendingAtBase));
  expect(withdraw).toHaveBeenCalledTimes(1);

  await act(async () => places()[0]!.answer(placed("accepted", "0000071")));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));
  await act(async () => broker.followUps[0]!.answer(cancelResult("0000071")));
  await waitFor(() => expect(view.text()).toBe("취소 접수 · 1건"));
  expect(broker.followUps).toHaveLength(1);
  view.done();
});

test("주문이 잠긴 동안의 모두 취소는 보내는 주문을 거두지 않고 잠금을 알린다", async () => {
  const guard = lockableGuard();
  const view = mount("sweep-blocked", guard);
  await sendPlaces(view, 1);
  const withdraw = vi.fn();
  act(() => places()[0]!.handOver.handedOver(withdraw));
  guard.lock();

  act(() => view.writes().cancelPrices(sendingAtBase));

  expect(withdraw).not.toHaveBeenCalled();
  expect(places()[0]!.handOver.withdrawn()).toBe(false);
  expect(view.text()).toBe("잠김");
  view.done();
});

test("이어서 취소 직전에 주문이 잠기면 그 몫을 거절로 닫고 잠금을 알린다", async () => {
  const guard = lockableGuard();
  const view = mount("sweep-lock-follow", guard);
  await sendPlaces(view, 1);
  act(() => view.writes().cancelPrices(sendingAtBase));
  guard.lock();

  await act(async () => places()[0]!.answer(placed("accepted", "0000081")));

  await waitFor(() => expect(view.text()).toBe("잠김"));
  expect(broker.followUps).toHaveLength(0);
  view.done();
});

test("줄에서 기다리던 목록 주문이 보내기 직전 잠금에 걸려도 모두 취소 몫이 끝난다", async () => {
  const guard = lockableGuard();
  const view = mount("sweep-lock-queued", guard);
  const listed = openOrder("0000091", "buy", BASE, 1);
  act(() => view.writes().modifyAll([listed], BASE + 100));
  await sendPlaces(view, 1);
  const [listedGroup] = groupsOf(listed);
  act(() => view.writes().cancelPrices([{ ...listedGroup!, pending: "sending" }]));
  expect(view.text()).toBe("취소 중 0/2");
  guard.lock();

  await act(async () => broker.modifies[0]!.answer(placed("accepted", "0000092")));
  await act(async () => places()[0]!.answer(placed("rejected", null, "not_sent")));

  await waitFor(() => expect(view.text()).toBe("잠김"));
  expect(broker.batches).toHaveLength(0);
  view.done();
});

test("증권사로 나가지 않은 채 끝난 신규는 결과 모름이 아니라 보내지 않음으로 센다", async () => {
  const view = mount("sweep-notsent");
  await sendPlaces(view, 1);
  act(() => view.writes().cancelPrices(sendingAtBase));

  await act(async () => places()[0]!.fail(new OrderNotSent("주문 서버에 보내지 못했다")));

  await waitFor(() => expect(view.text()).toBe("보내지 않음 · 1건"));
  view.done();
});

test("다른 창의 보내는 주문까지 거둔 모두 취소도 그 주문이 끝나면 마지막 상태가 바뀐다", async () => {
  const sender = mount("sweep-window-b");
  const presser = mount("sweep-window-a");
  await sendPlaces(sender, 1);

  act(() => presser.writes().cancelPrices(sendingAtBase));
  expect(presser.text()).toBe("취소 중 0/1");

  await act(async () => places()[0]!.answer(placed("rejected", null, "not_sent")));

  await waitFor(() => expect(presser.text()).toBe("보내지 않음 · 1건"));
  sender.done();
  presser.done();
});

const dropped = () => new ApiRequestError("network", "연결이 끊겼습니다");

test("목록 묶음 취소가 결과를 모른 채 끝나면 뒤에 끝난 신규 취소 접수가 그 문구를 덮지 않고 같은 묶음 ID로 다시 보낼 수 있다", async () => {
  const view = mount("sweep-fail-batch");
  await sendPlaces(view, 1);
  act(() => view.writes().cancelPrices(groupsOf(openOrder("0000111", "buy", BASE, 1))));
  await waitFor(() => expect(broker.batches).toHaveLength(1));

  await act(async () => broker.batches[0]!.fail(dropped()));
  await act(async () => places()[0]!.answer(placed("accepted", "0000112")));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));
  await act(async () => broker.followUps[0]!.answer(cancelResult("0000112")));

  await waitFor(() => expect(view.text()).toBe(`${AMEND_CANCEL_UNKNOWN_TEXT} (접수 1건)`));
  expect(view.writes().status?.tone).toBe("warn");
  act(() => view.writes().status!.action!.run());
  await waitFor(() => expect(broker.batches).toHaveLength(2));
  expect(broker.batches[1]!.input.batchId).toBe(broker.batches[0]!.input.batchId);
  await act(async () => broker.batches[1]!.answer(cancelResult("0000111")));
  await waitFor(() => expect(view.text()).toBe("취소 접수 · 1건"));
  view.done();
});

test("접수된 신규의 이어서 취소가 결과를 모른 채 끝나면 취소 접수로 끝나지 않고 다시 보내기가 남는다", async () => {
  const view = mount("sweep-fail-follow");
  await sendPlaces(view, 1);
  act(() => view.writes().cancelPrices(groupsOf(openOrder("0000131", "buy", BASE, 1))));
  await waitFor(() => expect(broker.batches).toHaveLength(1));
  await act(async () => broker.batches[0]!.answer(cancelResult("0000131")));
  await act(async () => places()[0]!.answer(placed("accepted", "0000132")));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));

  await act(async () => broker.followUps[0]!.fail(dropped()));

  await waitFor(() => expect(view.text()).toBe(`${AMEND_CANCEL_UNKNOWN_TEXT} (접수 1건)`));
  act(() => view.writes().status!.action!.run());
  await waitFor(() => expect(broker.followUps).toHaveLength(2));
  expect(broker.followUps[1]!.input).toEqual(broker.followUps[0]!.input);
  await act(async () => broker.followUps[1]!.answer(cancelResult("0000132")));
  await waitFor(() => expect(view.text()).toBe("취소 접수 · 1건"));
  view.done();
});

test("목록 묶음 취소가 거절 오류로 끝나면 뒤의 취소 접수가 덮지 않고 거절 문구가 남는다", async () => {
  const view = mount("sweep-fail-refused");
  await sendPlaces(view, 1);
  act(() => view.writes().cancelPrices(groupsOf(openOrder("0000141", "buy", BASE, 1))));
  await waitFor(() => expect(broker.batches).toHaveLength(1));

  await act(async () => broker.batches[0]!.fail(new ApiRequestError("conflict", "주문이 잠겨 있습니다")));
  await act(async () => places()[0]!.answer(placed("accepted", "0000142")));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));
  await act(async () => broker.followUps[0]!.answer(cancelResult("0000142")));

  await waitFor(() => expect(view.text()).toContain("거절"));
  expect(view.writes().status?.tone).toBe("error");
  expect(view.writes().status?.action).toBeDefined();
  view.done();
});

test("다른 창에서 거둔 신규 주문의 창도 묶음이 끝나면 마지막 상태로 갱신된다", async () => {
  const sender = mount("sweep-cross-sender");
  const presser = mount("sweep-cross-presser");
  await sendPlaces(sender, 1);
  act(() => presser.writes().cancelPrices(groupsOf(openOrder("0000151", "buy", BASE, 1))));
  await waitFor(() => expect(broker.batches).toHaveLength(1));

  await act(async () => places()[0]!.answer(placed("rejected", null, "not_sent")));
  expect(sender.text()).toBe("취소 중 1/2");
  await act(async () => broker.batches[0]!.answer(cancelResult("0000151")));

  await waitFor(() => expect(presser.text()).toBe("취소 접수 · 1건 · 보내지 않음 · 1건"));
  expect(sender.text()).toBe("취소 접수 · 1건 · 보내지 않음 · 1건");
  sender.done();
  presser.done();
});

test("보내지 못한 이어서 취소는 보내지 않음이 아니라 다시 보낼 수 있는 실패로 남는다", async () => {
  const view = mount("sweep-follow-notsent");
  await sendPlaces(view, 1);
  act(() => view.writes().cancelPrices(sendingAtBase));
  await act(async () => places()[0]!.answer(placed("accepted", "0000161")));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));

  await act(async () => broker.followUps[0]!.fail(new OrderNotSent("주문 서버에 보내지 못했다")));

  await waitFor(() => expect(view.writes().status?.tone).toBe("error"));
  expect(view.text()).not.toContain("취소 접수");
  expect(view.writes().status?.action).toBeDefined();
  view.done();
});

const stopOrder = (orderNo: string, trigger: number, limit: number) => ({ ...openOrder(orderNo, "buy", limit, 1), stopPrice: trigger });

const sendStop = async (view: ReturnType<typeof mount>) => {
  act(() => view.writes().place({ side: "buy", price: BASE + 400, orderType: "stop_limit", stopPrice: BASE, quantity: 3, confirmHighValue: false, listedWhenIn: 0, requiredAmount: (BASE + 400) * 3 }));
  await waitFor(() => expect(places()).toHaveLength(1));
};

test("모두 취소는 걸린 스톱을 주문번호로, 지정가는 가격 묶음으로 같은 묶음 ID에 취소한다", async () => {
  const view = mount("sweep-stop-listed");
  act(() => view.writes().cancelPrices([...groupsOf(openOrder("0000201", "buy", BASE, 1)), ...groupsOf(stopOrder("0000202", BASE, BASE + 400))]));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));
  await waitFor(() => expect(broker.batches).toHaveLength(1));

  expect(broker.batches[0]!.input.prices).toEqual([{ side: "buy", price: BASE }]);
  expect(broker.followUps[0]!.input).toMatchObject({ orderNo: "0000202", quantity: 1, batchId: broker.batches[0]!.input.batchId });

  await act(async () => broker.batches[0]!.answer(cancelResult("0000201")));
  await act(async () => broker.followUps[0]!.answer(cancelResult("0000202")));
  await waitFor(() => expect(view.text()).toBe("취소 접수 · 2건"));
  view.done();
});

test("스톱만 걸려 있어도 모두 취소가 나간다", async () => {
  const view = mount("sweep-stop-only");
  act(() => view.writes().cancelPrices(groupsOf(stopOrder("0000211", BASE, BASE + 400))));
  await waitFor(() => expect(broker.followUps).toHaveLength(1));
  expect(broker.batches).toHaveLength(0);
  await act(async () => broker.followUps[0]!.answer(cancelResult("0000211")));
  await waitFor(() => expect(view.text()).toBe("취소 접수 · 1건"));
  view.done();
});

test("보내는 중인 스톱은 KRX 스톱지정가로 나가고 도달 가격 묶음을 취소해야 거둔다", async () => {
  const view = mount("sweep-stop-flying", undefined, "combined");
  await sendStop(view);
  expect(places()[0]!.input).toMatchObject({ orderType: "stop_limit", price: BASE + 400, stopPrice: BASE, venue: "krx" });
  expect(pendingWrites.snapshot()).toMatchObject([{ kind: "sending", price: BASE + 400, stopPrice: BASE }]);

  act(() => view.writes().cancelPrices([{ side: "buy", price: BASE + 400, quantity: 3, orders: [], pending: "sending" }]));
  act(() => view.writes().cancelPrices([{ side: "buy", price: BASE, quantity: 3, orders: [], pending: "sending" }]));
  expect(places()[0]!.handOver.withdrawn()).toBe(false);
  act(() => view.writes().cancelPrices([{ side: "buy", price: BASE, quantity: 3, orders: [], pending: "sending", stop: true }]));
  expect(places()[0]!.handOver.withdrawn()).toBe(true);
  view.done();
});

test("접수된 스톱은 도달 가격을 가진 미체결로 먼저 보인다", async () => {
  const view = mount("sweep-stop-accepted");
  await sendStop(view);
  await act(async () => places()[0]!.answer(placed("accepted", "0000221")));
  expect(pendingWrites.snapshot()).toMatchObject([{ kind: "placed", order: { orderNo: "0000221", price: BASE + 400, stopPrice: BASE, venue: "krx" } }]);
  expect(view.text()).toBe("접수 · 매수 3 · 오르면 70,000원");
  view.done();
});

test("스톱 정정은 새 지정가와 도달 가격을 함께 한 번 보낸다", async () => {
  const view = mount("amend-stop");
  act(() => view.writes().modifyAll([stopOrder("0000231", BASE, BASE + 400)], BASE + 600, BASE + 200));
  await waitFor(() => expect(broker.modifies).toHaveLength(1));
  expect(broker.modifies[0]!.input).toMatchObject({ orderNo: "0000231", price: BASE + 600, stopPrice: BASE + 200 });
  await act(async () => broker.modifies[0]!.answer({ ...placed("accepted", "0000232"), kind: "modify" }));
  expect(pendingWrites.snapshot()).toMatchObject([{ kind: "gone", orderNo: "0000231" }, { kind: "placed", order: { orderNo: "0000232", price: BASE + 600, stopPrice: BASE + 200 } }]);
  view.done();
});
