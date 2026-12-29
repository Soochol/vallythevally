// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { TooltipHost } from "../overlay/Tooltip";
import { BuyableChip, HoldingSummary } from "./HoldingSummary";
import type { HoldingView } from "./holdingSummary";

resetDomAfterEach();

afterEach(() => {
  vi.useRealTimers();
});

const NOW: TradingHolding = { code: "005930", name: "삼성전자", quantity: 20, sellableQuantity: 20, averagePrice: 65_000, currentPrice: 70_000, evaluationProfit: 100_000, profitRateCenti: 769 };

function show(view: HoldingView, onFill = vi.fn()) {
  const props = { holding: NOW, sellOrdered: 0, unit: "won" as const, onUnit: vi.fn(), onFill };
  const chip = { account: null, accountText: "", balance: null, orderable: null, funding: "cash" as const, credit: { kind: "loading" as const }, buyableProblem: null };
  const both = (shown: HoldingView) => (
    <>
      <TooltipHost />
      <HoldingSummary {...props} view={shown} />
      <BuyableChip {...chip} view={shown} />
    </>
  );
  const view$ = render(both(view));
  return { onFill, rerender: (next: HoldingView) => view$.rerender(both(next)) };
}

const text = (testId: string) => screen.getByTestId(testId).textContent;

test("복기 중에는 수량·평단·평가손익이 당시 값이고 당시 표시가 붙으며 지금 표시는 매수 가능 칩 쪽에 남는다", () => {
  show({ kind: "then", holding: { kind: "known", position: { quantity: 5, averagePrice: 190_000 } }, price: 190_400, fills: null });
  expect(text("summary-quantity")).toBe("수량5주");
  expect(text("summary-average")).toBe("평단190,000");
  expect(text("summary-profit")).toBe("+2,000원");
  expect(screen.queryByTestId("summary-then-fills")).toBeNull();
  const badge = screen.getByTestId("summary-then-badge");
  expect([badge.textContent, badge.getAttribute("title")]).toEqual(["당시", "복기 시각의 값"]);
  const now = screen.getByTestId("summary-now-badge");
  expect(now.textContent).toBe("지금");
  expect(screen.getByTestId("summary-buyable").contains(now)).toBe(true);
});

test("당시 줄에 당일 누적 체결 요약이 방향별 수량과 건수로 보이고 체결이 없거나 실시간이면 숨는다", () => {
  const { rerender } = show({
    kind: "then",
    holding: { kind: "known", position: null },
    price: 190_400,
    fills: { buy: { quantity: 0, count: 0 }, sell: { quantity: 469, count: 9 }, note: null },
  });
  const fills = screen.getByTestId("summary-then-fills");
  expect(fills.textContent).toBe("체결매도 469주 · 9건");
  expect(fills.getAttribute("title")).toBe("당일 누적 체결 · 매도 469주 · 9건");
  expect(screen.queryByTestId("summary-then-fills-buy")).toBeNull();
  const sell = screen.getByTestId("summary-then-fills-sell");
  expect([sell.textContent, sell.getAttribute("data-tone")]).toEqual(["매도 469주 · 9건", "down"]);

  rerender({
    kind: "then",
    holding: { kind: "unknown", reason: "history_cut" },
    price: 190_400,
    fills: { buy: { quantity: 10, count: 2 }, sell: { quantity: 4, count: 1 }, note: "주문 시각 기준" },
  });
  expect(screen.getByTestId("summary-then-fills").getAttribute("title")).toBe("당일 누적 체결 · 매수 10주 · 2건 / 매도 4주 · 1건 · 주문 시각 기준");
  expect([text("summary-then-fills-buy"), screen.getByTestId("summary-then-fills-buy").getAttribute("data-tone")]).toEqual(["매수 10주 · 2건", "up"]);
  expect([text("summary-then-fills-sell"), screen.getByTestId("summary-then-fills-sell").getAttribute("data-tone")]).toEqual(["매도 4주 · 1건", "down"]);

  rerender({ kind: "now_during_replay" });
  expect(screen.queryByTestId("summary-then-fills")).toBeNull();

  rerender({ kind: "live" });
  expect(screen.queryByTestId("summary-then-fills")).toBeNull();
});

test("당시 보유 수량을 누르면 지금 매도 가능 수량으로 주문 수량을 채우지 않는다", () => {
  const { onFill } = show({ kind: "then", holding: { kind: "known", position: { quantity: 5, averagePrice: 190_000 } }, price: 190_400, fills: null });
  const quantity = screen.getByTestId("summary-quantity") as HTMLButtonElement;
  expect(quantity.disabled).toBe(true);
  fireEvent.click(quantity);
  expect(onFill).not.toHaveBeenCalled();
});

test("체결 이력을 받는 중이면 값은 줄표이고 title에 받는 중임을 적으며 호버 툴팁은 열리지 않는다", () => {
  installDomShims();
  vi.useFakeTimers();
  show({ kind: "then", holding: { kind: "loading" }, price: 190_400, fills: null });
  const qty = screen.getByTestId("summary-quantity");
  expect(text("summary-quantity")).toBe("수량-");
  expect(qty.getAttribute("title")).toBe("체결 이력을 받는 중");
  expect(qty.hasAttribute("data-hover-tooltip")).toBe(false);
  expect(screen.getByTestId("summary-average").getAttribute("title")).toBe("체결 이력을 받는 중");
  expect(screen.getByTestId("summary-profit").getAttribute("title")).toBe("체결 이력을 받는 중");
  expect(text("summary-profit")).toBe("-");
  fireEvent.pointerOver(qty);
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("당시 보유가 있으면 비활성 수량 칸에 400ms 호버 시 당시 매입금액 풍선이 뜨고 로딩·알 수 없음 전환 시 닫힌다", async () => {
  installDomShims();
  vi.useFakeTimers();
  const { rerender } = show({ kind: "then", holding: { kind: "known", position: { quantity: 5, averagePrice: 190_000 } }, price: 190_400, fills: null });
  const qty = screen.getByTestId("summary-quantity");
  expect(qty.hasAttribute("data-hover-tooltip")).toBe(true);
  expect(qty.getAttribute("title")).toBe("950,000원");
  expect(screen.getByTestId("summary-average").hasAttribute("title")).toBe(false);
  expect(screen.getByTestId("summary-profit").hasAttribute("title")).toBe(false);

  fireEvent.pointerOver(qty);
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(screen.getByRole("tooltip").textContent).toBe("950,000원");

  rerender({ kind: "then", holding: { kind: "loading" }, price: 190_400, fills: null });
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.pointerOut(qty, { relatedTarget: document.body });
  rerender({ kind: "then", holding: { kind: "known", position: { quantity: 5, averagePrice: 190_000 } }, price: 190_400, fills: null });
  fireEvent.pointerOver(qty);
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(screen.getByRole("tooltip").textContent).toBe("950,000원");

  rerender({ kind: "then", holding: { kind: "unknown", reason: "history_cut" }, price: 190_400, fills: null });
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("당시 평단가를 확정할 수 없으면 값 대신 알 수 없음 문구를 보이고 title에 이유를 적는다", () => {
  show({ kind: "then", holding: { kind: "unknown", reason: "history_cut" }, price: 190_400, fills: null });
  const unknown = screen.getByTestId("summary-then-unknown");
  expect(unknown.textContent).toBe("당시 평단가를 알 수 없음");
  expect(unknown.getAttribute("title")).toContain("체결 이력");
  expect(screen.queryByTestId("summary-quantity")).toBeNull();
  expect(screen.queryByTestId("summary-average")).toBeNull();
  expect(text("summary-then-badge")).toBe("당시");
});

test("그 시각에 보유가 없으면 줄표이고 호버 풍선이 뜨지 않는다", () => {
  installDomShims();
  vi.useFakeTimers();
  show({ kind: "then", holding: { kind: "known", position: null }, price: 190_400, fills: null });
  const qty = screen.getByTestId("summary-quantity");
  expect(text("summary-quantity")).toBe("수량-");
  expect(text("summary-average")).toBe("평단-");
  expect(qty.hasAttribute("data-hover-tooltip")).toBe(false);
  expect(qty.hasAttribute("title")).toBe(false);
  fireEvent.pointerOver(qty);
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("복기가 켜졌지만 실시간을 보면 지금 값과 지금 표시이고 복기를 끄면 표시가 사라진다", () => {
  const { rerender } = show({ kind: "now_during_replay" });
  expect(text("summary-quantity")).toBe("수량20주");
  expect(text("summary-average")).toBe("평단65,000");
  expect(screen.queryByTestId("summary-then-badge")).toBeNull();
  const now = screen.getByTestId("summary-now-badge");
  expect(screen.getByTestId("summary-buyable").contains(now)).toBe(false);
  rerender({ kind: "live" });
  expect(screen.queryByTestId("summary-now-badge")).toBeNull();
  expect(text("summary-quantity")).toBe("수량20주");
});

test("복기에서 지금으로 돌아오면 당시 값이 지금 계좌 값으로 바뀌고 매도 가능 수량 채우기가 다시 된다", () => {
  const { rerender, onFill } = show({ kind: "then", holding: { kind: "known", position: { quantity: 5, averagePrice: 190_000 } }, price: 190_400, fills: null });
  expect(text("summary-quantity")).toBe("수량5주");
  rerender({ kind: "live" });
  expect(text("summary-quantity")).toBe("수량20주");
  expect(screen.queryByTestId("summary-then-badge")).toBeNull();
  expect(screen.queryByTestId("summary-now-badge")).toBeNull();
  fireEvent.click(within(screen.getByTestId("order-summary")).getByTestId("summary-quantity"));
  expect(onFill).toHaveBeenCalledWith("20");
});

test("이름을 툴팁으로 옮긴 보유 줄은 값만 보이고 올리면 이름이 뜬다", () => {
  installDomShims();
  vi.useFakeTimers();
  render(<><TooltipHost /><HoldingSummary holding={NOW} sellOrdered={0} unit="won" onUnit={vi.fn()} onFill={vi.fn()} labels="tooltip" quantityNow={20} /></>);
  expect([text("summary-quantity"), text("summary-average"), text("summary-profit")]).toEqual(["20주", "65,000", "+100,000원"]);
  for (const [testId, name] of [["summary-quantity", "보유수량 · 1,300,000원"], ["summary-average", "평균단가"], ["summary-profit", "평가손익"]] as const) {
    fireEvent.pointerOver(screen.getByTestId(testId));
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByRole("tooltip").textContent).toBe(name);
    fireEvent.pointerOut(screen.getByTestId(testId), { relatedTarget: document.body });
  }
});

test("보유가 0주면 보유 없음이고 잔고를 받기 전이거나 다른 주문 구분으로 들고 있으면 줄표다", () => {
  const row = (quantityNow: number | null) => <HoldingSummary holding={null} sellOrdered={0} unit="won" onUnit={vi.fn()} onFill={vi.fn()} labels="tooltip" quantityNow={quantityNow} />;
  const { rerender } = render(row(null));
  for (const notNone of [null, 100]) {
    rerender(row(notNone));
    expect(screen.queryByTestId("summary-none")).toBeNull();
    expect(text("summary-quantity")).toBe("-");
  }
  rerender(row(0));
  expect(text("summary-none")).toBe("보유 없음");
  expect(screen.queryByTestId("summary-quantity")).toBeNull();
});
