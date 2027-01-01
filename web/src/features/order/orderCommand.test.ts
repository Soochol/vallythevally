import type { PendingWrite } from "./pendingWrites";
import { describe, expect, it, vi } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { OrderQuotes } from "./orderCheck";
import type { OrderConfirmRequest } from "./OrderConfirm";
import { UNSUPPORTED_TEXT } from "./statusText";
import { createOrderCommands, type OrderCommandContext, type OrderCommandSink, ORDER_CHANGED_TEXT, REACH_PASSED_TEXT } from "./orderCommand";
import { reachOrder, type StopLimitGate } from "./priceReach";
import type { Capacity, BuyingPower, PriceGroup } from "./orderRules";
import { BROKERS } from "../../lib/brokers";
import { AMEND_UNSUPPORTED_TEXT } from "../../orders/order/orderCapabilities";
import { REJECT_TEXT, REPLAY_LOCKED_TEXT, REPLAY_UNLOCK_LABEL, STALE_BOOK_TEXT } from "./statusText";

const NEVER_LOCKED = () => false;

const cashBuying = (amount: number, cashAmount = amount, marginAmount: number | null = null) => ({
  funding: "cash" as const,
  amount,
  marginAmount,
  cashAmount,
  creditEligible: true,
  creditUnavailableReason: null,
});

function makeContext(overrides: Partial<OrderCommandContext> = {}): OrderCommandContext {
  return {
    code: "005930",
    symbolInfo: { code: "005930", name: "삼성전자", market: "KOSPI", kind: "stock", nxtEnabled: true } as never,
    currentAccount: { keyId: "k1", broker: "kiwoom", alias: "기본", ref: "acc1", tail: "12", state: "on", message: null } as never,
    accountText: "기본 ****-**12",
    orderVenue: "combined",
    capabilities: BROKERS.kiwoom.trading,
    mock: false,
    nxtNotTraded: false,
    replayLocked: false,
    quantity: 10,
    keepLastEntry: true,
    capacity: {
      sellableQuantity: 50,
      buying: cashBuying(10_000_000),
    },
    groups: new Map(),
    stopGroups: new Map(),
    openOrdersListedAt: 1_000,
    ...overrides,
  };
}

function makeSink() {
  const confirms: OrderConfirmRequest[] = [];
  const sink: OrderCommandSink = {
    place: vi.fn(),
    modifyAll: vi.fn(),
    amendAll: vi.fn(),
    cancelOne: vi.fn(),
    cancelPrices: vi.fn(),
    say: vi.fn(),
    setConfirm: vi.fn((req) => confirms.push(req)),
    rememberEntry: vi.fn(),
    clearBuyRatio: vi.fn(),
    disableBookReplay: vi.fn(),
    readPending: () => [],
    capacityNow: (capacity) => capacity,
    nowMs: () => Date.UTC(2026, 10, 25, 1, 0, 0),
    regularOrderBlockNow: () => null,
    lastPriceNow: () => null,
    krxLastNow: () => null,
    stopGateNow: () => ({ kind: "open" }),
  };
  return { sink, confirms };
}

const SAMPLE_ORDER: TradingOpenOrder = {
  orderNo: "ORD-1",
  code: "005930",
  name: "삼성전자",
  side: "buy",
  quantity: 10,
  price: 70_000,
  openQuantity: 10,
  status: "접수",
  orderedAt: "090000",
  originalOrderNo: null,
  venue: "combined",
  credit: false,
};

describe("호가가 멈춘 동안의 주문", () => {
  const group = { side: "buy" as const, price: 70_000, quantity: 10, orders: [SAMPLE_ORDER] };
  const blocked = () => makeContext({ newOrderBlock: STALE_BOOK_TEXT, groups: new Map([["buy:70000", group]]) });

  it("새 주문은 보내지 않고 이유를 알린다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(blocked, sink, NEVER_LOCKED);
    commands.place("buy", 70_000);
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.setConfirm).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: STALE_BOOK_TEXT });
  });

  it("정정은 보내지 않는다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(blocked, sink, NEVER_LOCKED);
    commands.modifyOrders("buy", 70_000, [SAMPLE_ORDER], 70_100);
    commands.amendSide("buy", 70_100);
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.amendAll).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledTimes(2);
  });

  it("취소는 그대로 보낸다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(blocked, sink, NEVER_LOCKED);
    commands.cancelOne("ORD-1");
    commands.cancelGroups([{ side: "buy", price: 70_000 }]);
    expect(sink.cancelOne).toHaveBeenCalledWith("ORD-1", undefined);
    expect(sink.cancelPrices).toHaveBeenCalledTimes(1);
    expect(sink.say).not.toHaveBeenCalled();
  });

  it("확인 창을 연 뒤 호가가 멈추면 확인을 눌러도 보내지 않는다", () => {
    const { sink, confirms } = makeSink();
    let ctx = makeContext({ confirmOrders: true });
    const commands = createOrderCommands(() => ctx, sink, NEVER_LOCKED);
    commands.place("buy", 70_000);
    expect(confirms).toHaveLength(1);
    ctx = { ...ctx, newOrderBlock: STALE_BOOK_TEXT };
    confirms[0]!.run();
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: STALE_BOOK_TEXT });
  });
});

describe("정규장 주문이 끝난 종목", () => {
  const SHUT = "ETF·ETN은 15:30 뒤 거래되지 않습니다";

  it("확인 창을 연 뒤 정규장이 끝나면 확인을 눌러도 보내지 않는다", () => {
    const { sink: openSink, confirms } = makeSink();
    let block: string | null = null;
    const sink = { ...openSink, regularOrderBlockNow: () => block };
    const commands = createOrderCommands(() => makeContext({ confirmOrders: true }), sink, NEVER_LOCKED);
    commands.place("buy", 70_000);
    expect(confirms).toHaveLength(1);
    block = SHUT;
    confirms[0]!.run();
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: SHUT });
  });

  it("시간외 종가 주문은 그대로 보낸다", () => {
    const { sink: openSink } = makeSink();
    const sink = { ...openSink, regularOrderBlockNow: () => SHUT };
    const commands = createOrderCommands(() => makeContext({}), sink, NEVER_LOCKED);
    commands.placeAfterHours("buy", { session: "post", closePrice: 70_000, fillsFrom: null });
    expect(sink.place).toHaveBeenCalledTimes(1);
  });
});

describe("createOrderCommands", () => {
  it("blocks place, modify, all cancels, and all drops at the replay-lock gate with an unlock action", () => {
    const group = { side: "buy" as const, price: 70_000, quantity: 10, orders: [SAMPLE_ORDER] };
    let ctx = makeContext({ replayLocked: true, groups: new Map([["buy:70000", group]]) });
    const { sink } = makeSink();
    const commands = createOrderCommands(() => ctx, sink, NEVER_LOCKED);

    commands.place("buy", 70_000);
    commands.modifyOrders("buy", 70_000, [SAMPLE_ORDER], 70_100);
    commands.cancelOne("ORD-1");
    commands.cancelGroups([{ side: "buy", price: 70_000 }]);
    commands.drop({ kind: "chip", group }, { kind: "cancel" });
    commands.drop({ kind: "order", order: SAMPLE_ORDER }, { kind: "cancel" });
    commands.drop({ kind: "order", order: SAMPLE_ORDER }, { kind: "modify", price: 70_100 });
    commands.drop({ kind: "total", side: "buy", groups: [group] }, { kind: "cancel" });

    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.cancelOne).not.toHaveBeenCalled();
    expect(sink.cancelPrices).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledTimes(8);
    for (const [status] of vi.mocked(sink.say).mock.calls) {
      expect(status.tone).toBe("error");
      expect(status.text).toBe(REPLAY_LOCKED_TEXT);
      expect(status.action?.label).toBe(REPLAY_UNLOCK_LABEL);
    }
    vi.mocked(sink.say).mock.calls[0]?.[0].action?.run();
    expect(sink.disableBookReplay).toHaveBeenCalledTimes(1);

    ctx = makeContext({ replayLocked: false });
    commands.place("buy", 70_000);
    expect(sink.place).toHaveBeenCalledTimes(1);
    expect(sink.rememberEntry).toHaveBeenCalledWith(10, sink.nowMs());
  });

  it("rejects NXT-unavailable orders and offers max-quantity retry on buying-power block", () => {
    const ctx = makeContext({ nxtNotTraded: true });
    const { sink } = makeSink();
    createOrderCommands(() => ctx, sink, NEVER_LOCKED).place("buy", 70_000);
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: REJECT_TEXT.nxt_unavailable });
    expect(sink.place).not.toHaveBeenCalled();

    const tightCtx = makeContext({
      quantity: 20,
      capacity: { sellableQuantity: 50, buying: cashBuying(350_000) },
    });
    const tightSink = makeSink();
    createOrderCommands(() => tightCtx, tightSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(tightSink.sink.place).not.toHaveBeenCalled();
    const status = vi.mocked(tightSink.sink.say).mock.calls[0]?.[0];
    expect(status?.tone).toBe("error");
    expect(status?.action).toBeDefined();
    status?.action?.run();
    expect(tightSink.sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", price: 70_000, quantity: 5 }));
  });

  it("현금 한도를 넘어도 현금+미수 한도 안이면 현금+미수로 바꾸기를 권하고, 그 밖에는 N주 보내기를 권한다", () => {
    const withMargin = makeContext({ quantity: 20, capacity: { sellableQuantity: 50, buying: cashBuying(350_000, 350_000, 3_000_000) } });
    const suggestSink = makeSink();
    createOrderCommands(() => withMargin, suggestSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(suggestSink.sink.place).not.toHaveBeenCalled();
    const suggested = vi.mocked(suggestSink.sink.say).mock.calls[0]?.[0];
    expect(suggested?.tone).toBe("error");
    expect(suggested?.action?.label).toBe("현금+미수로 바꾸기");

    const aboveMargin = makeContext({ quantity: 50, capacity: { sellableQuantity: 50, buying: cashBuying(350_000, 350_000, 3_000_000) } });
    const aboveSink = makeSink();
    createOrderCommands(() => aboveMargin, aboveSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(vi.mocked(aboveSink.sink.say).mock.calls[0]?.[0].action?.label).toBe("5로 보내기");

    const noMargin = makeContext({ quantity: 20, capacity: { sellableQuantity: 50, buying: cashBuying(350_000) } });
    const noMarginSink = makeSink();
    createOrderCommands(() => noMargin, noMarginSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(vi.mocked(noMarginSink.sink.say).mock.calls[0]?.[0].action?.label).toBe("5로 보내기");

    const cashMarginLimit: BuyingPower = { ...cashBuying(3_000_000, 350_000, 3_000_000), funding: "cash_margin" };
    const overMarginCtx = makeContext({ funding: "cash_margin", quantity: 50, capacity: { sellableQuantity: 50, buying: cashMarginLimit } });
    const overMarginSink = makeSink();
    createOrderCommands(() => overMarginCtx, overMarginSink.sink, NEVER_LOCKED).place("buy", 70_000);
    const overMargin = vi.mocked(overMarginSink.sink.say).mock.calls[0]?.[0];
    expect(overMargin?.text).toContain("현금+미수 한도 3,000,000원을 넘습니다");
    expect(overMargin?.action?.label).toBe("42로 보내기");
  });

  it("현금+미수에서 현금을 넘는 부분은 미수 금액으로 싣고 현금에서는 싣지 않는다", () => {
    const cashMarginPower: BuyingPower = { ...cashBuying(3_000_000, 350_000, 3_000_000), funding: "cash_margin" };
    const marginCtx = makeContext({ funding: "cash_margin", quantity: 10, capacity: { sellableQuantity: 50, buying: cashMarginPower } });
    const marginSink = makeSink();
    createOrderCommands(() => marginCtx, marginSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(marginSink.sink.place).toHaveBeenCalledWith(expect.objectContaining({ quantity: 10, margin: 350_000, funding: "cash_margin" }));

    const cashCtx = makeContext({ funding: "cash", quantity: 5, capacity: { sellableQuantity: 50, buying: cashBuying(350_000, 350_000, 3_000_000) } });
    const cashSink = makeSink();
    createOrderCommands(() => cashCtx, cashSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(cashSink.sink.place).toHaveBeenCalledWith(expect.objectContaining({ quantity: 5, margin: 0, funding: "cash" }));
  });

  it("정정을 지원하지 않는 계좌에서는 정정 드롭을 보내지 않고 취소 뒤 새 주문을 안내하며 취소는 막지 않는다", () => {
    const ctx = makeContext({ capabilities: { ...BROKERS.kiwoom.trading, amend: "none" } });
    const { sink } = makeSink();
    const commands = createOrderCommands(() => ctx, sink, NEVER_LOCKED);
    commands.drop({ kind: "order", order: SAMPLE_ORDER }, { kind: "modify", price: 70_100 });
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: AMEND_UNSUPPORTED_TEXT });
    commands.drop({ kind: "order", order: SAMPLE_ORDER }, { kind: "cancel" });
    expect(sink.cancelOne).toHaveBeenCalledWith("ORD-1", undefined);
  });

  it("정정 불가 드롭 결과(unsupported)를 받으면 주문하지 않고 상태바에 UNSUPPORTED_TEXT를 알린다", () => {
    const ctx = makeContext({ capabilities: { ...BROKERS.kiwoom.trading, amend: "none" } });
    const { sink } = makeSink();
    const commands = createOrderCommands(() => ctx, sink, NEVER_LOCKED);
    const group = { side: "buy" as const, price: 70_000, quantity: 10, orders: [SAMPLE_ORDER] };
    commands.drop({ kind: "chip", group }, { kind: "unsupported" });
    commands.drop({ kind: "order", order: SAMPLE_ORDER }, { kind: "unsupported" });
    commands.drop({ kind: "total", side: "buy", groups: [group] }, { kind: "unsupported" });
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.amendAll).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledTimes(3);
    expect(sink.say).toHaveBeenLastCalledWith({ tone: "error", text: UNSUPPORTED_TEXT });
  });

  it("가격만 정정하는 계좌에서는 정정 드롭이 그대로 나간다", () => {
    const ctx = makeContext({ groups: RESTING, capabilities: { ...BROKERS.kiwoom.trading, amend: "price_only" } });
    const { sink } = makeSink();
    createOrderCommands(() => ctx, sink, NEVER_LOCKED).drop({ kind: "order", order: SAMPLE_ORDER }, { kind: "modify", price: 70_100 });
    expect(sink.modifyAll).toHaveBeenCalledWith([SAMPLE_ORDER], 70_100);
  });

  it("requires high-value confirmation and re-checks replay lock when confirmed", () => {
    let ctx = makeContext({
      confirmOrders: true,
      quantity: 2_000,
      capacity: { sellableQuantity: 2_000, buying: cashBuying(300_000_000) },
    });
    const { sink, confirms } = makeSink();
    const commands = createOrderCommands(() => ctx, sink, NEVER_LOCKED);

    commands.place("buy", 70_000);
    expect(sink.place).not.toHaveBeenCalled();
    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.amount).toBe(140_000_000);

    ctx = makeContext({ ...ctx, replayLocked: true });
    confirms[0]?.run();
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith(expect.objectContaining({ tone: "error", text: REPLAY_LOCKED_TEXT }));
  });

  it("렌더에 아직 잠금이 오지 않아도 보내는 순간 읽은 잠금이 켜져 있으면 모든 경로가 막힌다", () => {
    const group = { side: "buy" as const, price: 70_000, quantity: 10, orders: [SAMPLE_ORDER] };
    const ctx = makeContext({ replayLocked: false, groups: new Map([["buy:70000", group]]), openOrders: [SAMPLE_ORDER] });
    const { sink } = makeSink();
    const commands = createOrderCommands(() => ctx, sink, () => true);

    commands.place("buy", 70_000);
    commands.modifyOrders("buy", 70_000, [SAMPLE_ORDER], 70_100);
    commands.amendSide("buy", 70_100);
    commands.cancelOne("ORD-1");
    commands.cancelGroups([{ side: "buy", price: 70_000 }]);
    commands.drop({ kind: "chip", group }, { kind: "modify", price: 70_100 });
    commands.drop({ kind: "total", side: "buy", groups: [group] }, { kind: "modify", price: 70_100 });

    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.amendAll).not.toHaveBeenCalled();
    expect(sink.cancelOne).not.toHaveBeenCalled();
    expect(sink.cancelPrices).not.toHaveBeenCalled();
    expect(sink.setConfirm).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledTimes(7);
  });

  it("복기가 켜지기 전에 열린 확인 창은 보내는 순간 읽은 잠금이 켜져 있으면 확인해도 아무것도 보내지 않는다", () => {
    const group = { side: "buy" as const, price: 70_000, quantity: 10, orders: [SAMPLE_ORDER] };
    let locked = false;
    const ctx = makeContext({ confirmOrders: true, groups: new Map([["buy:70000", group]]), openOrders: [SAMPLE_ORDER] });
    const { sink, confirms } = makeSink();
    const commands = createOrderCommands(() => ctx, sink, () => locked);

    commands.place("buy", 70_000);
    commands.modifyOrders("buy", 70_000, [SAMPLE_ORDER], 70_100);
    commands.amendSide("buy", 70_100);
    commands.cancelOne("ORD-1");
    commands.cancelGroups([{ side: "buy", price: 70_000 }]);
    expect(confirms).toHaveLength(5);

    locked = true;
    for (const request of confirms) request.run();

    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.amendAll).not.toHaveBeenCalled();
    expect(sink.cancelOne).not.toHaveBeenCalled();
    expect(sink.cancelPrices).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledTimes(5);
    expect(vi.mocked(sink.say).mock.calls.every(([status]) => status.text === REPLAY_LOCKED_TEXT)).toBe(true);
  });

  it("매수 비율 상태에서는 클릭한 가격 기준으로 비율 수량을 계산해 주문하고 비율 모드를 해제하며 마지막 수량은 덮어쓰지 않는다", () => {
    const ctx = makeContext({
      quantity: 15,
      buyRatio: 75,
      capacity: { sellableQuantity: 50, buying: cashBuying(10_000_000) },
    });
    const { sink } = makeSink();
    const commands = createOrderCommands(() => ctx, sink, NEVER_LOCKED);

    commands.place("buy", 70_000);
    expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", price: 70_000, quantity: 107 }));
    expect(sink.clearBuyRatio).toHaveBeenCalledTimes(1);
    expect(sink.rememberEntry).not.toHaveBeenCalled();

    commands.place("sell", 70_100);
    expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "sell", price: 70_100, quantity: 15 }));
    expect(sink.clearBuyRatio).toHaveBeenCalledTimes(1);
    expect(sink.rememberEntry).toHaveBeenCalledWith(15, sink.nowMs());
  });

  it("매수 비율 주문이 고액 확인을 거칠 때는 확인 실행 시점에만 비율 모드를 해제하고 미확인이나 거절에서는 유지한다", () => {
    let ctx = makeContext({
      confirmOrders: true,
      quantity: 10,
      buyRatio: 50,
      capacity: { sellableQuantity: 50, buying: cashBuying(300_000_000) },
    });
    const { sink, confirms } = makeSink();
    const commands = createOrderCommands(() => ctx, sink, NEVER_LOCKED);

    commands.place("buy", 70_000);
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.clearBuyRatio).not.toHaveBeenCalled();
    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.amount).toBe(2_142 * 70_000);

    ctx = makeContext({ ...ctx, replayLocked: true });
    confirms[0]?.run();
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.clearBuyRatio).not.toHaveBeenCalled();

    ctx = makeContext({ ...ctx, replayLocked: false });
    confirms[0]?.run();
    expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", price: 70_000, quantity: 2_142, confirmHighValue: true }));
    expect(sink.clearBuyRatio).toHaveBeenCalledTimes(1);
    expect(sink.rememberEntry).not.toHaveBeenCalled();
  });

  it("매수 비율 계산 결과가 0주면 한도 초과와 비율 1주 미만을 구분해 알리고 비율 모드를 유지한다", () => {
    const tinyCtx = makeContext({
      quantity: 1,
      buyRatio: 100,
      capacity: { sellableQuantity: 0, buying: cashBuying(65_000) },
    });
    const tinySink = makeSink();
    createOrderCommands(() => tinyCtx, tinySink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(tinySink.sink.place).not.toHaveBeenCalled();
    expect(tinySink.sink.clearBuyRatio).not.toHaveBeenCalled();
    expect(tinySink.sink.say).toHaveBeenCalledWith({ tone: "error", text: "현금 한도 65,000원을 넘습니다 · 살 수 있는 수량이 없습니다" });

    const subShareCtx = makeContext({
      quantity: 1,
      buyRatio: 25,
      capacity: { sellableQuantity: 0, buying: cashBuying(200_000) },
    });
    const subShareSink = makeSink();
    createOrderCommands(() => subShareCtx, subShareSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(subShareSink.sink.place).not.toHaveBeenCalled();
    expect(subShareSink.sink.clearBuyRatio).not.toHaveBeenCalled();
    expect(subShareSink.sink.say).toHaveBeenCalledWith({ tone: "error", text: "25% 계산 결과가 1주 미만입니다" });
  });

  it("신용 불가 종목은 보내기 전에 사유로 막고, 신용 가능 주문은 funding=credit과 확인 표시를 넘긴다", () => {
    const blockedCtx = makeContext({
      funding: "credit",
      capacity: {
        sellableQuantity: 0,
        buying: { funding: "credit", amount: 0, marginAmount: null, cashAmount: 0, creditEligible: false, creditUnavailableReason: "신용 불가 종목입니다" },
      },
    });
    const blockedSink = makeSink();
    createOrderCommands(() => blockedCtx, blockedSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(blockedSink.sink.place).not.toHaveBeenCalled();
    expect(blockedSink.sink.say).toHaveBeenCalledWith({ tone: "error", text: "신용 불가 종목입니다", action: expect.objectContaining({ label: "현금 전환" }) });

    const okCtx = makeContext({
      funding: "credit",
      confirmOrders: true,
      capacity: {
        sellableQuantity: 0,
        buying: { funding: "credit", amount: 10_000_000, marginAmount: null, cashAmount: 0, creditEligible: true, creditUnavailableReason: null },
      },
    });
    const okSink = makeSink();
    createOrderCommands(() => okCtx, okSink.sink, NEVER_LOCKED).place("buy", 70_000);
    expect(okSink.confirms[0]?.credit).toBe(true);
    okSink.confirms[0]?.run();
    expect(okSink.sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", price: 70_000, quantity: 10, funding: "credit" }));
  });

  it("주문 확인 창이 열린 동안 현금이 예약되면 확인을 눌러도 남은 현금 한도로 막는다", () => {
    let cashLeft = 8_596_000;
    const { sink, confirms } = makeSink();
    const liveSink = { ...sink, capacityNow: (capacity: Capacity) => ({ ...capacity, buying: cashBuying(cashLeft) }) };
    const ctx = makeContext({
      confirmOrders: true,
      quantity: 30,
      capacity: { sellableQuantity: 0, buying: cashBuying(8_596_000) },
    });
    const commands = createOrderCommands(() => ctx, liveSink, NEVER_LOCKED);

    commands.place("buy", 72_000);
    expect(confirms).toHaveLength(1);
    cashLeft = 1_396_000;
    confirms[0]?.run();
    expect(sink.place).not.toHaveBeenCalled();
    expect(vi.mocked(sink.say).mock.calls[0]?.[0].text).toContain("현금 한도 1,396,000원을 넘습니다");

    commands.placeTyped(
      { side: "buy", orderType: "limit", price: 72_000, quantity: 10 },
    );
    expect(confirms).toHaveLength(2);
    cashLeft = 596_000;
    confirms[1]?.run();
    expect(sink.place).not.toHaveBeenCalled();
    expect(vi.mocked(sink.say).mock.calls[1]?.[0].text).toContain("현금 한도 596,000원을 넘습니다");
  });
});

const groupOf = (...orders: TradingOpenOrder[]) => ({ side: orders[0]!.side, price: orders[0]!.price, quantity: orders.reduce((sum, order) => sum + order.openQuantity, 0), orders });
const SECOND_ORDER: TradingOpenOrder = { ...SAMPLE_ORDER, orderNo: "ORD-2", price: 69_900, openQuantity: 3, quantity: 3 };
const RESTING = new Map([["buy:70000", groupOf(SAMPLE_ORDER)], ["buy:69900", groupOf(SECOND_ORDER)]]);

describe("합계 칸 전체 정정", () => {
  it("같은 쪽의 다른 가격 주문만 묶음 한 건으로 보낸다", () => {
    const { sink } = makeSink();
    const sell: TradingOpenOrder = { ...SAMPLE_ORDER, orderNo: "ORD-9", side: "sell", price: 70_200 };
    const groups = new Map([...RESTING, ["sell:70200", groupOf(sell)]]);
    createOrderCommands(() => makeContext({ groups }), sink, NEVER_LOCKED).drop({ kind: "total", side: "buy", groups: [] }, { kind: "modify", price: 69_900 });
    expect(vi.mocked(sink.amendAll).mock.calls[0]?.[0]).toMatchObject({ side: "buy", price: 69_900, orders: [SAMPLE_ORDER] });
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.setConfirm).not.toHaveBeenCalled();
  });

  it("취소 중이거나 정정 중인 주문은 빼고, 남는 것이 없으면 알리고 보내지 않는다", () => {
    const { sink } = makeSink();
    const busy = { ...sink, readPending: () => [{ kind: "modifying" as const, key: "m", code: "005930", orderNo: "ORD-1", since: 0 }, { kind: "canceling-price" as const, key: "c", code: "005930", side: "buy" as const, price: 69_900, since: 0 }] };
    createOrderCommands(() => makeContext({ groups: RESTING }), busy, NEVER_LOCKED).amendSide("buy", 69_800);
    expect(sink.amendAll).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith(expect.objectContaining({ text: "정정할 주문이 없습니다" }));
  });

  it("매수를 올려 늘어나는 금액의 합이 주문가능 금액을 넘으면 보내지 않는다", () => {
    const { sink } = makeSink();
    const capacity = { sellableQuantity: 0, buying: cashBuying(1_000) };
    createOrderCommands(() => makeContext({ groups: RESTING, capacity }), sink, NEVER_LOCKED).amendSide("buy", 70_100);
    expect(sink.amendAll).not.toHaveBeenCalled();
    expect(vi.mocked(sink.say).mock.calls[0]?.[0].text).toContain("정정으로 늘어난 1,600원");
  });

  it("정정 한도는 현재 선택한 구분이 아니라 각 주문의 현금·신용 구분으로 검사한다", () => {
    const creditIneligible = {
      funding: "credit" as const,
      amount: 0,
      marginAmount: null,
      cashAmount: 0,
      creditEligible: false,
      creditUnavailableReason: "신용 불가 종목",
    };
    const cash = cashBuying(10_000_000);
    const { sink: cashSink } = makeSink();
    const cashCmds = createOrderCommands(
      () => makeContext({ funding: "credit", groups: RESTING, capacity: { sellableQuantity: 0, buying: creditIneligible, cashBuying: cash, creditBuying: creditIneligible } }),
      cashSink,
      NEVER_LOCKED,
    );
    cashCmds.modifyOrders("buy", 70_000, [SAMPLE_ORDER], 70_100);
    expect(cashSink.modifyAll).toHaveBeenCalledWith([SAMPLE_ORDER], 70_100);
    cashCmds.amendSide("buy", 70_100);
    expect(cashSink.amendAll).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", price: 70_100, orders: [SAMPLE_ORDER, SECOND_ORDER] }));

    const creditOrder: TradingOpenOrder = { ...SAMPLE_ORDER, orderNo: "ORD-CR", credit: true };
    const creditGroups = new Map([["buy:70000", groupOf(creditOrder)]]);
    const tightCredit = {
      funding: "credit" as const,
      amount: 500,
      marginAmount: null,
      cashAmount: 0,
      creditEligible: true,
      creditUnavailableReason: null,
    };
    const { sink: creditSink } = makeSink();
    const creditCmds = createOrderCommands(
      () => makeContext({ funding: "cash", groups: creditGroups, capacity: { sellableQuantity: 0, buying: cash, cashBuying: cash, creditBuying: tightCredit } }),
      creditSink,
      NEVER_LOCKED,
    );
    creditCmds.modifyOrders("buy", 70_000, [creditOrder], 70_100);
    expect(creditSink.modifyAll).not.toHaveBeenCalled();
    expect(vi.mocked(creditSink.say).mock.calls[0]?.[0].text).toContain("신용 한도 500원을 넘습니다");
    creditCmds.amendSide("buy", 70_100);
    expect(creditSink.amendAll).not.toHaveBeenCalled();
    expect(vi.mocked(creditSink.say).mock.calls[1]?.[0].text).toContain("신용 한도 500원을 넘습니다");
  });
});

describe("정정하는 사이 바뀐 주문", () => {
  const changed = [
    ["다른 가격으로 정정됐으면", { ...SAMPLE_ORDER, price: 69_500 }],
    ["더는 미체결이 아니면", null],
  ] as const;

  function setup(orders: readonly TradingOpenOrder[] = [SAMPLE_ORDER, SECOND_ORDER]) {
    const { sink, confirms } = makeSink();
    const state = { orders, capacity: { sellableQuantity: 0, buying: cashBuying(10_000_000) } as Capacity };
    const groupsNow = () => new Map(state.orders.map((order) => [`${order.side}:${order.price}`, groupOf(order)]));
    const commands = createOrderCommands(() => makeContext({ confirmOrders: true, groups: groupsNow(), capacity: state.capacity }), sink, NEVER_LOCKED);
    return { sink, confirms, state, commands };
  }

  it.each(changed)("끄는 동안 %s 호가창에서 놓아도 보내지 않는다", (_, latest) => {
    const { sink, confirms, commands } = setup(latest === null ? [] : [latest]);
    commands.drop({ kind: "order", order: SAMPLE_ORDER }, { kind: "modify", price: 69_800 });
    expect(confirms).toHaveLength(0);
    expect(sink.say).toHaveBeenCalledExactlyOnceWith({ tone: "error", text: ORDER_CHANGED_TEXT });
  });

  it.each(changed)("확인하는 사이 %s 보내지 않는다", (_, latest) => {
    const { sink, confirms, state, commands } = setup();
    commands.modifyOrders("buy", 70_000, [SAMPLE_ORDER], 69_800);
    state.orders = latest === null ? [] : [latest];
    confirms[0]!.run();
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledExactlyOnceWith({ tone: "error", text: ORDER_CHANGED_TEXT });
  });

  it("묶음에서 일부만 체결됐으면 남은 주문의 지금 수량을 정정한다", () => {
    const { sink, confirms, state, commands } = setup();
    commands.modifyOrders("buy", 70_000, [SAMPLE_ORDER, SECOND_ORDER], 69_800);
    const reduced = { ...SAMPLE_ORDER, openQuantity: 3 };
    state.orders = [reduced];
    confirms[0]!.run();
    expect(sink.modifyAll).toHaveBeenCalledExactlyOnceWith([reduced], 69_800);
  });

  it("전체 정정은 확인한 주문만 보내고 그 뒤에 들어온 주문은 넣지 않는다", () => {
    const { sink, confirms, state, commands } = setup([SAMPLE_ORDER]);
    commands.amendSide("buy", 69_800);
    state.orders = [SAMPLE_ORDER, SECOND_ORDER];
    confirms[0]!.run();
    expect(vi.mocked(sink.amendAll).mock.calls[0]?.[0].orders).toEqual([SAMPLE_ORDER]);
  });

  it("확인하는 사이 주문가능 금액이 줄면 보내지 않는다", () => {
    const { sink, confirms, state, commands } = setup();
    commands.modifyOrders("buy", 70_000, [SAMPLE_ORDER], 70_100);
    commands.amendSide("buy", 70_100);
    state.capacity = { sellableQuantity: 0, buying: cashBuying(1) };
    for (const confirm of confirms) confirm.run();
    expect(confirms).toHaveLength(2);
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.amendAll).not.toHaveBeenCalled();
  });
});

describe("주문 확인 설정", () => {
  const confirming = () => makeContext({ confirmOrders: true, groups: RESTING });

  it("켜져 있으면 신규·정정·전체 정정·취소를 확인 전에는 보내지 않고 확인하면 보낸다", () => {
    const { sink, confirms } = makeSink();
    const commands = createOrderCommands(confirming, sink, NEVER_LOCKED);
    commands.place("buy", 70_000);
    commands.modifyOrders("buy", 70_000, [SAMPLE_ORDER], 69_800);
    commands.amendSide("buy", 69_800);
    commands.cancelOne("ORD-1");
    commands.cancelGroups([{ side: "buy", price: 70_000 }]);
    commands.drop({ kind: "order", order: SAMPLE_ORDER }, { kind: "cancel" });

    expect(confirms.map((request) => [request.verb, request.count, request.highValue])).toEqual([["주문", 1, false], ["정정", 1, false], ["정정", 2, false], ["취소", 1, false], ["취소", 1, false], ["취소", 1, false]]);
    for (const send of [sink.place, sink.modifyAll, sink.amendAll, sink.cancelOne, sink.cancelPrices]) expect(send).not.toHaveBeenCalled();

    for (const request of confirms) request.run();
    expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ confirmHighValue: false }));
    expect(sink.modifyAll).toHaveBeenCalledTimes(1);
    expect(sink.amendAll).toHaveBeenCalledTimes(1);
    expect(sink.cancelOne).toHaveBeenCalledTimes(2);
    expect(sink.cancelPrices).toHaveBeenCalledWith([expect.objectContaining({ side: "buy", price: 70_000 })]);
  });

  it("확인하는 사이 계좌가 바뀌면 보내지 않는다", () => {
    const { sink, confirms } = makeSink();
    let context = confirming();
    createOrderCommands(() => context, sink, NEVER_LOCKED).cancelOne("ORD-1");
    context = { ...context, currentAccount: { ...context.currentAccount!, ref: "acc2" } };
    confirms[0]!.run();
    expect(sink.cancelOne).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: "계좌나 종목이 바뀌어 보내지 않았습니다" });
  });

  it("꺼져 있으면 묻지 않고 보낸다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(() => makeContext({ groups: RESTING }), sink, NEVER_LOCKED);
    commands.place("buy", 70_000);
    commands.cancelOne("ORD-1");
    commands.cancelGroups([{ side: "buy", price: 70_000 }]);
    expect(sink.setConfirm).not.toHaveBeenCalled();
    expect(sink.place).toHaveBeenCalledTimes(1);
    expect(sink.cancelOne).toHaveBeenCalledTimes(1);
    expect(sink.cancelPrices).toHaveBeenCalledTimes(1);
  });
});

describe("시간외 종가 주문", () => {
  const request = { session: "post" as const, closePrice: 69_500, fillsFrom: null };
  const afterHoursOrder: TradingOpenOrder = { ...SAMPLE_ORDER, orderNo: "AH-1", price: 0, venue: "krx", afterHours: "post" };

  it("종가를 모르면 보내지 않고 같은 글자로 알린다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(() => makeContext(), sink, NEVER_LOCKED);
    commands.placeAfterHours("buy", { ...request, closePrice: null });
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith(expect.objectContaining({ tone: "error", text: "종가를 확인하지 못했습니다" }));
  });

  it("NXT 미거래 종목이어도 KRX 시간외로 보내고 가격 없이 종가를 접수 구간과 함께 보낸다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(() => makeContext({ nxtNotTraded: true, orderVenue: "nxt" }), sink, NEVER_LOCKED);
    commands.placeAfterHours("buy", request);
    expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", price: 0, quantity: 10, afterHours: expect.objectContaining({ session: "post", closePrice: 69_500, routeNote: "NXT 설정이어도 KRX로 보냄" }) }));
  });

  it("매수 비율은 종가로 계산한 수량으로 보내고 비율 상태를 비운다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(() => makeContext({ buyRatio: 50 }), sink, NEVER_LOCKED);
    commands.placeAfterHours("buy", request);
    expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ quantity: Math.floor(5_000_000 / 69_500) }));
    expect(sink.clearBuyRatio).toHaveBeenCalledTimes(1);
  });

  it("매수가능을 넘으면 최대 수량으로 맞추는 길을 준다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(() => makeContext({ quantity: 500 }), sink, NEVER_LOCKED);
    commands.placeAfterHours("buy", request);
    expect(sink.place).not.toHaveBeenCalled();
    const [status] = vi.mocked(sink.say).mock.calls[0]!;
    expect(status.action?.label).toContain("143");
  });

  it("취소는 접수된 시간외 주문의 표식을 함께 보낸다", () => {
    const { sink } = makeSink();
    const commands = createOrderCommands(() => makeContext({ openOrders: [afterHoursOrder, SAMPLE_ORDER] }), sink, NEVER_LOCKED);
    commands.cancelOne("AH-1");
    commands.cancelOne("ORD-1");
    expect(sink.cancelOne).toHaveBeenNthCalledWith(1, "AH-1", "post");
    expect(sink.cancelOne).toHaveBeenNthCalledWith(2, "ORD-1", undefined);
  });

  it("접수 직후 목록에 아직 없는 시간외 주문도 접수 기억으로 알아보고 표식을 보낸다", () => {
    const { sink } = makeSink();
    const pending = { ...sink, readPending: () => [{ kind: "placed" as const, code: "005930", since: 1, order: afterHoursOrder }] };
    const commands = createOrderCommands(() => makeContext(), pending, NEVER_LOCKED);
    commands.cancelOne("AH-1");
    expect(sink.cancelOne).toHaveBeenCalledWith("AH-1", "post");
  });

  it("이 종목 일괄 취소는 가격 묶음과 시간외 접수를 함께 취소하고 시간외만 있어도 취소한다", () => {
    const group = { side: "buy" as const, price: 70_000, quantity: 10, orders: [SAMPLE_ORDER] };
    const both = makeSink();
    createOrderCommands(() => makeContext({ groups: new Map([["buy:70000", group]]) }), both.sink, NEVER_LOCKED).cancelGroups([{ side: "buy", price: 70_000 }], [afterHoursOrder]);
    expect(both.sink.cancelPrices).toHaveBeenCalledTimes(1);
    expect(both.sink.cancelOne).toHaveBeenCalledWith("AH-1", "post");

    const only = makeSink();
    createOrderCommands(() => makeContext(), only.sink, NEVER_LOCKED).cancelGroups([], [afterHoursOrder]);
    expect(only.sink.cancelPrices).not.toHaveBeenCalled();
    expect(only.sink.cancelOne).toHaveBeenCalledWith("AH-1", "post");
    expect(only.sink.say).not.toHaveBeenCalled();
  });

  it("확인 창이 켜져 있으면 가격 묶음과 시간외를 한 번에 묻는다", () => {
    const group = { side: "buy" as const, price: 70_000, quantity: 10, orders: [SAMPLE_ORDER] };
    const { sink, confirms } = makeSink();
    createOrderCommands(() => makeContext({ confirmOrders: true, groups: new Map([["buy:70000", group]]) }), sink, NEVER_LOCKED).cancelGroups([{ side: "buy", price: 70_000 }], [afterHoursOrder]);
    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toMatchObject({ verb: "취소", count: 2 });
    confirms[0]!.run();
    expect(sink.cancelPrices).toHaveBeenCalledTimes(1);
    expect(sink.cancelOne).toHaveBeenCalledWith("AH-1", "post");
  });
});

describe("1억원 이상 주문", () => {
  const rich = (confirmOrders: boolean) => () => makeContext({ confirmOrders, quantity: 1_429, capacity: { sellableQuantity: 50, buying: cashBuying(1_000_000_000) } });

  it("주문 전 확인이 꺼져 있으면 묻지 않고 고액 확인 표시를 실어 보낸다", () => {
    const { sink, confirms } = makeSink();
    createOrderCommands(rich(false), sink, NEVER_LOCKED).place("buy", 70_000);
    expect(confirms).toHaveLength(0);
    expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ quantity: 1_429, confirmHighValue: true }));
  });

  it("주문 전 확인이 켜져 있으면 고액 표시를 단 확인을 거쳐 보낸다", () => {
    const { sink, confirms } = makeSink();
    createOrderCommands(rich(true), sink, NEVER_LOCKED).place("buy", 70_000);
    expect(sink.place).not.toHaveBeenCalled();
    expect(confirms.map((request) => request.highValue)).toEqual([true]);
    confirms[0]!.run();
    expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ quantity: 1_429, confirmHighValue: true }));
  });

  it("주문 전 확인이 꺼져 있으면 1억원 이상 정정도 묻지 않고 보낸다", () => {
    const big = { ...SAMPLE_ORDER, quantity: 1_429, openQuantity: 1_429 };
    const group = { side: "buy" as const, price: 70_000, quantity: 1_429, orders: [big] };
    const { sink, confirms } = makeSink();
    const commands = createOrderCommands(() => makeContext({ groups: new Map([["buy:70000", group]]), capacity: { sellableQuantity: 50, buying: cashBuying(1_000_000_000) } }), sink, NEVER_LOCKED);
    commands.modifyOrders("buy", 70_000, [big], 70_100);
    commands.amendSide("buy", 70_100);
    expect(confirms).toHaveLength(0);
    expect(sink.modifyAll).toHaveBeenCalledTimes(1);
    expect(sink.amendAll).toHaveBeenCalledTimes(1);
  });

  it("시장가 매수는 평가 가격(상한가 우선)이 1억원 이상이면 기준가가 1억원 미만이거나 없어도 고액 확인을 싣고 주문 전 확인 설정을 따른다", () => {
    const quotesWithRef = { ask1: 70_100, bid1: 70_000, upperLimit: 91_000, referencePrice: 70_000 };
    const quotesNoRef = { ask1: null, bid1: null, upperLimit: 91_000, referencePrice: null };
    const quotesAsk1Fallback = { ask1: 85_000, bid1: 84_900, upperLimit: null, referencePrice: 70_000 };
    const marketBuy = { side: "buy" as const, orderType: "market" as const, price: null, quantity: 1_200 };
    const marketSell = { side: "sell" as const, orderType: "market" as const, price: null, quantity: 1_200 };
    const context = (confirmOrders: boolean, quotes: OrderQuotes) => () =>
      makeContext({
        confirmOrders,
        quotes,
        capacity: { sellableQuantity: 2_000, buying: cashBuying(1_000_000_000) },
      });

    const direct = makeSink();
    createOrderCommands(context(false, quotesWithRef), direct.sink, NEVER_LOCKED).placeTyped(marketBuy);
    expect(direct.confirms).toHaveLength(0);
    expect(direct.sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", orderType: "market", quantity: 1_200, confirmHighValue: true }));

    const noRef = makeSink();
    createOrderCommands(context(false, quotesNoRef), noRef.sink, NEVER_LOCKED).placeTyped(marketBuy);
    expect(noRef.confirms).toHaveLength(0);
    expect(noRef.sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", orderType: "market", quantity: 1_200, confirmHighValue: true }));

    const askFallback = makeSink();
    createOrderCommands(context(false, quotesAsk1Fallback), askFallback.sink, NEVER_LOCKED).placeTyped(marketBuy);
    expect(askFallback.confirms).toHaveLength(0);
    expect(askFallback.sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", orderType: "market", quantity: 1_200, confirmHighValue: true }));

    const confirmed = makeSink();
    createOrderCommands(context(true, quotesWithRef), confirmed.sink, NEVER_LOCKED).placeTyped(marketBuy);
    expect(confirmed.sink.place).not.toHaveBeenCalled();
    expect(confirmed.confirms).toHaveLength(1);
    expect(confirmed.confirms[0]).toMatchObject({ highValue: true, amount: 91_000 * 1_200 });
    confirmed.confirms[0]!.run();
    expect(confirmed.sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "buy", orderType: "market", quantity: 1_200, confirmHighValue: true }));

    const sell = makeSink();
    createOrderCommands(context(false, quotesWithRef), sell.sink, NEVER_LOCKED).placeTyped(marketSell);
    expect(sell.sink.place).toHaveBeenCalledWith(expect.objectContaining({ side: "sell", orderType: "market", quantity: 1_200, confirmHighValue: false }));
  });
});

describe("placeOnReach", () => {
  const shown = (side: "buy" | "sell", price: number, last = 190_000) => reachOrder({ side, price, last, slackTenths: 5, rule: "stock", bounds: { lower: null, upper: null } })!;

  function setup({ context = {}, last = 190_000 as number | null, krxLast = last as number | null, gate = { kind: "open" } as StopLimitGate } = {}) {
    const { sink, confirms } = makeSink();
    const market = { last, krxLast, gate };
    const commands = createOrderCommands(
      () => makeContext(context),
      { ...sink, lastPriceNow: () => market.last, krxLastNow: () => market.krxLast, stopGateNow: () => market.gate },
      NEVER_LOCKED,
    );
    return { sink, confirms, market, commands };
  }

  it.each([
    ["buy", 197_000, { price: 198_000, orderType: "stop_limit", stopPrice: 197_000 }],
    ["sell", 180_000, { price: 179_100, orderType: "stop_limit", stopPrice: 180_000 }],
  ] as const)("sends a %s waiting order for %i", (side, price, sent) => {
    const { sink, commands } = setup();
    commands.placeOnReach(side, shown(side, price));
    expect(sink.place).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ side, quantity: 10, ...sent }));
  });

  it.each([
    ["buy", 180_000],
    ["sell", 197_000],
  ] as const)("sends a %s resting order for %i as a plain limit order", (side, price) => {
    const { sink, commands } = setup();
    commands.placeOnReach(side, shown(side, price));
    expect(sink.place).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ side, price, quantity: 10 }));
    expect(sink.place).toHaveBeenCalledWith(expect.not.objectContaining({ stopPrice: expect.anything() }));
  });

  it.each([
    ["buy", 197_000, 197_000],
    ["buy", 180_000, 179_000],
    ["sell", 197_000, 198_000],
    ["sell", 180_000, 180_000],
  ] as const)("sends nothing when the last price passed a %s at %i before the press", (side, price, last) => {
    const { sink, commands } = setup({ last });
    commands.placeOnReach(side, shown(side, price));
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: REACH_PASSED_TEXT });
  });

  it("sends nothing when the last price passes while the confirm dialog is open", () => {
    const { sink, confirms, market, commands } = setup({ context: { confirmOrders: true } });
    commands.placeOnReach("buy", shown("buy", 197_000));
    expect(confirms[0]).toMatchObject({ side: "buy", route: "KRX", verb: "주문", detail: "10주 · 오르면 197,000원 → 지정가 198,000원", amount: 1_980_000 });
    expect(sink.place).not.toHaveBeenCalled();
    market.last = 197_500;
    confirms[0]!.run();
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: REACH_PASSED_TEXT });
  });

  it("sends after the confirm dialog while the price is still ahead", () => {
    const { sink, confirms, commands } = setup({ context: { confirmOrders: true } });
    commands.placeOnReach("buy", shown("buy", 180_000));
    expect(confirms[0]).toMatchObject({ detail: "10주 · 180,000원", amount: 1_800_000 });
    confirms[0]!.run();
    expect(sink.place).toHaveBeenCalledOnce();
  });

  it("refuses a waiting order outside the stop window but still rests a limit order", () => {
    const { sink, commands } = setup({ gate: { kind: "closed", reason: "hours", title: "08:30~15:30에 가능" } });
    commands.placeOnReach("buy", shown("buy", 197_000));
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: "08:30~15:30에 가능" });
    commands.placeOnReach("buy", shown("buy", 180_000));
    expect(sink.place).toHaveBeenCalledOnce();
  });

  it.each([
    ["has already reached", 197_500, "KRX 기준 이미 도달"],
    ["is not known", null, "KRX 가격 확인 중"],
  ] as const)("sends no waiting order when the KRX price %s", (_, krxLast, text) => {
    const { sink, commands } = setup({ krxLast });
    commands.placeOnReach("buy", shown("buy", 197_000));
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledExactlyOnceWith({ tone: "error", text });
  });

  it("reads the KRX price again when the confirm dialog sends", () => {
    const { sink, confirms, market, commands } = setup({ context: { confirmOrders: true } });
    commands.placeOnReach("buy", shown("buy", 197_000));
    expect(confirms[0]).toMatchObject({ stop: true });
    market.krxLast = 197_500;
    confirms[0]!.run();
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: "KRX 기준 이미 도달" });
  });

  it("sends a resting order without the KRX price", () => {
    const { sink, confirms, commands } = setup({ krxLast: null, context: { confirmOrders: true } });
    commands.placeOnReach("buy", shown("buy", 180_000));
    expect(confirms[0]).not.toHaveProperty("stop");
    confirms[0]!.run();
    expect(sink.place).toHaveBeenCalledOnce();
  });

  it("checks the buying power against the limit price", () => {
    const { sink, commands } = setup({ context: { capacity: { sellableQuantity: 50, buying: cashBuying(1_975_000) } } });
    commands.placeOnReach("buy", shown("buy", 197_000));
    expect(sink.place).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith(expect.objectContaining({ tone: "error" }));
  });
});

describe("moveOrders", () => {
  const bounds = { lower: null, upper: null };
  const stopBuy: TradingOpenOrder = { ...SAMPLE_ORDER, orderNo: "STOP-1", price: 198_000, stopPrice: 197_000 };
  const stopSell: TradingOpenOrder = { ...SAMPLE_ORDER, orderNo: "STOP-2", side: "sell", price: 179_100, stopPrice: 180_000 };
  const limitBuy: TradingOpenOrder = { ...SAMPLE_ORDER, orderNo: "LIMIT-1", price: 180_000 };

  function setup({ context = {}, last = 190_000 as number | null } = {}) {
    const { sink, confirms } = makeSink();
    const market = { last, krxLast: last, open: [stopBuy, stopSell, limitBuy] as readonly TradingOpenOrder[], pending: [] as readonly PendingWrite[] };
    const commands = createOrderCommands(() => makeContext({ openOrders: market.open, ...context }), { ...sink, lastPriceNow: () => market.last, krxLastNow: () => market.krxLast, readPending: () => market.pending }, NEVER_LOCKED);
    return { sink, confirms, market, commands };
  }

  const fired = ({ stopPrice: _, ...order }: TradingOpenOrder): TradingOpenOrder => order;
  const changed = [
    ["fired", [fired(stopSell)]],
    ["fired and partly filled", [{ ...fired(stopSell), openQuantity: 6 }]],
    ["moved to another stop price", [{ ...stopSell, stopPrice: 179_000 }]],
    ["moved to another limit price", [{ ...stopSell, price: 178_000 }]],
    ["no longer listed", []],
  ] as const;

  it.each(changed)("sends nothing when the held order is %s by the time it is dropped", (_, open) => {
    const { sink, market, commands } = setup();
    market.open = open;
    commands.moveOrders([stopSell], 175_000, "stock", bounds);
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledExactlyOnceWith({ tone: "error", text: "주문이 바뀌어 정정하지 않았습니다" });
  });

  it.each(changed)("sends nothing when the order is %s while the confirm dialog is open", (_, open) => {
    const { sink, confirms, market, commands } = setup({ context: { confirmOrders: true } });
    commands.moveOrders([stopSell], 175_000, "stock", bounds);
    market.open = open;
    confirms[0]!.run();
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledExactlyOnceWith({ tone: "error", text: "주문이 바뀌어 정정하지 않았습니다" });
  });

  it("amends the latest quantity when only the quantity changed", () => {
    const { sink, confirms, market, commands } = setup({ context: { confirmOrders: true } });
    commands.moveOrders([limitBuy], 185_000, "stock", bounds);
    const reduced = { ...limitBuy, openQuantity: 4 };
    market.open = [reduced];
    confirms[0]!.run();
    expect(sink.modifyAll).toHaveBeenCalledExactlyOnceWith([reduced], 185_000, undefined);
  });

  it("moves an order that was just accepted and is not listed yet", () => {
    const { sink, market, commands } = setup();
    const placed = { ...limitBuy, orderNo: "LIMIT-NEW" };
    market.open = [];
    market.pending = [{ kind: "placed", code: "005930", since: 0, order: placed }];
    commands.moveOrders([placed], 185_000, "stock", bounds);
    expect(sink.modifyAll).toHaveBeenCalledExactlyOnceWith([placed], 185_000, undefined);
  });

  it("amends a waiting order once, keeping its slack", () => {
    const { sink, commands } = setup();
    commands.moveOrders([stopBuy], 200_500, "stock", bounds);
    expect(sink.modifyAll).toHaveBeenCalledExactlyOnceWith([stopBuy], 202_000, 200_500);
  });

  it("moves every order of the line, each waiting order keeping its own slack", () => {
    const wide = { ...stopBuy, orderNo: "STOP-3", price: 201_000 };
    const twin = { ...stopBuy, orderNo: "STOP-4" };
    const { sink, market, commands } = setup();
    market.open = [stopBuy, wide, twin];
    commands.moveOrders([stopBuy, wide, twin], 200_500, "stock", bounds);
    const calls = vi.mocked(sink.modifyAll).mock.calls;
    expect(calls.map(([orders, , trigger]) => [orders.map((order) => order.orderNo), trigger])).toEqual([[["STOP-1", "STOP-4"], 200_500], [["STOP-3"], 200_500]]);
    expect(calls[0]![1]).toBe(202_000);
    expect(calls[1]![1]).toBeGreaterThan(202_000);
  });

  it("asks once for a line of several orders and sends only those still unchanged", () => {
    const twin = { ...limitBuy, orderNo: "LIMIT-2" };
    const { sink, confirms, market, commands } = setup({ context: { confirmOrders: true } });
    market.open = [limitBuy, twin];
    commands.moveOrders([limitBuy, twin], 185_000, "stock", bounds);
    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toMatchObject({ verb: "정정", count: 2, detail: `2건 · ${limitBuy.openQuantity * 2}주 · 180,000원 → 185,000원` });
    market.open = [twin];
    confirms[0]!.run();
    expect(sink.modifyAll).toHaveBeenCalledExactlyOnceWith([twin], 185_000, undefined);
  });

  it("amends a waiting sell order downward", () => {
    const { sink, commands } = setup();
    commands.moveOrders([stopSell], 175_000, "stock", bounds);
    expect(sink.modifyAll).toHaveBeenCalledExactlyOnceWith([stopSell], 174_100, 175_000);
  });

  it("keeps the limit of an order made elsewhere at its own distance", () => {
    const wide = { ...stopSell, price: 160_000 };
    const { sink, market, commands } = setup();
    market.open = [wide];
    commands.moveOrders([wide], 189_000, "stock", bounds);
    expect(sink.modifyAll).toHaveBeenCalledExactlyOnceWith([wide], 168_000, 189_000);
  });

  it("moves a waiting order only while the KRX price is still ahead of it", () => {
    const { sink, confirms, market, commands } = setup({ context: { confirmOrders: true } });
    market.krxLast = 200_500;
    commands.moveOrders([stopBuy], 200_500, "stock", bounds);
    expect(confirms).toHaveLength(0);
    market.krxLast = 190_000;
    commands.moveOrders([stopBuy], 200_500, "stock", bounds);
    expect(confirms[0]).toMatchObject({ stop: true });
    market.krxLast = null;
    confirms[0]!.run();
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(vi.mocked(sink.say).mock.calls).toEqual([[{ tone: "error", text: "KRX 기준 이미 도달" }], [{ tone: "error", text: "KRX 가격 확인 중" }]]);
  });

  it("amends a resting order with a plain price", () => {
    const { sink, commands } = setup();
    commands.moveOrders([limitBuy], 185_000, "stock", bounds);
    expect(sink.modifyAll).toHaveBeenCalledExactlyOnceWith([limitBuy], 185_000, undefined);
  });

  it.each([
    ["waiting", stopBuy, 197_000],
    ["resting", limitBuy, 180_000],
  ] as const)("does nothing when a %s order is dropped on its own price", (_, order, price) => {
    const { sink, commands } = setup();
    commands.moveOrders([order], price, "stock", bounds);
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.say).not.toHaveBeenCalled();
  });

  it.each([
    [stopBuy, 189_000],
    [stopSell, 191_000],
    [limitBuy, 191_000],
  ])("sends nothing when the new price is on the wrong side of the last price", (order, to) => {
    const { sink, commands } = setup();
    commands.moveOrders([order], to, "stock", bounds);
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(sink.say).toHaveBeenCalledWith({ tone: "error", text: REACH_PASSED_TEXT });
  });

  it("asks first when order confirmation is on, and reads the last price again on send", () => {
    const { sink, confirms, market, commands } = setup({ context: { confirmOrders: true } });
    commands.moveOrders([stopBuy], 200_500, "stock", bounds);
    expect(sink.modifyAll).not.toHaveBeenCalled();
    expect(confirms[0]).toMatchObject({ verb: "정정", detail: "오르면 197,000원 → 200,500원 · 지정가 202,000원", amount: 2_020_000 });
    market.last = 201_000;
    confirms[0]!.run();
    expect(sink.modifyAll).not.toHaveBeenCalled();
    market.last = 190_000;
    confirms[0]!.run();
    expect(sink.modifyAll).toHaveBeenCalledOnce();
  });

  it("is refused while the book is replaying", () => {
    const { sink, commands } = setup({ context: { replayLocked: true } });
    commands.moveOrders([stopBuy], 200_500, "stock", bounds);
    expect(sink.modifyAll).not.toHaveBeenCalled();
  });
});

describe("cancelling every order includes the waiting ones", () => {
  const resting: PriceGroup = { side: "buy", price: 180_000, quantity: 10, orders: [{ ...SAMPLE_ORDER, orderNo: "LIMIT-1", price: 180_000 }] };
  const waiting: PriceGroup = { side: "buy", price: 180_000, quantity: 5, stop: true, orders: [{ ...SAMPLE_ORDER, orderNo: "STOP-1", price: 181_000, stopPrice: 180_000, quantity: 5, openQuantity: 5 }] };
  const context = { groups: new Map([["buy:180000", resting]]), stopGroups: new Map([["buy:180000", waiting]]) };

  it("plans both books even when they share a price", () => {
    const { sink } = makeSink();
    createOrderCommands(() => makeContext(context), sink, NEVER_LOCKED).cancelGroups([resting, waiting]);
    expect(sink.cancelPrices).toHaveBeenCalledExactlyOnceWith([resting, waiting]);
  });

  it("names the waiting price in the confirm dialog", () => {
    const { sink, confirms } = makeSink();
    createOrderCommands(() => makeContext({ ...context, confirmOrders: true }), sink, NEVER_LOCKED).cancelGroups([waiting]);
    expect(confirms[0]).toMatchObject({ verb: "취소", detail: "1건 · 5주 · 오르면 180,000원" });
  });
});
