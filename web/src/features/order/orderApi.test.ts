import { expect, test, vi } from "vitest";
import { stubFetch } from "../../test/domHarness";

vi.mock("../../orders/start", () => ({ ordersRuntime: () => null }));

const { cancelAccepted, fetchCreditOrderable, fetchOpenOrders, getOrderFunding, placeOrder, setOrderFunding } = await import("./orderApi");

test("직결 엔진이 없으면 주문 조회와 전송이 네트워크 요청 없이 연결 안 됨으로 거절된다", async () => {
  const api = stubFetch(() => ({ status: 500, body: {} }));
  await expect(fetchOpenOrders(null)).rejects.toMatchObject({ reason: "not_connected", message: "연결 안 됨" });
  await expect(fetchCreditOrderable(null, "005930", 70_000)).rejects.toMatchObject({ reason: "not_connected", message: "연결 안 됨" });
  await expect(placeOrder({ code: "005930", side: "buy", quantity: 1, price: 70_000, commandId: "cmd-1", confirmHighValue: false, venue: "krx" })).rejects.toMatchObject({ reason: "not_connected" });
  await expect(cancelAccepted({ batchId: "b1", code: "005930", orderNo: "0000001", quantity: 1 })).rejects.toMatchObject({ reason: "not_connected" });
  expect(getOrderFunding("kiwoom:12345678")).toBe("cash");
  expect(setOrderFunding("credit", "kiwoom:12345678")).toBe("cash");
  expect(api.calls).toHaveLength(0);
});
