// @vitest-environment happy-dom
import { render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { resetDomAfterEach } from "../../test/domSetup";
import { openOrderPriceText } from "./orderRules";
import { TradeRow, TradeSummary } from "./TradeList";
import { openOrderAmount, tradeTotals } from "./tradeTotals";

resetDomAfterEach();

const order = (patch: Partial<TradingOpenOrder>): TradingOpenOrder => ({
  orderNo: "0000001",
  code: "005930",
  name: "삼성전자",
  side: "buy",
  quantity: 10,
  openQuantity: 10,
  price: 70_000,
  status: "접수",
  orderedAt: "093015",
  originalOrderNo: null,
  venue: "krx",
  credit: false,
  ...patch,
});

const showRow = (shown: TradingOpenOrder) => {
  render(
    <ul>
      <TradeRow
        testId="row"
        code={shown.code}
        name={shown.name}
        side={shown.side}
        sideText="매수"
        time={shown.orderedAt}
        quantity={shown.openQuantity}
        orderedQuantity={shown.quantity}
        priceText={openOrderPriceText(shown, String)}
        amount={openOrderAmount(shown)}
        current={false}
        compact
        goTo={vi.fn()}
      />
    </ul>,
  );
  return screen.getByTestId("row");
};

test("합계는 남은 수량으로 셈한 매수·매도 금액의 합이고 매수·매도마다 건수와 금액을 보인다", () => {
  const orders = [order({}), order({ openQuantity: 4, price: 71_000 }), order({ side: "sell", openQuantity: 3, price: 80_000 })];
  const totals = tradeTotals(orders, openOrderAmount);
  expect(totals).toEqual({ amount: 1_224_000, buy: { count: 2, amount: 984_000 }, sell: { count: 1, amount: 240_000 } });
  const { container } = render(<TradeSummary totals={totals} />);
  expect(screen.getByTestId("trade-total").textContent).toBe("1,224,000원");
  expect(screen.getByTestId("trade-total-buy").textContent).toBe("매수 2건 984,000원");
  expect(screen.getByTestId("trade-total-sell").textContent).toBe("매도 1건 240,000원");
  expect([...container.querySelectorAll<HTMLElement>(".od-side-bar i")].map((bar) => [bar.dataset.side, bar.style.flexGrow])).toEqual([["buy", "984000"], ["sell", "240000"]]);
});

test("시간외 주문은 합계 금액에서 빠지고 줄 금액이 -다", () => {
  const afterHours = order({ price: 0, afterHours: "post" });
  expect(tradeTotals([order({}), afterHours], openOrderAmount)).toEqual({ amount: 700_000, buy: { count: 2, amount: 700_000 }, sell: { count: 0, amount: 0 } });
  const row = showRow(afterHours);
  expect(row.querySelector(".od-t-price b")!.textContent).toBe("종가");
  expect(row.querySelector(".od-t-amount")!.textContent).toBe("-");
});

test("시간외 주문만 있으면 합계는 -이고 비율 막대가 없다", () => {
  const { container } = render(<TradeSummary totals={tradeTotals([order({ price: 0, afterHours: "post" })], openOrderAmount)} />);
  expect(screen.getByTestId("trade-total").textContent).toBe("-");
  expect(container.querySelector(".od-side-bar")).toBeNull();
});

test("가격이 정해지지 않은 시장가 주문은 합계 금액에서 빠지고 줄 금액이 -다", () => {
  const market = order({ price: 0 });
  expect(tradeTotals([order({}), market], openOrderAmount)).toEqual({ amount: 700_000, buy: { count: 2, amount: 700_000 }, sell: { count: 0, amount: 0 } });
  expect(tradeTotals([market], openOrderAmount).amount).toBeNull();
  expect(showRow(market).querySelector(".od-t-amount")!.textContent).toBe("-");
});

test("일부 체결된 주문은 남은 수량과 전체 수량, 체결 진행 막대를 보인다", () => {
  const row = showRow(order({ quantity: 60, openQuantity: 42 }));
  expect(row.querySelector(".od-t-quantity b")!.textContent).toBe("42 / 60주");
  expect(row.querySelector(".od-t-narrow-quantity")!.textContent).toBe("42 / 60주");
  const progress = within(row).getByRole("img", { name: "18주 체결" });
  expect((progress.firstElementChild as HTMLElement).style.width).toBe("30%");
});

test("체결이 없는 주문은 진행 막대가 없다", () => {
  const row = showRow(order({}));
  expect(row.querySelector(".od-t-quantity b")!.textContent).toBe("10주");
  expect(within(row).queryByRole("img")).toBeNull();
});
