import { expect, test } from "vitest";
import type { FeedBook } from "../../api/generated/FeedBook";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { TradingHours } from "../../lib/marketSession";
import { calendarWithToday, type TradingCalendar, WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { acceptAfterHoursLive, acceptAfterHoursSnapshot, acceptLive, acceptSnapshot, awaitsOpeningDepth, type BookState, type BookView, closingBook, EMPTY_BOOK, keepClosingDepth, lastDepthUntil, needsClosingDepth, resumeAfterHours, resumeBook, stripTotals } from "./bookModel";
import { type ClosingCut, closingSessionOf } from "./closingSession";

const snapshot: OrderBook = { symbol: "005930", asks: [{ price: 101, quantity: 10 }], bids: [{ price: 100, quantity: 20 }], totalAskQuantity: 10, totalBidQuantity: 20, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null };
const live = (asks: [number, number][], bids: [number, number][]): FeedBook => ({
  t: 1,
  asks: asks.map(([price, qty]) => ({ price, qty })),
  bids: [...bids.map(([price, qty]) => ({ price, qty })), null],
  totalAskQty: 1,
  totalBidQty: 2,
  expected: null,
});

test("스냅샷은 빈 상태에서 보이고 첫 실시간 호가가 오면 버려진다", () => {
  const shown = acceptSnapshot(EMPTY_BOOK, snapshot);
  expect(shown.phase).toBe("snapshot");
  const replaced = acceptLive(shown, live([[101, 50], [102, 5]], [[100, 80], [101, 6]]));
  expect(replaced.phase).toBe("live");
  if (replaced.phase !== "live") return;
  expect(replaced.view.asks.map((l) => l.price)).toEqual([101, 102]);
  expect(replaced.view.asks.every((l) => l.change === 0)).toBe(true);
  expect(replaced.view.bids.every((l) => l.change === 0)).toBe(true);
});

test("실시간 호가 뒤에 늦게 온 스냅샷은 무시한다", () => {
  const afterLive = acceptLive(EMPTY_BOOK, live([[102, 5]], [[101, 6]]));
  expect(acceptSnapshot(afterLive, snapshot)).toBe(afterLive);
});

test("잔량 증감은 같은 쪽 같은 가격의 직전 실시간 값 대비이고 새 가격은 0이다", () => {
  const first = acceptLive(EMPTY_BOOK, live([[102, 5], [103, 8]], [[101, 6]]));
  const second = acceptLive(first, live([[102, 9], [104, 3]], [[101, 2]]));
  if (second.phase !== "live") throw new Error("live");
  expect(second.view.asks.map((l) => l.change)).toEqual([4, 0]);
  expect(second.view.bids.map((l) => l.change)).toEqual([-4]);
});

test("실시간 호가는 프레임 시각을 담고 조회 호가는 시각이 없다", () => {
  const shown = acceptSnapshot(EMPTY_BOOK, snapshot);
  if (shown.phase !== "snapshot") throw new Error("snapshot");
  expect(shown.view.t).toBeNull();
  const replaced = acceptLive(shown, { ...live([[102, 5]], [[101, 6]]), t: 1_790_000_000 });
  if (replaced.phase !== "live") throw new Error("live");
  expect(replaced.view.t).toBe(1_790_000_000);
});

test("빈 단(null)은 건너뛴다", () => {
  const state = acceptLive(EMPTY_BOOK, live([], [[101, 6]]));
  if (state.phase !== "live") throw new Error("live");
  expect(state.view.bids).toHaveLength(1);
});

const fullFrame = (): FeedBook => ({
  t: 1,
  asks: Array.from({ length: 10 }, (_, i) => ({ price: 71_100 + 100 * i, qty: 100 * (i + 1) })),
  bids: Array.from({ length: 10 }, (_, i) => ({ price: 71_000 - 100 * i, qty: 10 * (i + 1) })),
  totalAskQty: 5_500,
  totalBidQty: 550,
  expected: null,
});

const withHole = (book: FeedBook, side: "asks" | "bids", depth: number): FeedBook => ({ ...book, [side]: book[side].map((level, i) => (i === depth ? null : level)) });

test("가격이 빈 단이 중간에 낀 프레임이 와도 직전 실시간 호가의 그 단을 지우지 않는다", () => {
  const first = acceptLive(EMPTY_BOOK, fullFrame());
  const holed = acceptLive(first, withHole(withHole(fullFrame(), "asks", 3), "bids", 5));
  if (holed.phase !== "live" || first.phase !== "live") throw new Error("live");
  expect(holed.view.asks.map((l) => l.price)).toEqual(first.view.asks.map((l) => l.price));
  expect(holed.view.bids.map((l) => l.quantity)).toEqual(first.view.bids.map((l) => l.quantity));
  expect(holed.view.asks.every((l) => l.change === 0)).toBe(true);
});

test("호가가 한 틱 움직인 프레임의 빈 단은 직전 단으로 채우지 않아 가격이 겹치지 않는다", () => {
  const first = acceptLive(EMPTY_BOOK, fullFrame());
  const moved = fullFrame();
  const shifted: FeedBook = {
    ...moved,
    asks: moved.asks.map((level, i) => (i === 3 ? null : { price: 71_200 + 100 * i, qty: level!.qty })),
    bids: moved.bids.map((level, i) => (i === 3 ? null : { price: 71_100 - 100 * i, qty: level!.qty })),
  };
  const next = acceptLive(first, shifted);
  if (next.phase !== "live") throw new Error("live");
  const asks = next.view.asks.map((l) => l.price);
  const bids = next.view.bids.map((l) => l.price);
  expect(new Set(asks).size).toBe(asks.length);
  expect(new Set(bids).size).toBe(bids.length);
  expect(asks).toEqual([...asks].sort((a, b) => a - b));
  expect(bids).toEqual([...bids].sort((a, b) => b - a));
});

test("1단이 비고 호가가 한 틱 움직인 프레임은 직전 1단으로 채우지 않아 반대쪽과 교차하지 않는다", () => {
  const first = acceptLive(EMPTY_BOOK, fullFrame());
  const moved: FeedBook = {
    ...fullFrame(),
    asks: fullFrame().asks.map((level, i) => (i === 0 ? null : { price: 71_200 + 100 * i, qty: level!.qty })),
    bids: fullFrame().bids.map((level, i) => ({ price: 71_100 - 100 * i, qty: level!.qty })),
  };
  const next = acceptLive(first, moved);
  if (next.phase !== "live") throw new Error("live");
  expect(next.view.asks[0]!.price).toBeGreaterThan(next.view.bids[0]!.price);
});

test("뒤쪽 단이 비어 오면 얇아진 호가로 받아들인다", () => {
  const first = acceptLive(EMPTY_BOOK, fullFrame());
  const thin = { ...fullFrame(), asks: [...fullFrame().asks.slice(0, 3), ...Array<null>(7).fill(null)], bids: Array<null>(10).fill(null) };
  const next = acceptLive(first, thin);
  if (next.phase !== "live") throw new Error("live");
  expect(next.view.asks).toHaveLength(3);
  expect(next.view.bids).toHaveLength(0);
});

test("직전 실시간 호가가 없으면 구멍 난 프레임은 있는 단만 보인다", () => {
  const state = acceptLive(EMPTY_BOOK, withHole(fullFrame(), "asks", 3));
  if (state.phase !== "live") throw new Error("live");
  expect(state.view.asks).toHaveLength(9);
});

const withAfterHours = (ask: number | null, bid: number | null): OrderBook => ({ ...snapshot, afterHoursAskQuantity: ask, afterHoursBidQuantity: bid });

test("시간외 잔량은 조회 값 뒤 실시간 값이 오면 실시간 값이다", () => {
  const shown = acceptAfterHoursSnapshot(null, withAfterHours(5000, 0), 100);
  expect(shown).toEqual({ source: "snapshot", totals: { t: 100, askQty: 5000, bidQty: 0 } });
  const replaced = acceptAfterHoursLive({ t: 200, askQty: 6000, bidQty: 0 });
  expect(replaced).toEqual({ source: "live", totals: { t: 200, askQty: 6000, bidQty: 0 } });
});

test("실시간 시간외 잔량 뒤에 늦게 온 조회 값은 무시한다", () => {
  const live = acceptAfterHoursLive({ t: 200, askQty: 6000, bidQty: 0 });
  expect(acceptAfterHoursSnapshot(live, withAfterHours(5000, 0), 300)).toBe(live);
});

test("조회 시간외 두 필드가 null이면 시간외 잔량이 없다", () => {
  expect(acceptAfterHoursSnapshot(null, withAfterHours(null, null), 100)).toBeNull();
});

test("사다리가 비어 있어도 시간외 잔량을 둘 수 있다", () => {
  expect(EMPTY_BOOK.phase).toBe("empty");
  expect(acceptAfterHoursLive({ t: 200, askQty: 13_770, bidQty: 0 }).totals.askQty).toBe(13_770);
});

test("띠는 시간외 잔량이 있으면 그 숫자와 정규 총잔량 설명을 보인다", () => {
  const strip = stripTotals({ ask: 90, bid: 140 }, { t: 1, askQty: 13_770, bidQty: 0 });
  expect(strip).toMatchObject({ ask: 13_770, bid: 0, source: "afterHours" });
  expect(strip.description).toContain("정규 총잔량 매도 90 · 매수 140");
});

test("띠는 시간외 잔량이 없으면 정규 총잔량이다", () => {
  expect(stripTotals({ ask: 90, bid: 140 }, null)).toEqual({ ask: 90, bid: 140, source: "regular", description: null });
});

test("띠는 정규 총잔량이 없으면 시간외 종가 잔량만 설명한다", () => {
  expect(stripTotals(null, { t: 1, askQty: 13_770, bidQty: 0 })).toEqual({ ask: 13_770, bid: 0, source: "afterHours", description: "시간외 종가 잔량" });
});

test("조회 호가에 예상체결이 있으면 예상체결과 시각을 함께 보존한다", () => {
  const fetchedAt = Date.parse("2026-11-18T15:35:10+09:00") / 1000;
  const shown = acceptSnapshot(EMPTY_BOOK, { ...snapshot, bookTime: "15:35:05", expected: { price: 70_000, qty: 320 } }, fetchedAt);
  if (shown.phase !== "snapshot") throw new Error("snapshot");
  expect(shown.view.expected).toEqual({ price: 70_000, qty: 320 });
  expect(shown.view.t).toBe(Date.parse("2026-11-18T15:35:05+09:00") / 1000);
});

test("조회 호가에 예상체결이 있지만 호가 시각이 없으면 조회 시각을 사용한다", () => {
  const fetchedAt = Date.parse("2026-11-18T15:35:10+09:00") / 1000;
  const shown = acceptSnapshot(EMPTY_BOOK, { ...snapshot, bookTime: null, expected: { price: 70_000, qty: 320 } }, fetchedAt);
  if (shown.phase !== "snapshot") throw new Error("snapshot");
  expect(shown.view.expected).toEqual({ price: 70_000, qty: 320 });
  expect(shown.view.t).toBe(fetchedAt);
});

test("양쪽 모두 빈 실시간 호가가 오면 직전 실시간 호가와 총잔량을 증감 0으로 유지하고 시각과 예상체결만 갱신한다", () => {
  const first = acceptLive(EMPTY_BOOK, fullFrame());
  const second = acceptLive(first, {
    ...fullFrame(),
    t: 2,
    asks: fullFrame().asks.map((level, i) => (i === 0 ? { price: level!.price, qty: level!.qty + 25 } : level)),
    bids: fullFrame().bids.map((level, i) => (i === 0 ? { price: level!.price, qty: level!.qty - 5 } : level)),
    totalAskQty: 5_525,
    totalBidQty: 545,
  });
  if (second.phase !== "live") throw new Error("live");
  expect(second.view.asks[0]!.change).toBe(25);
  expect(second.view.bids[0]!.change).toBe(-5);

  const nullFilled: FeedBook = {
    t: 200,
    asks: Array<null>(10).fill(null),
    bids: Array<null>(10).fill(null),
    totalAskQty: 0,
    totalBidQty: 0,
    expected: { price: 71_050, qty: 320 },
  };
  const kept = acceptLive(second, nullFilled);
  if (kept.phase !== "live") throw new Error("live");
  expect(kept.view.asks).toEqual(second.view.asks.map((level) => ({ ...level, change: 0 })));
  expect(kept.view.bids).toEqual(second.view.bids.map((level) => ({ ...level, change: 0 })));
  expect(kept.view.totalAsk).toBe(5_525);
  expect(kept.view.totalBid).toBe(545);
  expect(kept.view.t).toBe(200);
  expect(kept.view.expected).toEqual({ price: 71_050, qty: 320 });

  const emptyArray: FeedBook = { t: 205, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null };
  const keptAgain = acceptLive(kept, emptyArray);
  if (keptAgain.phase !== "live") throw new Error("live");
  expect(keptAgain.view.asks).toBe(kept.view.asks);
  expect(keptAgain.view.bids).toBe(kept.view.bids);
  expect(keptAgain.view.t).toBe(205);
  expect(keptAgain.view.expected).toBeNull();
  expect(acceptLive(keptAgain, emptyArray)).toBe(keptAgain);
});

test("유효 실시간 호가 전 빈 실시간 프레임은 snapshot 단계를 유지해 직후 유효 스냅샷을 차단하지 않는다", () => {
  const shown = acceptSnapshot(EMPTY_BOOK, snapshot);
  const kept = acceptLive(shown, {
    t: 300,
    asks: [],
    bids: [],
    totalAskQty: 0,
    totalBidQty: 0,
    expected: { price: 100, qty: 15 },
  });
  if (kept.phase !== "snapshot") throw new Error("snapshot");
  expect(kept.view.asks).toBe(shown.phase === "snapshot" ? shown.view.asks : null);
  expect(kept.view.bids).toBe(shown.phase === "snapshot" ? shown.view.bids : null);
  expect(kept.view.totalAsk).toBe(10);
  expect(kept.view.totalBid).toBe(20);
  expect(kept.view.t).toBe(300);
  expect(kept.view.expected).toEqual({ price: 100, qty: 15 });

  const nextSession = acceptSnapshot(kept, {
    ...snapshot,
    asks: [{ price: 105, quantity: 30 }],
    bids: [{ price: 104, quantity: 40 }],
    totalAskQuantity: 30,
    totalBidQuantity: 40,
  });
  if (nextSession.phase !== "snapshot") throw new Error("snapshot");
  expect(nextSession.view.asks).toEqual([{ price: 105, quantity: 30, change: 0 }]);
  expect(nextSession.view.totalAsk).toBe(30);

  const emptyBeforeSnapshot = acceptLive(EMPTY_BOOK, { t: 310, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null });
  expect(emptyBeforeSnapshot.phase).toBe("snapshot");
  const arrived = acceptSnapshot(emptyBeforeSnapshot, snapshot);
  if (arrived.phase !== "snapshot") throw new Error("snapshot");
  expect(arrived.view.asks).toEqual([{ price: 101, quantity: 10, change: 0 }]);
});

test("상한가와 하한가처럼 한쪽만 비어 있는 실시간 호가는 빈 쪽을 그대로 비운다", () => {
  const first = acceptLive(EMPTY_BOOK, fullFrame());
  const upperLimit = acceptLive(first, {
    ...fullFrame(),
    t: 2,
    asks: Array<null>(10).fill(null),
    totalAskQty: 0,
  });
  if (upperLimit.phase !== "live") throw new Error("live");
  expect(upperLimit.view.asks).toHaveLength(0);
  expect(upperLimit.view.bids).toHaveLength(10);
  expect(upperLimit.view.totalAsk).toBe(0);
  expect(upperLimit.view.totalBid).toBe(550);

  const lowerLimit = acceptLive(first, {
    ...fullFrame(),
    t: 3,
    bids: [],
    totalBidQty: 0,
  });
  if (lowerLimit.phase !== "live") throw new Error("live");
  expect(lowerLimit.view.asks).toHaveLength(10);
  expect(lowerLimit.view.bids).toHaveLength(0);
  expect(lowerLimit.view.totalAsk).toBe(5_500);
  expect(lowerLimit.view.totalBid).toBe(0);
});

test("양쪽 빈 실시간 호가로 유지된 뒤 새 유효 호가가 오면 새 호가로 교체한다", () => {
  const first = acceptLive(EMPTY_BOOK, fullFrame());
  const held = acceptLive(first, { t: 200, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null });
  const resumed = acceptLive(held, {
    t: 210,
    asks: [{ price: 72_100, qty: 30 }],
    bids: [{ price: 72_000, qty: 40 }],
    totalAskQty: 30,
    totalBidQty: 40,
    expected: null,
  });
  if (resumed.phase !== "live") throw new Error("live");
  expect(resumed.view.asks).toEqual([{ price: 72_100, quantity: 30, change: 0 }]);
  expect(resumed.view.bids).toEqual([{ price: 72_000, quantity: 40, change: 0 }]);
  expect(resumed.view.totalAsk).toBe(30);
  expect(resumed.view.totalBid).toBe(40);
  expect(resumed.view.t).toBe(210);
});

test("스냅샷 상태에서 양쪽 모두 빈 스냅샷이 다시 오면 직전 호가를 유지하고 한쪽만 비면 그대로 비운다", () => {
  const fetchedAt = Date.parse("2026-11-18T15:35:10+09:00") / 1000;
  const shown = acceptSnapshot(EMPTY_BOOK, snapshot);
  const emptyRefetch = acceptSnapshot(
    shown,
    { ...snapshot, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, bookTime: "15:35:05", expected: { price: 100, qty: 12 } },
    fetchedAt,
  );
  if (emptyRefetch.phase !== "snapshot") throw new Error("snapshot");
  expect(emptyRefetch.view.asks).toEqual([{ price: 101, quantity: 10, change: 0 }]);
  expect(emptyRefetch.view.bids).toEqual([{ price: 100, quantity: 20, change: 0 }]);
  expect(emptyRefetch.view.totalAsk).toBe(10);
  expect(emptyRefetch.view.totalBid).toBe(20);
  expect(emptyRefetch.view.expected).toEqual({ price: 100, qty: 12 });
  expect(emptyRefetch.view.t).toBe(Date.parse("2026-11-18T15:35:05+09:00") / 1000);

  const upperLimitRefetch = acceptSnapshot(shown, { ...snapshot, asks: [], totalAskQuantity: 0 }, fetchedAt);
  if (upperLimitRefetch.phase !== "snapshot") throw new Error("snapshot");
  expect(upperLimitRefetch.view.asks).toHaveLength(0);
  expect(upperLimitRefetch.view.bids).toHaveLength(1);
  expect(upperLimitRefetch.view.totalAsk).toBe(0);
});

test("resumeBook과 resumeAfterHours는 복귀 기준선을 snapshot 단계와 change 0으로 내리고 기존 배열 참조를 재사용한다", () => {
  const prevLive = acceptLive(
    acceptLive(EMPTY_BOOK, fullFrame()),
    {
      ...fullFrame(),
      t: 2,
      asks: fullFrame().asks.map((level, i) => (i === 0 ? { price: level!.price, qty: level!.qty + 10 } : level)),
      totalAskQty: 5_510,
    },
  );
  const resumed = resumeBook(prevLive);
  if (resumed.phase !== "snapshot" || prevLive.phase !== "live") throw new Error("phase");
  expect(resumed.view.asks).toEqual(prevLive.view.asks.map((level) => ({ ...level, change: 0 })));
  expect(resumed.view.bids).toBe(prevLive.view.bids);
  expect(resumeBook(resumed)).toBe(resumed);

  const emptyState = acceptSnapshot(EMPTY_BOOK, { ...snapshot, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 });
  expect(resumeBook(emptyState)).toBe(EMPTY_BOOK);
  expect(resumeBook(EMPTY_BOOK)).toBe(EMPTY_BOOK);

  const liveAh = acceptAfterHoursLive({ t: 200, askQty: 6000, bidQty: 0 });
  const resumedAh = resumeAfterHours(liveAh);
  expect(resumedAh).toEqual({ source: "snapshot", totals: { t: 200, askQty: 6000, bidQty: 0 } });
  expect(resumeAfterHours(resumedAh)).toBe(resumedAh);
  expect(resumeAfterHours(null)).toBeNull();
});

const zeroQuantity = (frame: FeedBook): FeedBook => ({
  ...frame,
  t: 2,
  asks: frame.asks.map((level) => level && { price: level.price, qty: 0 }),
  bids: frame.bids.map((level) => level && { price: level.price, qty: 0 }),
  totalAskQty: 0,
  totalBidQty: 0,
});

test("가격은 있고 잔량이 모두 0인 호가는 실시간이든 조회든 받은 그대로 보인다", () => {
  const first = acceptLive(EMPTY_BOOK, { ...fullFrame(), t: 1_000 });
  const zeroed = acceptLive(first, zeroQuantity(fullFrame()));
  const zeroSnapshot: OrderBook = { ...snapshot, asks: [{ price: 101, quantity: 0 }], bids: [{ price: 100, quantity: 0 }], totalAskQuantity: 0, totalBidQuantity: 0 };
  for (const state of [zeroed, acceptSnapshot(resumeBook(first), zeroSnapshot, 1_010)]) {
    if (state.phase === "empty") throw new Error("shown");
    expect([...state.view.asks, ...state.view.bids].every((l) => l.quantity === 0)).toBe(true);
    expect([state.view.totalAsk, state.view.totalBid, state.view.depthAt]).toEqual([0, 0, undefined]);
  }
});

test("한쪽만 잔량이 있는 호가는 잔량 있는 호가로 본다", () => {
  const first = acceptLive(EMPTY_BOOK, { ...fullFrame(), t: 1_000 });
  const oneSided = acceptLive(first, { ...zeroQuantity(fullFrame()), t: 1_005, bids: fullFrame().bids, totalBidQty: 550 });
  if (oneSided.phase !== "live") throw new Error("live");
  expect(oneSided.view.asks.every((l) => l.quantity === 0)).toBe(true);
  expect(oneSided.view.bids.map((l) => l.quantity)).toEqual(fullFrame().bids.map((l) => l?.qty));
  expect(oneSided.view.depthAt).toBe(1_005);
});

test("잔량이 있는 호가를 받은 적 없으면 depthAt이 없다", () => {
  const zeroed = acceptLive(EMPTY_BOOK, zeroQuantity(fullFrame()));
  if (zeroed.phase === "empty") throw new Error("shown");
  expect(zeroed.view.depthAt).toBeUndefined();
});

const point = (t: number, asks: [number, number][], bids: [number, number][]): QuoteDepthPoint => ({ t, asks, bids });

test("마감 호가 점은 기준 시각 이하에서 잔량이 있는 마지막 점이다", () => {
  const points = [point(100, [[101, 5]], [[100, 6]]), point(160, [[101, 7]], [[100, 8]]), point(220, [[101, 0]], [[100, 0]]), point(280, [[101, 9]], [[100, 9]])];
  expect(lastDepthUntil(points, 250)?.t).toBe(160);
  expect(lastDepthUntil(points, 160)?.t).toBe(160);
  expect(lastDepthUntil(points, 99)).toBeNull();
  expect(lastDepthUntil([point(100, [], [])], 250)).toBeNull();
});

const at = (clock: string, date = "2026-11-09"): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
const calendarOf = (now: number, closedToday?: boolean, hours?: TradingHours): TradingCalendar =>
  calendarWithToday({ ...WEEKDAY_CALENDAR, ...(hours === undefined ? {} : { tradingHours: { "20261109": hours } }) }, now, closedToday);
const sessionAt = (now: number, cut: ClosingCut = "regular", closedToday?: boolean, hours?: TradingHours) => closingSessionOf(now, calendarOf(now, closedToday, hours), "combined", cut === "nxt");
const krxOnlyBook = (book: BookState, kept: BookView | null, served: QuoteDepthPoint | null, now: number, closedToday?: boolean, hours?: TradingHours): BookState =>
  closingBook(book, kept, served, now, sessionAt(now, "regular", closedToday, hours));
const nxtBook = (book: BookState, kept: BookView | null, served: QuoteDepthPoint | null, now: number, closedToday?: boolean): BookState =>
  closingBook(book, kept, served, now, sessionAt(now, "nxt", closedToday));
const keepRegular = (kept: BookView | null, book: BookState, hours?: TradingHours) => keepClosingDepth(kept, book, "regular", hours);
const needsRegular = (book: BookState, kept: BookView | null, now: number, hours?: TradingHours) => needsClosingDepth(book, kept, now, sessionAt(now, "regular", undefined, hours));
const depthAt = (t: number): BookState => acceptLive(EMPTY_BOOK, { ...fullFrame(), t });
const zeroAt = (state: BookState, t: number): BookState => acceptLive(state, { ...zeroQuantity(fullFrame()), t });
const shownOf = (state: BookState) => {
  if (state.phase === "empty") throw new Error("shown");
  return state.view;
};

test("15:30 뒤 잔량이 0인 호가에는 남겨 둔 마감 호가를 채우고 15:30 전에는 받은 그대로 둔다", () => {
  const open = depthAt(at("15:29:58"));
  const kept = keepRegular(null, open);
  const zeroed = zeroAt(open, at("15:29:59"));
  expect(keepRegular(kept, zeroed)).toBe(kept);
  expect(krxOnlyBook(zeroed, kept, null, at("15:29:59"))).toBe(zeroed);
  const held = shownOf(krxOnlyBook(zeroed, kept, null, at("15:30:00")));
  expect([held.totalAsk, held.totalBid, held.depthAt]).toEqual([5_500, 550, at("15:29:58")]);
});

test("15:31 뒤에 받은 잔량은 마감 호가로 남기지 않는다", () => {
  const kept = keepRegular(null, depthAt(at("15:30:40")));
  expect(keepRegular(kept, depthAt(at("16:20:00")))).toBe(kept);
});

test("전날 잔량은 다음 거래일 06:00부터 호가에서도 남겨 둔 마감 호가에서도 쓰지 않는다", () => {
  const open = depthAt(at("15:29:58"));
  const kept = keepRegular(null, open);
  for (const now of [at("06:00:00", "2026-11-10"), at("15:40:00", "2026-11-10")]) {
    const shown = shownOf(krxOnlyBook(open, kept, null, now));
    expect([shown.asks, shown.bids, shown.totalAsk, shown.totalBid]).toEqual([[], [], 0, 0]);
  }
  expect(needsRegular(open, kept, at("15:40:00", "2026-11-10"))).toBe(true);
});

test("서버의 마감 호가 점은 빈 상태나 잔량 없는 호가를 채우고 총잔량은 단의 합이다", () => {
  const served = point(at("15:29:00"), [[102, 4], [101, 5], [103, 0]], [[99, 3], [100, 6]]);
  for (const state of [EMPTY_BOOK, zeroAt(EMPTY_BOOK, at("15:40:00"))]) {
    const filled = shownOf(krxOnlyBook(state, null, served, at("15:40:00")));
    expect(filled.asks.map((l) => [l.price, l.quantity])).toEqual([[101, 5], [102, 4]]);
    expect(filled.bids.map((l) => [l.price, l.quantity])).toEqual([[100, 6], [99, 3]]);
    expect([filled.totalAsk, filled.totalBid, filled.depthAt]).toEqual([9, 9, at("15:29:00")]);
  }
  expect(krxOnlyBook(EMPTY_BOOK, null, null, at("15:40:00"))).toBe(EMPTY_BOOK);
});

test("서버의 마감 호가 점은 받아 둔 잔량보다 뒤 분일 때만 쓴다", () => {
  const now = at("15:40:00");
  const served = point(at("15:30:00"), [[101, 5]], [[100, 6]]);
  const closing = depthAt(at("15:30:40"));
  expect(krxOnlyBook(closing, null, served, now)).toBe(closing);
  expect(needsRegular(closing, null, now)).toBe(false);
  const morning = depthAt(at("10:00:00"));
  expect(needsRegular(morning, null, now)).toBe(true);
  expect(shownOf(krxOnlyBook(morning, null, served, now)).depthAt).toBe(at("15:30:00"));
});

test("전날 호가를 받은 상태에서 다음 날 빈 단이 낀 첫 프레임을 받아도 전날 잔량과 증감이 섞이지 않는다", () => {
  const day1 = acceptLive(EMPTY_BOOK, { ...fullFrame(), t: at("15:29:58", "2026-11-09") });
  const resumed = resumeBook(day1);
  const day2EmptyTime = at("08:50:00", "2026-11-10");
  const afterEmptySnapshot = acceptSnapshot(
    resumed,
    { ...snapshot, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, bookTime: "08:50:00", expected: { price: 71_000, qty: 100 } },
    day2EmptyTime,
    day2EmptyTime,
  );
  const afterEmptyLive = acceptLive(resumed, { t: day2EmptyTime, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_000, qty: 100 } });

  const day2Base = fullFrame();
  const day2Holed: FeedBook = {
    ...withHole(withHole(day2Base, "asks", 3), "bids", 5),
    t: at("09:00:01", "2026-11-10"),
    asks: withHole(day2Base, "asks", 3).asks.map((level, i) => (i === 0 && level ? { ...level, qty: level.qty + 50 } : level)),
  };

  for (const prior of [resumed, day1, afterEmptySnapshot, afterEmptyLive]) {
    const next = acceptLive(prior, day2Holed);
    if (next.phase !== "live") throw new Error("live");
    expect(next.view.asks).toHaveLength(9);
    expect(next.view.asks.map((l) => l.price)).not.toContain(71_400);
    expect(next.view.bids).toHaveLength(9);
    expect(next.view.bids.map((l) => l.price)).not.toContain(70_500);
    expect(next.view.asks.every((l) => l.change === 0)).toBe(true);
    expect(next.view.bids.every((l) => l.change === 0)).toBe(true);
  }
});

test("같은 날 숨겼다가 복귀한 뒤 빈 단이 낀 프레임은 앞 실시간 호가로 채운다", () => {
  const first = acceptLive(EMPTY_BOOK, { ...fullFrame(), t: at("10:00:00", "2026-11-09") });
  const resumed = resumeBook(first);
  const holed = { ...withHole(withHole(fullFrame(), "asks", 3), "bids", 5), t: at("10:05:00", "2026-11-09") };
  const next = acceptLive(resumed, holed);
  if (next.phase !== "live") throw new Error("live");
  expect(next.view.asks).toHaveLength(10);
  expect(next.view.asks[3]).toEqual({ price: 71_400, quantity: 400, change: 0 });
  expect(next.view.bids).toHaveLength(10);
  expect(next.view.bids[5]).toEqual({ price: 70_500, quantity: 60, change: 0 });
});

test("같은 날 더 이른 스냅샷이 와도 더 최신 마감 호가 캐시를 덮어쓰지 않는다", () => {
  const newer = keepRegular(null, depthAt(at("15:29:58")));
  const older = depthAt(at("15:29:45"));
  expect(keepRegular(newer, older)).toBe(newer);
  expect(shownOf(krxOnlyBook(older, newer, null, at("16:30:00"))).depthAt).toBe(at("15:29:58"));
});

const receivedAt = (clock: string, bookTime: string | null): BookState => acceptSnapshot(EMPTY_BOOK, { ...snapshot, bookTime }, at(clock), at(clock));
const isBlank = (state: BookState): boolean => {
  const { asks, bids, totalAsk, totalBid } = shownOf(state);
  return asks.length === 0 && bids.length === 0 && totalAsk === 0 && totalBid === 0;
};

test.each(["15:30:00", "08:30:00", null])("08:37에 받은 호가 시각 %s 호가는 마감 호가로 남기지 않고 KRX 전용 종목에서 비운다", (bookTime) => {
  const yesterday = receivedAt("08:37:00", bookTime);
  expect(keepRegular(null, yesterday)).toBeNull();
  for (const now of [at("08:37:00"), at("08:50:00"), at("09:00:00"), at("15:40:00")]) expect(isBlank(krxOnlyBook(yesterday, null, null, now))).toBe(true);
  expect(needsRegular(yesterday, null, at("15:40:00"))).toBe(true);
});

test("전날 호가를 받은 뒤 빈 실시간 호가가 와도 전날 호가를 되살리거나 다음 호가의 빈 단을 채우는 데 쓰지 않는다", () => {
  const yesterday = acceptSnapshot(EMPTY_BOOK, { ...snapshot, asks: fullFrame().asks.flatMap((level) => (level ? [{ price: level.price, quantity: level.qty }] : [])), bookTime: "15:30:00" }, at("08:37:00"));
  const emptied = acceptLive(yesterday, { ...fullFrame(), asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, t: at("08:50:01") });
  expect(isBlank(krxOnlyBook(emptied, null, null, at("08:50:01")))).toBe(true);
  expect(shownOf(acceptLive(emptied, { ...withHole(fullFrame(), "asks", 3), t: at("08:50:02") })).asks).toHaveLength(9);
});

test("KRX 전용 종목의 실시간 호가는 08:49:00부터 보인다", () => {
  const early = depthAt(at("08:48:59"));
  const opening = depthAt(at("08:49:00"));
  expect(isBlank(krxOnlyBook(early, null, null, at("08:49:30")))).toBe(true);
  expect(krxOnlyBook(opening, null, null, at("08:49:30"))).toBe(opening);
});

test.each([["08:49:31", "08:49:30"], ["09:00:05", "15:30:00"]])("%s에 받은 호가 시각 %s 호가는 받은 그대로 보인다", (clock, bookTime) => {
  const received = receivedAt(clock, bookTime);
  expect(krxOnlyBook(received, null, null, at(clock))).toBe(received);
});

test("휴장일과 06:00 전에는 받은 마지막 호가를 그대로 둔다", () => {
  const last = receivedAt("08:37:00", "15:30:00");
  expect(krxOnlyBook(last, null, null, at("08:37:00"), true)).toBe(last);
  const nightly = receivedAt("01:00:00", "15:30:00");
  expect(shownOf(nightly).depthAt).toBe(at("15:30:00", "2026-11-06"));
  expect(krxOnlyBook(nightly, null, null, at("05:59:59"))).toBe(nightly);
  expect(isBlank(krxOnlyBook(nightly, null, null, at("06:00:00")))).toBe(true);
});

test("비운 호가창은 09:00 전이거나 전날 호가를 들고 있으면 당일 호가를 기다리고, 당일 호가가 오면 기다리지 않는다", () => {
  const waits = (book: BookState, clock: string, closedToday = false) => awaitsOpeningDepth(book, krxOnlyBook(book, null, null, at(clock), closedToday), at(clock), closedToday);
  const yesterday = receivedAt("08:37:00", "15:30:00");
  const emptySnapshot = (clock: string) => acceptSnapshot(EMPTY_BOOK, { ...snapshot, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 }, at(clock));
  expect([waits(yesterday, "08:37:00"), waits(yesterday, "09:00:00"), waits(yesterday, "08:37:00", true)]).toEqual([true, true, false]);
  expect([waits(emptySnapshot("08:37:00"), "08:37:00"), waits(emptySnapshot("08:37:00"), "09:00:00"), waits(emptySnapshot("09:00:05"), "09:00:05")]).toEqual([true, true, false]);
  expect(waits(depthAt(at("08:49:30")), "08:49:30")).toBe(false);
});

test("개장 지연일(수능 10:00~16:30)은 KRX 전용 호가의 개장 대기·마감 호가 보존·조회 필요 판정이 09:49·10:00·16:30을 따른다", () => {
  const csat = { openMinute: 600, closeMinute: 990 };
  const early = depthAt(at("09:48:59"));
  const opening = depthAt(at("09:49:00"));
  expect(isBlank(krxOnlyBook(early, null, null, at("09:49:30"), false, csat))).toBe(true);
  expect(krxOnlyBook(opening, null, null, at("09:49:30"), false, csat)).toBe(opening);

  const emptyAt0955 = acceptSnapshot(EMPTY_BOOK, { ...snapshot, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 }, at("09:55:00"), at("09:55:00"), calendarOf(at("10:00:00"), undefined, csat));
  expect(awaitsOpeningDepth(emptyAt0955, krxOnlyBook(emptyAt0955, null, null, at("09:55:00"), false, csat), at("09:55:00"), false, csat)).toBe(true);
  const emptyAt1001 = acceptSnapshot(EMPTY_BOOK, { ...snapshot, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 }, at("10:01:00"), at("10:01:00"), calendarOf(at("10:00:00"), undefined, csat));
  expect(awaitsOpeningDepth(emptyAt1001, krxOnlyBook(emptyAt1001, null, null, at("10:01:00"), false, csat), at("10:01:00"), false, csat)).toBe(false);

  const at1535 = depthAt(at("15:35:00"));
  const at1629 = depthAt(at("16:29:58"));
  const at1631 = depthAt(at("16:31:00"));
  const kept1 = keepRegular(null, at1535, csat);
  expect(kept1?.depthAt).toBe(at("15:35:00"));
  const kept2 = keepRegular(kept1, at1629, csat);
  expect(kept2?.depthAt).toBe(at("16:29:58"));
  expect(keepRegular(kept2, at1631, csat)).toBe(kept2);

  const zeroedAt1540 = zeroAt(at1535, at("15:40:00"));
  expect(needsRegular(zeroedAt1540, kept1, at("15:40:00"), csat)).toBe(false);
  expect(krxOnlyBook(zeroedAt1540, kept1, null, at("15:40:00"), false, csat)).toBe(zeroedAt1540);

  const zeroedAt1630 = zeroAt(at1629, at("16:30:05"));
  expect(needsRegular(zeroedAt1630, kept2, at("16:30:05"), csat)).toBe(true);
  expect(shownOf(krxOnlyBook(zeroedAt1630, kept2, null, at("16:30:05"), false, csat)).depthAt).toBe(at("16:29:58"));
  const at1630 = depthAt(at("16:30:20"));
  expect(needsRegular(at1630, null, at("16:40:00"), csat)).toBe(false);
});

test("extractedRange는 acceptLive에서 저장되고 빈 프레임 유지 시 보존되며 일반 0D 프레임이 오면 지워진다", () => {
  const range = { maxAsk: 71_900, minBid: 70_200 };
  const extracted = acceptLive(EMPTY_BOOK, { ...fullFrame(), t: 100, extractedRange: range });
  if (extracted.phase !== "live") throw new Error("live");
  expect(extracted.view.extractedRange).toEqual(range);

  const keptOnEmpty = acceptLive(extracted, { t: 110, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: null });
  if (keptOnEmpty.phase !== "live") throw new Error("live");
  expect(keptOnEmpty.view.extractedRange).toEqual(range);

  const direct = acceptLive(keptOnEmpty, { ...fullFrame(), t: 120 });
  if (direct.phase !== "live") throw new Error("live");
  expect(direct.view.extractedRange).toBeUndefined();

  const fromSnapshot = acceptSnapshot(EMPTY_BOOK, snapshot);
  if (fromSnapshot.phase !== "snapshot") throw new Error("snapshot");
  expect(fromSnapshot.view.extractedRange).toBeUndefined();
});

test("마감 잔량은 자정·주말·휴장일을 넘겨 남고 다음 거래일 06:00에 비운다", () => {
  const friday = depthAt(at("15:29:58", "2026-11-13"));
  const kept = keepRegular(null, friday);
  const zeroed = zeroAt(friday, at("18:00:00", "2026-11-13"));
  const held = [at("00:00:00", "2026-11-14"), at("12:00:00", "2026-11-15"), at("05:59:59", "2026-11-16")];
  for (const now of held) expect(shownOf(krxOnlyBook(zeroed, kept, null, now)).depthAt).toBe(at("15:29:58", "2026-11-13"));
  expect(shownOf(krxOnlyBook(zeroed, kept, null, at("10:00:00", "2026-11-16"), true)).depthAt).toBe(at("15:29:58", "2026-11-13"));
  expect(shownOf(krxOnlyBook(zeroed, kept, null, at("06:00:00", "2026-11-16"))).asks).toEqual([]);
});

test("NXT 거래 종목은 20:00까지 받은 호가를 그대로 보이고 그 뒤에 잔량이 0이면 마지막 잔량을 채운다", () => {
  const evening = depthAt(at("19:59:58"));
  const kept = keepClosingDepth(null, evening, "nxt");
  expect(keepRegular(null, evening)).toBeNull();
  const zeroed = zeroAt(evening, at("19:59:59"));
  expect(nxtBook(zeroed, kept, null, at("19:59:59"))).toBe(zeroed);
  const lateZero = zeroAt(evening, at("20:00:05"));
  for (const now of [at("20:00:05"), at("01:15:35", "2026-11-10"), at("05:59:59", "2026-11-10")]) {
    expect(shownOf(nxtBook(lateZero, kept, null, now)).depthAt).toBe(at("19:59:58"));
  }
  for (const now of [at("06:00:00", "2026-11-10"), at("08:00:05", "2026-11-10")]) {
    expect(isBlank(nxtBook(evening, kept, null, now))).toBe(true);
  }
  const morning = depthAt(at("08:00:03", "2026-11-10"));
  expect(nxtBook(morning, kept, null, at("08:00:05", "2026-11-10"))).toBe(morning);
});

test("NXT 거래 종목은 장전에 받은 당일 호가를 보이고 전날 시각의 호가는 비운다", () => {
  const shown = (clock: string, bookTime: string) => nxtBook(receivedAt(clock, bookTime), null, null, at(clock));
  expect(isBlank(shown("07:00:00", "20:00:00"))).toBe(true);
  expect(isBlank(shown("08:30:00", "20:00:00"))).toBe(true);
  expect(isBlank(shown("08:30:00", "08:29:58"))).toBe(false);
});

test("20:00 분의 잔량을 받지 못한 NXT 거래 종목만 마감 호가를 묻는다", () => {
  const night = at("01:00:00", "2026-11-10");
  const session = sessionAt(night, "nxt");
  expect(needsClosingDepth(EMPTY_BOOK, null, night, session)).toBe(true);
  expect(needsClosingDepth(depthAt(at("15:30:00")), null, night, session)).toBe(true);
  expect(needsClosingDepth(depthAt(at("19:59:10")), null, night, session)).toBe(false);
  expect(needsClosingDepth(EMPTY_BOOK, null, at("07:00:00", "2026-11-10"), sessionAt(at("07:00:00", "2026-11-10"), "nxt"))).toBe(false);
  const served = point(at("19:59:00"), [[101, 5]], [[100, 6]]);
  expect(shownOf(nxtBook(depthAt(at("15:30:00")), null, served, night)).depthAt).toBe(at("19:59:00"));
});

test("NXT 거래 종목의 KRX 호가는 08:49 전에도 당일 호가를 보이고 15:30 마감 잔량을 남긴다", () => {
  const krxVenue = (now: number) => closingSessionOf(now, WEEKDAY_CALENDAR, "krx", true);
  const preopen = depthAt(at("08:35:00"));
  expect(closingBook(preopen, null, null, at("08:35:00"), krxVenue(at("08:35:00")))).toBe(preopen);
  const regular = depthAt(at("15:29:58"));
  const now = at("20:30:00");
  expect(shownOf(closingBook(zeroAt(regular, at("18:00:05")), keepRegular(null, regular), null, now, krxVenue(now))).depthAt).toBe(at("15:29:58"));
});
