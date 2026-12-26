// @vitest-environment happy-dom
import { useState } from "react";
import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { LinkColor } from "../../api/generated/LinkColor";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { barInterval } from "../../chart/crosshairSync";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { type FillClock, fillClockOf, type ReplayFill } from "../../journal/replayFills";
import { windowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { matchesPricePick, usePricePickStore } from "../../stores/pricePick";
import { marketSocket } from "../../stores/realtime";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { pointForTest, resetReplayStores, unpointAllForTest } from "../../test/replayFixtures";
import { ACCOUNT, BASE, setupOrderEnv } from "../order/orderTestHarness";
import { useOrderWindowAccount } from "../order/useOrderAccount";
import type { FillAccount } from "../replay-fills/useReplayFills";
import type { FooterView } from "./footerView";
import { useInfoPager, useLadderMarket } from "./useLadderMarket";
import { type LadderReplayFills, type LadderView, useLadderReplayFills, useLadderView } from "./useLadderView";

const fillDays = vi.hoisted(() => ({ fills: [] as readonly ReplayFill[], asked: [] as (string | null)[] }));

vi.mock("../replay-fills/useReplayFills", () => ({
  useReplayDayFills: (_code: SymbolCode, date: string | null, account: FillAccount | null): { fills: readonly ReplayFill[]; clock: FillClock } => {
    fillDays.asked.push(date);
    return { fills: date === null || account === null ? [] : fillDays.fills, clock: account === null ? "fill" : fillClockOf(account.broker) };
  },
}));

resetDomAfterEach();
afterEach(() => {
  resetReplayStores();
  usePricePickStore.getState().clear();
  marketSocket.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fillDays.fills = [];
  fillDays.asked.length = 0;
});

const CODE = "005930" as SymbolCode;
const BOOK = windowId("book");
const unixKst = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
const secondOf = (clock: string) => Number(clock.slice(0, 2)) * 3600 + Number(clock.slice(3, 5)) * 60 + Number(clock.slice(6, 8));

const DAY: BookReplayDay = {
  symbol: CODE,
  date: "20261109",
  coverage: "collected",
  previousClose: BASE - 500,
  covered: [[540, 569], [586, 600]],
  books: [
    { minute: 540, asks: [[BASE + 200, 120], [BASE + 100, 100]], bids: [[BASE, 150], [BASE - 100, 140]], totalAsk: 390, totalBid: 540 },
    { minute: 586, asks: [[BASE + 300, 110], [BASE + 200, 95]], bids: [[BASE + 100, 130], [BASE, 120]], totalAsk: 355, totalBid: 550 },
  ],
  trades: [[540, 540 * 60 + 5, BASE + 100, 10]],
};

let seenView: LadderView | null = null;
let seenFooterView: FooterView | null = null;
let seenFills: LadderReplayFills | null = null;
let holdRows: (hold: boolean) => void = () => {};

function Probe() {
  const pager = useInfoPager();
  const [hold, setHold] = useState(false);
  holdRows = setHold;
  const market = useLadderMarket(CODE, pager, false, BOOK);
  const account = useOrderWindowAccount();
  seenFooterView = market.footer.view;
  seenView = useLadderView(market, { code: CODE, windowId: BOOK, pager, pickSource: "book", holdRows: hold });
  seenFills = useLadderReplayFills(market, CODE, BOOK, account.current);
  return null;
}

const view = (): LadderView => seenView!;
const footerView = (): FooterView => seenFooterView!;
const fills = (): LadderReplayFills => seenFills!;
const prices = () => view().rows.map((row) => row.price);
const ladderOf = () => {
  const { body } = view();
  if (body.kind !== "live" && body.kind !== "past") throw new Error(`사다리가 아니다: ${body.kind}`);
  return body.ladder;
};

function setup(clock: string, normalOrderLink: LinkColor | null | "none" = "none") {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse(`2026-11-09T${clock}+09:00`));
  const env = setupOrderEnv();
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
        { id: BOOK, link: "a", kind: "book" },
        ...(normalOrderLink === "none" ? [] : [{ id: windowId("normal"), link: normalOrderLink, kind: "normal_order" as const }]),
      ],
    },
  }));
  return env;
}

async function pointAt(clock: string, period: "1m" | "5m" = "5m") {
  await act(async () => {
    pointForTest(CODE, barInterval(unixKst(clock), period), null, windowId("cell-0"));
  });
}

test("실시간 사다리는 매도 1호가를 가운데 선 바로 위에 두고 20행을 모두 유지한다", async () => {
  setup("10:00:00");
  const rendered = renderWithProviders(<Probe />);
  await waitFor(() => expect(view().body.kind).toBe("live"));
  expect(prices()).toHaveLength(20);
  expect(prices().slice(7, 13)).toEqual([BASE + 300, BASE + 200, BASE + 100, BASE, BASE - 100, BASE - 200]);
  const ladder = ladderOf();
  expect(ladder.firstBidIndex).toBe(10);
  expect(ladder.rowSlots.infoCard).toBeDefined();
  expect(ladder.rowSlots.bottomLeft).toBeDefined();
  expect(fills()).toEqual({ moment: null, account: { ref: ACCOUNT, broker: "kiwoom" }, speed: 1, ghostGate: { kind: "off" }, fills: null, summary: null });
  expect(fillDays.asked.every((date) => date === null)).toBe(true);
  rendered.client.clear();
});

test("줄을 붙잡은 동안 새 호가가 와도 줄 가격은 그대로이고 놓으면 새 호가로 다시 놓인다", async () => {
  const env = setup("10:00:00");
  const rendered = renderWithProviders(<Probe />);
  await waitFor(() => expect(ladderOf().rows[9]?.price).toBe(BASE + 100));
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  act(() => holdRows(true));
  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({ type: "feed_book", sub, book: { t: unixKst("10:00:01"), asks: [{ price: BASE + 300, qty: 70 }], bids: [{ price: BASE + 200, qty: 90 }], totalAskQty: 70, totalBidQty: 90, expected: null } });
    }
  });
  await waitFor(() => expect(view().rows.find((row) => row.price === BASE + 300)?.ask?.quantity).toBe(70));
  expect(view().rows[9]?.price).toBe(BASE + 100);

  act(() => holdRows(false));
  await waitFor(() => expect(view().rows[9]?.price).toBe(BASE + 300));
  expect(view().rows[10]?.price).toBe(BASE + 200);
  rendered.client.clear();
});

test("VI가 발동하면 단일가 상태가 켜지고 동시호가 상태는 꺼진 채로 남는다", async () => {
  const env = setup("10:00:00");
  const rendered = renderWithProviders(<Probe />);
  await waitFor(() => expect(view().body.kind).toBe("live"));
  expect(view().expected.active).toBe(false);
  await act(async () => {
    env.socket.emit({ type: "vi_snapshot", states: [] });
    env.socket.emit({ type: "vi_update", state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_100, base: 70_000, triggeredAt: unixKst("09:59:30"), releasedAt: null } });
  });
  await waitFor(() => expect(view().expected.active).toBe(true));
  expect(view().expected.viState.kind).toBe("active");
  expect(view().expected.auctionState.kind).toBe("inactive");
  rendered.client.clear();
});

test("가격을 누르면 같은 연동 그룹·같은 종목의 일반주문창이 받는 가격 선택을 내고, 그런 창이 없거나 복기가 켜져 있으면 누를 수 없다", async () => {
  setup("10:00:00", "a");
  const rendered = renderWithProviders(<Probe />);
  await waitFor(() => expect(ladderOf().onPriceClick).toBeDefined());
  act(() => ladderOf().onPriceClick!(BASE + 100));
  const pick = usePricePickStore.getState().lastPick!;
  expect(pick).toMatchObject({ symbol: CODE, link: "a", price: BASE + 100, sourceKind: "book" });
  expect(matchesPricePick(pick, { symbol: CODE, link: "a" })).toBe(true);
  expect(matchesPricePick(pick, { symbol: CODE, link: "b" })).toBe(false);

  await act(async () => {
    useLayoutStore.setState((s) => ({ ...s, layout: { ...s.layout, windows: s.layout.windows.map((w) => (w.kind === "normal_order" ? { ...w, link: "b" } : w)) } }));
  });
  await waitFor(() => expect(ladderOf().onPriceClick).toBeUndefined());

  await act(async () => {
    useLayoutStore.setState((s) => ({ ...s, layout: { ...s.layout, windows: s.layout.windows.map((w) => (w.kind === "normal_order" ? { ...w, link: "a" } : w)) } }));
  });
  await waitFor(() => expect(ladderOf().onPriceClick).toBeDefined());
  await pointAt("09:00:00");
  await act(async () => {
    unpointAllForTest();
  });
  await waitFor(() => expect(view().body.kind).toBe("live"));
  expect(ladderOf().onPriceClick).toBeUndefined();
  rendered.client.clear();
});

test("과거 시각의 사다리는 잔상 창 안의 체결만 보이고 누적 요약은 그 시각까지 모두 센다", async () => {
  setup("16:00:00", "a");
  fillDays.fills = [
    { side: "buy", quantity: 5, price: BASE, secondOfDay: secondOf("09:04:57") },
    { side: "sell", quantity: 3, price: BASE + 100, secondOfDay: secondOf("09:04:59") },
    { side: "buy", quantity: 2, price: BASE + 100, secondOfDay: secondOf("09:49:58") },
  ];
  const rendered = renderWithProviders(<Probe />);
  await pointAt("09:00:00");
  await waitFor(() => expect(view().body.kind).toBe("past"));
  const ladder = ladderOf();
  expect(ladder.previousClose).toBe(BASE - 500);
  expect(ladder.rows[9]?.price).toBe(BASE + 100);
  expect(ladder.expectedPrice).toBeNull();
  expect(ladder.onPriceClick).toBeUndefined();
  expect(ladder.rowSlots.infoLineCount).toBeGreaterThan(0);
  expect(footerView()).toEqual({ kind: "replay", at: unixKst("09:04:59"), gap: false });
  await waitFor(() => expect(fills().fills).not.toBeNull());
  expect(fills().account).toEqual({ ref: ACCOUNT, broker: "kiwoom" });
  expect(fills().moment).toEqual({ date: "20261109", today: "20261109", secondOfDay: secondOf("09:04:59") });
  expect([...fills().fills!.byPrice]).toEqual([
    [BASE, { buy: { quantity: 5, opacity: 0.5 }, sell: null }],
    [BASE + 100, { buy: null, sell: { quantity: 3, opacity: 1 } }],
  ]);
  expect(fills().summary).toEqual({ buy: { quantity: 5, count: 1 }, sell: { quantity: 3, count: 1 }, note: null });

  await pointAt("09:45:00");
  await waitFor(() => expect(fills().fills?.byPrice.get(BASE + 100)).toEqual({ buy: { quantity: 2, opacity: 0.75 }, sell: null }));
  expect(fills().fills?.byPrice.get(BASE)).toBeUndefined();
  expect(fills().summary).toEqual({ buy: { quantity: 7, count: 2 }, sell: { quantity: 3, count: 1 }, note: null });
  rendered.client.clear();
});

test("자료가 끊긴 시각은 사다리 대신 끊긴 구간을 알리고 사다리 체결은 비우되 누적 요약은 남긴다", async () => {
  setup("16:00:00");
  fillDays.fills = [{ side: "buy", quantity: 5, price: BASE, secondOfDay: secondOf("09:01:00") }];
  const rendered = renderWithProviders(<Probe />);
  await pointAt("09:35:00", "1m");
  await waitFor(() => expect(view().body.kind).toBe("replayNone"));
  const { body } = view();
  expect(body.kind === "replayNone" && body.replay.gap).toEqual({ startMinute: 570, endMinute: 585 });
  expect(footerView()).toEqual({ kind: "replay", at: unixKst("09:35:59"), gap: true });
  expect(view().rows).toEqual([]);
  expect(fills().moment).not.toBeNull();
  expect(fills().fills).toBeNull();
  expect(fills().summary).toEqual({ buy: { quantity: 5, count: 1 }, sell: { quantity: 0, count: 0 }, note: null });
  rendered.client.clear();
});
