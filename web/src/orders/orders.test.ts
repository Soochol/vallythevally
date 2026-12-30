import { describe, expect, test, vi } from "vitest";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { GatewayReply } from "../api/generated/contract/GatewayReply";
import type { TradingCapabilities } from "../api/generated/contract/profile/TradingCapabilities";
import type { SignedOrder } from "../api/generated/contract/SignedOrder";
import { ApiRequestError } from "../api/http";
import { useOutageStore } from "../api/outage/outageStore";
import { BROKERS } from "../lib/brokers";
import type { DeviceSigner } from "../feed/ticket";
import { createOrderFence, type OrderFence, useUnresolvedStore } from "./order/unresolved";
import type { OrderAudit } from "../vault/engine/orderAudit";
import { FakeLedgerServer } from "../vault/engine/orderAuditFake";
import { OrderUnanswered } from "./unanswered";
import { OrderNotSent } from "./notSent";
import { batchCommandId, browserFunding, CANCELS_IN_FLIGHT, type CommandStore, DirectOrders, memoryCommands, NOT_CONNECTED_TEXT, NOT_PLACED_TEXT, targetOf } from "./orders";

const KIWOOM_REF = "kiwoom:1234567890";
const KIS_REF = "kis:12345678-01";
const ACCOUNTS: GatewayReply = {
  type: "accounts",
  items: [
    { target: { broker: "kiwoom", brokerAccount: "1234567890" }, label: "키움", capabilities: BROKERS.kiwoom.trading },
    { target: { broker: "kis", brokerAccount: "12345678-01" }, label: "한투", capabilities: BROKERS.kis.trading },
  ],
  orderSwitch: true,
};

const ok = (reply: GatewayReply): GatewayOutcome => ({ status: "ok", reply });
const err = (code: Extract<GatewayOutcome, { status: "err" }>["error"]["code"], manual = false): GatewayOutcome => ({ status: "err", error: { code, manualActionRequired: manual } });

const signer: DeviceSigner = {
  publicKey: async () => new Uint8Array(65).fill(4),
  sign: async () => new Uint8Array(64).fill(1),
};

function harness(answer: (call: GatewayCall) => GatewayOutcome | "unanswered" | "lost", commands: CommandStore = memoryCommands(), fence?: OrderFence, audit?: Pick<OrderAudit, "result">) {
  const calls: GatewayCall[] = [];
  const orders = new DirectOrders({
    gateway: {
      call: async (call) => {
        calls.push(call);
        const outcome = answer(call);
        if (outcome === "unanswered") throw new OrderUnanswered(false);
        if (outcome === "lost") throw new OrderUnanswered(true);
        return outcome;
      },
    },
    commands,
    signer,
    now: () => 1_764_460_800_000,
    nameOf: async (code) => (code === "005930" ? "삼성전자" : code),
    ...(fence === undefined ? {} : { fence }),
    ...(audit === undefined ? {} : { audit }),
  });
  const sentOrders = () => calls.flatMap((call) => (call.type === "order" ? [call.order] : [])) as SignedOrder[];
  return { orders, calls, sentOrders };
}

const cash = (won: number): GatewayReply => ({ type: "buying_power", power: { cashWon: won, cashQuantity: Math.floor(won / 71_000), depositWon: won, unpaidWon: 0 } });

const place = { account: KIWOOM_REF, commandId: "cmd-00000000-0000-0000-0000-000000000001", code: "005930", side: "buy", quantity: 3, price: 71500, venue: "combined", confirmHighValue: false } as const;

describe("게이트웨이 주문 어댑터", () => {
  test("계좌 참조는 증권사와 계좌번호를 그대로 담고, 이상한 값은 받지 않는다", () => {
    expect(targetOf(KIS_REF)).toEqual({ broker: "kis", brokerAccount: "12345678-01" });
    for (const bad of ["kiwoom", "nh:123", "kiwoom:12a", "kiwoom:1:2", ""]) expect(targetOf(bad)).toBeNull();
  });

  test("주문 상태는 게이트웨이 계좌 목록에서 나온다", async () => {
    const { orders } = harness(() => ok(ACCOUNTS));
    const status = await orders.status();
    expect(status.state).toBe("on");
    expect(status.accounts.map((a) => [a.keyId, a.alias, a.accountTail, a.state])).toEqual([
      [KIWOOM_REF, "키움", "78", "on"],
      [KIS_REF, "한투", "78", "on"],
    ]);
    expect(status.accountRef).toBe(KIWOOM_REF);
  });

  test("Actor가 없으면 꺼진 상태와 키 연결 안내로 답한다", async () => {
    const { orders } = harness(() => err("not_connected"));
    const status = await orders.status();
    expect(status).toEqual({ state: "off", accountRef: null, accountTail: null, message: NOT_CONNECTED_TEXT, accounts: [] });
  });

  test("주문은 commandId를 멱등 키로 서명해 보내고 접수 번호를 돌려준다", async () => {
    const { orders, sentOrders } = harness((call) => (call.type === "order" ? ok({ type: "order_accepted", orderNo: "0000777", duplicate: false }) : ok(ACCOUNTS)));
    const command = await orders.place(place);
    expect(command).toMatchObject({ commandId: place.commandId, accountRef: KIWOOM_REF, kind: "buy", state: "accepted", orderNo: "0000777", reason: null });
    const [sent] = sentOrders();
    expect(sent!.idempotencyKey).toBe(place.commandId);
    expect(sent!.command).toEqual({ type: "place", target: { broker: "kiwoom", brokerAccount: "1234567890" }, symbol: "005930", side: "buy", venue: "sor", price: { kind: "limit", price: 71500 }, quantity: 3 });
    expect(sent!.signedAtMs).toBe(1_764_460_800_000);
    const commands = await orders.commands(KIWOOM_REF);
    expect(commands.commands.map((c) => c.state)).toEqual(["accepted"]);
  });

  test("시장가와 거절 사유를 기존 주문 창의 말로 옮긴다", async () => {
    const replies: GatewayOutcome[] = [err("order_switch_off"), err("business_rejected"), err("rate_limited")];
    const { orders, sentOrders } = harness(() => replies.shift()!);
    const market = { ...place, orderType: "market", price: undefined, venue: null } as const;
    expect((await orders.place({ ...market, commandId: "cmd-market-000000001" })).reason).toBe("orders_off");
    expect(sentOrders()[0]!.command).toMatchObject({ venue: "krx", price: { kind: "market" } });
    expect((await orders.place({ ...place, commandId: "cmd-rejected-0000001" })).reason).toBe("kiwoom_rejected");
    expect((await orders.place({ ...place, commandId: "cmd-limited-00000001" })).reason).toBe("not_sent");
    expect(sentOrders()).toHaveLength(3);
  });

  test("계좌 기능 집합이 허락하는 최유리 지정가는 가격 없이 게이트웨이로 보낸다", async () => {
    const { orders, sentOrders } = harness((call) => (call.type === "order" ? ok({ type: "order_accepted", orderNo: "0000778", duplicate: false }) : ok(ACCOUNTS)));
    const command = await orders.place({ ...place, commandId: "cmd-bestlimit-000001", orderType: "best_limit", price: undefined });
    expect([command.state, command.price]).toEqual(["accepted", null]);
    expect(sentOrders()[0]!.command).toMatchObject({ price: { kind: "best_limit" } });
  });

  test("시간외 종가 주문은 가격 없이 접수 구간을 담아 보내고, 지원하지 않는 계좌와 미체결 표시에 그 구간이 남는다", async () => {
    const open: GatewayReply = { type: "open_orders", items: [{ orderNo: "0000556", symbol: "005930", side: "sell", price: { kind: "after_hours_close", session: "post" }, quantity: 10, remainingQuantity: 10, placedAtMs: Date.UTC(2026, 11, 1, 6, 35, 0), credit: false }] };
    const { orders, sentOrders } = harness((call) => (call.type === "order" ? ok({ type: "order_accepted", orderNo: "0000779", duplicate: false }) : call.type === "open_orders" ? ok(open) : ok(ACCOUNTS)));
    const command = await orders.place({ ...place, commandId: "cmd-afterhours-00001", afterHours: "post", price: undefined, venue: "krx" });
    expect([command.state, command.price, command.venue]).toEqual(["accepted", null, "krx"]);
    expect(sentOrders()[0]!.command).toMatchObject({ venue: "krx", price: { kind: "after_hours_close", session: "post" } });
    const listed = await orders.openOrders(KIWOOM_REF);
    expect(listed.orders).toMatchObject([{ orderNo: "0000556", price: 0, afterHours: "post" }]);

    const narrow: TradingCapabilities = { ...BROKERS.kiwoom.trading, prices: ["limit"] };
    const narrowAccounts: GatewayReply = { type: "accounts", items: [{ target: { broker: "kiwoom", brokerAccount: "1234567890" }, label: "좁은 계좌", capabilities: narrow }], orderSwitch: true };
    const refusing = harness(() => ok(narrowAccounts));
    await refusing.orders.status();
    const refused = await refusing.orders.place({ ...place, commandId: "cmd-afterhours-00002", afterHours: "pre", price: undefined, venue: "krx" });
    expect([refused.state, refused.reason]).toEqual(["rejected", "invalid_order"]);
    expect(refusing.sentOrders()).toHaveLength(0);
  });

  test("계좌 기능 집합 밖의 가격 종류·경로·정정은 게이트웨이에 보내지 않고 거절한다", async () => {
    const narrow: TradingCapabilities = { ...BROKERS.kiwoom.trading, prices: ["limit"], venues: ["krx"], amend: "none" };
    const accounts: GatewayReply = { type: "accounts", items: [{ target: { broker: "kiwoom", brokerAccount: "1234567890" }, label: "좁은 계좌", capabilities: narrow }], orderSwitch: true };
    const open: GatewayReply = { type: "open_orders", items: [{ orderNo: "0000555", symbol: "005930", side: "buy", price: { kind: "limit", price: 70000 }, quantity: 10, remainingQuantity: 4, placedAtMs: Date.UTC(2026, 11, 1, 0, 5, 9), credit: false }] };
    const { orders, sentOrders } = harness((call) => (call.type === "open_orders" ? ok(open) : ok(accounts)));
    await orders.status();
    const refused = [
      await orders.place({ ...place, commandId: "cmd-market-000000002", orderType: "market", price: undefined, venue: "krx" }),
      await orders.place({ ...place, commandId: "cmd-bestlimit-000002", orderType: "best_limit", price: undefined, venue: "krx" }),
      await orders.place({ ...place, commandId: "cmd-sor-00000000000002", venue: "combined" }),
      await orders.modify({ account: KIWOOM_REF, commandId: "cmd-modify-000000002", orderNo: "0000555", price: 70500, confirmHighValue: false }),
    ];
    expect(refused.map((command) => [command.state, command.reason])).toEqual(Array.from({ length: 4 }, () => ["rejected", "invalid_order"]));
    expect(sentOrders()).toHaveLength(0);
  });

  test("결과를 모르는 주문은 unknown으로 남고, 조회로 정리하기 전에는 새 주문을 보내지 않는다", async () => {
    const replies: GatewayOutcome[] = [err("unknown", true), ok({ type: "open_orders", items: [] })];
    const { orders, sentOrders } = harness(() => replies.shift() ?? ok({ type: "order_accepted", orderNo: "0000778", duplicate: false }));
    expect((await orders.place(place)).state).toBe("unknown");
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(true);
    const blocked = await orders.place({ ...place, commandId: "cmd-after-unknown-01" });
    expect([blocked.state, blocked.reason]).toEqual(["rejected", "unknown_pending"]);
    expect(sentOrders()).toHaveLength(1);
    const reconciled = await orders.reconcile(KIWOOM_REF);
    expect(reconciled.cleared).toBe(1);
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(false);
    expect((await orders.place({ ...place, commandId: "cmd-after-reconcile1" })).state).toBe("accepted");
  });

  test("보낸 뒤 답을 못 받으면 network 오류로 알려 같은 commandId로 다시 보내게 하고, 나가지 못했으면 보내지 않음 오류로 알린다", async () => {
    const lost = harness(() => "lost");
    const error = await lost.orders.place(place).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).code).toBe("network");
    const unsent = harness(() => "unanswered");
    await expect(unsent.orders.place(place)).rejects.toBeInstanceOf(OrderNotSent);
  });

  test("미체결은 증권사가 알린 주문 경로로 보이고 경로를 모르면 KRX로 둔다", async () => {
    const row = { symbol: "005930", side: "buy", price: { kind: "limit", price: 70000 }, quantity: 10, remainingQuantity: 4, placedAtMs: 0, credit: false } as const;
    const open: GatewayReply = { type: "open_orders", items: [{ ...row, orderNo: "0000551", route: "sor" }, { ...row, orderNo: "0000552", route: "nxt" }, { ...row, orderNo: "0000553", route: "krx" }, { ...row, orderNo: "0000554" }] };
    const { orders } = harness((call) => ok(call.type === "open_orders" ? open : ACCOUNTS));
    const listed = await orders.openOrders(KIWOOM_REF);
    expect(listed.orders.map((order) => order.venue)).toEqual(["combined", "nxt", "krx", "krx"]);
  });

  test("정정·취소는 미체결의 종목과 남은 수량으로 원주문을 가리킨다", async () => {
    const open: GatewayReply = { type: "open_orders", items: [{ orderNo: "0000555", symbol: "005930", side: "buy", price: { kind: "limit", price: 70000 }, quantity: 10, remainingQuantity: 4, placedAtMs: Date.UTC(2026, 11, 1, 0, 5, 9), credit: true }] };
    const { orders, sentOrders } = harness((call) => (call.type === "open_orders" ? ok(open) : call.type === "buying_power" ? ok(cash(10_000_000)) : ok({ type: "order_accepted", orderNo: "0000556", duplicate: false })));
    const listed = await orders.openOrders(KIWOOM_REF);
    expect(listed.orders[0]).toMatchObject({ orderNo: "0000555", name: "삼성전자", openQuantity: 4, price: 70000, orderedAt: "09:05:09", credit: true });
    await orders.modify({ account: KIWOOM_REF, commandId: "cmd-modify-000000001", orderNo: "0000555", price: 70500, confirmHighValue: false });
    await orders.cancel({ account: KIWOOM_REF, commandId: "cmd-cancel-000000001", orderNo: "0000555" });
    expect(sentOrders().map((o) => o.command)).toEqual([
      { type: "amend", target: { broker: "kiwoom", brokerAccount: "1234567890" }, symbol: "005930", originalOrderNo: "0000555", price: { kind: "limit", price: 70500 }, quantity: 4 },
      { type: "cancel", target: { broker: "kiwoom", brokerAccount: "1234567890" }, symbol: "005930", originalOrderNo: "0000555" },
    ]);
    const missing = await orders.cancel({ account: KIWOOM_REF, commandId: "cmd-cancel-000000002", orderNo: "9999999" });
    expect(missing.reason).toBe("order_not_found");
    expect(sentOrders()).toHaveLength(2);
  });

  test("신용 주문은 funding=credit으로 서명해 보내고 신용 미지원 계좌에서는 invalid_order로 거절한다", async () => {
    const noCredit: TradingCapabilities = { ...BROKERS.kiwoom.trading, credit: false };
    const { orders, sentOrders } = harness((call) => (call.type === "order" ? ok({ type: "order_accepted", orderNo: "0000557", duplicate: false }) : ok(ACCOUNTS)));
    await orders.status();
    expect((await orders.place({ ...place, commandId: "cmd-00000000-0000-0000-0000-00000000c001", funding: "credit" })).state).toBe("accepted");
    expect(sentOrders()[0]!.command).toMatchObject({ type: "place", funding: "credit" });

    const restricted = harness((call) =>
      call.type === "accounts"
        ? ok({ type: "accounts", items: [{ target: { broker: "kiwoom", brokerAccount: "1234567890" }, label: "제한", capabilities: noCredit }], orderSwitch: true })
        : ok({ type: "order_accepted", orderNo: "0000558", duplicate: false }),
    );
    await restricted.orders.status();
    expect(await restricted.orders.place({ ...place, commandId: "cmd-00000000-0000-0000-0000-00000000c009", funding: "credit" })).toMatchObject({ state: "rejected", reason: "invalid_order" });
    expect(restricted.sentOrders()).toHaveLength(0);
  });

  test("현금+미수 주문은 funding=cash_margin으로 서명해 보내고 현금 주문에는 funding을 싣지 않는다", async () => {
    const { orders, sentOrders } = harness((call) => (call.type === "order" ? ok({ type: "order_accepted", orderNo: "0000557", duplicate: false }) : ok(ACCOUNTS)));
    await orders.status();
    expect((await orders.place({ ...place, commandId: "cmd-00000000-0000-0000-0000-00000000c011", funding: "cash_margin" })).state).toBe("accepted");
    expect(sentOrders()[0]!.command).toMatchObject({ type: "place", funding: "cash_margin" });
    expect((await orders.place({ ...place, commandId: "cmd-00000000-0000-0000-0000-00000000c012", funding: "cash" })).state).toBe("accepted");
    expect(sentOrders()[1]!.command).not.toHaveProperty("funding");
  });

  test("0원·NaN·소수 가격의 신규·정정은 보내지 않고 invalid_order로 거절한다", async () => {
    const items = [{ orderNo: "0000555", symbol: "005930", side: "buy" as const, price: { kind: "limit" as const, price: 70000 }, quantity: 10, remainingQuantity: 4, placedAtMs: 0, credit: false }];
    const { orders, sentOrders } = harness((call) => (call.type === "open_orders" ? ok({ type: "open_orders", items }) : ok({ type: "order_accepted", orderNo: "0000557", duplicate: false })));
    for (const [index, price] of [0, Number.NaN, 70000.5].entries()) {
      expect((await orders.place({ ...place, price, commandId: `cmd-00000000-0000-0000-0000-00000000d00${index}` })).reason).toBe("invalid_order");
      expect((await orders.modify({ account: KIWOOM_REF, commandId: `cmd-modify-bad-000${index}`, orderNo: "0000555", price, confirmHighValue: false })).reason).toBe("invalid_order");
    }
    expect(sentOrders()).toHaveLength(0);
  });

  test("게이트웨이의 현금 한도 거절은 주문 가능 금액 초과로 보인다", async () => {
    const { orders } = harness(() => ({ status: "err", error: { code: "over_cash_limit", manualActionRequired: false } }));
    expect(await orders.place({ ...place, commandId: "cmd-00000000-0000-0000-0000-00000000c002" })).toMatchObject({ state: "rejected", reason: "buy_over_buying_power" });
  });

  test("증권사가 안 주는 날의 경계는 지난 날 범위 하나로 화면 형식으로 넘긴다", async () => {
    for (const type of ["served_from", "refused_day"] as const) {
      const { orders } = harness(() => ok({ type: "fills_range", days: [], unserved: { type, day: "20251020" } }));
      expect((await orders.executionHistory(KIWOOM_REF, ["2025-10-01", "2025-11-30"])).past).toEqual({ kind: type, day: "2025-10-20" });
    }
  });

  test("기간 체결은 받은 구간을 나누지 않고 오늘까지로 잘라 한 번 묻고, 앞날뿐이면 묻지 않는다", async () => {
    const { orders, calls } = harness(() => ok({ type: "fills_range", days: [] }));
    const { history, past } = await orders.executionHistory(KIWOOM_REF, ["2025-10-18", "2025-12-31"]);
    expect(calls.map((call) => (call.type === "fills_range" ? [call.from, call.to] : null))).toEqual([["20251018", "20251130"]]);
    expect([history.from, history.to, history.today, past.kind]).toEqual(["2025-10-18", "2025-12-31", "2025-11-30", "full"]);
    const future = harness(() => ok({ type: "fills_range", days: [] }));
    await future.orders.executionHistory(KIWOOM_REF, ["2025-12-01", "2025-12-31"]);
    expect(future.calls.filter((call) => call.type === "fills_range")).toEqual([]);
  });

  test("잔고는 보유·신용을 나누고 같은 종목의 여러 신용 대출일 행을 하나로 접어 가중평균 평단과 수익률을 계산한다", async () => {
    const { orders } = harness((call) =>
      call.type === "holdings"
        ? ok({
            type: "holdings",
            items: [
              { symbol: "005930", quantity: 10, sellableQuantity: 8, averagePrice: 70000, currentPrice: 77000, evaluationWon: 770000, profitWon: 70000, credit: false },
              { symbol: "005930", quantity: 10, sellableQuantity: 10, averagePrice: 60000, currentPrice: 77000, evaluationWon: 770000, profitWon: 170000, credit: true, loanDate: "20261201" },
              { symbol: "005930", quantity: 20, sellableQuantity: 15, averagePrice: 75000, currentPrice: 77000, evaluationWon: 1540000, profitWon: 40000, credit: true, loanDate: "20261205" },
              { symbol: "000660", quantity: 1, sellableQuantity: 1, averagePrice: 0, currentPrice: 200000, evaluationWon: 200000, profitWon: 0, credit: true },
            ],
          })
        : ok({ type: "balance", balance: { purchaseWon: 700000, evaluationWon: 970000, profitWon: 70000 } }),
    );
    const balance = await orders.balance(KIWOOM_REF);
    expect(balance.holdings).toEqual([{ code: "005930", name: "삼성전자", quantity: 10, sellableQuantity: 8, averagePrice: 70000, currentPrice: 77000, evaluationProfit: 70000, profitRateCenti: 1000 }]);
    expect(balance.creditHoldings).toEqual([
      { code: "005930", name: "삼성전자", quantity: 30, sellableQuantity: 25, averagePrice: 70000, currentPrice: 77000, evaluationProfit: 210000, profitRateCenti: 1000 },
      { code: "000660", name: "000660", quantity: 1, sellableQuantity: 1, averagePrice: 0, currentPrice: 200000, evaluationProfit: 0, profitRateCenti: null },
    ]);
    expect([balance.totalPurchase, balance.totalEvaluation, balance.totalProfit]).toEqual([700000, 970000, 70000]);
  });

  test("잔고·미체결·주문이 성공하면 시세 중단 표시를 걷고, 계좌 목록 조회는 걷지 않는다", async () => {
    const reply = (call: GatewayCall): GatewayOutcome =>
      call.type === "accounts" ? ok(ACCOUNTS)
        : call.type === "open_orders" ? ok({ type: "open_orders", items: [] })
          : call.type === "buying_power" ? ok(cash(10_000_000))
            : call.type === "order" ? ok({ type: "order_accepted", orderNo: "0000558", duplicate: false })
              : call.type === "holdings" ? ok({ type: "holdings", items: [] })
                : ok({ type: "balance", balance: { purchaseWon: 0, evaluationWon: 0, profitWon: 0 } });
    const { orders } = harness(reply);
    const down = () => useOutageStore.getState().reportOutage(1_800_000_000, null);
    useOutageStore.setState({ outage: null, recoveries: 0 });
    down();
    await orders.status();
    expect(useOutageStore.getState().outage).not.toBeNull();
    await orders.balance(KIWOOM_REF);
    expect(useOutageStore.getState().outage).toBeNull();
    down();
    await orders.openOrders(KIWOOM_REF);
    expect(useOutageStore.getState().outage).toBeNull();
    down();
    await orders.place(place);
    expect(useOutageStore.getState().outage).toBeNull();
  });

  test("당일 체결은 종목명·시각·거래소를 기존 체결 창의 모양으로 옮긴다", async () => {
    const filledAtMs = 1_764_460_800_000 + 30 * 60_000;
    const { orders, calls } = harness(() =>
      ok({ type: "fills", items: [{ orderNo: "0000101", symbol: "005930", side: "buy", quantity: 3, price: 71000, filledAtMs, venue: "sor" }] }),
    );
    const executions = await orders.executions(KIS_REF);
    expect(calls).toEqual([{ type: "fills", target: { broker: "kis", brokerAccount: "12345678-01" } }]);
    expect(executions.accountRef).toBe(KIS_REF);
    expect(executions.executions).toEqual([{ orderNo: "0000101", code: "005930", name: "삼성전자", side: "buy", quantity: 3, price: 71000, time: "09:30:00", venue: "combined" }]);
  });

  test("현금 주문 가능 금액은 계좌 증거금률이 100% 미만이거나 비어 있고 미수 한도가 있으면 미수 포함 한도를, 아니면 현금 한도를 쓴다", async () => {
    const base = { cashWon: 1_000_000, cashQuantity: 14, marginWon: 3_000_000, marginQuantity: 42, depositWon: 1_500_000, unpaidWon: 0, appliedRateCenti: 3000 };
    let power: { cashWon: number; cashQuantity: number; marginWon?: number; marginQuantity?: number; depositWon?: number; unpaidWon: number; appliedRateCenti?: number; accountRateCenti?: number } = base;
    const { orders, calls } = harness(() => ok({ type: "buying_power", power }));

    expect(await orders.orderable(KIWOOM_REF, "005930", "buy", 71000)).toMatchObject({
      accountRef: KIWOOM_REF,
      amount: 3_000_000,
      quantity: 42,
      cashAmount: 1_000_000,
      cashQuantity: 14,
      marginAmount: 3_000_000,
      marginQuantity: 42,
      deposit: 1_500_000,
      stockRate: null,
      accountRate: null,
      appliedRate: 30,
    });

    power = { ...base, accountRateCenti: 4000 };
    expect(await orders.orderable(KIWOOM_REF, "005930", "buy", 71000)).toMatchObject({ amount: 3_000_000, quantity: 42, accountRate: 40 });

    power = { ...base, accountRateCenti: 10_000 };
    expect(await orders.orderable(KIWOOM_REF, "005930", "buy", 71000)).toMatchObject({ amount: 1_000_000, quantity: 14, accountRate: 100 });

    power = { cashWon: 1_000_000, cashQuantity: 14, depositWon: 1_500_000, unpaidWon: 0, appliedRateCenti: 3000 };
    expect(await orders.orderable(KIS_REF, "005930", "buy", 71000)).toMatchObject({ amount: 1_000_000, quantity: 14, marginAmount: null, marginQuantity: null });

    await expect(orders.orderable(KIWOOM_REF, "005930", "buy", 0)).rejects.toBeInstanceOf(ApiRequestError);
    expect(calls).toHaveLength(4);
  });

  test("신용 주문 가능 금액을 조회하고 거절 시 증권사 사유 문구를 오류 메시지로 살린다", async () => {
    const queryNotes = new Map([["kiwoom:1234567890|credit_buying_power", "신용 약정이 등록되지 않았습니다"]]);
    let fail = false;
    const orders = new DirectOrders({
      gateway: {
        call: async (call) => {
          if (call.type === "credit_buying_power") {
            return fail
              ? err("business_rejected")
              : ok({ type: "credit_buying_power", power: { eligible: true, amountWon: 12_000_000, quantity: 166, depositRateCenti: 4500 } });
          }
          return ok(ACCOUNTS);
        },
      },
      commands: memoryCommands(),
      signer,
      now: () => 1_764_460_800_000,
      nameOf: async (code) => code,
      queryNoteOf: (key) => queryNotes.get(key),
    });
    expect(await orders.creditOrderable(KIWOOM_REF, "005930", 72_000)).toEqual({
      accountRef: KIWOOM_REF,
      code: "005930",
      price: 72_000,
      eligible: true,
      amount: 12_000_000,
      quantity: 166,
      depositRate: 45,
      reason: null,
    });
    fail = true;
    await expect(orders.creditOrderable(KIWOOM_REF, "005930", 72_000)).rejects.toMatchObject({ message: "신용 약정이 등록되지 않았습니다" });
  });

  test("주문 구분은 계좌별로 기본 현금이고 바꿀 때 구독자에게 알린다", () => {
    const { orders } = harness(() => ok(ACCOUNTS));
    let notified = 0;
    const stop = orders.subscribeFunding(() => { notified += 1; });
    expect(orders.funding(KIWOOM_REF)).toBe("cash");
    expect(orders.funding(KIS_REF)).toBe("cash");
    expect(orders.setFunding("credit", KIWOOM_REF)).toBe("credit");
    expect(orders.funding(KIWOOM_REF)).toBe("credit");
    expect(orders.funding(KIS_REF)).toBe("cash");
    expect(notified).toBe(1);
    orders.setFunding("credit", KIWOOM_REF);
    expect(notified).toBe(1);
    stop();
    orders.setFunding("cash", KIWOOM_REF);
    expect(notified).toBe(1);
  });

  test("저장된 주문 구분은 credit·cash_margin은 그대로 읽고 cash와 알 수 없는 값은 현금으로 이어받는다", () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) });
    try {
      expect(browserFunding().load(KIWOOM_REF)).toBe("cash");
      for (const [stored, expected] of [["cash", "cash"], ["cash_margin", "cash_margin"], ["credit", "credit"], ["margin", "cash"]] as const) {
        saved.set(`tikk-gw-funding:${KIWOOM_REF}`, stored);
        expect(browserFunding().load(KIWOOM_REF), stored).toBe(expected);
      }
      browserFunding().save(KIWOOM_REF, "cash_margin");
      expect(saved.get(`tikk-gw-funding:${KIWOOM_REF}`)).toBe("cash_margin");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("기간 체결 기록은 fills_range 한 번으로 받고 날짜·시각·종목명을 화면 형식으로 바꾼다", async () => {
    const fill = { orderNo: "0000401", symbol: "005930", side: "buy" as const, quantity: 2, price: 70000, filledAtMs: Date.parse("2025-11-28T10:00:00+09:00"), venue: "sor" as const };
    const { orders, calls } = harness(() => ok({ type: "fills_range", days: [{ day: "20251128", items: [fill] }] }));
    const { history } = await orders.executionHistory(KIWOOM_REF, ["2025-11-24", "2025-11-30"]);
    expect(calls).toEqual([{ type: "fills_range", target: { broker: "kiwoom", brokerAccount: "1234567890" }, from: "20251124", to: "20251130" }]);
    expect(history).toMatchObject({ accountRef: KIWOOM_REF, from: "2025-11-24", to: "2025-11-30", pendingDays: 0, days: [{ day: "2025-11-28", executions: [{ orderNo: "0000401", name: "삼성전자", time: "10:00:00", venue: "combined" }] }] });
  });

  test("주문 내역은 하루를 order_events 한 번으로 받아 변화 목록을 그대로 돌려준다", async () => {
    const placed = { orderNo: "0000101", symbol: "005930", side: "buy" as const, atMs: Date.parse("2025-11-28T09:10:00+09:00"), change: { type: "placed" as const, price: 70_000, quantity: 10 } };
    const { orders, calls } = harness(() => ok({ type: "order_events", day: "20251128", items: [placed] }));
    expect(await orders.orderEvents(KIWOOM_REF, "2025-11-28")).toEqual([placed]);
    expect(calls).toEqual([{ type: "order_events", target: { broker: "kiwoom", brokerAccount: "1234567890" }, day: "20251128" }]);

    const other = harness(() => ok({ type: "done" }));
    await expect(other.orders.orderEvents(KIWOOM_REF, "2025-11-28")).rejects.toMatchObject({ code: "internal" });
  });

  test("체결·주문 가능 금액 자리에 다른 답이 오면 내부 오류로 알린다", async () => {
    const { orders } = harness(() => ok({ type: "done" }));
    await expect(orders.executions(KIWOOM_REF)).rejects.toMatchObject({ code: "internal" });
    await expect(orders.orderable(KIWOOM_REF, "005930", "buy", 71000)).rejects.toMatchObject({ code: "internal" });
  });

  test("계좌 자금은 예상 예수금을 옮기고 증권사가 주지 않는 칸은 비운다", async () => {
    const full = harness(() => ok({ type: "funds", funds: { depositWon: 3_000_000, nextDayDepositWon: 2_000_000, settledDepositWon: -10_000, withdrawableWon: 0, loanWon: 500_000, collateralRateCenti: 16_842 } }));
    expect(await full.orders.funds(KIWOOM_REF)).toEqual({ accountRef: KIWOOM_REF, deposit: 3_000_000, nextDayDeposit: 2_000_000, settledDeposit: -10_000, withdrawable: 0, loan: 500_000, collateralRate: 168.42 });
    expect(full.calls.map((call) => call.type)).toEqual(["funds"]);
    const bare = harness(() => ok({ type: "funds", funds: { depositWon: 1, nextDayDepositWon: 2, settledDepositWon: 3 } }));
    expect(await bare.orders.funds(KIWOOM_REF)).toMatchObject({ withdrawable: null, loan: null, collateralRate: null });
    await expect(harness(() => ok({ type: "done" })).orders.funds(KIWOOM_REF)).rejects.toMatchObject({ code: "internal" });
  });

  test("계좌 끝 2자리는 8자리 계좌번호의 끝이고, 연결된 계좌는 서버가 꺼짐이라 답해도 주문할 수 있다", async () => {
    const split: GatewayReply = {
      type: "accounts",
      items: [
        { target: { broker: "kiwoom", brokerAccount: "5012345611" }, label: "키움", capabilities: BROKERS.kiwoom.trading },
        { target: { broker: "kis", brokerAccount: "50123478-01" }, label: "한투", capabilities: BROKERS.kis.trading },
      ],
      orderSwitch: false,
    };
    const { orders } = harness(() => ok(split));
    const status = await orders.status();
    expect(status.accounts.map((account) => [account.accountTail, account.state])).toEqual([["56", "on"], ["78", "on"]]);
    expect(status.state).toBe("on");
    expect((await orders.checkAccount("kiwoom:5012345611")).accountTail).toBe("56");
  });

  test("연결된 계좌가 없으면 주문 상태는 꺼짐이고 연결 안내를 답한다", async () => {
    const { orders } = harness(() => ok({ type: "accounts", items: [], orderSwitch: true }));
    expect(await orders.status()).toMatchObject({ state: "off", accountRef: null, accounts: [] });
  });

  test("증권사 거절 문구에는 내부 코드와 주문 서버 표현이 없다", async () => {
    const { orders } = harness((call) => (call.type === "open_orders" ? err("broker_unavailable") : ok(ACCOUNTS)));
    await expect(orders.openOrders(KIWOOM_REF)).rejects.toMatchObject({ message: "요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요" });
  });

  test("보낸 뒤 끊긴 주문은 unknown으로 남아 모든 탭의 새 주문을 막고, 정정·취소와 같은 명령의 다시 보내기는 허락한다", async () => {
    const shared = memoryCommands();
    const open: GatewayReply = { type: "open_orders", items: [{ orderNo: "0000555", symbol: "005930", side: "buy", price: { kind: "limit", price: 70000 }, quantity: 10, remainingQuantity: 4, placedAtMs: 0, credit: false }] };
    const replies: (GatewayOutcome | "lost")[] = ["lost"];
    const first = harness((call) => (call.type === "open_orders" ? ok(open) : replies.shift() ?? ok({ type: "order_accepted", orderNo: "0000901", duplicate: true })), shared);
    const lost = await first.orders.place(place).catch((e: unknown) => e);
    expect((lost as ApiRequestError).code).toBe("network");
    const other = harness(() => ok({ type: "order_accepted", orderNo: "0000999", duplicate: false }), shared);
    expect((await other.orders.commands(KIWOOM_REF)).blocked).toBe(true);
    expect((await other.orders.place({ ...place, commandId: "cmd-other-tab-000001" })).reason).toBe("unknown_pending");
    await first.orders.openOrders(KIWOOM_REF);
    expect((await first.orders.modify({ account: KIWOOM_REF, commandId: "cmd-modify-through-01", orderNo: "0000555", price: 70100, confirmHighValue: false })).state).toBe("accepted");
    expect((await first.orders.cancel({ account: KIWOOM_REF, commandId: "cmd-cancel-through-01", orderNo: "0000555" })).state).toBe("accepted");
    expect(other.sentOrders()).toHaveLength(0);
    const again = await first.orders.place(place);
    expect([again.state, again.orderNo]).toEqual(["accepted", "0000901"]);
    expect(first.sentOrders().map((o) => o.idempotencyKey)).toEqual([place.commandId, "cmd-modify-through-01", "cmd-cancel-through-01", place.commandId]);
  });

  test("보내지 못한 주문은 막지 않는다", async () => {
    const { orders } = harness(() => "unanswered");
    await orders.place(place).catch(() => null);
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(false);
  });

  test("다시 보내기는 처음 서명한 명령을 그대로 싣고, 멱등 키 충돌은 unknown이다", async () => {
    const items = [{ orderNo: "0000555", symbol: "005930", side: "buy" as const, price: { kind: "limit" as const, price: 70000 }, quantity: 10, remainingQuantity: 4, placedAtMs: 0, credit: false }];
    const replies: (GatewayOutcome | "unanswered")[] = ["unanswered", err("idempotency_conflict")];
    const { orders, sentOrders } = harness((call) => (call.type === "open_orders" ? ok({ type: "open_orders", items }) : call.type === "buying_power" ? ok(cash(10_000_000)) : replies.shift()!));
    await orders.openOrders(KIWOOM_REF);
    const modify = { account: KIWOOM_REF, commandId: "cmd-modify-retry-001", orderNo: "0000555", price: 70500, confirmHighValue: false };
    await orders.modify(modify).catch(() => null);
    items[0]!.remainingQuantity = 2;
    await orders.openOrders(KIWOOM_REF);
    expect((await orders.modify(modify)).state).toBe("unknown");
    expect(sentOrders().map((o) => (o.command.type === "amend" ? o.command.quantity : null))).toEqual([4, 4]);
  });

  test("일괄 취소의 멱등 키는 주문번호에서 나와 미체결 순서가 바뀌어도 같은 주문에 같은 키다", async () => {
    const a = await batchCommandId("batch-00000000-0000-0000-0000-000000000001", "0000555");
    const b = await batchCommandId("batch-00000000-0000-0000-0000-000000000001", "0000556");
    expect(a).not.toBe(b);
    expect(a).toBe(await batchCommandId("batch-00000000-0000-0000-0000-000000000001", "0000555"));
    expect(a).toMatch(/^batch-[A-Za-z0-9_-]{43}$/);
  });

  test("엔진이 준 중립 문구는 거절된 명령뿐 아니라 부분 접수된 명령에도 글로 남는다", async () => {
    const calls: GatewayCall[] = [];
    const notes = new Map([
      ["cmd-00000000-0000-0000-0000-000000000001", "주문할 수 없는 종목입니다"],
      ["cmd-00000000-0000-0000-0000-000000000003", "신용 매도 15주 중 10주 접수, 5주 거절"],
    ]);
    let acceptNext = false;
    const commands = memoryCommands();
    const orders = new DirectOrders({
      gateway: {
        call: async (call) => {
          calls.push(call);
          if (call.type !== "order") return ok(ACCOUNTS);
          return acceptNext ? ok({ type: "order_accepted", orderNo: "0000888", duplicate: false }) : err("business_rejected");
        },
      },
      commands,
      signer,
      now: () => 1_764_460_800_000,
      nameOf: async (code) => code,
      noteOf: (key) => notes.get(key),
    });
    const rejected = await orders.place(place);
    expect(rejected).toMatchObject({ state: "rejected", reason: "kiwoom_rejected", note: "주문할 수 없는 종목입니다" });
    expect(commands.load(KIWOOM_REF)[0]).toMatchObject({ note: "주문할 수 없는 종목입니다" });
    const second = await orders.place({ ...place, commandId: "cmd-00000000-0000-0000-0000-000000000002" });
    expect(second).not.toHaveProperty("note");
    acceptNext = true;
    const partial = await orders.place({ ...place, side: "sell", quantity: 15, funding: "credit", commandId: "cmd-00000000-0000-0000-0000-000000000003" });
    expect(partial).toMatchObject({ state: "accepted", orderNo: "0000888", note: "신용 매도 15주 중 10주 접수, 5주 거절" });
  });
});

describe("엔진 길 계좌의 결과 모름 울타리", () => {
  const open: GatewayReply = { type: "open_orders", items: [{ orderNo: "0000555", symbol: "005930", side: "buy", price: { kind: "limit", price: 70000 }, quantity: 10, remainingQuantity: 4, placedAtMs: 0, credit: false }] };
  const KEY = place.commandId;
  const PLACE_COMMAND = { type: "place", target: { broker: "kiwoom", brokerAccount: "1234567890" }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: 71_500 }, quantity: 3 } as const;
  const asked: string[] = [];
  const engineKiwoom = () => createOrderFence({ engineRoute: (target) => target.broker === "kiwoom", ask: (key) => asked.push(key) });
  const lostThenOk = (): ((call: GatewayCall) => GatewayOutcome | "lost") => {
    const replies: (GatewayOutcome | "lost")[] = ["lost"];
    return (call) => (call.type === "open_orders" ? ok(open) : replies.shift() ?? ok({ type: "order_accepted", orderNo: "0000901", duplicate: false }));
  };
  const fresh = () => {
    useUnresolvedStore.getState().reset();
    asked.length = 0;
  };
  const openOnServer = (server: FakeLedgerServer, origin: "web" | "app" = "web") => {
    server.openUnknown(KEY, PLACE_COMMAND, origin);
    useUnresolvedStore.getState().applyLedger(server.snapshot(), server.nowMs);
  };

  test("끊긴 새 주문은 로컬 줄을 만들지 않고 서버 장부를 묻으며, 울타리는 서버 스냅샷에서만 나와 새 주문만 막고 정정·취소는 보낸다", async () => {
    fresh();
    const server = new FakeLedgerServer();
    const { orders, sentOrders } = harness(lostThenOk(), memoryCommands(), engineKiwoom());
    await orders.place(place).catch(() => null);
    expect(asked).toEqual([KEY]);
    expect(useUnresolvedStore.getState().ledger).toBeNull();
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(false);
    openOnServer(server);
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(true);
    expect((await orders.place({ ...place, commandId: "cmd-new-while-fenced-01" })).reason).toBe("unknown_pending");
    expect((await orders.modify({ account: KIWOOM_REF, commandId: "cmd-modify-through-01", orderNo: "0000555", price: 70100, confirmHighValue: false })).state).toBe("accepted");
    expect((await orders.cancel({ account: KIWOOM_REF, commandId: "cmd-cancel-through-01", orderNo: "0000555" })).state).toBe("accepted");
    expect(sentOrders().map((order) => order.idempotencyKey)).toEqual([KEY, "cmd-modify-through-01", "cmd-cancel-through-01"]);
  });

  test("조회로 확인은 엔진 길 울타리를 풀지 않는다", async () => {
    fresh();
    const { orders } = harness(lostThenOk(), memoryCommands(), engineKiwoom());
    await orders.place(place).catch(() => null);
    openOnServer(new FakeLedgerServer());
    const reconciled = await orders.reconcile(KIWOOM_REF);
    expect(reconciled.cleared).toBe(0);
    expect(reconciled.openOrders).toHaveLength(1);
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(true);
  });

  test("F26 서버가 주문번호로 닫은 스냅샷이 와야 울타리가 풀리고 명령 기록은 접수로 바뀌어 남는다", async () => {
    fresh();
    const server = new FakeLedgerServer();
    const store = memoryCommands();
    const fence = engineKiwoom();
    const { orders } = harness(lostThenOk(), store, fence);
    await orders.place(place).catch(() => null);
    openOnServer(server);
    const end = await server.result({ idempotencyKey: KEY, result: { result: "resolved", orderNo: "0000901", by: "probe" } });
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(true);
    if (end.kind !== "recorded") throw new Error("not recorded");
    fence.settled(KEY, end.result, end.ledger);
    const after = await orders.commands(KIWOOM_REF);
    expect(after.blocked).toBe(false);
    expect(after.commands[0]).toMatchObject({ commandId: KEY, state: "accepted", orderNo: "0000901", reconciled: true });
    expect(store.load(KIWOOM_REF)[0]).toMatchObject({ state: "accepted", reconciled: true });
    expect((await orders.place({ ...place, commandId: "cmd-after-resolved-001" })).state).toBe("accepted");
  });

  test("F88 '주문되지 않음'으로 맞춘 명령도 서버가 주문번호로 바꾸면 접수로 고친다", async () => {
    fresh();
    const server = new FakeLedgerServer();
    const store = memoryCommands();
    const fence = engineKiwoom();
    const { orders } = harness(lostThenOk(), store, fence);
    await orders.place(place).catch(() => null);
    openOnServer(server);
    const user = await server.result({ idempotencyKey: KEY, result: { result: "resolved", by: "user" } });
    if (user.kind !== "recorded") throw new Error("not recorded");
    fence.settled(KEY, user.result, user.ledger);
    expect((await orders.commands(KIWOOM_REF)).commands[0]).toMatchObject({ state: "rejected", note: NOT_PLACED_TEXT });
    const probe = await server.result({ idempotencyKey: KEY, result: { result: "resolved", orderNo: "0000904", by: "probe" } });
    if (probe.kind !== "recorded") throw new Error("not recorded");
    fence.settled(KEY, probe.result, probe.ledger);
    const after = (await orders.commands(KIWOOM_REF)).commands[0];
    expect(after).toMatchObject({ state: "accepted", orderNo: "0000904", reconciled: true });
    expect(after).not.toHaveProperty("note");
  });

  test("정정·취소 결과 모름은 장부를 묻지 않고 뒤따르는 새 주문을 막지 않는다", async () => {
    fresh();
    const replies: GatewayOutcome[] = [err("unknown", false), err("unknown", false), ok({ type: "order_accepted", orderNo: "0000999", duplicate: false })];
    const { orders } = harness((call) => (call.type === "open_orders" ? ok(open) : replies.shift()!), memoryCommands(), engineKiwoom());
    expect((await orders.modify({ account: KIWOOM_REF, commandId: "cmd-mod-unknown-0001", orderNo: "0000555", price: 70_100, confirmHighValue: false })).state).toBe("unknown");
    expect((await orders.cancel({ account: KIWOOM_REF, commandId: "cmd-can-unknown-0001", orderNo: "0000555" })).state).toBe("unknown");
    expect(asked).toEqual([]);
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(false);
    expect((await orders.place({ ...place, commandId: "cmd-after-amend-unk-1" })).state).toBe("accepted");
  });

  test("F63·불변식 b 다른 기기 주문의 [확인했어요]는 탭이 서명해 결과를 한 번만 직접 보내고, 엔진을 거치지 않으며, 응답 스냅샷으로 울타리를 푼다", async () => {
    fresh();
    const server = new FakeLedgerServer();
    const { orders, calls } = harness(() => ok({ type: "order_accepted", orderNo: "0000902", duplicate: false }), memoryCommands(), engineKiwoom(), server);
    openOnServer(server, "app");
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(true);
    expect(await orders.resolveOutside(KEY)).toBe(true);
    const posted = server.calls.filter((call) => call.path === "result").map((call) => call.body as { idempotencyKey: string; result: unknown; resolution: Record<string, unknown> });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ idempotencyKey: KEY, result: { result: "resolved", by: "user" }, resolution: { idempotencyKey: KEY, signedAtMs: 1_764_460_800_000 } });
    expect(posted[0]!.resolution).not.toHaveProperty("orderNo");
    expect(String(posted[0]!.resolution.signature).length).toBeGreaterThan(40);
    expect(calls).toEqual([]);
    expect(useUnresolvedStore.getState().closed[KEY]?.view).toEqual({ kind: "acknowledged" });
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(false);
    expect((await orders.place({ ...place, commandId: "cmd-after-outside-001" })).state).toBe("accepted");
  });

  test("F70 확정은 데스크 줄 없이 서버 행만 있으면 되고, 기록하지 못하면 거짓을 돌려주며 줄과 울타리를 그대로 둔다", async () => {
    fresh();
    const server = new FakeLedgerServer();
    const { orders } = harness(() => ok({ type: "order_accepted", orderNo: "0000902", duplicate: false }), memoryCommands(), engineKiwoom(), server);
    openOnServer(server);
    server.down = true;
    expect(await orders.resolveUnresolved(KEY, "0000555")).toBe(false);
    expect(server.count("result")).toBe(1);
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(true);
    server.down = false;
    expect(await orders.resolveUnresolved(KEY, "0000555")).toBe(true);
    expect(server.rows.get(KEY)?.result).toEqual({ result: "resolved", orderNo: "0000555", by: "user" });
    expect((await orders.commands(KIWOOM_REF)).blocked).toBe(false);
  });

  test("F71 엔진이 먼저 주문번호를 기록했으면 사용자의 '주문 안 됨'은 서버가 채택한 접수 결과로 그린다", async () => {
    fresh();
    const server = new FakeLedgerServer();
    const { orders } = harness(() => ok({ type: "order_accepted", orderNo: "0000902", duplicate: false }), memoryCommands(), engineKiwoom(), server);
    openOnServer(server);
    await server.result({ idempotencyKey: KEY, result: { result: "accepted", orderNo: "0000222" } });
    expect(await orders.resolveUnresolved(KEY, null)).toBe(true);
    expect(useUnresolvedStore.getState().closed[KEY]?.view).toEqual({ kind: "placed", orderNo: "0000222" });
    expect(server.rows.get(KEY)?.result).toEqual({ result: "accepted", orderNo: "0000222" });
  });

  test("서버 409 unknown_pending 응답은 거절 사유 unknown_pending으로 매핑된다", async () => {
    fresh();
    const { orders } = harness(() => err("unknown_pending"), memoryCommands(), engineKiwoom());
    const rejected = await orders.place(place);
    expect([rejected.state, rejected.reason]).toEqual(["rejected", "unknown_pending"]);
  });

  test("주문되지 않음으로 닫히면 번호 없이 거절로 남고 새 주문이 풀린다", async () => {
    fresh();
    const server = new FakeLedgerServer();
    const fence = engineKiwoom();
    const { orders } = harness(lostThenOk(), memoryCommands(), fence);
    await orders.place(place).catch(() => null);
    openOnServer(server);
    const end = await server.result({ idempotencyKey: KEY, result: { result: "resolved", by: "probe" } });
    if (end.kind !== "recorded") throw new Error("not recorded");
    fence.settled(KEY, end.result, end.ledger);
    const after = await orders.commands(KIWOOM_REF);
    expect(after.blocked).toBe(false);
    expect(after.commands[0]).toMatchObject({ state: "rejected", reason: null, orderNo: null, reconciled: true, note: "주문되지 않음" });
  });

  test("엔진 길이 아닌 계좌는 명령 기록으로 막고 조회로 확인이 해제한다", async () => {
    fresh();
    const { orders } = harness((call) => (call.type === "open_orders" ? ok({ type: "open_orders", items: [] }) : "lost"), memoryCommands(), engineKiwoom());
    await orders.place({ ...place, account: KIS_REF }).catch(() => null);
    expect(asked).toEqual([]);
    expect((await orders.commands(KIS_REF)).blocked).toBe(true);
    expect((await orders.reconcile(KIS_REF)).cleared).toBe(1);
    expect((await orders.commands(KIS_REF)).blocked).toBe(false);
  });

  test("감사 경계가 없으면 사용자 확정은 거짓을 돌려준다", async () => {
    const { orders, calls } = harness(() => ok({ type: "done" }));
    expect(await orders.resolveUnresolved(KEY, "0000555")).toBe(false);
    expect(calls).toEqual([]);
  });
});

const resting = (orderNo: string, price = 70_000, side: "buy" | "sell" = "buy") =>
  ({ orderNo, symbol: "005930", side, price: { kind: "limit" as const, price }, quantity: 1, remainingQuantity: 1, placedAtMs: 0, credit: false });

const BATCH = { account: KIWOOM_REF, batchId: "batch-00000000-0000-0000-0000-000000000001", code: "005930", prices: [{ side: "buy", price: 70_000 }, { side: "sell", price: 70_100 }] } as const;

function held(listed: readonly ReturnType<typeof resting>[]) {
  const calls: GatewayCall[] = [];
  const answers: ((outcome: GatewayOutcome) => void)[] = [];
  const open = [...listed];
  const orders = new DirectOrders({
    gateway: {
      call: (call) => {
        calls.push(call);
        if (call.type === "open_orders") return Promise.resolve(ok({ type: "open_orders", items: [...open] }));
        return new Promise<GatewayOutcome>((resolve) => answers.push(resolve));
      },
    },
    commands: memoryCommands(),
    signer,
    now: () => 1_764_460_800_000,
    nameOf: async (code) => code,
  });
  const sent = () => calls.flatMap((call) => (call.type === "order" ? [call.order] : [])) as SignedOrder[];
  const queries = () => calls.filter((call) => call.type === "open_orders").length;
  return { orders, answers, open, sent, queries };
}

const acceptedAs = (orderNo: string) => ok({ type: "order_accepted", orderNo, duplicate: false });

describe("모두 취소 묶음", () => {
  test("여러 가격을 미체결 조회 한 번으로 모아 답을 기다리지 않고 한꺼번에 보낸다", async () => {
    const h = held([resting("0000001"), resting("0000002", 70_100, "sell"), resting("0000003", 69_900)]);
    const seen: [string | null, number, number][] = [];
    const running = h.orders.cancelBatch(BATCH, { claim: () => true, progress: (command, done, total) => seen.push([command?.targetOrderNo ?? null, done, total]) });
    await vi.waitFor(() => expect(h.sent()).toHaveLength(2));
    expect(h.queries()).toBe(1);
    expect(h.sent().map((order) => order.idempotencyKey).sort()).toEqual([await batchCommandId(BATCH.batchId, "0000001"), await batchCommandId(BATCH.batchId, "0000002")].sort());

    const answerFor = (orderNo: string) => h.answers[h.sent().findIndex((order) => order.command.type === "cancel" && order.command.originalOrderNo === orderNo)]!;
    answerFor("0000002")(acceptedAs("0000102"));
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    answerFor("0000001")(acceptedAs("0000101"));
    const result = await running;

    expect(seen).toEqual([[null, 0, 2], ["0000002", 1, 2], ["0000001", 2, 2]]);
    expect(result.commands.map((command) => [command.targetOrderNo, command.state])).toEqual([["0000001", "accepted"], ["0000002", "accepted"]]);
    expect(result.alreadyDone).toEqual([]);
  });

  test("다른 쓰기가 이미 취소 중인 주문은 보내지 않는다", async () => {
    const h = held([resting("0000001"), resting("0000002")]);
    const running = h.orders.cancelBatch(BATCH, { claim: (orderNo) => orderNo !== "0000001", progress: () => undefined });
    await vi.waitFor(() => expect(h.sent()).toHaveLength(1));
    h.answers[0]!(acceptedAs("0000102"));
    expect((await running).commands.map((command) => command.targetOrderNo)).toEqual(["0000002"]);
  });

  test("엔진에 한꺼번에 넘기는 취소는 상한까지이고 답이 오는 만큼 이어 보낸다", async () => {
    const many = Array.from({ length: CANCELS_IN_FLIGHT + 3 }, (_, index) => resting(String(index + 1).padStart(7, "0")));
    const h = held(many);
    const running = h.orders.cancelBatch(BATCH);
    await vi.waitFor(() => expect(h.sent()).toHaveLength(CANCELS_IN_FLIGHT));
    for (let index = 0; index < many.length; index += 1) {
      await vi.waitFor(() => expect(h.answers.length).toBeGreaterThan(index));
      expect(h.sent().length - index).toBeLessThanOrEqual(CANCELS_IN_FLIGHT);
      h.answers[index]!(acceptedAs("0000900"));
    }
    expect((await running).commands).toHaveLength(many.length);
  });

  test("거절된 주문이 다시 읽은 미체결에 없으면 이미 끝난 주문으로 알린다", async () => {
    const h = held([resting("0000001"), resting("0000002")]);
    const running = h.orders.cancelBatch(BATCH);
    await vi.waitFor(() => expect(h.sent()).toHaveLength(2));
    h.answers[0]!(err("business_rejected"));
    h.answers[1]!(err("business_rejected"));
    h.open.splice(0, h.open.length, resting("0000002"));
    const result = await running;
    expect(result.alreadyDone).toEqual(["0000001"]);
    expect(h.queries()).toBe(2);
  });

  test("한 건의 답이 끊기면 나머지 답을 다 받은 뒤 답 없음으로 알린다", async () => {
    const calls: GatewayCall[] = [];
    let release!: (outcome: GatewayOutcome) => void;
    const orders = new DirectOrders({
      gateway: {
        call: (call) => {
          if (call.type === "open_orders") return Promise.resolve(ok({ type: "open_orders", items: [resting("0000001"), resting("0000002")] }));
          calls.push(call);
          return calls.length === 1 ? Promise.reject(new OrderUnanswered(true)) : new Promise<GatewayOutcome>((resolve) => (release = resolve));
        },
      },
      commands: memoryCommands(),
      signer,
      now: () => 1_764_460_800_000,
      nameOf: async (code) => code,
    });
    let settled = false;
    const running = orders.cancelBatch(BATCH).finally(() => (settled = true));
    const refusal = expect(running).rejects.toMatchObject({ code: "network" });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(settled).toBe(false);
    release(acceptedAs("0000102"));
    await refusal;
    expect((await orders.commands(KIWOOM_REF)).commands.map((command) => command.state).sort()).toEqual(["accepted", "unknown"]);
  });
});

describe("보내는 중 거두기", () => {
  const PLACE = { account: KIWOOM_REF, commandId: "cmd-withdraw-0000001", code: "005930", side: "buy" as const, quantity: 1, price: 70_000, venue: "krx" as const, confirmHighValue: false };

  function desk(answer: () => Promise<GatewayOutcome>, withdraws = true) {
    const sent: string[] = [];
    const withdrawn: string[] = [];
    const commands = memoryCommands();
    const orders = new DirectOrders({
      gateway: {
        call: (call) => {
          if (call.type === "order") sent.push(call.order.idempotencyKey);
          return answer();
        },
        ...(withdraws ? { withdraw: (key: string) => void withdrawn.push(key) } : {}),
      },
      commands,
      signer,
      now: () => 1_764_460_800_000,
      nameOf: async (code) => code,
    });
    return { orders, sent, withdrawn, commands };
  }

  const handOver = (withdrawn: boolean) => {
    const seen: (() => void)[] = [];
    return { seen, withdrawn: () => withdrawn, handedOver: (withdraw: () => void) => void seen.push(withdraw) };
  };

  test("넘기기 전에 거두면 서명도 워커 호출도 없이 보내지 않음으로 끝내고 다른 거절처럼 기록한다", async () => {
    const h = desk(async () => ok({ type: "order_accepted", orderNo: "0000001", duplicate: false }));
    const command = await h.orders.place(PLACE, handOver(true));
    expect(command).toMatchObject({ state: "rejected", reason: "not_sent", orderNo: null });
    expect(h.sent).toEqual([]);
    expect(h.commands.load(KIWOOM_REF)).toMatchObject([{ commandId: PLACE.commandId, state: "rejected", reason: "not_sent" }]);
  });

  test("증권사로 나가지 못한 호출 실패는 보내지 않음 오류로 구별된다", async () => {
    const h = desk(async () => {
      throw new OrderUnanswered(false);
    });
    await expect(h.orders.place(PLACE)).rejects.toBeInstanceOf(OrderNotSent);
    const lost = desk(async () => {
      throw new OrderUnanswered(true);
    });
    await expect(lost.orders.place(PLACE)).rejects.not.toBeInstanceOf(OrderNotSent);
  });

  test("첫 호출이 나갔을 수 있는 같은 ID의 재전송은 나가지 못해도 보내지 않음이 아니라 결과 모름으로 답한다", async () => {
    let calls = 0;
    const h = desk(async () => {
      calls += 1;
      throw new OrderUnanswered(calls === 1);
    });
    await expect(h.orders.place(PLACE)).rejects.toMatchObject({ code: "network" });
    const again = h.orders.place(PLACE);
    await expect(again).rejects.toBeInstanceOf(ApiRequestError);
    await expect(again).rejects.not.toBeInstanceOf(OrderNotSent);
    expect(h.commands.load(KIWOOM_REF)).toMatchObject([{ commandId: PLACE.commandId, state: "unknown" }]);
  });

  test("나가지 못한 첫 호출의 재전송이 다시 나가지 못하면 계속 보내지 않음으로 답한다", async () => {
    const h = desk(async () => {
      throw new OrderUnanswered(false);
    });
    await expect(h.orders.place(PLACE)).rejects.toBeInstanceOf(OrderNotSent);
    await expect(h.orders.place(PLACE)).rejects.toBeInstanceOf(OrderNotSent);
  });

  test("보내지 않음 오류는 서버 응답 오류가 아니다", () => {
    expect(new OrderNotSent("x")).not.toBeInstanceOf(ApiRequestError);
  });

  test("넘긴 뒤의 거두기는 같은 멱등 키로 전달되고, 거두기가 없는 호출기에서는 아무 일도 없다", async () => {
    for (const withdraws of [true, false]) {
      const h = desk(async () => ok({ type: "order_accepted", orderNo: "0000001", duplicate: false }), withdraws);
      const watch = handOver(false);
      await h.orders.place(PLACE, watch);
      expect(h.sent).toEqual([PLACE.commandId]);
      watch.seen[0]!();
      expect(h.withdrawn).toEqual(withdraws ? [PLACE.commandId] : []);
    }
  });

  test("답을 못 받아 다시 보내는 주문은 이미 나갔을 수 있어 보내지 않음으로 끝내지 않는다", async () => {
    let lose = true;
    const h = desk(async () => {
      if (!lose) return ok({ type: "order_accepted", orderNo: "0000002", duplicate: false });
      lose = false;
      throw new OrderUnanswered(true);
    });
    await expect(h.orders.place(PLACE, handOver(false))).rejects.toThrow(ApiRequestError);
    const again = handOver(true);
    await expect(h.orders.place(PLACE, again)).resolves.toMatchObject({ state: "accepted" });
    expect(h.sent).toEqual([PLACE.commandId, PLACE.commandId]);
    expect(again.seen).toHaveLength(1);
  });

  test("접수된 주문의 이어서 취소는 조회 없이 묶음 ID와 주문번호로 만든 ID로 보낸다", async () => {
    const h = desk(async () => ok({ type: "order_accepted", orderNo: "0000003", duplicate: false }));
    const result = await h.orders.cancelAccepted({ account: KIWOOM_REF, batchId: "batch-follow", code: "005930", orderNo: "0000001", quantity: 1 });
    expect(h.sent).toEqual([await batchCommandId("batch-follow", "0000001")]);
    expect(result.commands).toMatchObject([{ kind: "cancel", state: "accepted", targetOrderNo: "0000001" }]);
    expect(result.alreadyDone).toEqual([]);
  });
});

describe("스톱지정가", () => {
  const target = { broker: "kiwoom", brokerAccount: "1234567890" } as const;
  const listed: GatewayReply = {
    type: "open_orders",
    items: [
      { orderNo: "0000601", symbol: "005930", side: "buy", price: { kind: "stop_limit", trigger: 69_600, limit: 70_000 }, quantity: 10, remainingQuantity: 10, placedAtMs: 0, credit: false },
      resting("0000602"),
    ],
  };
  const stopHarness = () => harness((call) => (call.type === "open_orders" ? ok(listed) : call.type === "order" ? ok({ type: "order_accepted", orderNo: "0000603", duplicate: false }) : ok(ACCOUNTS)));
  const stop = { ...place, orderType: "stop_limit", price: 198_000, stopPrice: 197_000, venue: "krx" } as const;

  test("도달 가격과 지정가를 함께 담아 보내고 지정가를 주문 가격으로 남긴다", async () => {
    const { orders, sentOrders } = stopHarness();
    const command = await orders.place(stop);
    expect([command.state, command.price]).toEqual(["accepted", 198_000]);
    expect(sentOrders()[0]!.command).toMatchObject({ price: { kind: "stop_limit", trigger: 197_000, limit: 198_000 } });
  });

  test("두 가격 중 하나라도 올바르지 않거나, 스톱이 아닌 주문에 도달 가격이 붙거나, 지원하지 않는 계좌면 보내지 않는다", async () => {
    const { orders, sentOrders } = stopHarness();
    const refused = [
      await orders.place({ ...stop, commandId: "cmd-stop-invalid-0001", stopPrice: undefined }),
      await orders.place({ ...stop, commandId: "cmd-stop-invalid-0002", stopPrice: 0 }),
      await orders.place({ ...stop, commandId: "cmd-stop-invalid-0003", price: undefined }),
      await orders.place({ ...stop, commandId: "cmd-stop-invalid-0004", orderType: "limit" }),
      await orders.place({ ...stop, commandId: "cmd-stop-invalid-0005", account: KIS_REF }),
    ];
    expect(refused.map((command) => [command.state, command.reason])).toEqual(Array.from({ length: 5 }, () => ["rejected", "invalid_order"]));
    expect(sentOrders()).toHaveLength(0);
  });

  test("미체결 줄은 지정가를 price로, 도달 가격을 stopPrice로 보인다", async () => {
    const { orders } = stopHarness();
    const rows = (await orders.openOrders(KIWOOM_REF)).orders;
    expect(rows.map((row) => [row.orderNo, row.price, row.stopPrice])).toEqual([["0000601", 70_000, 69_600], ["0000602", 70_000, undefined]]);
  });

  test("스톱 주문은 도달 가격과 함께만, 일반 지정가는 도달 가격 없이만 정정한다", async () => {
    const { orders, sentOrders } = stopHarness();
    const modify = { account: KIWOOM_REF, price: 71_000, confirmHighValue: false } as const;
    const refused = [
      await orders.modify({ ...modify, commandId: "cmd-stop-modify-00001", orderNo: "0000601" }),
      await orders.modify({ ...modify, commandId: "cmd-stop-modify-00002", orderNo: "0000602", stopPrice: 70_600 }),
    ];
    expect(refused.map((command) => command.reason)).toEqual(["invalid_order", "invalid_order"]);
    expect(sentOrders()).toHaveLength(0);
    await orders.modify({ ...modify, commandId: "cmd-stop-modify-00003", orderNo: "0000601", stopPrice: 70_600 });
    expect(sentOrders().map((order) => order.command)).toEqual([{ type: "amend", target, symbol: "005930", originalOrderNo: "0000601", price: { kind: "stop_limit", trigger: 70_600, limit: 71_000 }, quantity: 10 }]);
  });

  test("같은 가격의 일괄 취소는 스톱 주문을 건드리지 않는다", async () => {
    const { orders, sentOrders } = stopHarness();
    await orders.cancelBatch({ ...BATCH, prices: [{ side: "buy", price: 70_000 }] });
    expect(sentOrders().map((order) => (order.command.type === "cancel" ? order.command.originalOrderNo : null))).toEqual(["0000602"]);
  });
});
