// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { RECONNECT_DELAYS_S } from "../../feed/marketSocket";
import type { ClientMessage } from "../../api/generated/ClientMessage";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { ORDER_REFRESH_SPACING_MS } from "./orderRefresh";
import { OrderWindow } from "./OrderWindow";
import { ACCOUNT, BASE, CODE, SETTINGS_CHART, setupOrderEnv } from "./orderTestHarness";

const SAMSUNG: TradingHolding = { code: CODE, name: "삼성전자", quantity: 120, sellableQuantity: 120, averagePrice: 70_040, currentPrice: BASE, evaluationProfit: -4_800, profitRateCenti: -57 };
const HYNIX: TradingHolding = { code: "000660", name: "SK하이닉스", quantity: 10, sellableQuantity: 10, averagePrice: 180_000, currentPrice: 180_000, evaluationProfit: 0, profitRateCenti: 0 };
const NAVER_CREDIT: TradingHolding = { code: "035420", name: "NAVER", quantity: 5, sellableQuantity: 5, averagePrice: 200_000, currentPrice: 200_000, evaluationProfit: 0, profitRateCenti: 0 };

const lastWatch = (sent: readonly ClientMessage[]) =>
  sent.filter((m): m is Extract<ClientMessage, { type: "watch" }> => m.type === "watch").at(-1)?.symbols;

beforeAll(async () => {
  const env = setupOrderEnv({ holdings: [SAMSUNG] });
  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(env.balanceCalls()).toBeGreaterThanOrEqual(1), { timeout: 8_000 });
  cleanup();
  client.clear();
  marketSocket.stop();
});

afterEach(() => {
  vi.useRealTimers();
  marketSocket.stop();
});

resetDomAfterEach();

test("보유종목은 실시간 구독되고 신용 종목은 제외되며 예상체결가는 손익에 반영하지 않는다", async () => {
  useWatchlistStore.setState({ revision: 1, lists: [{ id: "L", name: "기본", symbols: ["035420"], groups: [] }] });
  const env = setupOrderEnv({ holdings: [SAMSUNG, HYNIX], creditHoldings: [NAVER_CREDIT] });
  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);

  await waitFor(() => expect(lastWatch(env.socket.sent)).toEqual([CODE, "000660"]));
  expect(lastWatch(env.socket.sent)).not.toContain("035420");

  const tab = screen.getByTestId("account-tab-holdings");
  expect(tab.getAttribute("aria-label")).toBe("보유종목 2");
  expect(screen.queryByTestId("account-total-profit")).toBeNull();

  fireEvent.click(tab);
  expect(await screen.findAllByTestId("account-holding")).toHaveLength(2);

  await act(async () => {
    env.socket.emit({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "000660", price: 185_000, change: 5_000, changeRate: 2.86, volume: 100, t: 100, source: "realtime", venue: "combined" }],
    });
  });
  const hynixRow = screen.getAllByTestId("account-holding").find((el) => el.textContent?.includes("SK하이닉스"))!;
  expect(hynixRow.textContent).toContain("+50,000원");

  await act(async () => {
    env.socket.emit({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "000660", price: 190_000, change: 10_000, changeRate: 5.5, volume: 100, t: 101, source: "expected", venue: "combined" }],
    });
  });
  expect(hynixRow.textContent).toContain("0원");

  unmount();
  await waitFor(() => expect(lastWatch(env.socket.sent)).toEqual([]));
  client.clear();
});

const elapse = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function openTwoOrderWindows() {
  const env = setupOrderEnv({ holdings: [SAMSUNG] });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS_CHART },
        { id: windowId("order"), link: "a", kind: "order", venue: "krx" },
        { id: windowId("order-2"), link: "a", kind: "order", venue: "krx" },
      ],
    },
  }));

  const { client } = renderWithProviders(
    <>
      <OrderWindow id={windowId("order")} />
      <OrderWindow id={windowId("order-2")} />
    </>,
  );

  return { env, client };
}

test("계좌 변경 신호·웹소켓 재연결 시 창 둘이 같은 계좌여도 잔고 조회는 한 번만 나간다", async () => {
  vi.useFakeTimers();
  const { env, client } = openTwoOrderWindows();
  await elapse(0);
  expect(env.balanceCalls()).toBeGreaterThanOrEqual(1);
  const afterMount = env.balanceCalls();

  await act(async () => {
    env.emitAccountUpdate();
  });
  await elapse(0);
  expect(env.balanceCalls()).toBe(afterMount + 1);
  await elapse(ORDER_REFRESH_SPACING_MS);
  expect(env.balanceCalls()).toBe(afterMount + 2);

  const beforeReconnect = env.balanceCalls();
  await act(async () => {
    env.socket.close();
    env.socket.emit({ type: "hello", protocol: 1, serverTime: 1_794_186_010, status: { realtime: "live", since: 1_794_186_010, backfilling: false } });
  });
  await elapse(RECONNECT_DELAYS_S[0] * 1_000);
  expect(env.balanceCalls()).toBe(beforeReconnect + 1);
  client.clear();
});

test("창 둘이 같은 계좌일 때 늦게 온 잔고 응답은 새 잔고를 덮지 않는다", async () => {
  const { env, client } = openTwoOrderWindows();
  await waitFor(() => expect(env.balanceCalls()).toBeGreaterThanOrEqual(1));

  let releaseStale!: (value: { body: unknown }) => void;
  let holdFirst = true;
  env.customBalanceHandler = () => {
    if (holdFirst) {
      holdFirst = false;
      return new Promise((resolve) => { releaseStale = resolve; });
    }
    return {
      body: { accountRef: ACCOUNT, holdings: [{ ...SAMSUNG, quantity: 200, sellableQuantity: 200 }], totalPurchase: 0, totalEvaluation: 0, totalProfit: 0, estimatedAsset: null },
    };
  };

  await act(async () => {
    void client.refetchQueries({ queryKey: ["order", ACCOUNT, "balance"] });
    await Promise.resolve();
    env.emitAccountUpdate();
  });
  await waitFor(() => expect(screen.getAllByTestId("summary-quantity")[0]!.textContent).toContain("200"));

  await act(async () => {
    releaseStale({ body: { accountRef: ACCOUNT, holdings: [SAMSUNG], totalPurchase: 0, totalEvaluation: 0, totalProfit: 0, estimatedAsset: null } });
    await Promise.resolve();
  });
  expect(within(screen.getAllByTestId("order-window")[0]!).getByTestId("summary-quantity").textContent).toContain("200");
  client.clear();
});

test("보유종목 두 줄 행과 상단 합계는 실시간 시세를 반영하고 활성 종목은 보유 요약과 일치한다", async () => {
  const env = setupOrderEnv({ holdings: [SAMSUNG, HYNIX] });
  env.customBalanceHandler = () => ({
    body: {
      accountRef: ACCOUNT,
      holdings: [SAMSUNG, HYNIX],
      creditHoldings: [],
      totalPurchase: 999_999_999,
      totalEvaluation: 999_999_999,
      totalProfit: 999_999_999,
      estimatedAsset: null,
    },
  });
  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);

  await waitFor(() => expect(lastWatch(env.socket.sent)).toEqual([CODE, "000660"]));
  fireEvent.click(screen.getByTestId("account-tab-holdings"));
  const rows = await screen.findAllByTestId("account-holding");
  expect(rows).toHaveLength(2);

  const samsungRow = rows.find((el) => el.getAttribute("data-code") === CODE)!;
  const hynixRow = rows.find((el) => el.getAttribute("data-code") === "000660")!;
  expect(samsungRow.hasAttribute("data-current")).toBe(true);
  expect(hynixRow.hasAttribute("data-current")).toBe(false);
  expect(samsungRow.textContent).toContain("삼성전자");
  expect(samsungRow.textContent).toContain("120주 · 70,040");
  expect(samsungRow.textContent).toContain("70,000");
  expect(within(samsungRow).getByTestId("holding-purchase").textContent).toBe("8,404,800");
  expect(within(samsungRow).getByTestId("holding-evaluation").textContent).toBe("8,400,000");
  expect(samsungRow.textContent).toContain("−4,800원");
  expect(samsungRow.textContent).toContain("−0.57%");
  expect(within(hynixRow).getByTestId("holding-purchase").textContent).toBe("1,800,000");
  expect(within(hynixRow).getByTestId("holding-evaluation").textContent).toBe("1,800,000");

  await act(async () => {
    env.socket.emit({
      type: "quotes",
      venue: "combined",
      quotes: [
        { symbol: CODE, price: 70_000, change: 1_000, changeRate: 1.45, volume: 100, t: 100, source: "realtime", venue: "combined" },
        { symbol: "000660", price: 185_000, change: 5_000, changeRate: 2.78, volume: 100, t: 100, source: "realtime", venue: "combined" },
      ],
    });
  });

  expect(hynixRow.textContent).toContain("185,000");
  expect(hynixRow.textContent).toContain("+2.78%");
  expect(within(hynixRow).getByTestId("holding-purchase").textContent).toBe("1,800,000");
  expect(within(hynixRow).getByTestId("holding-evaluation").textContent).toBe("1,850,000");
  expect(hynixRow.textContent).toContain("+50,000원");
  expect(hynixRow.textContent).toContain("+2.78%");
  expect(samsungRow.textContent).toContain("+1.45%");

  const summaryProfitBtn = screen.getByTestId("summary-profit");
  expect(samsungRow.querySelector(".od-h-profit")!.textContent).toBe(summaryProfitBtn.textContent);
  fireEvent.click(summaryProfitBtn);
  expect(samsungRow.querySelector(".od-h-pnl .od-h-rate")!.textContent).toBe(summaryProfitBtn.textContent);

  expect(screen.getByTestId("holdings-total-profit").textContent).toBe("+45,200원");
  expect(screen.getByTestId("holdings-total-purchase").textContent).toBe("10,204,800원");
  expect(screen.getByTestId("holdings-total-evaluation").textContent).toBe("10,250,000원");
  expect(screen.getByTestId("holdings-total-rate").textContent).toBe("+0.44%");
  expect(screen.queryByTestId("holdings-other-funding")).toBeNull();
  client.clear();
});

test("보유종목 실시간 시세가 watch_limited·연결 끊김·예상체결가일 때는 잔고 값과 - 등락률로 폴백한다", async () => {
  const env = setupOrderEnv({ holdings: [SAMSUNG, HYNIX] });
  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);

  await waitFor(() => expect(lastWatch(env.socket.sent)).toEqual([CODE, "000660"]));
  fireEvent.click(screen.getByTestId("account-tab-holdings"));
  await screen.findAllByTestId("account-holding");

  const hynixRow = () => screen.getAllByTestId("account-holding").find((el) => el.getAttribute("data-code") === "000660")!;

  await act(async () => {
    env.socket.emit({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "000660", price: 185_000, change: 5_000, changeRate: 2.78, volume: 100, t: 100, source: "realtime", venue: "combined" }],
    });
  });
  expect(hynixRow().querySelector(".od-h-px")!.textContent).toBe("185,000");
  expect(hynixRow().querySelector(".od-h-price .od-h-rate")!.textContent).toBe("+2.78%");

  await act(async () => {
    env.socket.emit({ type: "watch_limited", symbols: ["000660"] });
  });
  expect(hynixRow().querySelector(".od-h-px")!.textContent).toBe("180,000");
  expect(hynixRow().querySelector(".od-h-price .od-h-rate")!.textContent).toBe("-");
  expect(hynixRow().querySelector(".od-h-profit")!.textContent).toBe("0원");

  await act(async () => {
    env.socket.emit({ type: "watch_limited", symbols: [] });
    env.socket.emit({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "000660", price: 186_000, change: 6_000, changeRate: 3.33, volume: 100, t: 101, source: "realtime", venue: "combined" }],
    });
  });
  expect(hynixRow().querySelector(".od-h-px")!.textContent).toBe("186,000");
  expect(hynixRow().querySelector(".od-h-price .od-h-rate")!.textContent).toBe("+3.33%");

  await act(async () => {
    env.socket.close();
  });
  expect(hynixRow().querySelector(".od-h-px")!.textContent).toBe("180,000");
  expect(hynixRow().querySelector(".od-h-price .od-h-rate")!.textContent).toBe("-");
  expect(hynixRow().querySelector(".od-h-profit")!.textContent).toBe("0원");

  await act(async () => {
    env.socket.emit({ type: "hello", protocol: 1, serverTime: 1_794_186_010, status: { realtime: "live", since: 1_794_186_010, backfilling: false } });
    env.socket.emit({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "000660", price: 190_000, change: 10_000, changeRate: 5.5, volume: 100, t: 102, source: "expected", venue: "combined" }],
    });
  });
  expect(hynixRow().querySelector(".od-h-px")!.textContent).toBe("180,000");
  expect(hynixRow().querySelector(".od-h-price .od-h-rate")!.textContent).toBe("-");
  expect(hynixRow().querySelector(".od-h-profit")!.textContent).toBe("0원");
  client.clear();
});

test("보유종목 정렬은 평가금액 기본·등락률·평가손익 전환이 되고 열린 동안 시세 변화로 재정렬하지 않으며 다시 열면 초기화되고 네트워크 요청이 없다", async () => {
  const naver: TradingHolding = { code: "035420", name: "NAVER", quantity: 3, sellableQuantity: 3, averagePrice: 200_000, currentPrice: 200_000, evaluationProfit: 90_000, profitRateCenti: 1500 };
  const env = setupOrderEnv({ holdings: [HYNIX, naver, SAMSUNG] });
  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);

  await waitFor(() => expect(lastWatch(env.socket.sent)).toEqual(["000660", "035420", CODE]));
  await act(async () => {
    env.socket.emit({
      type: "quotes",
      venue: "combined",
      quotes: [
        { symbol: CODE, price: 70_000, change: 500, changeRate: 0.72, volume: 100, t: 100, source: "realtime", venue: "combined" },
        { symbol: "000660", price: 180_000, change: -2_000, changeRate: -1.1, volume: 100, t: 100, source: "realtime", venue: "combined" },
        { symbol: "035420", price: 200_000, change: 8_000, changeRate: 4.17, volume: 100, t: 100, source: "realtime", venue: "combined" },
      ],
    });
  });

  const httpBefore = env.api.calls.length;
  const balanceBefore = env.balanceCalls();
  const watchBefore = env.socket.sent.filter((m) => m.type === "watch").length;

  const tab = screen.getByTestId("account-tab-holdings");
  fireEvent.click(tab);
  await screen.findAllByTestId("account-holding");

  const codes = () => screen.getAllByTestId("account-holding").map((el) => el.getAttribute("data-code"));
  expect(codes()).toEqual([CODE, "000660", "035420"]);

  const priceHead = screen.getByRole("button", { name: "현재가" });
  const profitHead = screen.getByRole("button", { name: "평가손익" });

  fireEvent.click(priceHead);
  expect(codes()).toEqual(["035420", CODE, "000660"]);

  await act(async () => {
    env.socket.emit({
      type: "quotes",
      venue: "combined",
      quotes: [{ symbol: "000660", price: 220_000, change: 40_000, changeRate: 22.22, volume: 100, t: 101, source: "realtime", venue: "combined" }],
    });
  });
  expect(codes()).toEqual(["035420", CODE, "000660"]);

  fireEvent.click(profitHead);
  expect(codes()).toEqual(["000660", "035420", CODE]);

  fireEvent.click(profitHead);
  expect(codes()).toEqual([CODE, "000660", "035420"]);

  fireEvent.click(priceHead);
  expect(codes()).toEqual(["000660", "035420", CODE]);

  fireEvent.click(tab);
  expect(screen.queryByTestId("account-panel")).toBeNull();
  fireEvent.click(tab);
  await screen.findAllByTestId("account-holding");
  expect(codes()).toEqual([CODE, "000660", "035420"]);

  expect(env.api.calls.length).toBe(httpBefore);
  expect(env.balanceCalls()).toBe(balanceBefore);
  expect(env.socket.sent.filter((m) => m.type === "watch").length).toBe(watchBefore);
  client.clear();
});

test("현금·신용 동시 보유 종목은 합치지 않고 상대 수량을 두 번째 줄 끝에 붙이며 신용 배지와 타 구분 요약을 표시한다", async () => {
  const samsungCredit: TradingHolding = { code: CODE, name: "삼성전자", quantity: 30, sellableQuantity: 30, averagePrice: 71_700, currentPrice: BASE, evaluationProfit: -51_000, profitRateCenti: -237 };
  const env = setupOrderEnv({ holdings: [SAMSUNG, HYNIX], creditHoldings: [samsungCredit], funding: "cash" });
  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);

  await waitFor(() => expect(lastWatch(env.socket.sent)).toEqual([CODE, "000660"]));
  fireEvent.click(screen.getByTestId("account-tab-holdings"));
  await screen.findAllByTestId("account-holding");

  const cashSamsung = screen.getAllByTestId("account-holding").find((el) => el.getAttribute("data-code") === CODE)!;
  const cashHynix = screen.getAllByTestId("account-holding").find((el) => el.getAttribute("data-code") === "000660")!;
  expect(cashSamsung.querySelector(".od-h-credit")).toBeNull();
  expect(cashSamsung.querySelector(".od-h-meta")!.textContent).toBe("120주 · 70,040 · 신용 30");
  expect(cashHynix.querySelector(".od-h-meta")!.textContent).toBe("10주 · 180,000");
  expect(screen.getByTestId("holdings-total-profit").textContent).toBe("−4,800원");
  expect(screen.getByTestId("holdings-other-funding").textContent).toBe("신용 1종목 별도 · −51,000원");
  unmount();

  env.fundingStore.save(ACCOUNT, "credit");
  renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(screen.getByTestId("account-tab-holdings").getAttribute("aria-label")).toBe("보유종목 1"));
  fireEvent.click(screen.getByTestId("account-tab-holdings"));
  const creditRows = await screen.findAllByTestId("account-holding");
  expect(creditRows).toHaveLength(1);

  const creditSamsung = creditRows[0]!;
  const badge = creditSamsung.querySelector(".od-h-credit")!;
  expect(badge.textContent).toBe("신용");
  expect(badge.getAttribute("data-tone")).toBe("danger");
  expect(creditSamsung.querySelector(".od-h-meta")!.textContent).toBe("30주 · 71,700 · 현금 120");
  expect(screen.getByTestId("holdings-total-profit").textContent).toBe("−51,000원");
  expect(screen.getByTestId("holdings-other-funding").textContent).toBe("현금 2종목 별도 · −4,800원");
  client.clear();
});

test("매입총액이 0이면 총 수익률은 -로 보이고 현재 구분 보유가 없어도 반대 구분 요약을 표시한다", async () => {
  const zeroCost: TradingHolding = { code: CODE, name: "삼성전자", quantity: 10, sellableQuantity: 10, averagePrice: 0, currentPrice: 70_000, evaluationProfit: 700_000, profitRateCenti: null };
  setupOrderEnv({ holdings: [zeroCost], creditHoldings: [{ ...NAVER_CREDIT, evaluationProfit: -51_000 }], funding: "cash" });
  const { client, unmount } = renderWithProviders(<OrderWindow id={windowId("order")} />);

  await waitFor(() => expect(screen.getByTestId("account-tab-holdings").getAttribute("aria-label")).toBe("보유종목 1"));
  fireEvent.click(screen.getByTestId("account-tab-holdings"));
  await screen.findAllByTestId("account-holding");
  expect(screen.getByTestId("holdings-total-rate").textContent).toBe("-");
  unmount();

  const emptyEnv = setupOrderEnv({ holdings: [], creditHoldings: [{ ...NAVER_CREDIT, evaluationProfit: -51_000 }], funding: "cash" });
  const second = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(emptyEnv.balanceCalls()).toBeGreaterThanOrEqual(1));
  fireEvent.click(screen.getByTestId("account-tab-holdings"));
  expect(await screen.findByText("보유종목이 없습니다")).toBeTruthy();
  expect((await screen.findByTestId("holdings-other-funding")).textContent).toBe("신용 1종목 별도 · −51,000원");
  second.client.clear();
  client.clear();
});
