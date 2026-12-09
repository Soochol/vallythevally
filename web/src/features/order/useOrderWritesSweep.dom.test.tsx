// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderPlaceInput } from "../../api/generated/OrderPlaceInput";
import { ApiRequestError } from "../../api/http";
import type { AcceptedCancelInput, CancelBatchResult, CancelBatchWatch, CancelPricesInput, PlaceHandOver } from "../../gateway/orders";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { CurrentAccount } from "./orderAccount";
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
  places: [] as unknown[],
  batches: [] as { input: CancelPricesInput; answer: (result: CancelBatchResult) => void }[],
  followUps: [] as { input: AcceptedCancelInput; answer: (result: CancelBatchResult) => void }[],
}));

vi.mock("./orderApi", async (original) => ({
  ...(await original<typeof import("./orderApi")>()),
  batchesCancels: () => true,
  placeOrder: (input: OrderPlaceInput, handOver: PlaceHandOver) =>
    new Promise<OrderCommand>((answer, fail) => broker.places.push({ input, handOver, answer, fail })),
  cancelOrdersAtPrices: (input: CancelPricesInput, _watch: CancelBatchWatch) =>
    new Promise<CancelBatchResult>((answer) => broker.batches.push({ input, answer })),
  cancelAccepted: (input: AcceptedCancelInput) => new Promise<CancelBatchResult>((answer) => broker.followUps.push({ input, answer })),
}));

afterEach(() => {
  marketSocket.stop();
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

function mount(windowId: string, guard?: OrderWriteGuard) {
  const seen: { writes: OrderWrites | null } = { writes: null };
  function Harness() {
    seen.writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", windowId, guard);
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
    for (let index = 0; index < count; index += 1) view.writes().place({ side: "buy", price: BASE, quantity: 3, confirmHighValue: false, listedWhenIn: 0 });
  });
  await waitFor(() => expect(places()).toHaveLength(count));
}

beforeEach(() => {
  setupOrderEnv();
  Object.assign(broker, { places: [], batches: [], followUps: [] });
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
  const guard = { blocked: false, onBlocked: () => ({ tone: "error" as const, text: "잠김" }) };
  const view = mount("sweep-blocked", guard);
  await sendPlaces(view, 1);
  const withdraw = vi.fn();
  act(() => places()[0]!.handOver.handedOver(withdraw));
  guard.blocked = true;

  act(() => view.writes().cancelPrices(sendingAtBase));

  expect(withdraw).not.toHaveBeenCalled();
  expect(places()[0]!.handOver.withdrawn()).toBe(false);
  expect(view.text()).toBe("잠김");
  view.done();
});
