// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { Venue } from "../api/generated/Venue";
import { useServerCalendarStore } from "../api/serverMode";
import type { HubEvent, StreamRef } from "../feed/protocol";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { liveExpected, useExpectedQuote, useVenueTrade } from "./liveExpected";

const DAY = "2026-11-27";
const at = (clock: string, date = DAY): number => Date.parse(`${date}T${clock}+09:00`);
const YESTERDAY = "2026-11-26";

interface Open {
  readonly ref: StreamRef;
  readonly handler: (event: HubEvent) => void;
}

function hubDouble() {
  const open = new Set<Open>();
  const opened: StreamRef[] = [];
  const emit = (pick: (ref: StreamRef) => boolean, event: (ref: StreamRef) => HubEvent) => act(async () => {
    for (const { ref, handler } of [...open]) if (pick(ref)) handler(event(ref));
    await vi.advanceTimersByTimeAsync(0);
  });
  const channel = (name: StreamRef["channel"]) => (ref: StreamRef) => ref.channel === name;
  return {
    opened,
    live: () => [...open].map(({ ref }) => `${ref.channel}:${ref.venue}`).sort(),
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void) => {
      const entry = { ref, handler };
      open.add(entry);
      opened.push(ref);
      return () => void open.delete(entry);
    },
    trade: (venue: Venue, data: Partial<QuoteState> & Pick<QuoteState, "atMs" | "price">) =>
      emit(channel("quote"), (stream) => ({ type: "frame", stream, frame: { kind: "delta", venue, symbol: 0, sequence: 1, body: { channel: "quote", data: { previousClose: 35_000, open: 0, high: 0, low: 0, volume: 2_500_000, tradedWon: 0, ...data } } } })),
    expected: (atMs: number, price: number, previousClose = 0) =>
      emit(channel("expected"), (stream) => ({ type: "frame", stream, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 1, body: { channel: "expected", data: { atMs, price, previousClose } } } })),
    linkDown: (name: StreamRef["channel"]) => emit(channel(name), (stream) => ({ type: "link", stream, live: false, atMs: Date.now() })),
    linkUp: (name: StreamRef["channel"]) => emit(channel(name), (stream) => ({ type: "link", stream, live: true, atMs: Date.now() })),
    reject: (name: StreamRef["channel"]) => emit(channel(name), (stream) => ({ type: "rejected", stream, reason: "not_collected" })),
  };
}

interface Summary {
  readonly price: number;
  readonly previousClose: number;
  readonly volume: number | null;
  readonly t: number;
}

let asked: string[] = [];
let summary: Summary;
let nxtEnabled = true;
let seq = 100_000;
const freshCode = (): string => String((seq += 1));

function Shown({ code, venue, enabled = true, id = "shown" }: { readonly code: string; readonly venue: Venue; readonly enabled?: boolean; readonly id?: string }) {
  const quote = useExpectedQuote(code, venue, enabled);
  return <output data-testid={id}>{quote ? `${quote.price}|${quote.change}|${quote.changeRate.toFixed(2)}|${quote.source}` : "-"}</output>;
}

function Hideable({ code }: { readonly code: string }) {
  const [enabled, setEnabled] = useState(true);
  return <><button type="button" onClick={() => setEnabled(!enabled)}>창 보이기</button><Shown code={code} venue="combined" enabled={enabled} /></>;
}

function Traded({ code, venue, id }: { readonly code: string; readonly venue: Venue; readonly id: string }) {
  const trade = useVenueTrade(code, venue, true);
  return <output data-testid={id}>{trade ? trade.price : "-"}</output>;
}

const shown = (id = "shown") => screen.getByTestId(id).textContent;
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const clockTo = (clock: string, date = DAY) => vi.setSystemTime(at(clock, date));

function start(clock: string, patch: Partial<Summary> = {}) {
  vi.useFakeTimers({ now: at(clock) });
  summary = { price: 35_400, previousClose: 35_000, volume: 2_500_000, t: at("15:30:00", YESTERDAY) / 1000, ...patch };
  const hub = hubDouble();
  liveExpected.route(hub);
  return hub;
}

beforeEach(() => {
  asked = [];
  nxtEnabled = true;
  stubFetch((call) => {
    const code = call.pathname.split("/")[3]!;
    if (call.pathname.endsWith("/day-summary")) {
      asked.push(call.url.searchParams.get("venue") ?? "");
      return { body: { symbol: code, venue: call.url.searchParams.get("venue"), open: null, high: null, low: null, tradeValueWon: null, ...summary } };
    }
    return { body: { code, name: "가", kind: "stock", market: "kospi", nxtEnabled } };
  });
});

afterEach(() => {
  cleanup();
  liveExpected.route(null);
  useServerCalendarStore.setState({ tradingHours: {} });
  vi.useRealTimers();
});

const render = async (element: Parameters<typeof renderWithProviders>[0]) => {
  const view = renderWithProviders(element, { withToast: false });
  await settle();
  return view;
};

test("장 시작 동시호가의 예상체결가는 09:00 뒤에도 남고 첫 체결이 오면 사라진다", async () => {
  const hub = start("08:55:00");
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.trade("combined", { atMs: at("08:49:59"), price: 35_400 });
  expect(shown()).toBe("-");
  await hub.expected(at("08:55:01"), 35_700);
  expect(shown()).toBe("35700|700|2.00|expected");
  clockTo("09:00:10");
  await hub.expected(at("09:00:10"), 35_600);
  expect(shown()).toBe("35600|600|1.71|expected");
  clockTo("09:00:20");
  await hub.trade("combined", { atMs: at("09:00:20"), price: 35_650 });
  expect(shown()).toBe("-");
});

test("장 마감 동시호가의 예상체결가는 종가 체결이 오면 사라진다", async () => {
  const hub = start("15:25:00");
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.trade("combined", { atMs: at("15:19:59"), price: 35_400 });
  await hub.expected(at("15:25:01"), 35_700);
  expect(shown()).toBe("35700|700|2.00|expected");
  clockTo("15:30:12");
  await hub.trade("combined", { atMs: at("15:30:12"), price: 35_650 });
  expect(shown()).toBe("-");
});

test("KRX 창은 KRX 시세를 구독해 전일 종가 기준으로 보이고, NXT 창과 지수는 아무것도 구독하지 않는다", async () => {
  const hub = start("08:55:00");
  await render(<><Shown code={freshCode()} venue="krx" id="krx" /><Shown code={freshCode()} venue="nxt" id="nxt" /><Shown code="IDX:001" venue="combined" id="index" /></>);
  expect(hub.live()).toEqual(["expected:combined", "quote:krx"]);
  await hub.expected(at("08:55:01"), 35_700);
  expect(shown("krx")).toBe("35700|300|0.85|expected");
  expect(shown("nxt")).toBe("-");
  expect(shown("index")).toBe("-");
});

test("하루 종일 체결이 없던 종목의 장 시작 예상체결가는 장 마감 동시호가가 시작되면 새 프레임 없이도 사라진다", async () => {
  const hub = start("08:55:00");
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.expected(at("08:55:01"), 35_700, 35_000);
  await settle();
  expect(shown()).toBe("35700|700|2.00|expected");
  await act(() => vi.advanceTimersByTimeAsync(at("15:20:00") - at("08:55:00")));
  expect(shown()).toBe("-");
});

const BOTH_VENUES = ["combined", "krx"] as const;

test.each([
  ["정규장 VI의 예상체결가", "10:00:01", at("09:59:59")],
  ["KRX 종가 체결 뒤 15:31의 NXT 단일가", "15:31:00", at("15:30:12")],
  ["15:35의 NXT 단일가", "15:35:00", at("15:19:59")],
  ["08:10 NXT 프리마켓의 예상체결가", "08:10:00", at("15:30:00", YESTERDAY)],
])("%s는 통합 창과 KRX 창에 보이지 않는다", async (_name, clock, lastTradeMs) => {
  const hub = start(clock);
  await render(<>{BOTH_VENUES.map((venue) => <Shown key={venue} code={freshCode()} venue={venue} id={venue} />)}</>);
  for (const venue of BOTH_VENUES) await hub.trade(venue, { atMs: lastTradeMs, price: 35_450 });
  await hub.expected(at(clock), 36_000, 35_000);
  await settle();
  expect(BOTH_VENUES.map(shown)).toEqual(["-", "-"]);
});

test.each([
  ["장 시작", "09:55:00", "09:49:59", "10:00:20"],
  ["장 마감", "16:25:00", "16:19:59", "16:30:12"],
])("10:00에 열고 16:30에 닫는 날의 %s 동시호가 값은 보이고 첫 체결에 사라진다", async (_name, clock, lastTrade, firstTrade) => {
  const hub = start(clock);
  useServerCalendarStore.setState({ tradingHours: { [DAY.replaceAll("-", "")]: { openMinute: 600, closeMinute: 990 } } });
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.trade("combined", { atMs: at(lastTrade), price: 35_400 });
  await hub.expected(at(clock), 35_700, 35_000);
  await settle();
  expect(shown()).toBe("35700|700|2.00|expected");
  await hub.trade("combined", { atMs: at(firstTrade), price: 35_650 });
  expect(shown()).toBe("-");
});

test.each([
  ["전날 장 마감 동시호가", at("15:29:58", YESTERDAY), "08:00:00"],
  ["같은 날의 지난 장 시작 동시호가", at("08:59:58"), "15:25:00"],
] as const)("%s의 예상체결가를 늦게 받아도 보이지 않는다", async (_name, expectedAt, clock) => {
  const hub = start(clock, { t: at("15:19:59", YESTERDAY) / 1000 });
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.expected(expectedAt, 36_000);
  expect(shown()).toBe("-");
});

test("체결 프레임이 없으면 당일 요약의 마지막 체결가에서 세고, 예상체결가가 없으면 요약을 부르지 않는다", async () => {
  const hub = start("08:55:00");
  await render(<Shown code={freshCode()} venue="combined" />);
  await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
  expect(asked).toEqual([]);
  clockTo("08:55:00");
  await hub.expected(at("08:55:01"), 35_700);
  await settle();
  expect(shown()).toBe("35700|300|0.85|expected");
  await hub.expected(at("08:55:02"), 35_750);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(shown()).toBe("35750|350|0.99|expected");
  expect(asked).toEqual(["combined"]);
});

test.each([
  ["null", null],
  ["0", 0],
])("오늘 체결이 없는 요약(거래량 %s)의 조회 시각은 첫 체결로 보지 않아 09:00 뒤에 연 창도 예상체결가를 보인다", async (_name, volume) => {
  nxtEnabled = false;
  const hub = start("09:01:00", { volume, t: at("09:01:00") / 1000 });
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.expected(at("08:59:58"), 35_700, 35_000);
  await settle();
  expect(shown()).toBe("35700|700|2.00|expected");
  await hub.trade("combined", { atMs: at("09:01:20"), price: 35_650 });
  expect(shown()).toBe("-");
});

test("08:58에 보이던 창을 숨겼다가 첫 체결 전인 09:01에 다시 보여도 예상체결가가 남는다", async () => {
  nxtEnabled = false;
  const hub = start("08:58:00", { volume: null, t: at("08:58:00") / 1000 });
  await render(<Hideable code={freshCode()} />);
  await hub.expected(at("08:58:01"), 35_700, 35_000);
  await settle();
  expect(shown()).toBe("35700|700|2.00|expected");
  await act(async () => void fireEvent.click(screen.getByRole("button")));
  expect(shown()).toBe("-");
  clockTo("09:01:00");
  summary = { ...summary, t: at("09:01:00") / 1000 };
  await act(async () => void fireEvent.click(screen.getByRole("button")));
  await hub.expected(at("08:59:58"), 35_700, 35_000);
  await settle();
  expect(shown()).toBe("35700|700|2.00|expected");
});

test.each(["09:00:59", "09:01:20"])("거래량 없이 오는 KRX 첫 체결(%s)은 체결 없는 요약의 조회 시각 앞뒤 어디에 있어도 예상체결가를 끝낸다", async (clock) => {
  const hub = start("09:01:00", { volume: null, t: at("09:01:00") / 1000 });
  await render(<Shown code={freshCode()} venue="krx" />);
  await hub.expected(at("08:59:58"), 35_700, 35_000);
  await settle();
  expect(shown()).toBe("35700|700|2.00|expected");
  await hub.trade("krx", { atMs: at(clock), price: 35_650, volume: 0 });
  expect(shown()).toBe("-");
});

test("오늘 거래량이 있는 요약의 시각은 체결 시각이라 그보다 이른 예상체결가를 보이지 않는다", async () => {
  const hub = start("09:01:00", { volume: 10, t: at("09:00:20") / 1000 });
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.expected(at("08:59:58"), 35_700, 35_000);
  await settle();
  expect(shown()).toBe("-");
});

test("허브가 준 전일 종가로 등락을 센다", async () => {
  const hub = start("08:55:00", { previousClose: 30_000 });
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.expected(at("08:55:01"), 35_700, 35_000);
  await settle();
  expect(shown()).toBe("35700|700|2.00|expected");
});

test.each([
  ["예상체결가 연결이 끊기면", (hub: ReturnType<typeof hubDouble>) => hub.linkDown("expected")],
  ["시세 연결이 끊기면", (hub: ReturnType<typeof hubDouble>) => hub.linkDown("quote")],
  ["시세 구독이 거절되면", (hub: ReturnType<typeof hubDouble>) => hub.reject("quote")],
  ["예상체결가 구독이 거절되면", (hub: ReturnType<typeof hubDouble>) => hub.reject("expected")],
])("%s 예상체결가를 버린다", async (_name, lose) => {
  const hub = start("08:55:00");
  await render(<Shown code={freshCode()} venue="combined" />);
  await hub.trade("combined", { atMs: at("08:49:59"), price: 35_400 });
  await hub.expected(at("08:55:01"), 35_700);
  expect(shown()).toBe("35700|700|2.00|expected");
  await lose(hub);
  expect(shown()).toBe("-");
  await hub.linkUp("quote");
  await hub.linkUp("expected");
  expect(shown()).toBe("-");
  await hub.expected(at("08:55:05"), 35_800);
  expect(shown()).toBe("35800|800|2.29|expected");
});

test("같은 종목·거래소의 창은 구독 한 벌을 함께 쓰고 마지막 창이 닫히면 푼다", async () => {
  const hub = start("08:55:00");
  const code = freshCode();
  const view = await render(<><Shown code={code} venue="combined" id="a" /><Shown code={code} venue="combined" id="b" /></>);
  expect(hub.opened.map((ref) => ref.channel)).toEqual(["quote", "expected"]);
  await hub.expected(at("08:55:01"), 35_700);
  await settle();
  expect([shown("a"), shown("b")]).toEqual(["35700|300|0.85|expected", "35700|300|0.85|expected"]);
  view.unmount();
  expect(hub.live()).toEqual([]);
});

test("NXT 체결가는 NXT 시세만 구독해 받는다", async () => {
  const hub = start("10:00:00");
  await render(<Traded code={freshCode()} venue="nxt" id="nxt" />);
  expect(hub.live()).toEqual(["quote:nxt"]);
  await hub.trade("nxt", { atMs: at("10:00:01"), price: 35_700 });
  expect(shown("nxt")).toBe("35700");
});

test("KRX 체결가와 예상체결가는 구독 한 벌을 함께 쓴다", async () => {
  const hub = start("08:55:00");
  const code = freshCode();
  const view = await render(<><Traded code={code} venue="krx" id="traded" /><Shown code={code} venue="krx" id="expected" /></>);
  expect(hub.opened.map((ref) => `${ref.channel}:${ref.venue}`)).toEqual(["quote:krx", "expected:combined"]);
  await hub.trade("krx", { atMs: at("08:49:59"), price: 35_400 });
  await hub.expected(at("08:55:01"), 35_700);
  await settle();
  expect([shown("traded"), shown("expected")]).toEqual(["35400", "35700|300|0.85|expected"]);
  view.unmount();
  expect(hub.live()).toEqual([]);
});

test("보이지 않는 창과 로컬 모드는 구독하지 않는다", async () => {
  const hub = start("08:55:00");
  await render(<Shown code={freshCode()} venue="combined" enabled={false} />);
  expect(hub.opened).toEqual([]);
  cleanup();
  liveExpected.route(null);
  await render(<Shown code={freshCode()} venue="combined" />);
  expect(hub.opened).toEqual([]);
  expect(shown()).toBe("-");
});
