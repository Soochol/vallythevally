import { expect, test, vi } from "vitest";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { cashMarginLimit } from "../../orders/order/funds";
import type { BuyingPower, Capacity } from "./orderRules";
import { createSpendableCash, MAX_TAKEN_HOLDS, orderableAfterHolds, type SpendableCash, TAKEN_HOLD_TTL_MS } from "./spendableCash";

const ORDERABLE = { cashAmount: 8_596_000 } as TradingOrderable;
const read = (cash: SpendableCash) => cash.read(() => Promise.resolve(ORDERABLE));

test("보내는 중인 매수는 그 계좌에서만 빠지고, 접수 뒤에 시작한 조회부터는 빼지 않는다", async () => {
  const cash = createSpendableCash(() => 1_000);
  const before = await read(cash);
  const hold = cash.hold("cmd-1", "kiwoom:1", 7_200_000);
  cash.hold("cmd-other", "kiwoom:2", 5_000_000);
  cash.hold("cmd-null", null, 300_000);
  for (const amount of [0, -100, Number.NaN]) cash.hold("cmd-nothing", "kiwoom:1", amount);
  const during = await read(cash);

  expect(cash.basisOf("kiwoom:1", before).held).toBe(7_200_000);
  expect(cash.basisOf("kiwoom:1", during).held).toBe(7_200_000);
  expect(cash.basisOf("kiwoom:2", before).held).toBe(5_000_000);
  expect(cash.basisOf(null, before).held).toBe(300_000);

  hold.taken();
  const after = await read(cash);
  expect(cash.basisOf("kiwoom:1", during).held).toBe(7_200_000);
  expect(cash.basisOf("kiwoom:1", after).held).toBe(0);
});

test("접수 전에 시작해 접수 뒤에 끝난 조회에는 아직 그 매수를 뺀다", async () => {
  const cash = createSpendableCash();
  const hold = cash.hold("cmd-1", "kiwoom:1", 1_000_000);
  let answer!: (orderable: TradingOrderable) => void;
  const reading = cash.read(() => new Promise((resolve) => { answer = resolve; }));
  hold.taken();
  answer(ORDERABLE);
  expect(cash.basisOf("kiwoom:1", await reading).held).toBe(1_000_000);
});

test("거절된 매수는 돌려주고 바뀐 때만 알린다", () => {
  const cash = createSpendableCash();
  const listener = vi.fn();
  const unsubscribe = cash.subscribe(listener);
  const hold = cash.hold("cmd-1", "kiwoom:1", 1_000_000);
  hold.returned();
  hold.returned();
  expect(cash.basisOf("kiwoom:1", undefined).held).toBe(0);
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
  cash.hold("cmd-2", "kiwoom:1", 1_000_000);
  expect(listener).toHaveBeenCalledTimes(2);
});

test("접수된 매수는 오래되거나 너무 많으면 버리고 보내는 중인 매수는 남긴다", () => {
  let clock = 10_000;
  const cash = createSpendableCash(() => clock);
  const held = () => cash.basisOf("kiwoom:1", undefined).held;
  cash.hold("in-flight", "kiwoom:1", 1);
  const old = cash.hold("old", "kiwoom:1", 1_000);
  old.taken();
  old.taken();
  expect(held()).toBe(1_001);

  clock += TAKEN_HOLD_TTL_MS + 1;
  for (let index = 0; index < MAX_TAKEN_HOLDS + 10; index += 1) cash.hold(`bulk-${index}`, "kiwoom:1", 10).taken();
  expect(held()).toBe(1 + MAX_TAKEN_HOLDS * 10);
});

const cashPower: BuyingPower = { funding: "cash", amount: 8_596_000, marginAmount: 21_495_000, cashAmount: 8_596_000, creditEligible: true, creditUnavailableReason: null };

test.each<[string, BuyingPower, number, Partial<BuyingPower>]>([
  ["현금", cashPower, 7_200_000, { amount: 1_396_000, cashAmount: 1_396_000 }],
  ["현금보다 큰 금액", cashPower, 20_000_000, { amount: 0, cashAmount: 0 }],
  ["현금+미수", { ...cashPower, funding: "cash_margin", amount: 21_495_000 }, 7_200_000, { amount: 21_495_000, cashAmount: 1_396_000 }],
  ["미수 불가인 현금+미수", { ...cashPower, funding: "cash_margin", marginAmount: null }, 7_200_000, { amount: 1_396_000, cashAmount: 1_396_000 }],
  ["신용", { ...cashPower, funding: "credit" }, 7_200_000, {}],
])("화면이 그려진 뒤 잡힌 현금만 지금 한도에서 더 뺀다: %s", (_name, buying, amount, changed) => {
  const cash = createSpendableCash();
  cash.hold("shown", "kiwoom:1", 500_000);
  const capacity: Capacity = { sellableQuantity: 0, buying, cashBuying: buying, cashBasis: cash.basisOf("kiwoom:1", undefined) };
  expect(cash.capacityNow(capacity)).toBe(capacity);
  cash.hold("later", "kiwoom:1", amount);
  expect(cash.capacityNow(capacity)).toEqual({ ...capacity, buying: { ...buying, ...changed }, cashBuying: { ...buying, ...changed } });
});

test("잡아 둔 현금은 현금 한도에서만 빼고 미수 가능 여부는 그대로 둔다", () => {
  expect(orderableAfterHolds(null, 1_000_000)).toBeNull();

  const kiwoomMargin: TradingOrderable = {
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
  expect(orderableAfterHolds(kiwoomMargin, 0)).toBe(kiwoomMargin);
  expect(orderableAfterHolds(kiwoomMargin, -500)).toBe(kiwoomMargin);

  const afterBuy = orderableAfterHolds(kiwoomMargin, 7_200_000)!;
  expect(afterBuy.cashAmount).toBe(1_396_000);
  expect(afterBuy.cashQuantity).toBe(19);
  expect(afterBuy.marginAmount).toBe(21_495_000);
  expect(afterBuy.marginQuantity).toBe(298);
  expect(afterBuy.amount).toBe(21_495_000);
  expect(afterBuy.quantity).toBe(298);
  expect(cashMarginLimit(afterBuy).marginAvailable).toBe(true);

  const kisNoMargin: TradingOrderable = {
    ...kiwoomMargin,
    accountRef: "kis:12345678",
    amount: 8_596_000,
    quantity: 119,
    marginAmount: 8_596_000,
    marginQuantity: 119,
    accountRate: null,
    appliedRate: null,
  };
  expect(cashMarginLimit(kisNoMargin).marginAvailable).toBe(false);
  const kisDeducted = orderableAfterHolds(kisNoMargin, 7_200_000)!;
  expect(kisDeducted.cashAmount).toBe(1_396_000);
  expect(kisDeducted.cashQuantity).toBe(19);
  expect(kisDeducted.marginAmount).toBe(1_396_000);
  expect(kisDeducted.marginQuantity).toBe(19);
  expect(kisDeducted.amount).toBe(1_396_000);
  expect(kisDeducted.quantity).toBe(19);
  expect(cashMarginLimit(kisDeducted).marginAvailable).toBe(false);

  const nullMargin: TradingOrderable = {
    ...kiwoomMargin,
    amount: 8_596_000,
    quantity: 119,
    marginAmount: null,
    marginQuantity: null,
    accountRate: null,
    appliedRate: 100,
  };
  const nullMarginDeducted = orderableAfterHolds(nullMargin, 9_000_000)!;
  expect(nullMarginDeducted.cashAmount).toBe(0);
  expect(nullMarginDeducted.cashQuantity).toBe(0);
  expect(nullMarginDeducted.marginAmount).toBeNull();
  expect(nullMarginDeducted.marginQuantity).toBeNull();
  expect(nullMarginDeducted.amount).toBe(0);
  expect(nullMarginDeducted.quantity).toBe(0);
});
