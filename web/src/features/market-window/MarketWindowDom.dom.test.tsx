// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { OrderWindow } from "../order/OrderWindow";
import { BASE, CODE, setupOrderEnv } from "../order/orderTestHarness";
import { feedRejectionText } from "./feedStatus";

afterEach(() => {
  vi.useRealTimers();
  marketSocket.stop();
});

resetDomAfterEach();

const infoSlotEl = (label: string) =>
  screen.getAllByTestId("ladder-info").find((el) => el.getAttribute("data-label") === label);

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
    const el = infoSlotEl("시가 등락");
    expect(el).toBeTruthy();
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
  expect(infoSlotEl("시가 등락")?.textContent).toContain("−0.14%");

  fireEvent.click(infoSlotEl("시가 등락")!);
  await waitFor(() => expect(infoSlotEl("시가")).toBeTruthy());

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

test("정규장 VI 발동 시 예상체결 두 칸과 사다리 강조가 보이고 해제 뒤 KRX 분봉 기준가로 VI 가격을 계산하며 장외는 숨긴다", async () => {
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
  expect(infoSlotEl("예상체결가")).toBeUndefined();

  await act(async () => {
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_100, base: 70_000, triggeredAt: regSec - 30, releasedAt: null },
    });
  });

  await waitFor(() => expect(infoSlotEl("예상체결가")?.textContent).toContain("70,100"));
  expect(infoSlotEl("예상체결량")?.textContent).toContain("300");

  await act(async () => {
    env.socket.emit({
      type: "vi_update",
      state: { symbol: CODE, market: "krx", active: false, direction: "up", triggerPrice: 77_100, base: null, triggeredAt: regSec - 600, releasedAt: regSec - 466 },
    });
  });
  await waitFor(() => expect(infoSlotEl("예상체결가")).toBeUndefined());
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
  expect(screen.queryByTestId("order-vi-bottom")).toBeNull();
  await waitFor(() => expect(screen.getByTestId("order-vi-sparkline").querySelectorAll("rect.od-vi-spark-bar")).toHaveLength(1));

  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: { t: triggeredAt + 10, asks: [{ price: BASE + 100, qty: 50 }], bids: [{ price: BASE, qty: 80 }], totalAskQty: 50, totalBidQty: 80, expected: { price: 77_500, qty: 450 } },
      });
    }
  });
  await waitFor(() => expect(screen.getByTestId("order-vi-sparkline").querySelectorAll("rect.od-vi-spark-bar")).toHaveLength(2));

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
  expect(screen.getByTestId("order-vi-sparkline").querySelectorAll("rect.od-vi-spark-bar")).toHaveLength(2);

  await act(async () => {
    env.socket.emit({
      type: "vi_expected_snapshot",
      symbol: CODE,
      market: "krx",
      triggeredAt,
      points: [
        { t: triggeredAt + 5, price: 77_200, qty: 300 },
        { t: triggeredAt + 10, price: 77_500, qty: 450 },
        { t: triggeredAt + 16, price: 77_900, qty: 600 },
      ],
    });
  });
  await waitFor(() => expect(screen.getByTestId("order-vi-sparkline").querySelectorAll("rect.od-vi-spark-bar")).toHaveLength(3));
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

test("10호가창과 호가주문창은 하단 상태바에서 실시간 끊김·구독 거절을 같은 구조로 보이고 구분선 설정을 공유한다", async () => {
  const env = setupOrderEnv();
  const { client, unmount } = renderWithProviders(
    <>
      <BookWindow id={windowId("book")} />
      <OrderWindow id={windowId("order")} />
    </>,
  );

  await waitFor(() => expect(screen.getAllByTestId("price-ladder")).toHaveLength(2));
  const book = screen.getByTestId("book-window");
  const order = screen.getByTestId("order-window");

  expect(within(book).getByTestId("book-totals").classList.contains("mw-footer")).toBe(true);
  expect(within(order).getByTestId("order-totals").classList.contains("mw-footer")).toBe(true);
  expect(within(book).getByTestId("book-status-slot").classList.contains("mw-status-slot")).toBe(true);
  expect(within(order).getByTestId("order-status-slot").classList.contains("mw-status-slot")).toBe(true);
  expect(within(order).getByTestId("order-colhead").getAttribute("role")).toBe("row");

  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({ type: "feed_link", sub, live: false, at: 1 });
    }
  });

  const bookDown = await within(book).findByTestId("feed-down");
  const orderDown = await within(order).findByTestId("feed-down");
  expect(within(book).getByTestId("book-status-slot").contains(bookDown)).toBe(true);
  expect(within(order).getByTestId("order-status-slot").contains(orderDown)).toBe(true);
  expect(bookDown.getAttribute("data-tone")).toBe("warn");
  expect(orderDown.getAttribute("data-tone")).toBe("warn");
  expect(bookDown.textContent).toContain("실시간 끊김");
  expect(orderDown.textContent).toContain("실시간 끊김");

  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({ type: "sub_error", sub, code: "realtime_limit" });
    }
  });

  const bookRejected = await within(book).findByTestId("feed-rejected");
  const orderRejected = await within(order).findByTestId("feed-rejected");
  expect(within(book).getByTestId("book-status-slot").contains(bookRejected)).toBe(true);
  expect(within(order).getByTestId("order-status-slot").contains(orderRejected)).toBe(true);
  expect(bookRejected.getAttribute("data-tone")).toBe("warn");
  expect(orderRejected.getAttribute("data-tone")).toBe("warn");
  expect(bookRejected.textContent).toBe(orderRejected.textContent);

  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({ type: "feed_subscribed", sub, kind: "book" });
    }
  });
  await waitFor(() => expect(within(book).queryByTestId("feed-rejected")).toBeNull());
  expect(within(order).queryByTestId("feed-rejected")).toBeNull();

  const bookLadder = book.querySelector(".bk-ladder")!;
  const orderLadder = within(order).getByTestId("order-ladder");
  expect(bookLadder.hasAttribute("data-divider")).toBe(true);
  expect(orderLadder.hasAttribute("data-divider")).toBe(true);

  fireEvent.click(within(book).getByTestId("book-settings-button"));
  const bookPop = await screen.findByTestId("book-settings");
  fireEvent.click(within(bookPop).getByRole("checkbox", { name: "구분선" }));
  expect(bookLadder.hasAttribute("data-divider")).toBe(false);
  expect(orderLadder.hasAttribute("data-divider")).toBe(false);
  expect(useUiStore.getState().prefs.orderSettings.divider).toBe(false);

  client.clear();
  unmount();
});

test("호가주문창은 VI 활성 시 열 머리를 예상체결 머리 한 슬롯으로 대체하고 끝 전체호가 버튼과 접근성 라벨을 제공한다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const regMs = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(regMs);
  const regSec = Math.floor(regMs / 1000);
  const triggeredAt = regSec - 20;

  const env = setupOrderEnv({ priceLimits: { upperLimit: 91_000, lowerLimit: 49_000 } });
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByTestId("price-ladder");
  expect(screen.getByTestId("order-colhead")).toBeTruthy();
  await waitFor(() => expect(screen.getByTestId("order-explorer").hasAttribute("disabled")).toBe(false));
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
  expect(viTop.classList.contains("od-xhead")).toBe(true);
  expect(screen.queryByTestId("order-colhead")).toBeNull();
  expect(viTop.querySelector("button button")).toBeNull();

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

  const explorerBtn = within(viTop).getByTestId("order-explorer");
  expect(explorerBtn.getAttribute("data-short")).toBe("전체");
  expect(explorerBtn.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(explorerBtn);

  await waitFor(() => expect(screen.queryByTestId("order-vi-top")).toBeNull());
  const colhead = screen.getByTestId("order-colhead");
  expect(within(colhead).getByTestId("order-explorer").getAttribute("aria-pressed")).toBe("true");

  view.client.clear();
  view.unmount();
});

test("feedRejectionText는 호가·체결·프로그램 대상어에 맞는 조사로 거절 문장을 만든다", () => {
  expect(feedRejectionText("realtime_limit")).toBe("실시간 자리가 부족해 호가가 갱신되지 않습니다");
  expect(feedRejectionText("realtime_limit", "체결")).toBe("실시간 자리가 부족해 체결이 갱신되지 않습니다");
  expect(feedRejectionText("kiwoom_unavailable", "프로그램")).toBe("키움에 연결되지 않아 프로그램이 갱신되지 않습니다");
  expect(feedRejectionText("bad_request", "호가")).toBe("호가를 구독하지 못했습니다");
  expect(feedRejectionText("bad_request", "체결")).toBe("체결을 구독하지 못했습니다");
  expect(feedRejectionText("bad_request", "프로그램")).toBe("프로그램을 구독하지 못했습니다");
  expect(feedRejectionText("unknown_symbol", "체결")).toBe("알 수 없는 종목입니다");
});
