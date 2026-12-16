import { expect, test } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import { barInterval } from "../../chart/crosshairSync";
import type { BookReplayMeta } from "../../api/generated/BookReplayMeta";
import { checkpointDayPrices, filterProgramDays, formatMinuteOfDay, gapJumps, replayDate, replayView, uncoveredGapAt } from "./replay";

const MIDNIGHT = Date.UTC(2026, 10, 22, 15, 0, 0) / 1000;
const at = (hour: number, minute: number, second = 0) => MIDNIGHT + hour * 3600 + minute * 60 + second;
const fiveMinutes = (hour: number, minute: number) => barInterval(at(hour, minute), "5m");
const LATER = at(23, 0);

const DAY: BookReplayDay = {
  symbol: "005930",
  date: "20261123",
  coverage: "collected",
  previousClose: 71_000,
  covered: [[540, 600], [602, 900]],
  books: [
    { minute: 540, asks: [[71_200, 30], [71_300, 31]], bids: [[71_100, 60]], totalAsk: 300, totalBid: 600 },
    { minute: 542, asks: [[71_300, 40], [71_400, 41]], bids: [[71_200, 80], [71_100, 82]], totalAsk: 400, totalBid: 800 },
    { minute: 560, asks: [[72_000, 1]], bids: [], totalAsk: 1, totalBid: 0 },
  ],
  trades: [
    ...Array.from({ length: 10 }, (_, i): [number, number, number, number] => [540, 32_400 + i, 71_000 + i, i + 1]),
    [542, 32_521, 71_210, -5],
    [542, 32_522, 71_220, 6],
    [542, 32_523, 71_230, -7],
    [560, 33_600, 72_000, 9],
  ],
};

const reason = (day: BookReplayDay, bar = fiveMinutes(9, 0), now = LATER) => {
  const view = replayView(day, bar, now);
  return view.kind === "none" ? view.reason : view.kind;
};

test("봉의 마지막 분 호가와 그때까지의 체결 10건을 준다", () => {
  const view = replayView(DAY, fiveMinutes(9, 0), LATER);
  if (view.kind !== "past") throw new Error(`past가 아닙니다: ${JSON.stringify(view)}`);
  expect(view.at).toBe(at(9, 4, 59));
  expect(view.book.asks).toEqual([{ price: 71_300, quantity: 40, change: 0 }, { price: 71_400, quantity: 41, change: 0 }]);
  expect(view.book.bids).toEqual([{ price: 71_200, quantity: 80, change: 0 }, { price: 71_100, quantity: 82, change: 0 }]);
  expect([view.book.totalAsk, view.book.totalBid, view.book.expected]).toEqual([400, 800, null]);
  expect(view.lastPrice).toBe(71_230);
  expect(view.trades.map((trade) => [trade.secondOfDay, trade.price, trade.quantity, trade.side])).toEqual([
    [32_523, 71_230, 7, "sell"],
    [32_522, 71_220, 6, "buy"],
    [32_521, 71_210, 5, "sell"],
    ...Array.from({ length: 7 }, (_, i) => [32_409 - i, 71_009 - i, 10 - i, "buy"]),
  ]);
  expect(new Set(view.trades.map((trade) => trade.key)).size).toBe(10);

  const oneMinute = replayView(DAY, barInterval(at(9, 0), "1m"), LATER);
  expect(oneMinute.kind === "past" && [oneMinute.at, oneMinute.book.asks[0]?.price, oneMinute.lastPrice]).toEqual([at(9, 0, 59), 71_200, 71_009]);
  const quiet = replayView(DAY, barInterval(at(9, 30), "3m"), LATER);
  expect(quiet.kind === "past" && quiet.book.asks[0]?.price).toBe(72_000);
  const noTrades = replayView({ ...DAY, trades: [] }, fiveMinutes(9, 0), LATER);
  expect(noTrades.kind === "past" && [noTrades.lastPrice, noTrades.trades]).toEqual([null, []]);
  expect(replayDate(fiveMinutes(9, 0))).toBe("20261123");
  expect(replayDate(fiveMinutes(0, 5))).toBe("20261123");
});

test("수집 호가가 없는 봉은 이유마다 다른 글을 준다", () => {
  expect(reason(DAY, fiveMinutes(9, 0), at(9, 4, 59))).toBe("아직 진행 중인 봉입니다");
  expect(reason(DAY, fiveMinutes(9, 0), at(9, 5))).toBe("past");
  const empty = { covered: [], books: [], trades: [] };
  expect(reason({ ...DAY, ...empty, coverage: "day_not_collected" })).toBe("이 날은 자료가 없습니다");
  expect(reason({ ...DAY, ...empty, coverage: "symbol_not_collected" })).toBe("이 종목은 자료가 없습니다");
  expect(reason(DAY, barInterval(at(10, 1), "1m"))).toBe("수집이 끊긴 시각입니다");
  expect(reason(DAY, barInterval(at(10, 0), "1m"))).toBe("past");
  expect(reason(DAY, barInterval(at(15, 1), "1m"))).toBe("아직 수집되지 않은 구간입니다");
  expect(reason(DAY, barInterval(at(15, 0), "1m"))).toBe("past");
  expect(reason(DAY, barInterval(at(8, 50), "5m"))).toBe("이 시각의 수집 호가가 없습니다");
  expect(reason({ ...DAY, ...empty })).toBe("이 시각의 수집 호가가 없습니다");
});

test("복기 커서 시각까지의 누적 시·고·저가를 계산하고 앞뒤 이동 시 미래 체결이 섞이지 않는다", () => {
  const day: BookReplayDay = {
    symbol: "005930",
    date: "20261123",
    coverage: "collected",
    previousClose: 70_000,
    covered: [[540, 600]],
    books: [
      { minute: 540, asks: [[71_200, 30]], bids: [[71_100, 60]], totalAsk: 30, totalBid: 60 },
      { minute: 545, asks: [[71_500, 30]], bids: [[71_400, 60]], totalAsk: 30, totalBid: 60 },
      { minute: 550, asks: [[70_900, 30]], bids: [[70_800, 60]], totalAsk: 30, totalBid: 60 },
    ],
    trades: [
      [540, 32_400, 0, 1],
      [540, 32_401, -100, 1],
      [540, 32_402, Number.NaN, 1],
      [541, 32_461, 71_100, 10],
      [542, 32_521, 71_200, 5],
      [543, 32_581, 71_000, -4],
      [546, 32_761, 71_500, 8],
      [551, 33_061, 70_700, -9],
    ],
  };

  const beforeValid = replayView(day, barInterval(at(9, 0), "1m"), LATER);
  expect(beforeValid.kind === "past" && beforeValid.dayPrices).toEqual({ open: null, high: null, low: null });

  const at0901 = replayView(day, barInterval(at(9, 1), "1m"), LATER);
  expect(at0901.kind === "past" && at0901.dayPrices).toEqual({ open: 71_100, high: 71_100, low: 71_100 });

  const at0900Five = replayView(day, fiveMinutes(9, 0), LATER);
  expect(at0900Five.kind === "past" && at0900Five.dayPrices).toEqual({ open: 71_100, high: 71_200, low: 71_000 });

  const at0905Five = replayView(day, fiveMinutes(9, 5), LATER);
  expect(at0905Five.kind === "past" && at0905Five.dayPrices).toEqual({ open: 71_100, high: 71_500, low: 71_000 });

  const at0910Five = replayView(day, fiveMinutes(9, 10), LATER);
  expect(at0910Five.kind === "past" && at0910Five.dayPrices).toEqual({ open: 71_100, high: 71_500, low: 70_700 });

  const seekBack = replayView(day, fiveMinutes(9, 0), LATER);
  expect(seekBack.kind === "past" && seekBack.dayPrices).toEqual({ open: 71_100, high: 71_200, low: 71_000 });

  const emptyTrades = replayView({ ...day, trades: [] }, fiveMinutes(9, 0), LATER);
  expect(emptyTrades.kind === "past" && emptyTrades.dayPrices).toEqual({ open: null, high: null, low: null });
});

test("09:00 이후부터 수집된 날은 시가를 비우고 고·저가만 주며 09:00 이하 시작은 시가를 유지한다", () => {
  const lateDay: BookReplayDay = {
    symbol: "005930",
    date: "20261123",
    coverage: "collected",
    previousClose: 70_000,
    venueScope: "krx_archive",
    covered: [[545, 600]],
    books: [{ minute: 545, asks: [[71_300, 20]], bids: [[71_200, 30]], totalAsk: 20, totalBid: 30 }],
    trades: [
      [545, 32_700, 71_200, 10],
      [546, 32_760, 71_400, 15],
      [547, 32_820, 71_000, -5],
    ],
  };

  const lateView = replayView(lateDay, fiveMinutes(9, 5), LATER);
  expect(lateView.kind === "past" && lateView.dayPrices).toEqual({ open: null, high: 71_400, low: 71_000 });

  const preMarketDay: BookReplayDay = {
    ...lateDay,
    venueScope: undefined,
    covered: [[480, 600]],
    books: [{ minute: 480, asks: [[70_900, 10]], bids: [[70_800, 10]], totalAsk: 10, totalBid: 10 }],
    trades: [
      [480, 28_800, 70_800, 10],
      [546, 32_760, 71_400, 15],
    ],
  };
  const preMarketView = replayView(preMarketDay, fiveMinutes(9, 5), LATER);
  expect(preMarketView.kind === "past" && preMarketView.dayPrices).toEqual({ open: 70_800, high: 71_400, low: 70_800 });

  const exactOpenDay: BookReplayDay = {
    ...lateDay,
    venueScope: undefined,
    covered: [[540, 600]],
    books: [{ minute: 540, asks: [[71_300, 20]], bids: [[71_200, 30]], totalAsk: 20, totalBid: 30 }],
  };
  const exactOpenView = replayView(exactOpenDay, fiveMinutes(9, 5), LATER);
  expect(exactOpenView.kind === "past" && exactOpenView.dayPrices).toEqual({ open: 71_200, high: 71_400, low: 71_000 });
});

test("replayView는 availableDays가 주어지면 첫 수집일 이전과 범위 안 누락일을 구분한다", () => {
  const missingDay: BookReplayDay = {
    ...DAY,
    date: "20261105",
    coverage: "day_not_collected",
    covered: [],
    books: [],
    trades: [],
  };
  const sameYear = replayView(missingDay, fiveMinutes(9, 0), LATER, ["20261106", "20261109"], "20261109");
  expect(sameYear).toEqual({
    kind: "none",
    at: at(9, 4, 59),
    reason: "이 날짜 이전 자료는 없습니다 · 11/06부터 있습니다",
    edge: {
      kind: "before_earliest",
      title: "이 날짜 이전 자료는 없습니다",
      detail: "11/06부터 있습니다",
    },
  });

  const symbolBeforeEarliest = replayView(
    { ...missingDay, coverage: "symbol_not_collected" },
    fiveMinutes(9, 0),
    LATER,
    ["20261106", "20261109"],
    "20261109",
  );
  expect(symbolBeforeEarliest).toEqual({
    kind: "none",
    at: at(9, 4, 59),
    reason: "이 날짜 이전 자료는 없습니다 · 11/06부터 있습니다",
    edge: {
      kind: "before_earliest",
      title: "이 날짜 이전 자료는 없습니다",
      detail: "11/06부터 있습니다",
    },
  });

  const crossYear = replayView(
    { ...missingDay, date: "20251105" },
    fiveMinutes(9, 0),
    LATER,
    ["20251106", "20251107"],
    "20260210",
  );
  expect(crossYear).toEqual({
    kind: "none",
    at: at(9, 4, 59),
    reason: "이 날짜 이전 자료는 없습니다 · 2025/11/06부터 있습니다",
    edge: {
      kind: "before_earliest",
      title: "이 날짜 이전 자료는 없습니다",
      detail: "2025/11/06부터 있습니다",
    },
  });

  const inRangeMissing = replayView(
    { ...missingDay, date: "20261107" },
    fiveMinutes(9, 0),
    LATER,
    ["20261106", "20261109"],
    "20261109",
  );
  expect(inRangeMissing).toEqual({
    kind: "none",
    at: at(9, 4, 59),
    reason: "이 날은 자료가 없습니다",
    edge: {
      kind: "missing_day",
      title: "이 날은 자료가 없습니다",
      detail: null,
    },
  });
});

test("filterProgramDays는 archiveDays를 제외하고 비어 있으면 원본을 그대로 반환한다", () => {
  const days = ["20261102", "20261106", "20261109"];
  expect(filterProgramDays(days, undefined)).toBe(days);
  expect(filterProgramDays(days, [])).toBe(days);
  expect(filterProgramDays(days, new Set())).toBe(days);
  expect(filterProgramDays(days, ["20261102"])).toEqual(["20261106", "20261109"]);
  expect(filterProgramDays(days, new Set(["20261102", "20261106", "20261109"]))).toEqual([]);
});

test("복기 시각이 있는 비어 있는 보기는 모두 at을 갖는다", () => {
  const view = (day: BookReplayDay, bar = fiveMinutes(9, 0), now = LATER) => replayView(day, bar, now);
  const inProgress = view(DAY, fiveMinutes(9, 0), at(9, 3));
  expect(inProgress).toMatchObject({ kind: "none", reason: "아직 진행 중인 봉입니다", at: at(9, 4, 59) });
  expect(view({ ...DAY, covered: [] })).toMatchObject({ kind: "none", at: at(9, 4, 59) });
  expect(view(DAY, fiveMinutes(8, 0))).toMatchObject({ kind: "none", reason: "이 시각의 수집 호가가 없습니다", at: at(8, 4, 59) });
  expect(view(DAY, fiveMinutes(15, 30))).toMatchObject({ kind: "none", reason: "아직 수집되지 않은 구간입니다", at: at(15, 34, 59) });
  const gapView = view(DAY, barInterval(at(10, 1), "1m"));
  expect(gapView).toMatchObject({ kind: "none", reason: "수집이 끊긴 시각입니다", at: at(10, 1, 59), gap: { startMinute: 601, endMinute: 601 } });
});

test("끊긴 구간은 첫 비수집 분과 마지막 비수집 분을 준다", () => {
  const covered: [number, number][] = [[540, 569], [586, 600], [610, 700]];
  expect(uncoveredGapAt(covered, 570)).toEqual({ startMinute: 570, endMinute: 585 });
  expect(uncoveredGapAt(covered, 585)).toEqual({ startMinute: 570, endMinute: 585 });
  expect(uncoveredGapAt(covered, 605)).toEqual({ startMinute: 601, endMinute: 609 });
  expect(uncoveredGapAt(covered, 569)).toBeNull();
  expect(uncoveredGapAt(covered, 530)).toBeNull();
  expect(uncoveredGapAt(covered, 800)).toBeNull();
  expect(uncoveredGapAt([], 570)).toBeNull();
});

test("끊긴 구간 앞뒤 보기는 그 분의 끝 시각을 가리킨다", () => {
  const shown = at(9, 40, 59);
  const jumps = gapJumps(shown, { startMinute: 570, endMinute: 585 });
  expect(jumps.before).toEqual({ minute: 569, at: at(9, 29, 59) });
  expect(jumps.after).toEqual({ minute: 586, at: at(9, 46, 59) });
  expect(formatMinuteOfDay(jumps.before.minute)).toBe("09:29");
  expect(formatMinuteOfDay(jumps.after.minute)).toBe("09:46");
  const second = gapJumps(at(9, 40, 17), { startMinute: 570, endMinute: 585 });
  expect(second.before.at).toBe(at(9, 29, 59));
});

const META = {
  minutes: [
    { minute: 540, dayOpen: 71_000, dayHigh: 71_500, dayLow: 70_900 },
    { minute: 541, dayOpen: 71_000, dayHigh: 72_000, dayLow: 70_900 },
    { minute: 545, dayOpen: 71_000, dayHigh: 72_000, dayLow: 70_500 },
  ],
} as unknown as BookReplayMeta;

test("시가 고가 저가는 그 분 이하의 마지막 체크포인트 값이다", () => {
  expect(checkpointDayPrices(META, 540)).toEqual({ open: 71_000, high: 71_500, low: 70_900 });
  expect(checkpointDayPrices(META, 543)).toEqual({ open: 71_000, high: 72_000, low: 70_900 });
  expect(checkpointDayPrices(META, 700)).toEqual({ open: 71_000, high: 72_000, low: 70_500 });
  expect(checkpointDayPrices(META, 539)).toBeNull();
  expect(checkpointDayPrices(null, 540)).toBeNull();
});

test("분마다 마지막 10건만 담긴 체결보다 meta 체크포인트의 고가 저가를 먼저 쓰고 없으면 체결로 계산한다", () => {
  const withMeta = replayView(DAY, barInterval(at(9, 2), "1m"), LATER, undefined, undefined, META);
  expect(withMeta.kind === "past" && withMeta.dayPrices).toEqual({ open: 71_000, high: 72_000, low: 70_900 });
  const without = replayView(DAY, barInterval(at(9, 2), "1m"), LATER);
  expect(without.kind === "past" && without.dayPrices).toEqual({ open: 71_000, high: 71_230, low: 71_000 });
  const before = replayView(DAY, barInterval(at(9, 0), "1m"), LATER, undefined, undefined, { minutes: [] } as unknown as BookReplayMeta);
  expect(before.kind === "past" && before.dayPrices).toEqual({ open: 71_000, high: 71_009, low: 71_000 });
});
