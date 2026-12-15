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
import { feedDownText, feedRejectionText, resolveFeedStatus } from "./feedStatus";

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
  expect(feedRejectionText("kiwoom_unavailable", "프로그램")).toBe("시세에 연결되지 않아 프로그램이 갱신되지 않습니다");
  expect(feedRejectionText("bad_request", "호가")).toBe("호가를 구독하지 못했습니다");
  expect(feedRejectionText("bad_request", "체결")).toBe("체결을 구독하지 못했습니다");
  expect(feedRejectionText("bad_request", "프로그램")).toBe("프로그램을 구독하지 못했습니다");
  expect(feedRejectionText("unknown_symbol", "체결")).toBe("알 수 없는 종목입니다");
});

test("feedDownText는 connection_limit 사유일 때 동시 연결 상한 초과 안내를 반환한다", () => {
  expect(feedDownText(null)).toBe("실시간 끊김 · 다시 잇는 중");
  expect(feedDownText(null, null)).toBe("실시간 끊김 · 다시 잇는 중");
  expect(feedDownText(Date.parse("2026-11-09T10:00:05+09:00"))).toBe("실시간 끊김 · 10:00:05부터 · 다시 잇는 중");
  expect(feedDownText(null, "connection_limit")).toBe("동시 연결 상한 초과 · 60초마다 다시 시도");
  expect(feedDownText(Date.parse("2026-11-09T10:00:05+09:00"), "connection_limit")).toBe("동시 연결 상한 초과 · 60초마다 다시 시도");
});

test("resolveFeedStatus는 정규장 마감 종목에서 realtime_limit과 일반 끊김만 숨기고 다른 오류는 유지한다", () => {
  expect(resolveFeedStatus({ connected: false, rejected: "realtime_limit", downSince: 1000, downReason: null }, true)).toEqual({
    connected: true,
    rejected: null,
    downSince: null,
    downReason: null,
  });
  expect(resolveFeedStatus({ connected: false, rejected: "unknown_symbol", downSince: 1000, downReason: null }, true)).toEqual({
    connected: true,
    rejected: "unknown_symbol",
    downSince: null,
    downReason: null,
  });
  expect(resolveFeedStatus({ connected: false, rejected: null, downSince: 1000, downReason: "connection_limit" }, true)).toEqual({
    connected: false,
    rejected: null,
    downSince: 1000,
    downReason: "connection_limit",
  });
  const live = { connected: false, rejected: "realtime_limit" as const, downSince: 1000, downReason: null };
  expect(resolveFeedStatus(live, false)).toBe(live);
});

test("10호가창과 호가주문창은 하단 상태바에서 실시간 끊김·구독 거절을 같은 구조로 보이고 구분선 설정을 공유한다", async () => {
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

test("10호가창·호가주문창·체결창·거래원창은 connection_limit 사유를 표시하고 일반 끊김 전환·복구 시 갱신한다", async () => {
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
  for (const win of [book, order, trades, brokers]) {
    const down = await within(win).findByTestId("feed-down");
    expect(down.getAttribute("data-tone")).toBe("warn");
    expect(down.textContent).toBe("동시 연결 상한 초과 · 60초마다 다시 시도");
  }
  expect(within(brokers).getAllByText("동시 연결 상한 초과 · 60초마다 다시 시도")).toHaveLength(1);

  await act(async () => {
    for (const [sub, entry] of subscribers) {
      entry.deliver({ type: "feed_link", sub, live: false, at: 2 });
    }
  });
  for (const win of [book, order, trades]) {
    await waitFor(() => expect(within(win).getByTestId("feed-down").textContent).toContain("실시간 끊김"));
  }
  await waitFor(() => expect(within(brokers).queryByTestId("feed-down")).toBeNull());

  await act(async () => {
    for (const [sub, entry] of subscribers) {
      if (entry.kind === "brokers") entry.deliver({ type: "feed_link", sub, live: false, at: 3, reason: "connection_limit" });
    }
  });
  await waitFor(() => expect(within(brokers).getByTestId("feed-down").textContent).toBe("동시 연결 상한 초과 · 60초마다 다시 시도"));

  await act(async () => {
    for (const [sub, entry] of subscribers) {
      if (entry.kind === "brokers") entry.deliver({ type: "sub_error", sub, code: "realtime_limit" });
    }
  });
  await waitFor(() => expect(within(brokers).getByText("거래원을 받지 못했습니다")).toBeTruthy());
  expect(within(brokers).queryByTestId("feed-down")).toBeNull();

  await act(async () => {
    for (const [sub, entry] of subscribers) {
      if (entry.kind === "brokers") entry.deliver({ type: "feed_link", sub, live: false, at: 4, reason: "connection_limit" });
    }
  });
  await waitFor(() => expect(within(brokers).getByText("거래원을 받지 못했습니다")).toBeTruthy());
  expect(within(brokers).queryByTestId("feed-down")).toBeNull();

  await act(async () => {
    for (const [sub, entry] of subscribers) {
      entry.deliver({ type: "feed_subscribed", sub, kind: entry.kind });
    }
  });

  for (const win of [book, order, trades, brokers]) {
    await waitFor(() => expect(within(win).queryByTestId("feed-down")).toBeNull());
  }

  client.clear();
  unmount();
});
