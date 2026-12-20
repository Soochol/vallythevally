// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { OrderChange } from "../../api/generated/contract/OrderChange";
import type { OrderEvent } from "../../api/generated/contract/OrderEvent";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { barInterval } from "../../chart/crosshairSync";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { type FillClock, fillClockOf, type ReplayFill, type ReplayHolding } from "../../journal/replayFills";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { useReplayStore } from "../../stores/replay";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { pointForTest, resetReplayStores } from "../../test/replayFixtures";
import { exitOrderLock } from "../book-replay/useBookReplay";
import { BookWindow } from "../book/BookWindow";
import { OrderWindow } from "../order/OrderWindow";
import { ACCOUNT, BASE, defaultOrdersStatus, setupOrderEnv } from "../order/orderTestHarness";
import { REPLAY_ORDER_TITLE } from "../order/statusText";
import { FILL_GHOST_MS } from "../order/useFilledGhosts";
import { ReplayEngine } from "../../replay/replayEngine";
import { buildReplaySession } from "../../replay/replayModel";
import type { FillAccount, HeldNow, ReplayMoment } from "./useReplayFills";

const replay = vi.hoisted(() => ({
  fills: [] as readonly ReplayFill[],
  events: null as readonly OrderEvent[] | null,
  holding: null as ReplayHolding | null,
  holdingCalls: [] as { moment: ReplayMoment | null; account: FillAccount | null; heldNow: HeldNow }[],
  dayCalls: [] as { date: string | null; account: FillAccount | null }[],
}));

const accountReads = vi.hoisted(() => ({ count: 0 }));

vi.mock("../order/useOrderAccount", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../order/useOrderAccount")>();
  return {
    ...actual,
    useOrderWindowAccount: () => {
      accountReads.count += 1;
      return actual.useOrderWindowAccount();
    },
  };
});

vi.mock("./useReplayFills", () => ({
  useReplayDayOrderEvents: (_code: SymbolCode, date: string | null, account: FillAccount | null): readonly OrderEvent[] | null => (date === null || account === null ? null : replay.events),
  useReplayDayFills: (_code: SymbolCode, date: string | null, account: FillAccount | null): { fills: readonly ReplayFill[]; clock: FillClock } => {
    replay.dayCalls.push({ date, account });
    return { fills: date === null || account === null ? [] : replay.fills, clock: account === null ? "fill" : fillClockOf(account.broker) };
  },
  useReplayHolding: (_code: SymbolCode, moment: ReplayMoment | null, account: FillAccount | null, heldNow: HeldNow): ReplayHolding | null => {
    replay.holdingCalls.push({ moment, account, heldNow });
    return moment === null ? null : replay.holding;
  },
}));

resetDomAfterEach();
afterEach(() => {
  resetReplayStores();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  replay.fills = [];
  replay.events = null;
  replay.holding = null;
  replay.holdingCalls.length = 0;
  replay.dayCalls.length = 0;
  accountReads.count = 0;
});

const CODE = "005930" as SymbolCode;
const unixKst = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
const secondOf = (clock: string) => Number(clock.slice(0, 2)) * 3600 + Number(clock.slice(3, 5)) * 60 + Number(clock.slice(6, 8));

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

const FILLS: readonly ReplayFill[] = [
  { side: "buy", quantity: 5, price: BASE, secondOfDay: secondOf("09:04:57") },
  { side: "sell", quantity: 3, price: BASE + 100, secondOfDay: secondOf("09:04:59") },
  { side: "buy", quantity: 2, price: BASE + 100, secondOfDay: secondOf("09:49:58") },
];

const SAMSUNG = { code: CODE, name: "삼성전자", quantity: 20, sellableQuantity: 20, averagePrice: 65_000, currentPrice: BASE, evaluationProfit: 100_000, profitRateCenti: 769 };

function setup(broker: "kiwoom" | "kis" = "kiwoom") {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T16:00:00+09:00"));
  const accounts = broker === "kis" ? [{ keyId: "k1", broker, alias: "한투", market: true, state: "on" as const, accountRef: ACCOUNT, accountTail: "12" }] : undefined;
  const env = setupOrderEnv({ ordersStatus: defaultOrdersStatus(accounts), holdings: [SAMSUNG] });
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

async function pointAt(clock: string, period: "1m" | "5m" = "5m") {
  await act(async () => {
    pointForTest(CODE, barInterval(unixKst(clock), period), null, windowId("cell-0"));
  });
}

const marksIn = (root: HTMLElement) => within(root).queryAllByTestId("ladder-fill").map((mark) => ({
  side: mark.getAttribute("data-side"),
  price: Number(mark.getAttribute("data-price")),
  quantity: Number(mark.getAttribute("data-quantity")),
  text: mark.textContent,
  row: Number(mark.closest(".mw-lr")?.getAttribute("data-price")),
  cell: mark.closest("[data-order-cell]")?.getAttribute("data-side") ?? null,
}));

const sorted = <T extends { side: string | null; price: number }>(marks: T[]): T[] => [...marks].sort((a, b) => a.price - b.price || String(a.side).localeCompare(String(b.side)));

test("복기 시각이 체결 잔상 창에 들면 두 창에 방향·수량이 보이고 창이 지나면 사다리에서 사라지며 머리 누적 요약은 유지된다", async () => {
  setup();
  replay.fills = FILLS;
  const view = renderWithProviders(<><BookWindow id={windowId("book")} /><OrderWindow id={windowId("order")} /></>);
  await waitFor(() => expect(within(orderWindow()).getByTestId("order-ladder")).not.toBeNull());

  await pointAt("09:00:00", "1m");
  await waitFor(() => {
    const clock = within(bookWindow()).getByTestId("footer-clock");
    expect(clock.getAttribute("data-view")).toBe("replay");
    expect(clock.textContent).toBe("09:00:59");
  });
  expect(marksIn(bookWindow())).toEqual([]);
  expect(marksIn(orderWindow())).toEqual([]);
  expect(within(orderWindow()).queryByTestId("summary-then-fills")).toBeNull();

  await pointAt("09:00:00");
  await waitFor(() => expect(marksIn(bookWindow())).toHaveLength(2));
  expect(sorted(marksIn(bookWindow()))).toEqual([
    { side: "buy", price: BASE, quantity: 5, text: "매수 5", row: BASE, cell: null },
    { side: "sell", price: BASE + 100, quantity: 3, text: "매도 3", row: BASE + 100, cell: null },
  ]);
  expect(sorted(marksIn(orderWindow()))).toEqual([
    { side: "buy", price: BASE, quantity: 5, text: "매수 5", row: BASE, cell: "buy" },
    { side: "sell", price: BASE + 100, quantity: 3, text: "매도 3", row: BASE + 100, cell: "sell" },
  ]);
  expect(within(orderWindow()).getByTestId("summary-then-fills-buy").textContent).toBe("매수 5주 · 1건");
  expect(within(orderWindow()).getByTestId("summary-then-fills-sell").textContent).toBe("매도 3주 · 1건");

  await pointAt("09:05:00", "1m");
  await waitFor(() => expect(marksIn(orderWindow())).toEqual([]));
  expect(marksIn(bookWindow())).toEqual([]);
  expect(within(orderWindow()).getByTestId("summary-then-fills-buy").textContent).toBe("매수 5주 · 1건");
  expect(within(orderWindow()).getByTestId("summary-then-fills-sell").textContent).toBe("매도 3주 · 1건");

  await pointAt("09:00:00", "1m");
  await waitFor(() => expect(within(orderWindow()).queryByTestId("summary-then-fills")).toBeNull());
  expect(marksIn(bookWindow())).toEqual([]);
  view.client.clear();
});

const orderEvent = (orderNo: string, side: OrderEvent["side"], clock: string, change: OrderChange): OrderEvent => ({ orderNo, symbol: CODE, side, atMs: unixKst(clock) * 1000, change });

const chipsIn = (root: HTMLElement) => within(root).queryAllByTestId("order-chip").map((chip) => ({ side: chip.getAttribute("data-side"), price: Number(chip.getAttribute("data-price")), text: chip.textContent }));

test("복기 시각에 걸려 있던 내 주문은 호가주문창 가격 줄에 칩으로 보이고 체결·취소 시각이 지나면 사라진다", async () => {
  setup();
  replay.events = [
    orderEvent("0000101", "buy", "09:00:30", { type: "placed", price: BASE, quantity: 5 }),
    orderEvent("0000201", "sell", "09:00:40", { type: "placed", price: BASE + 100, quantity: 3 }),
    orderEvent("0000101", "buy", "09:04:58", { type: "filled", price: BASE, quantity: 5 }),
    orderEvent("0000201", "sell", "09:04:58", { type: "withdrawn", quantity: 3 }),
  ];
  replay.fills = [{ side: "buy", quantity: 5, price: BASE, secondOfDay: secondOf("09:04:58") }];
  const view = renderWithProviders(<><BookWindow id={windowId("book")} /><OrderWindow id={windowId("order")} /></>);
  await waitFor(() => expect(within(orderWindow()).getByTestId("order-ladder")).not.toBeNull());

  await pointAt("09:00:00", "1m");
  await waitFor(() => expect(sorted(chipsIn(orderWindow()))).toEqual([{ side: "buy", price: BASE, text: "5" }, { side: "sell", price: BASE + 100, text: "3" }]));
  expect(marksIn(orderWindow())).toEqual([]);
  expect(chipsIn(bookWindow())).toEqual([]);
  const [chip] = within(orderWindow()).getAllByTestId("order-chip");
  expect(chip!.getAttribute("title")).toBe(REPLAY_ORDER_TITLE);
  fireEvent.contextMenu(chip!);
  expect(screen.queryByText("이 가격 모두 취소")).toBeNull();

  await pointAt("09:00:00");
  await waitFor(() => expect(chipsIn(orderWindow())).toEqual([]));
  expect(marksIn(orderWindow()).map(({ side, price, quantity }) => [side, price, quantity])).toEqual([["buy", BASE, 5]]);

  await pointAt("09:00:00", "1m");
  await waitFor(() => expect(chipsIn(orderWindow())).toHaveLength(2));
  view.client.clear();
});

test("틱 복기에서 재생으로 진행하며 미체결 주문이 체결되면 900ms 체결 고스트가 뜨고 탐색·시크·되감기에는 뜨지 않는다", async () => {
  setup();
  replay.events = [
    orderEvent("0000101", "buy", "09:00:01", { type: "placed", price: BASE, quantity: 5 }),
    orderEvent("0000201", "sell", "09:00:01", { type: "placed", price: BASE + 100, quantity: 3 }),
    orderEvent("0000101", "buy", "09:00:03", { type: "filled", price: BASE, quantity: 5 }),
    orderEvent("0000201", "sell", "09:00:03", { type: "withdrawn", quantity: 3 }),
    orderEvent("0000301", "buy", "09:00:05", { type: "placed", price: BASE, quantity: 2 }),
    orderEvent("0000301", "buy", "09:00:07", { type: "filled", price: BASE, quantity: 2 }),
    orderEvent("0000401", "buy", "09:00:50", { type: "placed", price: BASE, quantity: 4 }),
    orderEvent("0000401", "buy", "09:00:58", { type: "filled", price: BASE, quantity: 4 }),
  ];
  replay.fills = [{ side: "buy", quantity: 5, price: BASE, secondOfDay: secondOf("09:00:03") }];
  const session = buildReplaySession({
    day: DAY,
    bars1m: [],
    quoteTotals: [],
    programPoints: [],
    previousClose: BASE,
    symbolKind: "common",
  });
  const engine = new ReplayEngine({ code: CODE, session, meta: null, initialSec: secondOf("09:00:02") });
  const store = useReplayStore.getState();
  store.open("link:a", windowId("cell-0"), CODE);
  const runId = store.startTick("link:a", { date: "20261109", start: { kind: "atSec", sec: secondOf("09:00:02") }, autoPlay: false });
  store.attachEngine("link:a", runId, { session, engine, isArchive: true });

  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(sorted(chipsIn(orderWindow()))).toEqual([{ side: "buy", price: BASE, text: "5" }, { side: "sell", price: BASE + 100, text: "3" }]));

  await act(async () => {
    engine.setPlaying(true);
    engine.stepFrameForTest(1_000);
    engine.setPlaying(false);
    useReplayStore.getState().setControl("link:a", runId, engine.getControlState());
  });
  await waitFor(() => {
    const chips = within(orderWindow()).queryAllByTestId("order-chip");
    expect(chips).toHaveLength(1);
    expect(chips[0]!.getAttribute("data-side")).toBe("buy");
    expect(chips[0]!.getAttribute("data-fill")).toBe("full");
  });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(FILL_GHOST_MS);
  });
  await waitFor(() => expect(within(orderWindow()).queryAllByTestId("order-chip")).toHaveLength(0));

  await act(async () => {
    engine.seekSec(secondOf("09:00:06"));
    useReplayStore.getState().setControl("link:a", runId, engine.getControlState());
  });
  await waitFor(() => expect(chipsIn(orderWindow())).toEqual([{ side: "buy", price: BASE, text: "2" }]));

  await act(async () => {
    engine.seekSec(secondOf("09:00:07"));
    useReplayStore.getState().setControl("link:a", runId, engine.getControlState());
  });
  await waitFor(() => expect(within(orderWindow()).queryAllByTestId("order-chip")).toHaveLength(0));

  await act(async () => {
    engine.seekSec(secondOf("09:00:57"));
    useReplayStore.getState().setControl("link:a", runId, engine.getControlState());
  });
  await waitFor(() => expect(chipsIn(orderWindow())).toEqual([{ side: "buy", price: BASE, text: "4" }]));

  await act(async () => {
    useReplayStore.getState().returnToExplore("link:a");
  });
  await waitFor(() => expect(within(orderWindow()).queryAllByTestId("order-chip")).toHaveLength(0));

  view.client.clear();
});

test("한투 계좌의 체결 표시에는 주문 시각 기준 설명이 붙고 키움에는 붙지 않는다", async () => {
  setup("kis");
  replay.fills = FILLS;
  const view = renderWithProviders(<><BookWindow id={windowId("book")} /><OrderWindow id={windowId("order")} /></>);
  await pointAt("09:00:00");
  await waitFor(() => expect(marksIn(orderWindow())).toHaveLength(2));
  for (const root of [bookWindow(), orderWindow()]) {
    for (const mark of within(root).getAllByTestId("ladder-fill")) {
      expect(mark.getAttribute("title")).toMatch(/ · 주문 시각 기준$/);
      expect(mark.getAttribute("aria-label")).toMatch(/ · 주문 시각 기준$/);
    }
  }
  view.client.clear();
});

test("키움 계좌의 체결 표시에는 주문 시각 기준 설명이 없다", async () => {
  setup();
  replay.fills = FILLS;
  const view = renderWithProviders(<><BookWindow id={windowId("book")} /><OrderWindow id={windowId("order")} /></>);
  await pointAt("09:00:00");
  await waitFor(() => expect(marksIn(orderWindow())).toHaveLength(2));
  expect(within(orderWindow()).getAllByTestId("ladder-fill").map((mark) => mark.getAttribute("title"))).not.toContain(expect.stringContaining("주문 시각 기준"));
  view.client.clear();
});

test("호가 복기가 아니면 체결 이력과 당시 보유를 묻지 않는다", async () => {
  setup();
  replay.fills = FILLS;
  const view = renderWithProviders(<><BookWindow id={windowId("book")} /><OrderWindow id={windowId("order")} /></>);
  await waitFor(() => expect(within(orderWindow()).getByTestId("order-ladder")).not.toBeNull());
  expect(replay.dayCalls.every((call) => call.date === null)).toBe(true);
  expect(replay.holdingCalls.every((call) => call.moment === null)).toBe(true);
  view.client.clear();
});

test("평단가 점은 당시 평단가로 찍히고 받는 중·알 수 없음·보유 없음이면 찍히지 않는다", async () => {
  setup();
  replay.fills = FILLS;
  replay.holding = { kind: "known", position: { quantity: 5, averagePrice: BASE } };
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(within(orderWindow()).getByTestId("order-ladder")).not.toBeNull());

  await pointAt("09:00:00");
  await waitFor(() => expect(within(orderWindow()).getAllByTestId("ladder-mark")).toHaveLength(1));
  const mark = within(orderWindow()).getByTestId("ladder-mark");
  expect([mark.getAttribute("title"), Number(mark.closest(".mw-lr")?.getAttribute("data-price"))]).toEqual(["당시 평단가", BASE]);

  replay.holding = { kind: "known", position: { quantity: 10, averagePrice: BASE + 100 } };
  await pointAt("09:05:00");
  await waitFor(() => expect(Number(within(orderWindow()).getByTestId("ladder-mark").closest(".mw-lr")?.getAttribute("data-price"))).toBe(BASE + 100));

  for (const holding of [{ kind: "loading" }, { kind: "unknown", reason: "history_cut" }, { kind: "known", position: null }] as const) {
    replay.holding = holding;
    await pointAt("09:10:00");
    await waitFor(() => expect(within(orderWindow()).queryAllByTestId("ladder-mark")).toHaveLength(0));
    await pointAt("09:15:00");
    await waitFor(() => expect(within(orderWindow()).queryAllByTestId("ladder-mark")).toHaveLength(0));
  }
  view.client.clear();
});

test("보유 줄은 당시 값과 당시 표시이고 주문 쪽 값은 지금 계좌 값이며 복기를 끄면 지금 값으로 돌아온다", async () => {
  setup();
  replay.holding = { kind: "known", position: { quantity: 5, averagePrice: BASE } };
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(within(orderWindow()).getByTestId("summary-quantity").textContent).toBe("수량20주"));

  await pointAt("09:00:00");
  await waitFor(() => expect(within(orderWindow()).getByTestId("summary-then-badge").textContent).toBe("당시"));
  expect(within(orderWindow()).getByTestId("summary-quantity").textContent).toBe("수량5주");
  expect(within(orderWindow()).getByTestId("summary-average").textContent).toBe("평단70,000");
  expect(within(orderWindow()).getByTestId("summary-profit").textContent).toBe("+500원");
  expect((within(orderWindow()).getByTestId("summary-quantity") as HTMLButtonElement).disabled).toBe(true);
  expect(within(orderWindow()).getByTestId("summary-buyable").contains(within(orderWindow()).getByTestId("summary-now-badge"))).toBe(true);
  const last = replay.holdingCalls.at(-1)!;
  expect(last.heldNow).toMatchObject({ kind: "held", quantity: 20 });
  expect(last.account).toEqual({ ref: ACCOUNT, broker: "kiwoom" });
  expect(last.moment).toEqual({ date: "20261109", today: "20261109", secondOfDay: secondOf("09:04:59") });

  await act(async () => {
    exitOrderLock(CODE, windowId("order"));
  });
  await waitFor(() => expect(within(orderWindow()).queryByTestId("summary-then-badge")).toBeNull());
  expect(within(orderWindow()).getByTestId("summary-quantity").textContent).toBe("수량20주");
  expect(within(orderWindow()).getByTestId("summary-average").textContent).toBe("평단65,000");
  view.client.clear();
});

test("복기가 꺼진 10호가창은 주문 계좌를 구독하지 않고 복기에 들어가면 그때부터 읽는다", async () => {
  setup();
  replay.fills = FILLS;
  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await waitFor(() => expect(bookWindow()).not.toBeNull());
  expect(accountReads.count).toBe(0);
  expect(replay.dayCalls).toEqual([]);

  await pointAt("09:00:00");
  await waitFor(() => expect(marksIn(bookWindow())).toHaveLength(2));
  expect(accountReads.count).toBeGreaterThan(0);

  const readsInReplay = accountReads.count;
  await act(async () => {
    exitOrderLock(CODE, windowId("book"));
  });
  await waitFor(() => expect(within(bookWindow()).queryAllByTestId("ladder-fill")).toHaveLength(0));
  const readsAfterExit = accountReads.count;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(accountReads.count).toBe(readsAfterExit);
  expect(readsAfterExit).toBeGreaterThanOrEqual(readsInReplay);
  view.client.clear();
});

test("복기 공백에서는 보유 줄의 수량·평단은 당시 값이고 평가손익은 지금 시세를 쓰지 않아 줄표다", async () => {
  setup();
  replay.holding = { kind: "known", position: { quantity: 5, averagePrice: BASE } };
  const view = renderWithProviders(<OrderWindow id={windowId("order")} />);
  await waitFor(() => expect(within(orderWindow()).getByTestId("summary-quantity").textContent).toBe("수량20주"));

  await pointAt("09:00:00");
  await waitFor(() => expect(within(orderWindow()).getByTestId("summary-profit").textContent).toBe("+500원"));

  await pointAt("09:35:00", "1m");
  await waitFor(() => expect(orderWindow().getAttribute("data-replay")).toBe("none"));
  expect(within(orderWindow()).getByTestId("summary-then-badge").textContent).toBe("당시");
  expect(within(orderWindow()).getByTestId("summary-quantity").textContent).toBe("수량5주");
  expect(within(orderWindow()).getByTestId("summary-average").textContent).toBe("평단70,000");
  expect(within(orderWindow()).getByTestId("summary-profit").textContent).toBe("-");
  view.client.clear();
});
