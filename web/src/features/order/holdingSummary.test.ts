import { describe, expect, it } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import { atLivePrice, atWatchQuote, averageRowPrice, costTitle, etfOrEtnAfterHoursText, formatFillTime, holdingOf, isEtfOrEtnAfterHours, liveWatchQuote, profitDisplay, profitText, sellableFill, sellOrderQuantity, sellQuantityAtPrice, shortBuyableText, shortProfitText, toggledUnit } from "./holdingSummary";
import { sellableQuantity } from "./orderCheck";
import { groupOpenOrders, groupWithPending } from "./orderRules";
import type { PendingWrite } from "./pendingWrites";

const HOLDING: TradingHolding = { code: "005930", name: "삼성전자", quantity: 120, sellableQuantity: 100, averagePrice: 70_050, currentPrice: 70_000, evaluationProfit: -6_000, profitRateCenti: -71 };

describe("좁은 창의 주문 가능 금액", () => {
  it.each([
    [0, "0원"],
    [9_999, "9,999원"],
    [8_596_000, "859만"],
    [99_999_999, "9,999만"],
    [123_999_999, "1.23억"],
    [500_000_000, "5억"],
    [123_450_000_000, "1,234.5억"],
  ])("%d원은 올림 없이 %s으로 줄인다", (won, text) => {
    expect(shortBuyableText(won)).toBe(text);
  });
});

describe("평가손익", () => {
  it.each([
    [0, "0원"],
    [9_999, "+9,999원"],
    [97_800, "+9.7만"],
    [-1_234_567, "−123.4만"],
    [250_000_000, "+2.5억"],
  ])("좁은 창에서 %d원은 올림 없이 %s으로 줄인다", (won, text) => {
    expect(shortProfitText(won)).toBe(text);
  });

  it("원과 % 사이를 전환한다", () => {
    expect(profitText(HOLDING, "won")).toBe("−6,000원");
    expect(profitText(HOLDING, "percent")).toBe("−0.71%");
    expect(toggledUnit("won")).toBe("percent");
    expect(toggledUnit("percent")).toBe("won");
  });

  it("보유가 없거나 수익률이 없으면 줄표다", () => {
    expect(profitText(null, "won")).toBe("-");
    expect(profitText({ ...HOLDING, profitRateCenti: null }, "percent")).toBe("-");
  });

  it("이익은 + 부호가 붙는다", () => {
    expect(profitText({ ...HOLDING, evaluationProfit: 3_000, profitRateCenti: 150 }, "won")).toBe("+3,000원");
    expect(profitText({ ...HOLDING, profitRateCenti: 150 }, "percent")).toBe("+1.50%");
  });

  it("표시값과 반대 단위 예약값을 짝지어 돌려준다", () => {
    expect(profitDisplay(HOLDING, "won")).toEqual({ current: "−6,000원", alternate: "−0.71%" });
    expect(profitDisplay(HOLDING, "percent")).toEqual({ current: "−0.71%", alternate: "−6,000원" });
    expect(profitDisplay(null, "won")).toEqual({ current: "-", alternate: "-" });
  });
});

describe("매입수량 툴팁", () => {
  it("평단가 × 매입수량을 매입금액으로 보인다", () => {
    expect(costTitle({ ...HOLDING, averagePrice: 70_040 })).toBe("8,404,800원");
  });

  it("보유가 없으면 툴팁이 없다", () => {
    expect(costTitle(null)).toBeUndefined();
  });
});

describe("매입수량 누르기", () => {
  it("매도 주문이 없으면 매도 가능 수량을 채운다", () => {
    expect(sellableFill(HOLDING, 0)).toBe("100");
  });

  it("매입수량에서 매도 주문 잔량을 뺀 만큼을 채운다", () => {
    expect(sellableFill({ ...HOLDING, quantity: 120, sellableQuantity: 120 }, 50)).toBe("70");
    expect(sellableQuantity({ ...HOLDING, quantity: 120, sellableQuantity: 120 }, 50)).toBe(70);
  });

  it("매도 가능 수량이 더 작으면 그 값을 채운다", () => {
    expect(sellableFill({ ...HOLDING, quantity: 120, sellableQuantity: 60 }, 50)).toBe("60");
  });

  it("남은 수량이 0 이하이거나 매도 가능 수량이 없으면 채우지 않는다", () => {
    expect(sellableFill(HOLDING, 120)).toBeNull();
    expect(sellableFill(HOLDING, 150)).toBeNull();
    expect(sellableFill({ ...HOLDING, sellableQuantity: 0 }, 0)).toBeNull();
    expect(sellableFill(null, 0)).toBeNull();
  });

  it("매도 주문 잔량은 접수된 매도 주문의 합이고 매수는 세지 않는다", () => {
    const order = (orderNo: string, side: "buy" | "sell", price: number, openQuantity: number) => ({ orderNo, code: "005930", name: "삼성전자", side, quantity: openQuantity, price, openQuantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx" as const, credit: false });
    const groups = groupOpenOrders([order("1", "sell", 71_000, 30), order("2", "sell", 72_000, 20), order("3", "buy", 69_000, 40)], "005930");
    expect(sellOrderQuantity(groups, [], "005930", 0)).toBe(50);
    expect(sellOrderQuantity(new Map(), [], "005930", 0)).toBe(0);
  });

  const sellOrder = (orderNo: string, quantity: number, price = 71_000) => ({ orderNo, code: "005930", name: "삼성전자", side: "sell" as const, quantity, price, openQuantity: quantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx" as const, credit: false });
  const sending = (key: string, price: number, quantity: number, listedWhenIn: number, code = "005930", side: "buy" | "sell" = "sell"): PendingWrite => ({ kind: "sending", code, since: 10, key, side, price, quantity, listedWhenIn });
  const ordered = (orders: ReturnType<typeof sellOrder>[], writes: PendingWrite[], listedAt = 20) => sellOrderQuantity(groupWithPending(orders, writes, "005930"), writes, "005930", listedAt);

  it("접수된 매도와 같은 가격으로 보내는 중인 매도도 더하고 다른 종목·매수 쓰기는 세지 않는다", () => {
    const writes = [sending("a", 71_000, 30, 80), sending("b", 71_000, 5, 85), sending("c", 71_000, 99, 149, "000660"), sending("d", 71_000, 7, 0, "005930", "buy")];
    expect(ordered([sellOrder("1", 50)], writes)).toBe(85);
  });

  it("보내는 중 매도가 목록에 아직 없으면 목록을 다시 읽어도 남은 수량에서 빠지지 않는다", () => {
    const writes = [sending("a", 71_000, 30, 80)];
    const sellOrdered = ordered([sellOrder("1", 50)], writes);
    expect(sellOrdered).toBe(80);
    expect(sellableQuantity({ ...HOLDING, quantity: 120, sellableQuantity: 120 }, sellOrdered)).toBe(40);
  });

  it("다시 읽은 목록에 보내는 중 매도가 이미 들어 있으면 두 번 세지 않는다", () => {
    const writes = [sending("a", 71_000, 30, 80)];
    const sellOrdered = ordered([sellOrder("1", 50), sellOrder("2", 30)], writes);
    expect(sellOrdered).toBe(80);
    expect(sellableQuantity({ ...HOLDING, quantity: 120, sellableQuantity: 120 }, sellOrdered)).toBe(40);
  });

  it("보내던 매도가 거절·실패로 끝나면 남은 수량이 돌아온다", () => {
    const sellOrdered = ordered([sellOrder("1", 50)], []);
    expect(sellableQuantity({ ...HOLDING, quantity: 120, sellableQuantity: 120 }, sellOrdered)).toBe(70);
  });

  it("같은 가격에 보내는 중 매도가 둘이면 목록에 든 만큼만 덜고 나머지를 더한다", () => {
    const writes = [sending("a", 71_000, 30, 80), sending("b", 71_000, 20, 100)];
    expect(ordered([sellOrder("1", 50)], writes)).toBe(100);
    expect(ordered([sellOrder("1", 50), sellOrder("2", 30)], writes)).toBe(100);
    expect(ordered([sellOrder("1", 50), sellOrder("2", 30), sellOrder("3", 20)], writes)).toBe(100);
  });

  it("새 보내는 중 매도의 목록 기준은 이미 보내는 중인 매도를 포함한다", () => {
    const writes = [sending("a", 71_000, 30, 80)];
    const groups = groupWithPending([sellOrder("1", 50)], writes, "005930");
    expect(sellQuantityAtPrice(groups, writes, "005930", 71_000, 20)).toBe(80);
    expect(sellQuantityAtPrice(groups, writes, "005930", 72_000, 20)).toBe(0);
    const listed = groupWithPending([sellOrder("1", 50), sellOrder("2", 30)], writes, "005930");
    expect(sellQuantityAtPrice(listed, writes, "005930", 71_000, 20)).toBe(80);
  });

  it("현금·신용 구분 필터가 켜져도 새 가격으로 보내는 중인 같은 구분 매도를 빼먹지 않고 다른 구분은 섞지 않는다", () => {
    const cashSending: PendingWrite = { kind: "sending", code: "005930", since: 10, key: "cash", side: "sell", price: 70_900, quantity: 10, listedWhenIn: 10, credit: false };
    const creditSending: PendingWrite = { kind: "sending", code: "005930", since: 10, key: "credit", side: "sell", price: 71_200, quantity: 15, listedWhenIn: 15, credit: true };
    const creditOpen = { ...sellOrder("2", 25, 71_100), credit: true };
    const orders = [sellOrder("1", 50, 70_800), creditOpen];
    const writes = [cashSending, creditSending];
    const groups = groupWithPending(orders, writes, "005930");
    expect(sellOrderQuantity(groups, writes, "005930", 20, false)).toBe(60);
    expect(sellOrderQuantity(groups, writes, "005930", 20, true)).toBe(40);
  });

  it("보내는 중 매도보다 먼저 읽은 목록은 수량이 기준에 닿아도 그 매도가 든 것으로 보지 않는다", () => {
    const writes = [sending("a", 71_000, 30, 80)];
    expect(ordered([sellOrder("1", 50), sellOrder("2", 30)], writes, 5)).toBe(110);
    expect(ordered([sellOrder("1", 50), sellOrder("2", 30)], writes, 9)).toBe(110);
    expect(ordered([sellOrder("1", 50), sellOrder("2", 30)], writes, 10)).toBe(80);
  });

  it("접수된 묶음이 없는 가격의 보내는 중 매도는 묶음이 이미 더해 두 번 세지 않는다", () => {
    const writes = [sending("a", 72_000, 30, 30), sending("b", 72_000, 5, 35)];
    expect(ordered([], writes)).toBe(35);
    expect(sellQuantityAtPrice(groupWithPending([], writes, "005930"), writes, "005930", 72_000, 20)).toBe(35);
  });

  it("현재 종목의 보유만 고른다", () => {
    expect(holdingOf([HOLDING], "000660")).toBeNull();
    expect(holdingOf([HOLDING], "005930")).toBe(HOLDING);
    expect(holdingOf([{ ...HOLDING, quantity: 0 }], "005930")).toBeNull();
  });
});

describe("평단가 점", () => {
  it("호가 단위에 맞춘 평단가의 행에 찍고 그 행이 없으면 옆 행으로 옮기지 않는다", () => {
    expect(averageRowPrice([70_200, 70_100, 70_000, null], 70_040, "stock")).toBe(70_000);
    expect(averageRowPrice([70_200, 70_100, 69_900, null], 70_040, "stock")).toBeNull();
    expect(averageRowPrice([70_200, 70_100, 70_000], 80_000, "stock")).toBeNull();
    expect(averageRowPrice([70_100], null, "stock")).toBeNull();
  });

  it("ETF는 ETF 호가 단위로 맞춘다", () => {
    expect(averageRowPrice([70_045, 70_040, 70_035], 70_041, "etf")).toBe(70_040);
    expect(averageRowPrice([70_045, 70_035], 70_041, "etf")).toBeNull();
  });
});

describe("ETF·ETN 장 시간", () => {
  const kst = (iso: string) => Math.floor(Date.parse(`${iso}+09:00`) / 1000);
  const COMMON = { kind: "common", nxtEnabled: false } as const;
  const ETF = { kind: "etf", nxtEnabled: false } as const;
  it("보통주는 수요일 19:50에도 해당하지 않는다", () => {
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T19:50:00"), COMMON)).toBe(false);
  });
  it("수요일 16:30 NXT 미거래 ETF는 해당하고 15:29와 20:00에는 해당하지 않는다", () => {
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T16:30:00"), ETF)).toBe(true);
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T15:29:00"), ETF)).toBe(false);
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T20:00:00"), ETF)).toBe(false);
  });
  it("NXT 거래 ETF는 해당하지 않는다", () => {
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T16:30:00"), { kind: "etf", nxtEnabled: true })).toBe(false);
  });
  it("종목 정보가 없으면 해당하지 않는다", () => {
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T16:30:00"), null)).toBe(false);
  });
  it("NXT 미거래 ETN은 수요일 16:30에 해당하고 15:29와 20:00에는 해당하지 않는다", () => {
    const etn = { kind: "etn", nxtEnabled: false } as const;
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T16:30:00"), etn)).toBe(true);
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T15:29:00"), etn)).toBe(false);
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T20:00:00"), etn)).toBe(false);
  });
  it("NXT 거래 ETN과 인프라투자금융·뮤추얼펀드는 16:30에 해당하지 않는다", () => {
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T16:30:00"), { kind: "etn", nxtEnabled: true })).toBe(false);
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T16:30:00"), { kind: "infrastructure", nxtEnabled: false })).toBe(false);
    expect(isEtfOrEtnAfterHours(kst("2026-11-18T16:30:00"), { kind: "mutualFund", nxtEnabled: false })).toBe(false);
  });
  it("개장 지연일(수능 10:00~16:30)은 15:30~16:29에 차단하지 않고 16:30부터 차단하며 안내 문구도 16:30을 따른다", () => {
    const csat = { openMinute: 600, closeMinute: 990 };
    const etf = { kind: "etf", nxtEnabled: false } as const;
    expect(isEtfOrEtnAfterHours(kst("2026-11-19T15:30:00"), etf, csat)).toBe(false);
    expect(isEtfOrEtnAfterHours(kst("2026-11-19T16:29:59"), etf, csat)).toBe(false);
    expect(isEtfOrEtnAfterHours(kst("2026-11-19T16:30:00"), etf, csat)).toBe(true);
    expect(etfOrEtnAfterHoursText(csat)).toBe("ETF·ETN은 16:30 뒤 거래되지 않습니다");
  });
});

describe("체결 시각", () => {
  it("여섯 자리를 시:분:초로 쓴다", () => {
    expect(formatFillTime("093015")).toBe("09:30:15");
    expect(formatFillTime("09:30")).toBe("09:30");
  });
});

describe("매입금액이 0인 보유의 실시간 평가손익", () => {
  it("수익률은 키움 값 그대로 두고 평가손익만 맞춘다", () => {
    const free: TradingHolding = { ...HOLDING, averagePrice: 0, profitRateCenti: 0 };
    const live = atLivePrice(free, 70_500);
    expect(live).toEqual({ ...free, currentPrice: 70_500, evaluationProfit: free.evaluationProfit + 500 * 120, profitRateCenti: 0 });
    expect(profitText(live, "percent")).toBe("0.00%");
  });
});

describe("실시간 시세로 보유 줄 맞추기", () => {
  const quote = (price: number): Quote => ({ symbol: "005930", price, change: 0, changeRate: 0, volume: 1, t: 1_000, source: "realtime", venue: "combined" });

  it("살아 있는 실시간 시세가 있으면 현재가 차이만큼 평가손익을 맞춘다", () => {
    const live = atWatchQuote(HOLDING, { quote: quote(70_500), limited: false, stale: false });
    expect(live.evaluationProfit).toBe(54_000);
    expect(live.currentPrice).toBe(70_500);
  });

  it("예상체결가 시세이면 마지막 체결가로 맞추고 마지막 체결가를 모르면 잔고 값을 그대로 돌려준다", () => {
    const expected: Quote = { ...quote(72_000), source: "expected" };
    const lastTrade = quote(70_500);
    const traded = atWatchQuote(HOLDING, { quote: lastTrade, limited: false, stale: false });
    expect(atWatchQuote(HOLDING, { quote: expected, limited: false, stale: false, lastTrade })).toEqual(traded);
    expect(liveWatchQuote({ quote: expected, limited: false, stale: false, lastTrade })).toBe(lastTrade);
    expect(atWatchQuote(HOLDING, { quote: expected, limited: false, stale: true, lastTrade })).toBe(HOLDING);
    expect(atWatchQuote(HOLDING, { quote: expected, limited: false, stale: false })).toBe(HOLDING);
  });

  it("시세가 없거나 제한됐거나 옛 시세이면 잔고 값을 그대로 돌려준다", () => {
    expect(atWatchQuote(HOLDING, { quote: undefined, limited: false, stale: false })).toBe(HOLDING);
    expect(atWatchQuote(HOLDING, { quote: quote(70_500), limited: true, stale: true })).toBe(HOLDING);
    expect(atWatchQuote(HOLDING, { quote: quote(70_500), limited: false, stale: true })).toBe(HOLDING);
  });

  it("시세가 잔고 현재가와 같으면 같은 객체를 돌려준다", () => {
    expect(atWatchQuote(HOLDING, { quote: quote(HOLDING.currentPrice), limited: false, stale: false })).toBe(HOLDING);
  });
});
