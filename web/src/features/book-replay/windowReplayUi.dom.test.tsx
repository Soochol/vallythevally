// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { barInterval } from "../../chart/crosshairSync";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { useReplayStore } from "../../stores/replay";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { pointForTest, resetReplayStores } from "../../test/replayFixtures";
import { BookWindow } from "../book/BookWindow";
import { OrderWindow } from "../order/OrderWindow";
import { exitOrderLock, isOrderLockedNow } from "./useBookReplay";
import { BASE, openOrder, setupOrderEnv } from "../order/orderTestHarness";

resetDomAfterEach();
afterEach(() => {
  resetReplayStores();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const CODE = "005930" as SymbolCode;
const unixKst = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;

const DAY: BookReplayDay = {
  symbol: CODE,
  date: "20261109",
  coverage: "collected",
  previousClose: BASE,
  covered: [[540, 569], [586, 600]],
  books: [
    { minute: 540, asks: [[BASE + 200, 120], [BASE + 100, 100]], bids: [[BASE, 150], [BASE - 100, 140]], totalAsk: 390, totalBid: 540 },
    { minute: 586, asks: [[BASE + 300, 110], [BASE + 200, 95]], bids: [[BASE + 100, 130], [BASE, 120]], totalAsk: 355, totalBid: 550 },
  ],
  trades: [[540, 540 * 60 + 5, BASE + 100, 10]],
};

function setup() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T16:00:00+09:00"));
  const env = setupOrderEnv();
  env.openOrders = [openOrder("0000011", "buy", BASE, 5)];
  const baseFetch = globalThis.fetch;
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/meta`) return { status: 404, body: {} };
    if (call.pathname === `/api/symbols/${CODE}/book-replay`) return { body: DAY };
    return baseFetch(call.url.href, { method: call.method, headers: call.headers, body: call.rawBody ?? undefined });
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("book"), link: "a", kind: "book" },
        { id: windowId("order"), link: "a", kind: "order", venue: "krx" },
      ],
    },
  }));
  return env;
}

const bookWindow = () => screen.getByTestId("book-window");
const orderWindow = () => screen.getByTestId("order-window");

async function startReplayAt(clock: string, period: "1m" | "5m" = "5m") {
  await act(async () => {
    pointForTest(CODE, barInterval(unixKst(clock), period), null, windowId("cell-0"));
  });
}

test("복기 중에는 별도 열 머리 없이 바닥 가운데 시계 자리에 복기 시각이 오고 실시간 시계는 대체된다", async () => {
  setup();
  const view = renderWithProviders(<><BookWindow id={windowId("book")} /><OrderWindow id={windowId("order")} /></>);
  await waitFor(() => expect(within(orderWindow()).getAllByTestId("order-chip")).toHaveLength(1));
  expect(within(bookWindow()).queryByTestId("book-column-head")).toBeNull();
  expect(within(orderWindow()).queryByTestId("order-colhead")).toBeNull();

  await startReplayAt("09:00:00");

  await waitFor(() => {
    for (const root of [bookWindow(), orderWindow()]) {
      expect(within(root).queryByTestId("book-column-head")).toBeNull();
      expect(within(root).queryByTestId("order-colhead")).toBeNull();
      expect(within(root).queryByTestId("replay-head-time")).toBeNull();
      expect(within(root).queryByTestId("footer-ratio")).toBeNull();
      const clock = within(root).getByTestId("footer-clock");
      expect(clock.getAttribute("data-view")).toBe("replay");
      expect(clock.getAttribute("data-second")).toBe(String(unixKst("09:04:59")));
      expect(clock.textContent).toBe("09:04:59");
      expect(clock.hasAttribute("data-gap")).toBe(false);
      expect(clock.getAttribute("title")).toMatch(/^수집 호가 11\/09 09:04:59 · 매도\/매수 \d+\.\d{2}$/);
      expect(root.textContent).not.toContain("수집 호가");
    }
  });
  view.client.clear();
});

test("복기 중 호가주문창은 수량 줄 대신 잠금 줄을 보이고 내 주문 칩과 접수 합계를 숨기며 실시간 복귀로 되돌린다", async () => {
  setup();
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(screen.getAllByTestId("order-chip")).toHaveLength(1));
  expect(screen.getByTestId("order-quantity-row")).not.toBeNull();
  expect(screen.getByTestId("order-total-buy")).not.toBeNull();
  expect(screen.queryByTestId("summary-now-badge")).toBeNull();

  await startReplayAt("09:00:00");

  await waitFor(() => expect(screen.getByTestId("order-replay-lock").textContent).toContain("복기 중 · 주문 잠금"));
  expect(screen.queryByTestId("order-quantity-row")).toBeNull();
  expect(screen.queryByTestId("order-chip")).toBeNull();
  expect(screen.queryByTestId("order-total-buy")).toBeNull();
  expect(screen.queryByTestId("order-replay-banner")).toBeNull();
  expect(screen.getByTestId("summary-now-badge").getAttribute("title")).toBe("복기 시각이 아니라 지금 계좌 값");
  expect(screen.getByTestId("order-replay-exit").textContent).toBe("실시간 복귀");

  fireEvent.click(screen.getByTestId("order-replay-exit"));
  await waitFor(() => expect(screen.getAllByTestId("order-chip")).toHaveLength(1));
  expect(screen.getByTestId("order-quantity-row")).not.toBeNull();
  expect(screen.queryByTestId("order-replay-lock")).toBeNull();
  expect(useReplayStore.getState().replays.size).toBe(0);
  view.client.clear();
});

test("수량 입력은 잠금 줄로 바뀌었다 돌아와도 그대로다", async () => {
  setup();
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  const field = await screen.findByLabelText("수량");
  fireEvent.change(field, { target: { value: "37" } });
  expect((screen.getByLabelText("수량") as HTMLInputElement).value).toBe("37");

  await startReplayAt("09:00:00");
  await waitFor(() => expect(screen.getByTestId("order-replay-lock")).not.toBeNull());
  await act(async () => {
    resetReplayStores();
  });

  await waitFor(() => expect((screen.getByLabelText("수량") as HTMLInputElement).value).toBe("37"));
  view.client.clear();
});

test("수집이 끊긴 구간에서는 구간과 앞뒤 보기 단추를 보이고 누르면 그 분의 끝 시각으로 옮긴다", async () => {
  setup();
  const view = renderWithProviders(<><BookWindow id={windowId("book")} /><OrderWindow id={windowId("order")} /></>);
  await screen.findAllByTestId("price-ladder");

  await startReplayAt("09:30:00");

  await waitFor(() => {
    for (const root of [bookWindow(), orderWindow()]) {
      expect(within(root).getByText("호가 수집이 끊긴 구간입니다")).not.toBeNull();
      expect(within(root).getByTestId("replay-gap-range").textContent).toBe("09:30 ~ 09:46");
      expect(within(root).getByTestId("replay-gap-before").textContent).toBe("09:29 보기");
      expect(within(root).getByTestId("replay-gap-after").textContent).toBe("09:46 보기");
      expect(within(root).queryByTestId("book-column-head")).toBeNull();
      expect(within(root).queryByTestId("order-colhead")).toBeNull();
      expect(within(root).queryByTestId("replay-head-time")).toBeNull();
      expect(within(root).queryByTestId("footer-ratio")).toBeNull();
      const clock = within(root).getByTestId("footer-clock");
      expect(clock.getAttribute("data-view")).toBe("replay");
      expect(clock.hasAttribute("data-gap")).toBe(true);
    }
  });

  fireEvent.click(within(bookWindow()).getByTestId("replay-gap-before"));
  await waitFor(() => expect(within(bookWindow()).getByTestId("footer-clock").textContent).toBe("09:29:59"));
  expect(within(orderWindow()).getByTestId("footer-clock").textContent).toBe("09:29:59");
  expect(within(bookWindow()).getByTestId("price-ladder")).not.toBeNull();

  await startReplayAt("09:30:00");
  await waitFor(() => expect(within(orderWindow()).getByTestId("replay-gap-after")).not.toBeNull());
  fireEvent.click(within(orderWindow()).getByTestId("replay-gap-after"));
  await waitFor(() => expect(within(orderWindow()).getByTestId("footer-clock").textContent).toBe("09:46:59"));
  view.client.clear();
});

test("복기 중 정보 카드는 시가 고가 저가 기준가를 그 시각 값으로 보인다", async () => {
  setup();
  const view = renderWithProviders(<><BookWindow id={windowId("book")} /><OrderWindow id={windowId("order")} /></>);
  await screen.findAllByTestId("price-ladder");

  await startReplayAt("09:00:00");

  await waitFor(() => {
    for (const root of [bookWindow(), orderWindow()]) {
      const card = within(root).getByTestId("ladder-info-layer");
      for (const label of ["시가", "고가", "저가", "기준가"]) expect(card.textContent).toContain(label);
    }
  });
  view.client.clear();
});

test("그룹 복기가 다른 종목이면 잠그지 않고 같은 종목일 때만 잠금과 실시간 복귀가 자기 그룹을 가리킨다", () => {
  setup();
  const order = windowId("order");
  const other: SymbolCode = "000660";
  useReplayStore.getState().open("link:a", windowId("cell-0"), other);
  useReplayStore.getState().open("link:b", windowId("cell-0"), CODE);

  expect(isOrderLockedNow(CODE, order)).toBe(false);

  useReplayStore.getState().close("link:a");
  useReplayStore.getState().open("link:a", windowId("cell-0"), CODE);
  expect(isOrderLockedNow(CODE, order)).toBe(true);
  exitOrderLock(CODE, order);

  expect(isOrderLockedNow(CODE, order)).toBe(false);
  expect([...useReplayStore.getState().replays.keys()]).toEqual(["link:b"]);
});
