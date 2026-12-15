// @vitest-environment happy-dom
import type { ReactElement } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import { windowId } from "../../layout/kinds";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { OrderWindow } from "../order/OrderWindow";
import { BASE, CODE, ORDER_BOOK, setupOrderEnv, type OrderTestEnv } from "../order/orderTestHarness";
import { BookWindow } from "./BookWindow";

afterEach(() => {
  vi.useRealTimers();
  marketSocket.stop();
});

resetDomAfterEach();

const CLOSING_NOTE = "15:30 마감 호가";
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

async function openAt(clock: string, element: ReactElement, setup: (env: OrderTestEnv) => void = () => {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse(`2026-11-09T${clock}+09:00`));
  const env = setupOrderEnv({ nxtEnabled: false });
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

test("NXT 지원 종목은 15:30 뒤에도 마감 호가를 묻지 않는다", async () => {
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
