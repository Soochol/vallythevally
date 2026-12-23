// @vitest-environment happy-dom
import { useState, type ReactNode } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { daySummaryQueryKey } from "../../api/userData";
import { windowId, type WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useServerClock } from "../../api/serverClock";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { OrderWindow } from "../order/OrderWindow";
import { BASE, CODE, setupOrderEnv } from "../order/orderTestHarness";
import { TradesWindow } from "../trades/TradesWindow";
import { WindowHeadSlotHost } from "../workspace/windowHeadSlot";
import { WindowVisibleProvider } from "../workspace/windowVisibility";

afterEach(() => {
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  marketSocket.stop();
});

resetDomAfterEach();

const infoSlotEl = (label: string) =>
  screen.getAllByTestId("ladder-info").find((el) => el.getAttribute("data-label") === label);

function WithHeadSlots({ id, children }: { readonly id: WindowId; readonly children: ReactNode }) {
  return (
    <>
      <WindowHeadSlotHost windowId={id} slot="badges" />
      <WindowHeadSlotHost windowId={id} slot="tools" />
      {children}
    </>
  );
}

test("정보란 칸 클릭·Enter·Space 뒤집기, 종목 탭 왕복 유지 및 거래량↔동시간비 유지", async () => {
  const env = setupOrderEnv();
  const { client } = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByTestId("price-ladder");

  const openSlot = await waitFor(() => {
    const el = infoSlotEl("시가");
    expect(el).toBeTruthy();
    return el!;
  });
  expect(openSlot.textContent).toContain("69,900");
  fireEvent.click(openSlot);
  const openRate = await waitFor(() => {
    const el = infoSlotEl("시가");
    expect(el?.hasAttribute("data-flipped")).toBe(true);
    return el!;
  });
  expect(openRate.textContent).toContain("−0.14%");

  fireEvent.click(screen.getByRole("tab", { name: "종목" }));
  await waitFor(() => expect(infoSlotEl("상한가")).toBeTruthy());
  const stockTab = screen.getByRole("tab", { name: "종목" });
  const panel = screen.getByRole("tabpanel");
  expect(panel.getAttribute("aria-labelledby")).toBe(stockTab.id);
  expect(stockTab.getAttribute("aria-controls")).toBe(panel.id);

  fireEvent.click(stockTab);
  expect(infoSlotEl("상한가")).toBeTruthy();
  expect(stockTab.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(stockTab);

  fireEvent.click(screen.getByRole("tab", { name: "시세" }));
  expect(infoSlotEl("시가")?.textContent).toContain("−0.14%");

  fireEvent.click(infoSlotEl("시가")!);
  await waitFor(() => expect(infoSlotEl("시가")?.textContent).toContain("69,900"));

  fireEvent.click(infoSlotEl("거래량")!);
  expect(infoSlotEl("동시간비")?.textContent).toContain("-");

  await waitFor(() => expect(env.socket.subsOf("trades", CODE).length).toBeGreaterThan(0));
  await act(async () => {
    for (const sub of env.socket.subsOf("trades", CODE)) {
      env.socket.emit({
        type: "feed_trades",
        sub,
        seq: 1,
        trades: [{ t: 1_794_186_001, price: BASE, qty: 3, venue: "krx", strength: 101.5, sameTimeRatio: 93.95 }],
      });
    }
  });
  await waitFor(() => expect(infoSlotEl("동시간비")?.textContent).toContain("93.95%"));

  await act(async () => {
    for (const sub of env.socket.subsOf("trades", CODE)) {
      env.socket.emit({
        type: "feed_trades",
        sub,
        seq: 2,
        trades: [{ t: 1_794_186_002, price: BASE, qty: 2, venue: "krx", strength: 101.5 }],
      });
    }
  });
  expect(infoSlotEl("동시간비")?.textContent).toContain("93.95%");
  client.clear();
});

test("정규장 VI 발동 시 예상가와 수량이 보이고 해제 뒤 KRX 분봉 기준가로 VI 가격을 계산하며 장외는 숨긴다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const regMs = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(regMs);
  const regSec = Math.floor(regMs / 1000);

  const env = setupOrderEnv();
  const view1 = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    env.socket.emit({ type: "vi_snapshot", states: [] });
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: regSec, asks: [{ price: BASE + 100, qty: 50 }], bids: [{ price: BASE, qty: 80 }], totalAskQty: 50, totalBidQty: 80, expected: { price: BASE + 100, qty: 300 } },
      });
    }
  });
  expect(screen.queryByTestId("order-vi-expected-latest")).toBeNull();

  await act(async () => {
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_100, base: 70_000, triggeredAt: regSec - 30, releasedAt: null },
    });
  });

  await waitFor(() => expect(screen.getByTestId("order-vi-expected-latest").textContent).toContain("70,100"));
  expect(screen.getByTestId("order-vi-expected-latest").textContent).toContain("300주");

  await act(async () => {
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: false, direction: "up", triggerPrice: 77_100, base: null, triggeredAt: regSec - 600, releasedAt: regSec - 466 },
    });
  });
  await waitFor(() => expect(screen.queryByTestId("order-vi-expected-latest")).toBeNull());
  view1.client.clear();
  view1.unmount();

  const offMs = Date.parse("2026-11-09T07:30:00+09:00");
  vi.setSystemTime(offMs);
  const offEnv = setupOrderEnv();
  const offView = renderWithProviders(<BookWindow id={windowId("book")} />);
  await offView.findByTestId("price-ladder");
  fireEvent.click(offView.getByRole("tab", { name: "종목" }));
  await waitFor(() => expect(infoSlotEl("상승VI")?.textContent).toContain("-"));
  expect(infoSlotEl("하락VI")?.textContent).toContain("-");
  expect(offEnv.daySummaryCalls("krx")).toBe(0);
  offView.client.clear();
  offView.unmount();
});

test("10호가창과 호가주문창은 종목을 바꿨다 돌아와도 VI 예상체결 히스토리와 서버 스냅샷을 유지하고 해제 시 즉시 숨긴다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const regMs = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(regMs);
  const regSec = Math.floor(regMs / 1000);
  const triggeredAt = regSec - 20;

  const env = setupOrderEnv();
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    env.socket.emit({ type: "vi_snapshot", states: [] });
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
    });
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: triggeredAt + 5, asks: [{ price: BASE + 100, qty: 50 }], bids: [{ price: BASE, qty: 80 }], totalAskQty: 50, totalBidQty: 80, expected: { price: 77_200, qty: 300 } },
      });
    }
  });
  await waitFor(() => expect(screen.getByTestId("order-vi-top")).toBeTruthy());
  fireEvent.click(screen.getByTestId("order-vi-top").querySelector("button.od-xhead-main")!);
  await waitFor(() => expect(screen.getByTestId("order-vi-sparkline").querySelectorAll("rect.xh-bar")).toHaveLength(1));

  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: triggeredAt + 10, asks: [{ price: BASE + 100, qty: 50 }], bids: [{ price: BASE, qty: 80 }], totalAskQty: 50, totalBidQty: 80, expected: { price: 77_500, qty: 450 } },
      });
    }
  });
  await waitFor(() => expect(screen.getByTestId("order-vi-sparkline").querySelectorAll("rect.xh-bar")).toHaveLength(2));

  await act(async () => {
    useLayoutStore.setState((s) => ({
      ...s,
      layout: {
        ...s.layout,
        windows: s.layout.windows.map((w) => (w.kind === "chart" ? { ...w, symbol: "000660" } : w)),
      },
    }));
  });
  await waitFor(() => expect(screen.queryByTestId("order-vi-top")).toBeNull());

  env.expectedHistory = {
    symbol: CODE,
    day: "2026-11-09",
    asOf: triggeredAt + 16,
    sessions: [
      {
        id: `${CODE}:krx:2026-11-09:vi:${triggeredAt}`,
        symbol: CODE,
        market: "krx",
        kind: "vi",
        vi: { direction: "up", staticOrDynamic: "static", triggerPrice: 77_000, base: 70_000 },
        startedAt: triggeredAt,
        endedAt: null,
        outcome: null,
        points: [
          { t: triggeredAt + 5, price: 77_200, qty: 300 },
          { t: triggeredAt + 10, price: 77_500, qty: 450 },
          { t: triggeredAt + 16, price: 77_900, qty: 600 },
        ],
      },
    ],
  };
  await act(async () => {
    useLayoutStore.setState((s) => ({
      ...s,
      layout: {
        ...s.layout,
        windows: s.layout.windows.map((w) => (w.kind === "chart" ? { ...w, symbol: CODE } : w)),
      },
    }));
  });
  await waitFor(() => expect(screen.getByTestId("order-vi-top")).toBeTruthy());
  fireEvent.click(screen.getByTestId("order-vi-top").querySelector("button.od-xhead-main")!);
  await waitFor(() => expect(screen.getByTestId("order-vi-sparkline").querySelectorAll("rect.xh-bar")).toHaveLength(3));
  expect(screen.getByTestId("order-vi-expected-latest").textContent).toContain("77,900");

  await act(async () => {
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: false, direction: "up", triggerPrice: 77_000, base: null, triggeredAt, releasedAt: regSec },
    });
  });
  await waitFor(() => expect(screen.queryByTestId("order-vi-top")).toBeNull());

  view.client.clear();
  view.unmount();
});

test("호가주문창은 평소 열 머리를 숨기고 VI 활성 시 예상체결 머리 한 슬롯과 접근성 라벨을 제공한다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const regMs = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(regMs);
  const regSec = Math.floor(regMs / 1000);
  const triggeredAt = regSec - 20;

  const env = setupOrderEnv({ priceLimits: { upperLimit: 91_000, lowerLimit: 49_000 } });
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByTestId("price-ladder");
  expect(screen.queryByTestId("order-colhead")).toBeNull();
  expect(screen.queryByTestId("order-explorer")).toBeNull();
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    env.socket.emit({ type: "vi_snapshot", states: [] });
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
    });
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: triggeredAt + 10, asks: [{ price: BASE + 100, qty: 50 }], bids: [{ price: BASE, qty: 80 }], totalAskQty: 50, totalBidQty: 80, expected: { price: 77_500, qty: 450 } },
      });
    }
  });

  const viTop = await waitFor(() => screen.getByTestId("order-vi-top"));
  expect(viTop.tagName).toBe("DIV");
  expect(viTop.classList.contains("od-colhead")).toBe(true);
  expect(viTop.classList.contains("ui-colhead")).toBe(true);
  expect(viTop.classList.contains("od-xhead")).toBe(true);
  expect(screen.queryByTestId("order-colhead")).toBeNull();
  expect(viTop.querySelector("button button")).toBeNull();
  expect(viTop.querySelector(".od-xbar-lbl-full")?.textContent).toBe("상승 VI · KRX");
  expect(viTop.querySelector(".od-xbar-mkt")?.textContent).toBe(" · KRX");
  expect(viTop.querySelector(".od-xbar-lbl-short")?.textContent).toBe("VI▲");

  const mainBtn = viTop.querySelector<HTMLButtonElement>("button.od-xhead-main")!;
  expect(mainBtn).toBeTruthy();
  expect(mainBtn.getAttribute("aria-haspopup")).toBe("dialog");
  expect(mainBtn.getAttribute("aria-expanded")).toBe("false");
  const ariaLabel = mainBtn.getAttribute("aria-label") ?? "";
  expect(ariaLabel).toContain("상승 VI · KRX");
  expect(ariaLabel).toContain("남은 시간");
  expect(ariaLabel).toContain("77,500원");
  expect(ariaLabel).toContain("450주");

  fireEvent.click(mainBtn);
  await waitFor(() => expect(screen.getByTestId("order-expected-popover")).toBeTruthy());
  expect(mainBtn.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(mainBtn);
  await waitFor(() => expect(screen.queryByTestId("order-expected-popover")).toBeNull());
  expect(within(viTop).queryByTestId("order-explorer")).toBeNull();

  view.client.clear();
  view.unmount();
});

test("NXT VI 발동 시 호가창 헤더와 종목 정보 카드가 NXT·통합·KRX 거래소 선택에 맞춰 일치한다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const regMs = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(regMs);
  const regSec = Math.floor(regMs / 1000);
  const triggeredAt = regSec - 20;

  const env = setupOrderEnv({ priceLimits: { upperLimit: 91_000, lowerLimit: 49_000 } });
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    env.socket.emit({ type: "vi_snapshot", states: [] });
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "nxt", active: true, direction: "up", triggerPrice: 77_200, base: 70_000, triggeredAt, releasedAt: null },
    });
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: triggeredAt + 10, asks: [{ price: BASE + 100, qty: 50 }], bids: [{ price: BASE, qty: 80 }], totalAskQty: 50, totalBidQty: 80, expected: { price: 77_300, qty: 200 } },
      });
    }
  });

  fireEvent.click(screen.getByRole("tab", { name: "종목" }));

  const viTopCombined = await waitFor(() => screen.getByTestId("order-vi-top"));
  expect(viTopCombined.querySelector(".od-xbar-lbl-full")?.textContent).toBe("상승 VI · NXT");
  await waitFor(() => expect(infoSlotEl("상승VI 발동")?.textContent).toContain("77,200"));

  await act(async () => {
    useUiStore.getState().setVenue("nxt");
  });
  await waitFor(() => expect(screen.getByTestId("order-vi-top").querySelector(".od-xbar-lbl-full")?.textContent).toBe("상승 VI · NXT"));
  expect(infoSlotEl("상승VI 발동")?.textContent).toContain("77,200");

  await act(async () => {
    useUiStore.getState().setVenue("krx");
  });
  await waitFor(() => expect(screen.queryByTestId("order-vi-top")).toBeNull());
  await waitFor(() => expect(infoSlotEl("상승VI 발동")).toBeUndefined());
  expect(infoSlotEl("상승VI")).toBeTruthy();

  view.client.clear();
  view.unmount();
});

test("useLadderMarket는 1초 서버 시계로 15:30 NXT 동시호가 경계에서 즉시 예상체결과 3단 절단을 반영한다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const clientMs = Date.parse("2026-11-09T15:29:29+09:00");
  const serverMs = Date.parse("2026-11-09T15:29:59+09:00");
  vi.setSystemTime(clientMs);
  useServerClock.setState({ serverTimeOrigin: serverMs - performance.now() });
  const serverSec = Math.floor(serverMs / 1000);

  const env = setupOrderEnv();
  useUiStore.getState().setVenue("nxt");
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  const asks = Array.from({ length: 10 }, (_, i) => ({ price: BASE + 100 * (i + 1), qty: 50 + i }));
  const bids = Array.from({ length: 10 }, (_, i) => ({ price: BASE - 100 * i, qty: 80 + i }));
  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: serverSec, asks, bids, totalAskQty: 545, totalBidQty: 845, expected: { price: BASE + 50, qty: 300 } },
      });
    }
  });

  await waitFor(() => expect(screen.getByTestId("price-ladder").textContent).toContain("70,400"));
  expect(screen.queryByTestId("order-auction-expected-latest")).toBeNull();

  await act(async () => {
    vi.advanceTimersByTime(1_000);
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: serverSec + 1, asks, bids, totalAskQty: 545, totalBidQty: 845, expected: { price: BASE + 50, qty: 300 } },
      });
    }
  });

  await waitFor(() => expect(screen.getByTestId("order-auction-expected-latest").textContent).toContain("70,050"));
  await waitFor(() => expect(screen.getByTestId("price-ladder").textContent).not.toContain("70,400"));

  view.client.clear();
  view.unmount();
});

test("useViSession은 클라이언트 시계가 뒤처져도 서버 시계 기준으로 120초 카운트다운과 막판 15초 경보를 표시한다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const clientMs = Date.parse("2026-11-09T10:01:20+09:00");
  const serverMs = Date.parse("2026-11-09T10:01:50+09:00");
  vi.setSystemTime(clientMs);
  useServerClock.setState({ serverTimeOrigin: serverMs - performance.now() });
  const serverSec = Math.floor(serverMs / 1000);
  const triggeredAt = serverSec - 110;

  const env = setupOrderEnv({ priceLimits: { upperLimit: 91_000, lowerLimit: 49_000 } });
  env.expectedHistory = {
    symbol: CODE,
    day: "2026-11-09",
    asOf: triggeredAt + 110,
    sessions: [
      {
        id: `${CODE}:krx:2026-11-09:vi:${triggeredAt}`,
        symbol: CODE,
        market: "krx",
        kind: "vi",
        vi: { direction: "up", staticOrDynamic: "static", triggerPrice: 77_000, base: 70_000 },
        startedAt: triggeredAt,
        endedAt: null,
        outcome: null,
        points: [
          { t: triggeredAt + 30, price: 80_000, qty: 1_000 },
          { t: triggeredAt + 110, price: 79_000, qty: 1_000 },
        ],
      },
    ],
  };
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    env.socket.emit({ type: "vi_snapshot", states: [] });
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
    });
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: triggeredAt + 110, asks: [{ price: BASE + 100, qty: 50 }], bids: [{ price: BASE, qty: 80 }], totalAskQty: 50, totalBidQty: 80, expected: { price: 79_000, qty: 1_000 } },
      });
    }
  });

  const countdown = await waitFor(() => screen.getByTestId("order-vi-countdown"));
  expect(countdown.textContent).toBe("00:10");
  expect(countdown.hasAttribute("data-late")).toBe(true);
  const viTop = screen.getByTestId("order-vi-top");
  expect(viTop.textContent).toContain("막판급락");
  expect(viTop.hasAttribute("data-trap")).toBe(true);

  view.client.clear();
  view.unmount();
});

test("체결창·10호가창·호가주문창은 실시간 체결에 data-hl을 붙이고 전역 설정 변경을 즉시 반영한다", async () => {
  const env = setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        ...s.layout.windows,
        { id: windowId("book"), link: "a", kind: "book" },
        { id: windowId("trades"), link: "a", kind: "trades" },
      ],
    },
  }));
  const { client, unmount } = renderWithProviders(
    <>
      <WithHeadSlots id={windowId("trades")}><TradesWindow id={windowId("trades")} /></WithHeadSlots>
      <WithHeadSlots id={windowId("book")}><BookWindow id={windowId("book")} /></WithHeadSlots>
      <WithHeadSlots id={windowId("order")}><OrderWindow id={windowId("order")} /></WithHeadSlots>
    </>,
  );

  await waitFor(() => expect(screen.getAllByTestId("price-ladder")).toHaveLength(2));
  await waitFor(() => expect(env.socket.subsOf("trades", CODE).length).toBeGreaterThanOrEqual(3));

  await act(async () => {
    for (const sub of env.socket.subsOf("trades", CODE)) {
      env.socket.emit({
        type: "feed_trades",
        sub,
        seq: 1,
        trades: [
          { t: 1_794_186_001, price: 100_000, qty: 100, venue: "krx", strength: 100 },
          { t: 1_794_186_002, price: 100_000, qty: 300, venue: "krx", strength: 101 },
          { t: 1_794_186_003, price: 100_000, qty: -1_000, venue: "krx", strength: 102 },
          { t: 1_794_186_004, price: 100_000, qty: 3_000, venue: "krx", strength: 103 },
        ],
      });
    }
  });

  const tradesWin = screen.getByTestId("trades-window");
  const bookWin = screen.getByTestId("book-window");
  const orderWin = screen.getByTestId("order-window");
  const hlOf = (root: HTMLElement, testId: string) =>
    within(root).getAllByTestId(testId).map((el) => el.getAttribute("data-hl"));

  await waitFor(() => {
    expect(hlOf(tradesWin, "trade-row")).toEqual(["", "", "", null]);
    expect(hlOf(bookWin, "ladder-trade")).toEqual(["", "", "", null]);
    expect(hlOf(orderWin, "ladder-trade")).toEqual(["", "", "", null]);
  });
  expect(tradesWin.querySelector("[data-big]")).toBeNull();

  await act(async () => {
    useUiStore.getState().setTradeHighlight({ enabled: false, thresholdWon: 30_000_000, sound: false });
  });
  expect(hlOf(tradesWin, "trade-row")).toEqual([null, null, null, null]);
  expect(hlOf(bookWin, "ladder-trade")).toEqual([null, null, null, null]);
  expect(hlOf(orderWin, "ladder-trade")).toEqual([null, null, null, null]);

  await act(async () => {
    useUiStore.getState().setTradeHighlight({ enabled: true, thresholdWon: 10_000_000, sound: false });
  });
  expect(hlOf(tradesWin, "trade-row")).toEqual(["", "", "", ""]);
  expect(hlOf(bookWin, "ladder-trade")).toEqual(["", "", "", ""]);
  expect(hlOf(orderWin, "ladder-trade")).toEqual(["", "", "", ""]);

  client.clear();
  unmount();
});

test("체결·10호가·호가주문 설정 팝오버의 체결 하이라이트 필드가 프리셋·직접 전환·오류 차단·전역 동기화를 수행한다", async () => {
  const env = setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        ...s.layout.windows,
        { id: windowId("book"), link: "a", kind: "book" },
        { id: windowId("trades"), link: "a", kind: "trades" },
      ],
    },
  }));
  const { client, unmount } = renderWithProviders(
    <>
      <WithHeadSlots id={windowId("trades")}><TradesWindow id={windowId("trades")} /></WithHeadSlots>
      <WithHeadSlots id={windowId("book")}><BookWindow id={windowId("book")} /></WithHeadSlots>
      <WithHeadSlots id={windowId("order")}><OrderWindow id={windowId("order")} /></WithHeadSlots>
    </>,
  );

  await waitFor(() => expect(screen.getAllByTestId("price-ladder")).toHaveLength(2));
  await waitFor(() => expect(env.socket.subsOf("trades", CODE).length).toBeGreaterThanOrEqual(3));

  await act(async () => {
    for (const sub of env.socket.subsOf("trades", CODE)) {
      env.socket.emit({
        type: "feed_trades",
        sub,
        seq: 1,
        trades: [
          { t: 1_794_186_001, price: 100_000, qty: 100, venue: "krx", strength: 100 },
          { t: 1_794_186_002, price: 100_000, qty: 300, venue: "krx", strength: 101 },
          { t: 1_794_186_003, price: 100_000, qty: 1_000, venue: "krx", strength: 102 },
        ],
      });
    }
  });

  const tradesWin = screen.getByTestId("trades-window");
  const bookWin = screen.getByTestId("book-window");
  const orderWin = screen.getByTestId("order-window");
  const hlOf = (root: HTMLElement, testId: string) =>
    within(root).getAllByTestId(testId).map((el) => el.getAttribute("data-hl"));

  await waitFor(() => expect(hlOf(tradesWin, "trade-row")).toEqual(["", "", null]));

  fireEvent.click(screen.getByTestId("trades-settings-button"));
  const tradesPop = await screen.findByTestId("trades-settings");
  expect(tradesPop.hasAttribute("data-settings")).toBe(true);
  expect(tradesPop.textContent).toContain("최소 금액");
  expect(tradesPop.textContent).not.toContain("모든 체결창");
  expect(tradesPop.textContent).not.toContain("바꾸면 바로 적용");
  expect(tradesPop.textContent).toContain("큰 체결 강조");
  expect(tradesPop.textContent).not.toContain("10호가·호가주문·체결창");
  expect(tradesPop.querySelector(".ts-cap")).toBeNull();
  expect(within(tradesPop).queryByRole("button", { name: "단계 줄이기" })).toBeNull();
  expect(within(tradesPop).queryByRole("button", { name: "단계 추가" })).toBeNull();

  const hlField = within(tradesPop).getByTestId("trade-highlight-field");
  fireEvent.click(within(hlField).getByRole("button", { name: "1천만" }));
  expect(useUiStore.getState().prefs.tradeHighlight.thresholdWon).toBe(10_000_000);
  expect(hlOf(tradesWin, "trade-row")).toEqual(["", "", ""]);
  expect(hlOf(bookWin, "ladder-trade")).toEqual(["", "", ""]);
  expect(hlOf(orderWin, "ladder-trade")).toEqual(["", "", ""]);

  const customBtn = within(hlField).getByRole("button", { name: "직접" });
  expect(within(hlField).queryByLabelText("기준 금액")).toBeNull();

  fireEvent.click(customBtn);
  const thresholdInput = within(hlField).getByLabelText("기준 금액") as HTMLInputElement;
  expect(customBtn.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(thresholdInput);
  expect(thresholdInput.value).toBe("1천만");

  for (const invalid of ["abc", "500만"]) {
    fireEvent.change(thresholdInput, { target: { value: invalid } });
    expect(thresholdInput.getAttribute("aria-invalid")).toBe("true");
    expect(useUiStore.getState().prefs.tradeHighlight.thresholdWon).toBe(10_000_000);
  }

  fireEvent.change(thresholdInput, { target: { value: "99999999999억" } });
  expect(thresholdInput.getAttribute("aria-invalid")).toBe("true");
  expect(useUiStore.getState().prefs.tradeHighlight.thresholdWon).toBe(10_000_000);

  fireEvent.change(thresholdInput, { target: { value: "5천만" } });
  expect(thresholdInput.getAttribute("aria-invalid")).toBeNull();
  expect(tradesPop.textContent).toContain("= 50,000,000원");
  expect(useUiStore.getState().prefs.tradeHighlight.thresholdWon).toBe(50_000_000);
  expect(customBtn.getAttribute("aria-pressed")).toBe("true");
  expect(hlOf(tradesWin, "trade-row")).toEqual(["", null, null]);

  fireEvent.keyDown(thresholdInput, { key: "ArrowUp" });
  expect(useUiStore.getState().prefs.tradeHighlight.thresholdWon).toBe(100_000_000);
  fireEvent.keyDown(thresholdInput, { key: "ArrowDown" });
  expect(useUiStore.getState().prefs.tradeHighlight.thresholdWon).toBe(50_000_000);

  fireEvent.click(within(hlField).getByRole("button", { name: "1억" }));
  expect(useUiStore.getState().prefs.tradeHighlight.thresholdWon).toBe(100_000_000);
  expect(within(hlField).getByRole("button", { name: "1억" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(hlField).queryByLabelText("기준 금액")).toBeNull();

  fireEvent.click(customBtn);
  const reopenedInput = within(hlField).getByLabelText("기준 금액") as HTMLInputElement;
  expect(customBtn.getAttribute("aria-pressed")).toBe("true");
  expect(useUiStore.getState().prefs.tradeHighlight.thresholdWon).toBe(50_000_000);
  expect(reopenedInput.value).toBe("5천만");
  expect(document.activeElement).toBe(reopenedInput);

  fireEvent.click(within(hlField).getByRole("switch", { name: "큰 체결 강조" }));
  expect(hlOf(tradesWin, "trade-row")).toEqual([null, null, null]);
  expect(hlOf(bookWin, "ladder-trade")).toEqual([null, null, null]);
  expect(hlOf(orderWin, "ladder-trade")).toEqual([null, null, null]);
  fireEvent.click(screen.getByTestId("trades-settings-button"));

  fireEvent.click(screen.getByTestId("book-settings-button"));
  const bookPop = await screen.findByTestId("book-settings");
  expect(bookPop.hasAttribute("data-settings")).toBe(true);
  expect(bookPop.textContent).not.toContain("호가주문창에도 적용");
  expect(bookPop.textContent).not.toContain("매도·매수 10단씩 채웁니다");
  const bookToggle = within(bookPop).getByRole("switch", { name: "큰 체결 강조" });
  expect(bookToggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(bookToggle);
  expect(hlOf(tradesWin, "trade-row")).toEqual(["", null, null]);
  expect(hlOf(bookWin, "ladder-trade")).toEqual(["", null, null]);
  expect(hlOf(orderWin, "ladder-trade")).toEqual(["", null, null]);
  fireEvent.click(screen.getByTestId("book-settings-button"));

  fireEvent.click(screen.getByTestId("order-settings-button"));
  const orderPop = await screen.findByTestId("order-settings");
  expect(orderPop.hasAttribute("data-settings")).toBe(true);
  expect(orderPop.textContent).not.toContain("모든 호가주문창");
  expect(orderPop.textContent).not.toContain("10호가창에도 적용");
  expect(orderPop.textContent).not.toContain("보유 종목일 때 보입니다");
  expect(orderPop.textContent).toContain("금액 프리셋 (만원)");
  expect(within(orderPop).getByRole("switch", { name: "큰 체결 강조" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByTestId("order-settings-button"));

  fireEvent.click(screen.getByTestId("trades-settings-button"));
  const resetPop = await screen.findByTestId("trades-settings");
  fireEvent.click(within(within(resetPop).getByTestId("trade-min-field")).getByRole("button", { name: "1억" }));
  fireEvent.click(within(resetPop).getByRole("button", { name: "기본값으로" }));
  const minField = within(resetPop).getByTestId("trade-min-field");
  fireEvent.click(within(minField).getByRole("button", { name: "직접" }));
  const minAfterReset = within(minField).getByLabelText("최소 금액 직접 입력") as HTMLInputElement;
  expect(within(minField).getByRole("button", { name: "직접" }).getAttribute("aria-pressed")).toBe("true");
  expect(minAfterReset.value).toBe("3천만");

  client.clear();
  unmount();
});

test("체결 소리 설정은 끄기·켜기 전환, suspended 상태 안내와 미리 듣기 resume을 수행한다", async () => {
  let audioState: AudioContextState = "suspended";
  let resumeCalls = 0;
  let oscillatorCount = 0;
  let allowResume = false;
  const fakeContext = {
    get state() {
      return audioState;
    },
    currentTime: 1,
    destination: {},
    resume() {
      resumeCalls += 1;
      if (allowResume) audioState = "running";
      return Promise.resolve();
    },
    createOscillator() {
      oscillatorCount += 1;
      return {
        type: "sine" as OscillatorType,
        frequency: { setValueAtTime() {} },
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      };
    },
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        disconnect() {},
      };
    },
  };
  vi.stubGlobal("AudioContext", function AudioContextStub() {
    return fakeContext;
  });

  try {
    setupOrderEnv();
    useLayoutStore.setState((s) => ({
      ...s,
      layout: {
        ...s.layout,
        windows: [...s.layout.windows, { id: windowId("trades"), link: "a", kind: "trades" }],
      },
    }));
    const { client, unmount } = renderWithProviders(<WithHeadSlots id={windowId("trades")}><TradesWindow id={windowId("trades")} /></WithHeadSlots>);
    await screen.findByTestId("trades-window");

    fireEvent.click(screen.getByTestId("trades-settings-button"));
    const pop = await screen.findByTestId("trades-settings");

    const soundSwitch = within(pop).getByRole("switch", { name: "큰 체결 소리" });
    expect(soundSwitch.getAttribute("aria-checked")).toBe("false");
    expect(within(pop).queryByTestId("hl-sound-blocked")).toBeNull();

    fireEvent.click(soundSwitch);
    expect(useUiStore.getState().prefs.tradeHighlight.sound).toBe(true);
    expect(soundSwitch.getAttribute("aria-checked")).toBe("true");
    expect(within(pop).getByTestId("hl-sound-blocked").textContent).toBe("화면을 한 번 누르면 소리가 켜집니다");

    allowResume = true;
    const beforeResume = resumeCalls;
    fireEvent.click(within(pop).getByRole("button", { name: "미리 듣기" }));
    expect(resumeCalls).toBeGreaterThan(beforeResume);
    expect(oscillatorCount).toBe(2);
    await waitFor(() => expect(within(pop).queryByTestId("hl-sound-blocked")).toBeNull());

    fireEvent.click(soundSwitch);
    expect(useUiStore.getState().prefs.tradeHighlight.sound).toBe(false);
    expect(soundSwitch.getAttribute("aria-checked")).toBe("false");

    client.clear();
    unmount();
  } finally {
    audioState = "closed";
    vi.unstubAllGlobals();
  }
});

test("체결창은 체결강도를 누르면 당일 누적 거래량으로 바뀌고 그 선택을 창 상태에 남기며 다시 누르면 돌아온다", async () => {
  setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [...s.layout.windows, { id: windowId("trades"), link: "a", kind: "trades" }],
    },
  }));
  const tradesWindow = () => useLayoutStore.getState().layout.windows.find((w) => w.id === windowId("trades"));
  const { client, unmount } = renderWithProviders(<WithHeadSlots id={windowId("trades")}><TradesWindow id={windowId("trades")} /></WithHeadSlots>);
  await screen.findByTestId("trade-strength");
  expect(screen.queryByTestId("trade-cumulative")).toBeNull();
  expect(document.querySelector(".mw-ratio")).toBeNull();

  fireEvent.click(screen.getByTestId("trade-figure-toggle"));
  await waitFor(() => expect(screen.getByTestId("trade-cumulative").textContent).toBe("1,230,000"));
  expect(screen.queryByTestId("trade-strength")).toBeNull();
  expect(tradesWindow()).toMatchObject({ kind: "trades", figure: "cumulative" });

  fireEvent.click(screen.getByTestId("trade-figure-toggle"));
  expect(screen.getByTestId("trade-strength")).toBeTruthy();
  expect(tradesWindow()).not.toHaveProperty("figure");

  client.clear();
  unmount();
});

test("체결창은 day-summary 캐시가 갱신돼도 이전 실시간 체결량을 중복 집계하지 않고 이후 체결만 더한다", async () => {
  const env = setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [...s.layout.windows, { id: windowId("trades"), link: "a", kind: "trades", figure: "cumulative" }],
    },
  }));
  const { client, unmount } = renderWithProviders(<WithHeadSlots id={windowId("trades")}><TradesWindow id={windowId("trades")} /></WithHeadSlots>);
  await screen.findByTestId("trades-window");
  await waitFor(() => expect(screen.getByTestId("trade-cumulative").textContent).toBe("1,230,000"));
  await waitFor(() => expect(env.socket.subsOf("trades", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    for (const sub of env.socket.subsOf("trades", CODE)) {
      env.socket.emit({
        type: "feed_trades",
        sub,
        seq: 1,
        trades: [
          { t: 1_794_186_001, price: BASE, qty: 30, venue: "krx", strength: 105 },
          { t: 1_794_186_002, price: BASE, qty: -5, venue: "nxt", strength: 104 },
        ],
      });
    }
  });
  await waitFor(() => expect(screen.getByTestId("trade-cumulative").textContent).toBe("1,230,035"));

  await act(async () => {
    client.setQueryData(
      daySummaryQueryKey(CODE, "combined"),
      {
        symbol: CODE,
        venue: "combined",
        price: BASE,
        open: 69_900,
        high: BASE + 500,
        low: BASE - 500,
        volume: 1_230_035,
        tradeValueWon: 86_002_450_000,
        previousClose: BASE,
        t: 1_794_186_005,
      },
      { updatedAt: Date.now() + 5_000 },
    );
  });
  await waitFor(() => expect(screen.getByTestId("trade-cumulative").textContent).toBe("1,230,035"));

  await act(async () => {
    for (const sub of env.socket.subsOf("trades", CODE)) {
      env.socket.emit({
        type: "feed_trades",
        sub,
        seq: 2,
        trades: [{ t: 1_794_186_006, price: BASE, qty: 20, venue: "krx", strength: 106 }],
      });
    }
  });
  await waitFor(() => expect(screen.getByTestId("trade-cumulative").textContent).toBe("1,230,055"));

  client.clear();
  unmount();
});

test("체결창은 거래소가 통합으로 내려오면 day-summary도 effectiveVenue로 조회한다", async () => {
  const env = setupOrderEnv({ nxtEnabled: false });
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, venue: "nxt" } }));
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [...s.layout.windows, { id: windowId("trades"), link: "a", kind: "trades" }],
    },
  }));
  const { client, unmount } = renderWithProviders(<WithHeadSlots id={windowId("trades")}><TradesWindow id={windowId("trades")} /></WithHeadSlots>);
  await screen.findByTestId("trades-window");
  await waitFor(() => expect(screen.getByTestId("trade-integrated-only")).toBeTruthy());
  await waitFor(() => expect(env.daySummaryCalls("combined")).toBeGreaterThan(0));

  client.clear();
  unmount();
});

test("체결창이 숨김에서 복귀해 테이프가 초기화된 뒤 다시 스크롤하면 홀드가 정상 동작한다", async () => {
  setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [...s.layout.windows, { id: windowId("trades"), link: "a", kind: "trades" }],
    },
  }));
  let setVisible!: (next: boolean) => void;
  function Harness() {
    const [visible, update] = useState(true);
    setVisible = update;
    return (
      <WindowVisibleProvider value={visible}>
        <TradesWindow id={windowId("trades")} />
      </WindowVisibleProvider>
    );
  }
  const { client, unmount } = renderWithProviders(<Harness />);
  const tape = await screen.findByTestId("trade-tape");
  tape.scrollTop = 120;
  fireEvent.scroll(tape);
  await waitFor(() => expect(tape.hasAttribute("data-held")).toBe(true));

  await act(async () => setVisible(false));
  await act(async () => setVisible(true));
  await waitFor(() => expect(tape.hasAttribute("data-held")).toBe(false));

  tape.scrollTop = 120;
  fireEvent.scroll(tape);
  await waitFor(() => expect(tape.hasAttribute("data-held")).toBe(true));

  client.clear();
  unmount();
});
