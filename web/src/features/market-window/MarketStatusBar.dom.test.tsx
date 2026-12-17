// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { FeedEvent } from "../../feed/marketSocket";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useServerClock } from "../../api/serverClock";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { BrokersWindow } from "../brokers/BrokersWindow";
import { OrderWindow } from "../order/OrderWindow";
import { CODE, setupOrderEnv } from "../order/orderTestHarness";
import { TradesWindow } from "../trades/TradesWindow";
import { shownRejection } from "../../feed/shownRejection";
import { feedRejectionText } from "./feedStatus";

afterEach(() => {
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  marketSocket.routeFeeds(null);
  marketSocket.stop();
});

resetDomAfterEach();

test("feedRejectionText는 호가·체결·프로그램 대상어에 맞는 조사로 거절 문장을 만든다", () => {
  expect(feedRejectionText("realtime_limit")).toBe("실시간 자리가 부족해 호가가 갱신되지 않습니다");
  expect(feedRejectionText("realtime_limit", "체결")).toBe("실시간 자리가 부족해 체결이 갱신되지 않습니다");
  expect(feedRejectionText("bad_request", "호가")).toBe("호가를 구독하지 못했습니다");
  expect(feedRejectionText("bad_request", "체결")).toBe("체결을 구독하지 못했습니다");
  expect(feedRejectionText("bad_request", "프로그램")).toBe("프로그램을 구독하지 못했습니다");
  expect(feedRejectionText("unknown_symbol", "체결")).toBe("알 수 없는 종목입니다");
});

test("창은 연결 끊김을 거절로 보이지 않고, 자리 부족은 로컬 서버의 거래 중인 종목에서만 보인다", () => {
  const localOpen = { publicMode: false, feedClosed: false };
  expect(shownRejection("kiwoom_unavailable", localOpen)).toBeNull();
  expect(shownRejection("realtime_limit", localOpen)).toBe("realtime_limit");
  expect(shownRejection("realtime_limit", { publicMode: true, feedClosed: false })).toBeNull();
  expect(shownRejection("realtime_limit", { publicMode: false, feedClosed: true })).toBeNull();
  expect(shownRejection("unknown_symbol", { publicMode: true, feedClosed: true })).toBe("unknown_symbol");
  expect(shownRejection(null, localOpen)).toBeNull();
});

test("10호가창과 호가주문창은 끊겨도 화면을 그대로 두고 구독 거절만 하단에 같은 구조로 보이며 구분선 설정을 공유한다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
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
  expect(within(order).getByTestId("order-colhead").classList.contains("ui-colhead")).toBe(true);
  expect(within(book).getByTestId("book-column-head").classList.contains("ui-colhead")).toBe(true);

  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({ type: "feed_link", sub, live: false, at: 1 });
    }
  });

  await act(async () => vi.advanceTimersByTimeAsync(100));
  for (const win of [book, order]) {
    expect(within(win).getByTestId("price-ladder")).toBeTruthy();
    expect(win.querySelector("[data-stale]")).toBeNull();
    expect(within(win).queryByText(/끊김|다시 잇는 중/)).toBeNull();
  }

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
  fireEvent.click(within(bookPop).getByRole("switch", { name: "구분선" }));
  expect(bookLadder.hasAttribute("data-divider")).toBe(false);
  expect(orderLadder.hasAttribute("data-divider")).toBe(false);
  expect(useUiStore.getState().prefs.orderSettings.divider).toBe(false);

  client.clear();
  unmount();
});

test("10호가창·호가주문창·체결창·거래원창은 끊긴 이유와 관계없이 끊김 문구를 보이지 않는다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  setupOrderEnv();
  const subscribers = new Map<string, { readonly kind: "book" | "trades" | "brokers"; readonly deliver: (event: FeedEvent) => void }>();
  marketSocket.routeFeeds({
    handles: (request) => request.kind === "book" || request.kind === "trades" || request.kind === "brokers",
    subscribe: (request, sub, handler) => {
      if (request.kind === "book" || request.kind === "trades" || request.kind === "brokers") {
        subscribers.set(sub, { kind: request.kind, deliver: handler });
      }
      return () => {
        subscribers.delete(sub);
      };
    },
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        ...s.layout.windows,
        { id: windowId("book"), link: "a", kind: "book" },
        { id: windowId("trades"), link: "a", kind: "trades" },
        { id: windowId("brokers"), link: "a", kind: "brokers" },
      ],
    },
  }));
  const { client, unmount } = renderWithProviders(
    <>
      <BookWindow id={windowId("book")} />
      <OrderWindow id={windowId("order")} />
      <TradesWindow id={windowId("trades")} />
      <BrokersWindow id={windowId("brokers")} />
    </>,
  );

  await waitFor(() => expect(screen.getAllByTestId("price-ladder")).toHaveLength(2));
  await waitFor(() => {
    const kinds = new Set([...subscribers.values()].map((entry) => entry.kind));
    expect(kinds.has("book") && kinds.has("trades") && kinds.has("brokers")).toBe(true);
  });

  await act(async () => {
    for (const [sub, entry] of subscribers) {
      entry.deliver({ type: "feed_link", sub, live: false, at: 1, reason: "connection_limit" });
    }
  });

  const book = screen.getByTestId("book-window");
  const order = screen.getByTestId("order-window");
  const trades = screen.getByTestId("trades-window");
  const brokers = screen.getByTestId("brokers-window");
  await act(async () => vi.advanceTimersByTimeAsync(100));
  for (const win of [book, order, trades, brokers]) {
    const marks = within(win).queryAllByText(/끊김|다시 잇는 중|상한 초과/);
    expect(marks.filter((mark) => mark.closest('[data-testid="trade-gap"]') === null)).toEqual([]);
  }

  client.clear();
  unmount();
});
