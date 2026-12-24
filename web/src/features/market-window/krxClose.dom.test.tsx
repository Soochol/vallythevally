// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { Venue } from "../../api/generated/Venue";
import { useServerCalendarStore } from "../../api/serverMode";
import { windowId } from "../../layout/kinds";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { errorResponse, renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { OrderWindow } from "../order/OrderWindow";
import { BASE, CODE, setupOrderEnv } from "../order/orderTestHarness";

afterEach(() => {
  vi.useRealTimers();
  useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
  marketSocket.stop();
});

resetDomAfterEach();

const at = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);
const bar = (clock: string, close: number): Bar => ({ t: at(clock), o: close, h: close, l: close, c: close, v: 100 });

const REGULAR = [bar("15:18:00", 188_300), bar("15:29:00", 188_500)];
const CLOSE_BAR = bar("15:30:00", 188_700);
const AFTER_MARKET = [bar("16:00:00", 193_000), bar("16:40:00", 193_500)];

const DAILY_CLOSE = { date: "2026-11-09", price: 171_700 } as const;

const infoSlotEl = (label: string) => screen.queryAllByTestId("ladder-info").find((el) => el.getAttribute("data-label") === label);

async function openAt(
  clock: string,
  bars: Bar[],
  date = "2026-11-09",
  krxClose: { readonly date: string | null; readonly price: number | null } | "error" = { date: null, price: null },
) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse(`${date}T${clock}+09:00`));
  const env = setupOrderEnv({ nxtEnabled: false });
  env.krxBars = bars;
  env.krxClose = krxClose;
  return env;
}

test("정규장 마감 뒤 KRX종가는 정규장 일봉 종가이고 애프터마켓 체결이 와도 바뀌지 않으며 1분봉은 묻지 않는다", async () => {
  const env = await openAt("16:41:00", [...REGULAR, CLOSE_BAR, ...AFTER_MARKET], "2026-11-09", DAILY_CLOSE);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
  expect(infoSlotEl("저가")).toBeTruthy();

  await waitFor(() => expect(env.socket.subsOf("trades", CODE).length).toBeGreaterThan(0));
  await act(async () => {
    for (const sub of env.socket.subsOf("trades", CODE)) {
      env.socket.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: at("16:40:30"), price: 172_000, qty: 3, venue: "krx", strength: 101.5 }] });
    }
  });
  expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700");
  expect(env.krxCloseCalls()).toBe(1);
  expect(env.barsCalls()).toBe(0);
  view.client.clear();
  view.unmount();
});

test("정규장 마감 뒤 KRX종가 조회는 당일 요약 응답을 기다리지 않고 동시에 나간다", async () => {
  const env = await openAt("16:41:00", [], "2026-11-09", DAILY_CLOSE);
  const delegate = globalThis.fetch;
  let releaseSummary: (() => void) | null = null;
  const summaryGate = new Promise<void>((resolve) => {
    releaseSummary = resolve;
  });
  let summaryRequested = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/day-summary")) {
      summaryRequested = true;
      await summaryGate;
    }
    return delegate(input, init);
  });

  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(summaryRequested).toBe(true));
  await waitFor(() => expect(env.krxCloseCalls()).toBe(1));
  expect(env.barsCalls()).toBe(0);
  expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—");

  releaseSummary!();
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
  expect(env.krxCloseCalls()).toBe(1);
  expect(env.barsCalls()).toBe(0);
  view.client.clear();
  view.unmount();
});

test("KRX종가를 누르면 시가·고가·저가와 함께 등락률로 바뀌고 다시 누르면 가격으로 돌아온다", async () => {
  const env = await openAt("16:05:00", [], "2026-11-09", DAILY_CLOSE);
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
  expect(infoSlotEl("KRX종가")?.querySelector("span[data-short]")?.getAttribute("data-short")).toBe("종");
  fireEvent.click(infoSlotEl("KRX종가")!);
  await waitFor(() => expect(infoSlotEl("종가")).toBeTruthy());
  expect(infoSlotEl("종가")?.querySelector("span[data-short]")?.getAttribute("data-short")).toBe("종");
  expect(infoSlotEl("종가")?.textContent).toContain("+");
  for (const label of ["시가", "고가", "저가"]) expect(infoSlotEl(label)?.hasAttribute("data-flipped")).toBe(true);
  fireEvent.click(infoSlotEl("시가")!);
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
  expect(env.krxCloseCalls()).toBe(1);
  expect(env.barsCalls()).toBe(0);
  view.client.clear();
  view.unmount();
});

test("정규장 마감 전에는 KRX종가 칸을 대시로 두고 15:31이 되면 일봉 종가를 한 번 묻는다", async () => {
  const env = await openAt("15:29:30", [...REGULAR, CLOSE_BAR], "2026-11-09", DAILY_CLOSE);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("저가")).toBeTruthy());
  expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—");
  expect(env.krxCloseCalls()).toBe(0);
  expect(env.barsCalls()).toBe(0);

  await act(async () => {
    vi.advanceTimersByTime(121_000);
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
  expect(env.krxCloseCalls()).toBe(1);
  expect(env.barsCalls()).toBe(0);
  view.client.clear();
  view.unmount();
});

test("10호가창과 호가주문창을 함께 열어도 정규장 일봉 종가는 한 번만 묻는다", async () => {
  const env = await openAt("16:05:00", [...REGULAR, CLOSE_BAR], "2026-11-09", DAILY_CLOSE);
  const view = renderWithProviders(
    <>
      <BookWindow id={windowId("book")} />
      <OrderWindow id={windowId("order")} />
    </>,
  );
  await waitFor(() => expect(screen.getAllByTestId("ladder-info").filter((el) => el.getAttribute("data-label") === "KRX종가" && el.textContent?.includes("171,700"))).toHaveLength(2));
  expect(env.krxCloseCalls()).toBe(1);
  expect(env.barsCalls()).toBe(0);
  view.client.clear();
  view.unmount();
});

test("정규장 일봉 종가 조회가 500 오류면 KRX 1분봉 15:30 종가로 폴백한다", async () => {
  const env = await openAt("16:05:00", [...REGULAR, CLOSE_BAR], "2026-11-09", "error");
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
  expect(env.krxCloseCalls()).toBe(1);
  expect(env.barsCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

for (const { name, krxClose } of [
  { name: "전날 행", krxClose: { date: "2026-11-06", price: 170_000 } },
  { name: "빈 값", krxClose: { date: null, price: null } },
]) {
  test(`정규장 일봉 종가가 ${name}이면 그 값을 쓰지 않고 KRX 1분봉 15:30 종가로 폴백한다`, async () => {
    const env = await openAt("16:05:00", [...REGULAR, CLOSE_BAR], "2026-11-09", krxClose);
    const view = renderWithProviders(<BookWindow id={windowId("book")} />);
    await screen.findByTestId("price-ladder");
    await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
    expect(infoSlotEl("KRX종가")?.textContent).not.toContain("170,000");
    expect(env.krxCloseCalls()).toBe(1);
    expect(env.barsCalls()).toBe(1);
    view.client.clear();
    view.unmount();
  });
}

test("15:30 봉을 아직 받지 못하면 대시로 두고 30초마다 다시 물어 받으면 보인다", async () => {
  const env = await openAt("15:32:00", REGULAR);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.barsCalls()).toBe(1));
  expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—");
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
  expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—");
  for (let elapsed = 0; elapsed < 4 * 60_000; elapsed += 30_000) {
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
  }
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,500"));
  view.client.clear();
  view.unmount();
});

test("15:30 봉 대신 쓴 값은 보이는 채로 다시 묻고 15:30 봉이 늦게 오면 그 종가로 바꾼다", async () => {
  const env = await openAt("15:36:00", REGULAR);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,500"));
  expect(env.barsCalls()).toBe(1);

  env.krxBars = [...REGULAR, CLOSE_BAR];
  await act(async () => {
    vi.advanceTimersByTime(31_000);
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
  expect(env.barsCalls()).toBe(2);
  await act(async () => {
    vi.advanceTimersByTime(5 * 60_000);
  });
  expect(env.barsCalls()).toBe(2);
  view.client.clear();
  view.unmount();
});

test("15:30 봉이 끝내 없으면 16:00 뒤에 받은 자료에서 묻기를 멈추고 대신 쓴 값을 남긴다", async () => {
  const env = await openAt("16:05:00", [...REGULAR, ...AFTER_MARKET]);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,500"));
  await act(async () => {
    vi.advanceTimersByTime(5 * 60_000);
  });
  expect(env.barsCalls()).toBe(1);
  expect(infoSlotEl("KRX종가")?.textContent).toContain("188,500");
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
  await waitFor(() => expect(screen.getAllByTestId("ladder-info").filter((el) => el.getAttribute("data-label") === "KRX종가" && el.textContent?.includes("188,700"))).toHaveLength(2));
  expect(env.barsCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

test("15:30 봉 없이 받은 자료는 창을 닫았다 저녁에 다시 열어도 15:35 규칙으로 확정하지 않고 다시 묻는다", async () => {
  const env = await openAt("15:32:00", REGULAR);
  const first = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.barsCalls()).toBe(1));
  const { client } = first;
  first.unmount();

  vi.setSystemTime(Date.parse("2026-11-09T20:00:00+09:00"));
  env.krxBars = [...REGULAR, CLOSE_BAR];
  const second = renderWithProviders(<BookWindow id={windowId("book")} />, { client });
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
  expect(env.barsCalls()).toBe(2);
  client.clear();
  second.unmount();
});

test("16:00 뒤 처음 연 창에서 봉 조회가 한 번 실패해도 다시 묻고 받으면 KRX종가가 보인다", async () => {
  const env = await openAt("16:05:00", [...REGULAR, CLOSE_BAR]);
  const delegate = globalThis.fetch;
  let failures = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/bars") && failures === 0) {
      failures += 1;
      return errorResponse("봉 조회 실패", { status: 500, code: "internal" });
    }
    return delegate(input, init);
  });
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(failures).toBe(1));
  expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—");
  await act(async () => {
    vi.advanceTimersByTime(31_000);
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("188,700"));
  expect(env.barsCalls()).toBe(1);
  view.client.clear();
  view.unmount();
});

test("16:00 뒤에 받은 자료에 정규장 봉이 없으면 더 묻지 않는다", async () => {
  const env = await openAt("16:05:00", AFTER_MARKET);
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.barsCalls()).toBe(1));
  await act(async () => {
    vi.advanceTimersByTime(5 * 60_000);
  });
  expect(env.barsCalls()).toBe(1);
  expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—");
  view.client.clear();
  view.unmount();
});

const SUMMARY_DAY = "2026-11-09";

for (const { name, date, clock, shown } of [
  { name: "다음 평일 08:00 뒤", date: "2026-11-10", clock: "10:00:00", shown: false },
  { name: "다음 평일 08:00 전", date: "2026-11-10", clock: "07:30:00", shown: true },
  { name: "주말", date: "2026-11-14", clock: "10:00:00", shown: true },
]) {
  test(`당일 요약이 전날 날짜인 채 ${name}에는 전날 KRX종가를 ${shown ? "그 요약과 같은 날의 값으로 보인다" : "대시로 둔다"}`, async () => {
    const env = await openAt(clock, [...REGULAR, CLOSE_BAR], date, DAILY_CLOSE);
    const view = renderWithProviders(<BookWindow id={windowId("book")} />);
    await screen.findByTestId("price-ladder");
    await waitFor(() => expect(infoSlotEl("저가")).toBeTruthy());
    if (shown) {
      await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
      expect(env.krxCloseCalls()).toBe(1);
      expect(env.barsCalls()).toBe(0);
    } else {
      await act(async () => {
        vi.advanceTimersByTime(2_000);
      });
      expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—");
      expect(env.krxCloseCalls()).toBe(0);
      expect(env.barsCalls()).toBe(0);
    }
    expect(SUMMARY_DAY < date).toBe(true);
    view.client.clear();
    view.unmount();
  });
}

for (const venue of ["krx", "nxt", "combined"] as const satisfies readonly Venue[]) {
  test(`정규장 마감 뒤 확정된 KRX종가 가격 행에 ${venue} 거래소에서도 종 태그가 붙는다`, async () => {
    const closePrice = BASE + 100;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.parse("2026-11-09T16:10:00+09:00"));
    const env = setupOrderEnv({ nxtEnabled: true });
    env.krxClose = { date: "2026-11-09", price: closePrice };
    useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, venue } }));
    const view = renderWithProviders(<BookWindow id={windowId("book")} />);
    await screen.findByTestId("price-ladder");
    await waitFor(() => {
      const tag = screen.queryByTestId("ladder-day-tag-close");
      expect(tag?.textContent).toBe("종");
      expect(tag?.closest(".mw-lr")?.getAttribute("data-price")).toBe(String(closePrice));
    });
    view.client.clear();
    view.unmount();
  });
}

for (const { label, date, clock } of [
  { label: "정규장 개장 전", date: "2026-11-09", clock: "08:30:00" },
  { label: "정규장 중", date: "2026-11-09", clock: "11:00:00" },
  { label: "다음 거래일 개장 후", date: "2026-11-10", clock: "09:10:00" },
]) {
  test(`${label}에는 종 태그가 붙지 않는다`, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.parse(`${date}T${clock}+09:00`));
    const env = setupOrderEnv({ nxtEnabled: true });
    env.krxClose = { date: "2026-11-09", price: BASE + 100 };
    const view = renderWithProviders(<BookWindow id={windowId("book")} />);
    await screen.findByTestId("price-ladder");
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.queryByTestId("ladder-day-tag-close")).toBeNull();
    view.client.clear();
    view.unmount();
  });
}

test("개장 지연일(수능 10:00~16:30) 15:31에는 KRX종가를 확정하지 않고 16:31 마감 뒤에만 확정한다", async () => {
  useServerCalendarStore.setState({
    closedDays: [],
    openOverrides: [],
    tradingHours: { "20261109": { openMinute: 600, closeMinute: 990 } },
  });
  const csatBars = [bar("16:18:00", 188_300), bar("16:29:00", 188_500), bar("16:30:00", 188_700)];
  const env = await openAt("15:31:00", csatBars, "2026-11-09", { date: "2026-11-09", price: 170_500 });
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("저가")).toBeTruthy());

  expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—");
  expect(env.krxCloseCalls()).toBe(0);
  expect(env.barsCalls()).toBe(0);

  env.krxClose = DAILY_CLOSE;
  await act(async () => {
    vi.advanceTimersByTime(60 * 60_000);
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
  expect(env.krxCloseCalls()).toBe(1);
  expect(env.barsCalls()).toBe(0);
  view.client.clear();
  view.unmount();
});

test("수능일 tradingHours가 늦게 도착해 15:31에 미리 받아 둔 KRX종가는 즉시 대시로 되돌리고 16:31에 다시 받아 확정한다", async () => {
  const csatBars = [bar("16:18:00", 188_300), bar("16:29:00", 188_500), bar("16:30:00", 188_700)];
  const env = await openAt("15:31:00", csatBars, "2026-11-09", { date: "2026-11-09", price: 170_500 });
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("170,500"));
  expect(env.krxCloseCalls()).toBe(1);

  await act(async () => {
    useServerCalendarStore.setState({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261109": { openMinute: 600, closeMinute: 990 } },
    });
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.querySelector("b")?.textContent).toBe("—"));
  expect(env.barsCalls()).toBe(0);

  env.krxClose = DAILY_CLOSE;
  await act(async () => {
    vi.advanceTimersByTime(60 * 60_000);
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
  expect(env.krxCloseCalls()).toBe(2);
  expect(env.barsCalls()).toBe(0);
  view.client.clear();
  view.unmount();
});

test("수능일 16:31 이후에 tradingHours가 늦게 도착해도 쿼리 키가 바뀌어 즉시 재조회해 확정한다", async () => {
  const csatBars = [bar("16:18:00", 188_300), bar("16:29:00", 188_500), bar("16:30:00", 188_700)];
  const env = await openAt("15:31:00", csatBars, "2026-11-09", { date: "2026-11-09", price: 170_500 });
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("170,500"));
  expect(env.krxCloseCalls()).toBe(1);

  env.krxClose = DAILY_CLOSE;
  await act(async () => {
    vi.advanceTimersByTime(60 * 60_000 + 5_000);
  });
  expect(env.krxCloseCalls()).toBe(1);

  await act(async () => {
    useServerCalendarStore.setState({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261109": { openMinute: 600, closeMinute: 990 } },
    });
  });
  await waitFor(() => expect(infoSlotEl("KRX종가")?.textContent).toContain("171,700"));
  expect(env.krxCloseCalls()).toBe(2);
  expect(env.barsCalls()).toBe(0);
  view.client.clear();
  view.unmount();
});
