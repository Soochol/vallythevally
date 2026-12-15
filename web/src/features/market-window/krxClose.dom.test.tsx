// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { windowId } from "../../layout/kinds";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { OrderWindow } from "../order/OrderWindow";
import { CODE, setupOrderEnv } from "../order/orderTestHarness";

afterEach(() => {
  vi.useRealTimers();
  marketSocket.stop();
});

resetDomAfterEach();

const at = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);
const bar = (clock: string, close: number): Bar => ({ t: at(clock), o: close, h: close, l: close, c: close, v: 100 });

const REGULAR = [bar("15:18:00", 188_300), bar("15:29:00", 188_500)];
const CLOSE_BAR = bar("15:30:00", 188_700);
const AFTER_MARKET = [bar("16:00:00", 193_000), bar("16:40:00", 193_500)];

const infoSlotEl = (label: string) => screen.queryAllByTestId("ladder-info").find((el) => el.getAttribute("data-label") === label);

async function openAt(clock: string, bars: Bar[]) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse(`2026-11-09T${clock}+09:00`));
  const env = setupOrderEnv({ nxtEnabled: false });
  env.krxBars = bars;
  return env;
}

test("정규장 마감 뒤 KRX종가는 15:30 봉 종가이고 애프터마켓 체결이 와도 바뀌지 않는다", async () => {
  const env = await openAt("16:41:00", [...REGULAR, CLOSE_BAR, ...AFTER_MARKET]);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
  expect(infoSlotEl("저가")).toBeTruthy();

  await waitFor(() => expect(env.socket.subsOf("trades", CODE).length).toBeGreaterThan(0));
  await act(async () => {
    for (const sub of env.socket.subsOf("trades", CODE)) {
      env.socket.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: at("16:40:30"), price: 193_500, qty: 3, venue: "krx", strength: 101.5 }] });
    }
  });
  expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700");
  expect(env.barsCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

test("KRX종가를 누르면 시가·고가·저가와 함께 등락률로 바뀌고 다시 누르면 가격으로 돌아온다", async () => {
  const env = await openAt("16:05:00", [...REGULAR, CLOSE_BAR]);
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")).toBeTruthy());
  fireEvent.click(infoSlotEl("KRX종가")!);
  await waitFor(() => expect(infoSlotEl("종가 등락")).toBeTruthy());
  expect(infoSlotEl("종가 등락")?.textContent).toContain("+");
  for (const label of ["시가 등락", "고가 등락", "저가 등락"]) expect(infoSlotEl(label)).toBeTruthy();
  fireEvent.click(infoSlotEl("시가 등락")!);
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
  expect(env.barsCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

test("정규장 마감 전에는 KRX종가 줄을 숨기고 15:31이 되면 묻는다", async () => {
  const env = await openAt("15:29:30", [...REGULAR, CLOSE_BAR]);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("저가")).toBeTruthy());
  expect(infoSlotEl("KRX종가")).toBeUndefined();
  expect(env.barsCalls()).toBe(0);

  await act(async () => {
    vi.advanceTimersByTime(121_000);
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
  expect(env.barsCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

test("15:30 봉을 아직 받지 못하면 숨기고 30초마다 다시 물어 받으면 보인다", async () => {
  const env = await openAt("15:32:00", REGULAR);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.barsCalls()).toBe(1));
  expect(infoSlotEl("KRX종가")).toBeUndefined();
  await act(async () => {
    vi.advanceTimersByTime(29_000);
  });
  expect(env.barsCalls()).toBe(1);

  env.krxBars = [...REGULAR, CLOSE_BAR];
  await act(async () => {
    vi.advanceTimersByTime(2_000);
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
  expect(env.barsCalls()).toBe(2);
  view.client.clear();
  view.unmount();
});

test("15:30 체결이 없는 종목은 15:35에 그 전 마지막 정규장 봉의 종가를 쓴다", async () => {
  await openAt("15:32:00", REGULAR);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("저가")).toBeTruthy());
  expect(infoSlotEl("KRX종가")).toBeUndefined();
  await act(async () => {
    vi.advanceTimersByTime(4 * 60_000);
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,500"));
  view.client.clear();
  view.unmount();
});

test("10호가창과 호가주문창을 함께 열어도 KRX 1분봉은 한 번만 묻는다", async () => {
  const env = await openAt("16:05:00", [...REGULAR, CLOSE_BAR]);
  const view = renderWithProviders(
    <>
      <BookWindow id={windowId("book")} />
      <OrderWindow id={windowId("order")} />
    </>,
  );
  await waitFor(() => expect(screen.getAllByTestId("ladder-info").filter((el) => el.getAttribute("data-label") === "KRX종가")).toHaveLength(2));
  expect(env.barsCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});
