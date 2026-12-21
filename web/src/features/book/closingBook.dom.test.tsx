// @vitest-environment happy-dom
import { type ReactElement, useState } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import { useServerClock } from "../../api/serverClock";
import { windowId } from "../../layout/kinds";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { OrderWindow } from "../order/OrderWindow";
import { BASE, CODE, ORDER_BOOK, setupOrderEnv, type OrderTestEnv } from "../order/orderTestHarness";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { BookWindow } from "./BookWindow";

afterEach(() => {
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  marketSocket.stop();
});

resetDomAfterEach();

const CLOSING_NOTE = "15:30 마감 호가";
const NXT_CLOSING_NOTE = "20:00 마감 호가";
const kst = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);

const WINDOWS: readonly { readonly name: string; readonly element: () => ReactElement }[] = [
  { name: "10호가창", element: () => <BookWindow id={windowId("book")} /> },
  { name: "호가주문창", element: () => <OrderWindow id={windowId("order")} /> },
];

const depthFrame = (clock: string, scale: number) => ({
  t: kst(clock),
  asks: [{ price: BASE + 100, qty: 500 * scale }, { price: BASE + 200, qty: 400 * scale }],
  bids: [{ price: BASE, qty: 600 * scale }, { price: BASE - 100, qty: 300 * scale }],
  totalAskQty: 900 * scale,
  totalBidQty: 900 * scale,
  expected: null,
});

const zeroQuantities = (clock: string) => ({
  ...depthFrame(clock, 0),
  expected: null,
});

const emptyFrame = (clock: string) => ({ t: kst(clock), asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null });

const depthPoint = (clock: string, scale: number): QuoteDepthPoint => ({
  t: kst(clock),
  asks: [[BASE + 100, 500 * scale], [BASE + 200, 400 * scale]],
  bids: [[BASE, 600 * scale], [BASE - 100, 300 * scale]],
});

async function openAt(clock: string, element: ReactElement, setup: (env: OrderTestEnv) => void = () => {}, nxtEnabled = false) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse(`2026-11-09T${clock}+09:00`));
  const env = setupOrderEnv({ nxtEnabled });
  setup(env);
  const view = renderWithProviders(element);
  await screen.findByTestId("price-ladder");
  return { env, view };
}

const quantities = (): string[] =>
  [...screen.getByTestId("price-ladder").querySelectorAll(".mw-qty-value")].map((el) => el.textContent ?? "");

async function emit(env: OrderTestEnv, book: ReturnType<typeof depthFrame>) {
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) env.socket.emit({ type: "feed_book", sub, book });
  });
}

for (const { name, element } of WINDOWS) {
  test(`${name}: 15:30 뒤 빈 호가가 와도 앞 호가의 잔량과 마감 표시가 남는다`, async () => {
    const { env, view } = await openAt("15:29:30", element());
    await emit(env, depthFrame("15:29:58", 1));
    await waitFor(() => expect(quantities()).toContain("500"));
    expect(screen.queryByText(CLOSING_NOTE)).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(33_000);
    });
    await emit(env, emptyFrame("15:30:02"));
    expect(quantities()).toContain("500");
    expect(quantities()).toContain("600");
    await waitFor(() => expect(screen.getByText(CLOSING_NOTE)).toBeTruthy());
    view.client.clear();
    view.unmount();
  });

  test(`${name}: 15:30 뒤 가격은 있고 잔량이 모두 0인 호가가 와도 앞 호가의 잔량이 남는다`, async () => {
    const { env, view } = await openAt("15:29:30", element());
    await emit(env, depthFrame("15:29:58", 1));
    await waitFor(() => expect(quantities()).toContain("500"));

    await act(async () => {
      vi.advanceTimersByTime(33_000);
    });
    await emit(env, zeroQuantities("15:30:02"));
    expect(quantities()).toContain("500");
    expect(quantities()).toContain("600");
    await waitFor(() => expect(screen.getByText(CLOSING_NOTE)).toBeTruthy());
    view.client.clear();
    view.unmount();
  });

  test(`${name}: 15:30 뒤에 새로 열어도 서버의 15:30 분 이하 마지막 잔량 호가가 마감 호가로 보인다`, async () => {
    const { env, view } = await openAt("15:40:00", element(), (setup) => {
      setup.orderBook = { ...ORDER_BOOK, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 };
      setup.quoteDepthPoints = [depthPoint("15:28:00", 1), depthPoint("15:29:00", 2), { t: kst("15:30:00"), asks: [[BASE + 100, 0]], bids: [[BASE, 0]] }, depthPoint("15:31:00", 9)];
    });
    await waitFor(() => expect(quantities()).toContain("1,000"));
    expect(quantities()).toContain("1,200");
    expect(quantities()).not.toContain("4,500");
    await waitFor(() => expect(screen.getByText(CLOSING_NOTE)).toBeTruthy());
    expect(env.quoteDepthCalls()).toBe(1);

    await emit(env, depthFrame("15:40:05", 3));
    await waitFor(() => expect(quantities()).toContain("1,500"));
    expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
    view.client.clear();
    view.unmount();
  });
}

test("15:30 전에 새로 열면 마감 호가를 묻지 않는다", async () => {
  const { env, view } = await openAt("15:00:00", <BookWindow id={windowId("book")} />, (setup) => {
    setup.quoteDepthPoints = [depthPoint("14:59:00", 1)];
  });
  await emit(env, depthFrame("15:00:01", 1));
  await waitFor(() => expect(quantities()).toContain("500"));
  expect(env.quoteDepthCalls()).toBe(0);
  expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
  view.client.clear();
  view.unmount();
});

test("NXT 지원 종목은 20:00 전에는 마감 호가를 묻지 않는다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T15:40:00+09:00"));
  const env = setupOrderEnv({ nxtEnabled: true });
  env.orderBook = { ...ORDER_BOOK, asks: [], bids: [] };
  env.quoteDepthPoints = [depthPoint("15:29:00", 1)];
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  expect(env.quoteDepthCalls()).toBe(0);
  expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
  view.client.clear();
  view.unmount();
});

test("10호가창과 호가주문창을 함께 열어도 마감 호가는 한 번만 묻는다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T15:40:00+09:00"));
  const env = setupOrderEnv({ nxtEnabled: false });
  env.orderBook = { ...ORDER_BOOK, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 };
  env.quoteDepthPoints = [depthPoint("15:29:00", 2)];
  const view = renderWithProviders(
    <>
      <BookWindow id={windowId("book")} />
      <OrderWindow id={windowId("order")} />
    </>,
  );
  await waitFor(() => expect(screen.getAllByText(CLOSING_NOTE)).toHaveLength(2));
  expect(env.quoteDepthCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

test("마감 호가 자료가 아직 없으면 30초 간격으로 다시 묻고 오면 채운다", async () => {
  const { env, view } = await openAt("15:40:00", <BookWindow id={windowId("book")} />, (setup) => {
    setup.orderBook = { ...ORDER_BOOK, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 };
  });
  await waitFor(() => expect(env.quoteDepthCalls()).toBe(1));
  await act(async () => {
    vi.advanceTimersByTime(29_000);
  });
  expect(env.quoteDepthCalls()).toBe(1);
  expect(screen.queryByText(CLOSING_NOTE)).toBeNull();

  env.quoteDepthPoints = [depthPoint("15:29:00", 2)];
  await act(async () => {
    vi.advanceTimersByTime(2_000);
  });
  await waitFor(() => expect(quantities()).toContain("1,000"));
  expect(env.quoteDepthCalls()).toBe(2);
  expect(screen.getByText(CLOSING_NOTE)).toBeTruthy();
  view.client.clear();
  view.unmount();
});

test("15:30:30에 연 창이 15:29 점만 받으면 15:30 분 점이 올 때까지 다시 묻고 오면 바꾼다", async () => {
  const { env, view } = await openAt("15:30:30", <BookWindow id={windowId("book")} />, (setup) => {
    setup.orderBook = { ...ORDER_BOOK, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 };
    setup.quoteDepthPoints = [depthPoint("15:29:00", 2)];
  });
  await waitFor(() => expect(quantities()).toContain("1,000"));
  expect(env.quoteDepthCalls()).toBe(1);

  env.quoteDepthPoints = [depthPoint("15:29:00", 2), depthPoint("15:30:00", 3)];
  await act(async () => {
    vi.advanceTimersByTime(31_000);
  });
  await waitFor(() => expect(quantities()).toContain("1,500"));
  expect(env.quoteDepthCalls()).toBe(2);
  await act(async () => {
    vi.advanceTimersByTime(5 * 60_000);
  });
  expect(env.quoteDepthCalls()).toBe(2);
  view.client.clear();
  view.unmount();
});

test("15:32 뒤에 받은 자료는 15:30 분 점이 없어도 확정하고 더 묻지 않는다", async () => {
  const { env, view } = await openAt("15:33:00", <BookWindow id={windowId("book")} />, (setup) => {
    setup.orderBook = { ...ORDER_BOOK, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 };
    setup.quoteDepthPoints = [depthPoint("15:29:00", 2)];
  });
  await waitFor(() => expect(quantities()).toContain("1,000"));
  await act(async () => {
    vi.advanceTimersByTime(5 * 60_000);
  });
  expect(env.quoteDepthCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

test("자료가 없는 종목은 16:00 뒤에 받은 빈 응답에서 묻기를 멈춘다", async () => {
  const { env, view } = await openAt("16:05:00", <BookWindow id={windowId("book")} />, (setup) => {
    setup.orderBook = { ...ORDER_BOOK, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 };
  });
  await waitFor(() => expect(env.quoteDepthCalls()).toBe(1));
  await act(async () => {
    vi.advanceTimersByTime(5 * 60_000);
  });
  expect(env.quoteDepthCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

const ZERO_SNAPSHOT: OrderBook = {
  ...ORDER_BOOK,
  asks: ORDER_BOOK.asks.map(({ price }) => ({ price, quantity: 0 })),
  bids: ORDER_BOOK.bids.map(({ price }) => ({ price, quantity: 0 })),
  totalAskQuantity: 0,
  totalBidQuantity: 0,
  bookTime: null,
};
const EMPTY_SNAPSHOT: OrderBook = { ...ZERO_SNAPSHOT, asks: [], bids: [] };

function hideable(element: ReactElement): { readonly element: ReactElement; readonly show: (visible: boolean) => void } {
  let setVisible: (visible: boolean) => void = () => {};
  function Hideable() {
    const [visible, set] = useState(true);
    setVisible = set;
    return <WindowVisibleProvider value={visible}>{element}</WindowVisibleProvider>;
  }
  return { element: <Hideable />, show: (visible) => act(() => setVisible(visible)) };
}

async function reopenAt(iso: string, env: OrderTestEnv, show: (visible: boolean) => void) {
  show(false);
  vi.setSystemTime(Date.parse(iso));
  act(() => useServerClock.getState().observe(new Date().toUTCString(), performance.now()));
  const before = env.api.calls.filter((call) => call.pathname.endsWith("/order-book")).length;
  show(true);
  await waitFor(() => expect(env.api.calls.filter((call) => call.pathname.endsWith("/order-book")).length).toBeGreaterThan(before));
  await act(async () => {
    vi.advanceTimersByTime(500);
  });
}

async function passTo(iso: string) {
  vi.setSystemTime(Date.parse(iso) - 1_000);
  act(() => useServerClock.getState().observe(new Date().toUTCString(), performance.now()));
  await act(async () => {
    vi.advanceTimersByTime(2_000);
  });
}

for (const { name, element } of WINDOWS) {
  test(`${name}: NXT 지원 종목은 20:00 뒤 잔량이 0인 호가가 와도 마지막 잔량이 다음 거래일 06:00까지 남는다`, async () => {
    const { env, view } = await openAt("19:59:30", element(), () => {}, true);
    await emit(env, depthFrame("19:59:40", 1));
    await waitFor(() => expect(quantities()).toContain("500"));
    expect(screen.queryByText(NXT_CLOSING_NOTE)).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(33_000);
    });
    await emit(env, zeroQuantities("20:00:02"));
    expect(quantities()).toContain("500");
    await waitFor(() => expect(screen.getByText(NXT_CLOSING_NOTE)).toBeTruthy());

    await passTo("2026-11-10T00:00:00+09:00");
    expect(quantities()).toContain("500");
    expect(screen.getByText(`11/09 ${NXT_CLOSING_NOTE}`)).toBeTruthy();

    await passTo("2026-11-10T06:00:00+09:00");
    expect(quantities()).not.toContain("500");
    expect(screen.queryByText(`11/09 ${NXT_CLOSING_NOTE}`)).toBeNull();
    view.client.clear();
    view.unmount();
  });

  test(`${name}: NXT 지원 종목을 새벽에 새로 열어도 서버의 전날 20:00 마감 호가를 보인다`, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.parse("2026-11-10T01:15:35+09:00"));
    const env = setupOrderEnv({ nxtEnabled: true });
    env.orderBook = ZERO_SNAPSHOT;
    env.quoteDepthPoints = [depthPoint("15:30:00", 1), depthPoint("19:59:00", 2)];
    const view = renderWithProviders(element());
    await waitFor(() => expect(screen.getByText(`11/09 ${NXT_CLOSING_NOTE}`)).toBeTruthy());
    expect(quantities()).toContain("1,000");
    const asked = env.api.calls.find((call) => call.pathname.endsWith("/quote-depth"));
    expect(asked?.url.search).toContain("from=2026-11-09&to=2026-11-09");
    expect(env.quoteDepthCalls()).toBe(1);
    view.client.clear();
    view.unmount();
  });

  for (const [kind, snapshot] of [["잔량이 0인", ZERO_SNAPSHOT], ["빈", EMPTY_SNAPSHOT]] as const) {
    test(`${name}: 숨긴 창을 다음 날 다시 열어 ${kind} 호가를 받으면 전날 잔량을 보이지 않고 15:30 뒤에는 그날 마감 호가를 묻는다`, async () => {
      const target = hideable(element());
      const { env, view } = await openAt("15:29:30", target.element);
      await emit(env, depthFrame("15:29:58", 1));
      await waitFor(() => expect(quantities()).toContain("500"));

      env.orderBook = snapshot;
      await reopenAt("2026-11-10T10:00:00+09:00", env, target.show);
      expect(quantities()).not.toContain("500");
      expect(quantities()).not.toContain("600");
      expect(env.quoteDepthCalls()).toBe(0);

      await reopenAt("2026-11-10T15:40:00+09:00", env, target.show);
      await waitFor(() => expect(env.quoteDepthCalls()).toBe(1));
      expect(quantities()).not.toContain("500");
      view.client.clear();
      view.unmount();
    });
  }

  test(`${name}: 창을 닫지 않고 자정을 넘기면 마감 호가에 날짜가 붙고 다음 거래일 06:00에 사라진다`, async () => {
    const { env, view } = await openAt("15:29:30", element());
    await emit(env, depthFrame("15:29:58", 1));
    await act(async () => {
      vi.advanceTimersByTime(33_000);
    });
    await emit(env, zeroQuantities("15:30:02"));
    await waitFor(() => expect(screen.getByText(CLOSING_NOTE)).toBeTruthy());

    vi.setSystemTime(Date.parse("2026-11-09T23:59:59+09:00"));
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText(`11/09 ${CLOSING_NOTE}`)).toBeTruthy();
    expect(quantities()).toContain("500");

    await passTo("2026-11-10T06:00:00+09:00");
    expect(screen.queryByText(`11/09 ${CLOSING_NOTE}`)).toBeNull();
    expect(quantities()).not.toContain("500");
    view.client.clear();
    view.unmount();
  });

  test(`${name}: NXT 지원 종목은 15:30 뒤 잔량이 0인 호가를 그대로 보인다`, async () => {
    const { env, view } = await openAt("15:40:00", element(), () => {}, true);
    await emit(env, depthFrame("15:40:01", 1));
    await waitFor(() => expect(quantities()).toContain("500"));
    await emit(env, zeroQuantities("15:40:02"));
    await waitFor(() => expect(quantities()).not.toContain("500"));
    view.client.clear();
    view.unmount();
  });

  for (const clock of ["10:00", "15:25"]) {
    test(`${name}: NXT 미지원 종목도 ${clock}에는 잔량이 0인 호가를 그대로 보인다`, async () => {
      const { env, view } = await openAt(`${clock}:00`, element());
      await emit(env, depthFrame(`${clock}:01`, 1));
      await waitFor(() => expect(quantities()).toContain("500"));
      await emit(env, zeroQuantities(`${clock}:02`));
      await waitFor(() => expect(quantities()).not.toContain("500"));
      view.client.clear();
      view.unmount();
    });
  }

  test(`${name}: 종목 정보가 잔량 0 호가보다 늦게 와도 마지막 잔량이 마감 호가로 보인다`, async () => {
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { env, view } = await openAt("15:30:05", element(), () => {
      const delegate = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (new URL(url, "http://localhost").pathname === `/api/symbols/${CODE}`) await released;
        return delegate(input, init);
      });
    });
    await emit(env, depthFrame("15:30:06", 1));
    await waitFor(() => expect(quantities()).toContain("500"));
    await emit(env, zeroQuantities("15:30:08"));
    await act(async () => release());
    await waitFor(() => expect(screen.getByText(CLOSING_NOTE)).toBeTruthy());
    expect(quantities()).toContain("500");
    view.client.clear();
    view.unmount();
  });

  test(`${name}: 오전에 숨긴 창을 마감 뒤 다시 열면 오전 잔량이 아니라 서버의 마감 호가를 보인다`, async () => {
    const target = hideable(element());
    const { env, view } = await openAt("10:00:00", target.element);
    await emit(env, depthFrame("10:00:01", 1));
    await waitFor(() => expect(quantities()).toContain("500"));
    env.orderBook = EMPTY_SNAPSHOT;
    env.quoteDepthPoints = [depthPoint("15:30:00", 3)];
    await reopenAt("2026-11-09T15:40:00+09:00", env, target.show);
    await waitFor(() => expect(quantities()).toContain("1,500"));
    expect(quantities()).not.toContain("500");
    expect(screen.getByText(CLOSING_NOTE)).toBeTruthy();
    view.client.clear();
    view.unmount();
  });
}

test("PC 시계의 날짜가 서버와 달라도 오늘 받은 조회 호가를 전날 잔량으로 보지 않는다", async () => {
  const { view } = await openAt("10:00:00", <BookWindow id={windowId("book")} />, () => {
    useServerClock.getState().observe("Mon, 09 Nov 2026 01:00:00 GMT", performance.now());
    vi.setSystemTime(Date.parse("2026-11-07T10:00:00+09:00"));
  });
  await waitFor(() => expect(quantities()).toContain("500"));
  expect(quantities()).toContain("600");
  view.client.clear();
  view.unmount();
});
