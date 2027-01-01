import { describe, expect, it, vi } from "vitest";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { BROKERS } from "../../lib/brokers";
import { checkContextOf, createOrderCommands, type OrderCommandContext, type OrderCommandSink } from "./orderCommand";
import { checkOrder, CREDIT_INELIGIBLE_TEXT, evaluationPrice, type OrderCheckContext, type OrderEntry, type OrderQuotes, previewTone, sellableQuantity } from "./orderCheck";
import { type BuyingPower, buyingPowerOf } from "./orderRules";
import { REJECT_TEXT } from "./statusText";

const orderable: TradingOrderable = {
  accountRef: "kiwoom:12345678",
  code: "005930",
  side: "buy",
  price: 72_000,
  amount: 21_495_000,
  quantity: 298,
  cashAmount: 8_596_000,
  cashQuantity: 119,
  marginAmount: 21_495_000,
  marginQuantity: 298,
  deposit: 8_596_000,
  unpaid: 0,
  stockRate: 40,
  accountRate: 40,
  appliedRate: 40,
};

const cash = buyingPowerOf("cash", orderable, { kind: "loading" })!;
const cashMargin = buyingPowerOf("cash_margin", orderable, { kind: "loading" })!;
const marginBlocked = { ...orderable, accountRate: 100 };
const cashNoMargin = buyingPowerOf("cash", marginBlocked, { kind: "loading" })!;
const cashMarginNoMargin = buyingPowerOf("cash_margin", marginBlocked, { kind: "loading" })!;
const creditReady = (amount: number): BuyingPower => ({ funding: "credit", amount, marginAmount: null, cashAmount: 0, creditEligible: true, creditUnavailableReason: null });
const creditIneligible = (reason: string | null): BuyingPower => ({ funding: "credit", amount: 0, marginAmount: null, cashAmount: 0, creditEligible: false, creditUnavailableReason: reason });
const poorCash: BuyingPower = { funding: "cash", amount: 50_000, marginAmount: null, cashAmount: 50_000, creditEligible: true, creditUnavailableReason: null };

const QUOTES: OrderQuotes = { ask1: 72_500, bid1: 72_400, upperLimit: 93_600, referencePrice: 72_000 };
const limitBuy = (price: number, quantity: number): OrderEntry => ({ side: "buy", orderType: "limit", price, quantity });
const ctxOf = (over: Partial<OrderCheckContext> = {}): OrderCheckContext => ({ buying: cash, sellable: 100, nxtNotTraded: false, quotes: QUOTES, ...over });

describe("주문 전 검사", () => {
  it.each([
    { name: "현금 한도 안", entry: limitBuy(72_000, 119), ctx: ctxOf(), block: null, max: 119, margin: 0 },
    { name: "현금 한도 초과, 미수로 가능하면 현금+미수로 바꾸기", entry: limitBuy(72_000, 200), ctx: ctxOf(), block: { kind: "over_limit", text: "현금 한도 8,596,000원을 넘습니다 · 최대 119", fix: { kind: "funding_cash_margin" } }, max: 119, margin: 0 },
    { name: "미수 한도도 넘으면 최대 수량으로 맞춘다", entry: limitBuy(72_000, 299), ctx: ctxOf(), block: { kind: "over_limit", text: "현금 한도 8,596,000원을 넘습니다 · 최대 119", fix: { kind: "fit_quantity", quantity: 119 } }, max: 119, margin: 0 },
    { name: "미수를 못 쓰는 계좌는 바꾸기를 권하지 않는다", entry: limitBuy(72_000, 200), ctx: ctxOf({ buying: cashNoMargin }), block: { kind: "over_limit", text: "현금 한도 8,596,000원을 넘습니다 · 최대 119", fix: { kind: "fit_quantity", quantity: 119 } }, max: 119, margin: 0 },
    { name: "가격보다 적은 현금은 살 수 있는 수량이 없다", entry: limitBuy(71_000, 1), ctx: ctxOf({ buying: poorCash }), block: { kind: "over_limit", text: "현금 한도 50,000원을 넘습니다 · 살 수 있는 수량이 없습니다", fix: null }, max: 0, margin: 0 },
    { name: "현금+미수는 현금을 넘는 몫을 미수로 싣는다", entry: limitBuy(72_000, 200), ctx: ctxOf({ buying: cashMargin }), block: null, max: 298, margin: 72_000 * 200 - 8_596_000 },
    { name: "현금+미수 한도 초과", entry: limitBuy(72_000, 299), ctx: ctxOf({ buying: cashMargin }), block: { kind: "over_limit", text: "현금+미수 한도 21,495,000원을 넘습니다 · 최대 298", fix: { kind: "fit_quantity", quantity: 298 } }, max: 298, margin: 21_495_000 - 8_596_000 },
    { name: "미수 불가 계좌의 현금+미수 한도는 현금 한도다", entry: limitBuy(72_000, 200), ctx: ctxOf({ buying: cashMarginNoMargin }), block: { kind: "over_limit", text: "현금+미수 한도 8,596,000원을 넘습니다 · 최대 119", fix: { kind: "fit_quantity", quantity: 119 } }, max: 119, margin: 0 },
    { name: "신용 한도 안은 미수가 없다", entry: limitBuy(71_000, 28), ctx: ctxOf({ buying: creditReady(2_000_000) }), block: null, max: 28, margin: 0 },
    { name: "신용 한도 초과", entry: limitBuy(71_000, 29), ctx: ctxOf({ buying: creditReady(2_000_000) }), block: { kind: "over_limit", text: "신용 한도 2,000,000원을 넘습니다 · 최대 28", fix: { kind: "fit_quantity", quantity: 28 } }, max: 28, margin: 0 },
    { name: "신용 불가 종목은 사유로 막고 현금 전환을 권한다", entry: limitBuy(71_000, 1), ctx: ctxOf({ buying: creditIneligible("증거금 100% 종목은 신용 불가") }), block: { kind: "credit_ineligible", text: "증거금 100% 종목은 신용 불가", fix: { kind: "funding_cash" } }, max: 0, margin: 0 },
    { name: "신용 불가 사유가 없으면 기본 문구", entry: limitBuy(71_000, 1), ctx: ctxOf({ buying: creditIneligible(null) }), block: { kind: "credit_ineligible", text: CREDIT_INELIGIBLE_TEXT, fix: { kind: "funding_cash" } }, max: 0, margin: 0 },
    { name: "NXT 미거래 종목은 SOR로 바꾸기를 권한다", entry: limitBuy(72_000, 1), ctx: ctxOf({ nxtNotTraded: true }), block: { kind: "nxt_not_traded", text: REJECT_TEXT.nxt_unavailable, fix: { kind: "route_sor" } }, max: 119, margin: 0 },
    { name: "NXT 미거래는 매도도 막는다", entry: { side: "sell", orderType: "limit", price: 72_000, quantity: 1 }, ctx: ctxOf({ nxtNotTraded: true }), block: { kind: "nxt_not_traded", text: REJECT_TEXT.nxt_unavailable, fix: { kind: "route_sor" } }, max: 100, margin: 0 },
    { name: "매도가능 수량 초과", entry: { side: "sell", orderType: "limit", price: 72_000, quantity: 150 }, ctx: ctxOf(), block: { kind: "over_sellable", text: "매도 가능 수량(100)을 넘습니다", fix: { kind: "fit_quantity", quantity: 100 } }, max: 100, margin: 0 },
    { name: "매도가능 0주는 맞출 수량이 없다", entry: { side: "sell", orderType: "market", price: null, quantity: 1 }, ctx: ctxOf({ sellable: 0 }), block: { kind: "over_sellable", text: "매도 가능 수량(0)을 넘습니다", fix: null }, max: 0, margin: 0 },
    { name: "매도는 돈을 검사하지 않는다", entry: { side: "sell", orderType: "limit", price: 72_000, quantity: 100 }, ctx: ctxOf({ buying: poorCash }), block: null, max: 100, margin: 0 },
    { name: "잔고를 모르면 매도 수량을 막지 않는다", entry: { side: "sell", orderType: "limit", price: 72_000, quantity: 1_000 }, ctx: ctxOf({ sellable: null }), block: null, max: null, margin: 0 },
    { name: "한도를 모르면 매수를 막지 않는다", entry: limitBuy(72_000, 1_000), ctx: ctxOf({ buying: null }), block: null, max: null, margin: 0 },
    { name: "수량이 없으면 수량을 묻는다", entry: limitBuy(72_000, 0), ctx: ctxOf(), block: { kind: "no_quantity", text: "수량을 입력하세요", fix: null }, max: 119, margin: 0 },
    { name: "지정가에 가격이 없으면 가격을 묻는다", entry: { side: "buy", orderType: "limit", price: null, quantity: 1 }, ctx: ctxOf(), block: { kind: "no_price", text: "가격을 입력하세요", fix: null }, max: null, margin: 0 },
    { name: "시간외 종가 매수는 종가로 한도를 검사한다", entry: { side: "buy", orderType: "after_hours_close", price: 69_500, quantity: 124 }, ctx: ctxOf(), block: { kind: "over_limit", text: "현금 한도 8,596,000원을 넘습니다 · 최대 123", fix: { kind: "funding_cash_margin" } }, max: 123, margin: 0 },
    { name: "시간외 종가는 KRX로 나가므로 NXT 미거래 종목도 막지 않는다", entry: { side: "buy", orderType: "after_hours_close", price: 69_500, quantity: 1 }, ctx: ctxOf({ nxtNotTraded: true }), block: null, max: 123, margin: 0 },
    { name: "시간외 종가 매도는 매도가능 수량을 넘으면 막는다", entry: { side: "sell", orderType: "after_hours_close", price: 69_500, quantity: 150 }, ctx: ctxOf(), block: { kind: "over_sellable", text: "매도 가능 수량(100)을 넘습니다", fix: { kind: "fit_quantity", quantity: 100 } }, max: 100, margin: 0 },
    { name: "시간외 종가를 모르면 가격 없이는 보낼 수 없다고 막는다", entry: { side: "buy", orderType: "after_hours_close", price: null, quantity: 1 }, ctx: ctxOf(), block: { kind: "no_close", text: "종가를 확인하지 못했습니다", fix: null }, max: null, margin: 0 },
    { name: "시간외 종가 매도도 종가를 모르면 막는다", entry: { side: "sell", orderType: "after_hours_close", price: null, quantity: 1 }, ctx: ctxOf(), block: { kind: "no_close", text: "종가를 확인하지 못했습니다", fix: null }, max: 100, margin: 0 },
    { name: "시장가 매수는 상한가로 잡아 검사한다", entry: { side: "buy", orderType: "market", price: null, quantity: 92 }, ctx: ctxOf(), block: { kind: "over_limit", text: "현금 한도 8,596,000원을 넘습니다 · 최대 91", fix: { kind: "funding_cash_margin" } }, max: 91, margin: 0 },
    { name: "최유리 매수는 매도1호가로 검사한다", entry: { side: "buy", orderType: "best_limit", price: null, quantity: 119 }, ctx: ctxOf({ buying: { ...cashNoMargin, amount: 8_600_000, cashAmount: 8_600_000 } }), block: { kind: "over_limit", text: "현금 한도 8,600,000원을 넘습니다 · 최대 118", fix: { kind: "fit_quantity", quantity: 118 } }, max: 118, margin: 0 },
  ] as const)("$name", ({ entry, ctx, block, max, margin }) => {
    const check = checkOrder(entry, ctx);
    expect(check.block === null ? null : { kind: check.block.kind, text: check.block.text, fix: check.block.fix }).toEqual(block);
    expect(check.maxQuantity).toBe(max);
    expect(check.margin).toBe(margin);
  });

  it.each([
    { side: "buy", orderType: "limit", price: 71_000, quotes: QUOTES, expected: 71_000 },
    { side: "buy", orderType: "best_limit", price: null, quotes: QUOTES, expected: 72_500 },
    { side: "buy", orderType: "best_limit", price: null, quotes: { ...QUOTES, ask1: 0 }, expected: 72_000 },
    { side: "buy", orderType: "market", price: null, quotes: QUOTES, expected: 93_600 },
    { side: "buy", orderType: "market", price: null, quotes: { ...QUOTES, upperLimit: null }, expected: 72_500 },
    { side: "sell", orderType: "market", price: null, quotes: QUOTES, expected: 72_400 },
    { side: "sell", orderType: "best_limit", price: null, quotes: { ...QUOTES, bid1: null }, expected: 72_000 },
    { side: "buy", orderType: "market", price: null, quotes: { ask1: null, bid1: null, upperLimit: null, referencePrice: null }, expected: 0 },
  ] as const)("평가 가격: $side $orderType → $expected", ({ side, orderType, price, quotes, expected }) => {
    expect(evaluationPrice(side, orderType, price, quotes)).toBe(expected);
  });

  it("매도가능 수량은 잔고의 매도가능과 보유에서 걸린 매도를 뺀 것 중 작은 값이다", () => {
    const holding = { code: "005930", quantity: 120, sellableQuantity: 120 } as TradingHolding;
    expect(sellableQuantity(holding, 50)).toBe(70);
    expect(sellableQuantity({ ...holding, sellableQuantity: 60 }, 50)).toBe(60);
    expect(sellableQuantity(holding, 150)).toBe(0);
    expect(sellableQuantity(null, 0)).toBe(0);
  });

  it("사다리 미리보기 색은 막힘이면 초과, 미수가 생기면 미수다", () => {
    expect(previewTone(checkOrder(limitBuy(72_000, 299), ctxOf({ buying: cashMargin })))).toBe("over");
    expect(previewTone(checkOrder(limitBuy(72_000, 200), ctxOf({ buying: cashMargin })))).toBe("margin");
    expect(previewTone(checkOrder(limitBuy(72_000, 100), ctxOf({ buying: cashMargin })))).toBeNull();
    expect(previewTone(checkOrder(limitBuy(72_000, 1), ctxOf({ buying: creditIneligible(null) })))).toBe("over");
    expect(previewTone(checkOrder(limitBuy(72_000, 1_000), ctxOf({ buying: null })))).toBeNull();
  });
});

function commandContext(ctx: OrderCheckContext): OrderCommandContext {
  return {
    code: "005930",
    symbolInfo: { code: "005930", name: "삼성전자", market: "KOSPI", kind: "stock", nxtEnabled: true } as never,
    currentAccount: { keyId: "k1", broker: "kiwoom", alias: "기본", ref: "acc1", tail: "12", state: "on", message: null } as never,
    accountText: "기본 ****-**12",
    orderVenue: "combined",
    capabilities: BROKERS.kiwoom.trading,
    funding: ctx.buying?.funding ?? "cash",
    mock: false,
    nxtNotTraded: ctx.nxtNotTraded,
    replayLocked: false,
    quantity: 0,
    keepLastEntry: false,
    capacity: { sellableQuantity: ctx.sellable, buying: ctx.buying },
    quotes: ctx.quotes,
    groups: new Map(),
    stopGroups: new Map(),
    openOrdersListedAt: 0,
  };
}

function recordingSink() {
  const sink: OrderCommandSink = {
    place: vi.fn(),
    modifyAll: vi.fn(),
    amendAll: vi.fn(),
    cancelOne: vi.fn(),
    cancelPrices: vi.fn(),
    say: vi.fn(),
    setConfirm: vi.fn(),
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
  return sink;
}

describe("게이지와 보내기는 같은 검사를 따른다", () => {
  it.each([
    { name: "현금 한도 안", entry: limitBuy(72_000, 100), ctx: ctxOf() },
    { name: "현금 한도 초과", entry: limitBuy(72_000, 200), ctx: ctxOf() },
    { name: "미수 한도 초과", entry: limitBuy(72_000, 299), ctx: ctxOf({ buying: cashMargin }) },
    { name: "현금+미수 미수 사용", entry: limitBuy(72_000, 200), ctx: ctxOf({ buying: cashMargin }) },
    { name: "신용 불가", entry: limitBuy(72_000, 1), ctx: ctxOf({ buying: creditIneligible("증거금 100% 종목은 신용 불가") }) },
    { name: "신용 한도 초과", entry: limitBuy(71_000, 29), ctx: ctxOf({ buying: creditReady(2_000_000) }) },
    { name: "NXT 미거래", entry: limitBuy(72_000, 1), ctx: ctxOf({ nxtNotTraded: true }) },
    { name: "매도가능 초과", entry: { side: "sell", orderType: "limit", price: 72_000, quantity: 150 }, ctx: ctxOf() },
    { name: "시장가 매수 상한가 기준", entry: { side: "buy", orderType: "market", price: null, quantity: 100 }, ctx: ctxOf({ buying: cashNoMargin }) },
    { name: "최유리 매수 매도1호가 기준", entry: { side: "buy", orderType: "best_limit", price: null, quantity: 119 }, ctx: ctxOf({ buying: cashNoMargin }) },
    { name: "시장가 매도", entry: { side: "sell", orderType: "market", price: null, quantity: 100 }, ctx: ctxOf() },
  ] as const)("$name", ({ entry, ctx }) => {
    const context = commandContext(ctx);
    const check = checkOrder(entry, checkContextOf(context));
    const sink = recordingSink();
    createOrderCommands(() => context, sink, () => false).placeTyped(entry);
    const said = vi.mocked(sink.say).mock.calls[0]?.[0] ?? null;

    expect(said?.text ?? null).toBe(check.block?.text ?? null);
    expect(sink.place).toHaveBeenCalledTimes(check.block === null ? 1 : 0);
    if (check.block === null) expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ quantity: entry.quantity, margin: check.margin }));
    if (check.block?.fix?.kind === "fit_quantity") {
      said?.action?.run();
      expect(sink.place).toHaveBeenCalledWith(expect.objectContaining({ quantity: check.block.fix.quantity }));
    }
  });
});
