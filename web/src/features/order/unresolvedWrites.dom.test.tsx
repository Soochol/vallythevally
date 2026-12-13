// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import * as gatewayStart from "../../gateway/start";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import type { CurrentAccount } from "./orderAccount";
import { ACCOUNT, BASE, CODE } from "./orderTestHarness";
import { useUnresolvedStore } from "../../gateway/order/unresolved";
import { AMEND_CANCEL_UNKNOWN_TEXT } from "./unresolvedText";
import { ORDER_QUERY_KEY, type OrderWrites, statusOfAmendOrCancel, statusOfBatch, useOrderWrites } from "./useOrderWrites";

afterEach(() => {
  marketSocket.stop();
  useUnresolvedStore.getState().reset();
});

resetDomAfterEach();

const ACCOUNT_INFO: CurrentAccount = {
  keyId: "k1",
  broker: "kiwoom",
  brokerTag: null,
  state: "on",
  ref: ACCOUNT,
  tail: "12",
  message: "",
};

const makeCommand = (kind: OrderCommand["kind"], state: OrderCommand["state"], extra: Partial<OrderCommand> = {}): OrderCommand => ({
  commandId: "cmd-amend-cancel-001",
  accountRef: ACCOUNT,
  kind,
  code: CODE,
  venue: "krx",
  quantity: 2,
  price: BASE,
  targetOrderNo: "0000101",
  state,
  reason: null,
  orderNo: null,
  reconciled: false,
  createdAt: 1_794_186_000,
  updatedAt: 1_794_186_000,
  ...extra,
});

test("정정·취소 결과 모름은 안내 문구만 한 번 보이고 미해결 목록에 넣지 않으며, 미체결을 한 번 다시 부르고 새 주문이 통과한다", async () => {
  const placed: unknown[] = [];
  const spy1 = vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: { watchLink: () => () => {}, watch: () => () => {}, watchEvents: () => () => {} },
    orders: {
      cancel: async () => makeCommand("cancel", "unknown"),
      place: async (input: unknown) => {
        placed.push(input);
        return makeCommand("buy", "accepted", { orderNo: "0000201", targetOrderNo: null });
      },
    },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);

  let writes: OrderWrites | null = null;
  function Harness() {
    writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", "amend-cancel-unknown");
    return null;
  }

  const { client, unmount } = renderWithProviders(<Harness />);
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");

  act(() => {
    writes!.cancelOne("0000101");
  });

  await waitFor(() => expect(writes!.status).toEqual({ tone: "warn", text: AMEND_CANCEL_UNKNOWN_TEXT }));
  expect(writes!.status?.unknown).toBeUndefined();
  expect(useUnresolvedStore.getState().ledger).toBeNull();
  const orderInvalidations = invalidateSpy.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(ORDER_QUERY_KEY));
  expect(orderInvalidations).toHaveLength(1);

  act(() => {
    writes!.place({ side: "buy", price: BASE, quantity: 1, confirmHighValue: false, listedWhenIn: 0 });
  });
  await waitFor(() => expect(placed).toHaveLength(1));

  unmount();
  client.clear();
  spy1.mockRestore();
});

test("응답을 못 받은 주문이 늦은 결과로 풀리면 다시 보내기 문구도 사라지고, 다른 주문이 풀리는 것으로는 사라지지 않는다", async () => {
  const placed: { commandId: string }[] = [];
  const spy2 = vi.spyOn(gatewayStart, "gatewayRuntime").mockReturnValue({
    client: { watchLink: () => () => {}, watch: () => () => {}, watchEvents: () => () => {} },
    orders: {
      place: async (input: { commandId: string }) => {
        placed.push(input);
        throw new Error("네트워크 오류");
      },
    },
  } as unknown as ReturnType<typeof gatewayStart.gatewayRuntime>);

  let writes: OrderWrites | null = null;
  function Harness() {
    writes = useOrderWrites(ACCOUNT_INFO, CODE, "krx", "unanswered-late-result");
    return null;
  }

  const { client, unmount } = renderWithProviders(<Harness />);
  act(() => {
    writes!.place({ side: "buy", price: BASE, quantity: 1, confirmHighValue: false, listedWhenIn: 0 });
  });
  await waitFor(() => expect(writes!.status?.action).toBeDefined());
  const key = placed[0]!.commandId;
  const otherKey = `${key}-other`;
  const [broker, brokerAccount] = ACCOUNT.split(":") as [string, string];
  const row = (idempotencyKey: string) => ({ origin: "web" as const, idempotencyKey, command: { type: "place" as const, target: { broker: broker as "kiwoom", brokerAccount }, symbol: CODE, side: "buy" as const, venue: "krx" as const, price: { kind: "limit" as const, price: BASE }, quantity: 1 }, atMs: 1, sendStarted: true, unknownReported: false });
  act(() => {
    useUnresolvedStore.getState().applyLedger({ version: 1, open: [row(key), row(otherKey)], claimed: [] });
  });
  act(() => {
    useUnresolvedStore.getState().close(otherKey, { result: "resolved", by: "probe" });
  });
  expect(writes!.status?.action).toBeDefined();
  act(() => {
    useUnresolvedStore.getState().close(key, { result: "resolved", orderNo: "0000777", by: "probe" });
  });
  await waitFor(() => expect(writes!.status).toBeNull());

  unmount();
  client.clear();
  spy2.mockRestore();
});

test("정정·일괄 취소의 결과 모름 상태 문구는 울타리 플래그 없이 안내한다", () => {
  expect(statusOfAmendOrCancel(makeCommand("modify", "unknown"))).toEqual({ tone: "warn", text: AMEND_CANCEL_UNKNOWN_TEXT });
  expect(statusOfBatch({ accountRef: ACCOUNT, blocked: false, commands: [makeCommand("cancel", "unknown")] })).toEqual({ tone: "warn", text: AMEND_CANCEL_UNKNOWN_TEXT });
  expect(
    statusOfBatch({
      accountRef: ACCOUNT,
      blocked: false,
      commands: [makeCommand("cancel", "accepted", { orderNo: "0000102" }), makeCommand("cancel", "unknown")],
    }),
  ).toEqual({ tone: "warn", text: `${AMEND_CANCEL_UNKNOWN_TEXT} (접수 1건)` });
});
