import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { describe, expect, it } from "vitest";
import type { EntryContext } from "../../api/generated/EntryContext";
import { activeFilterTokens, buildRoundTrips, matchTradeFilter } from "./journalEngine";
import { PATTERN_CONDITIONS, parsePatternFilter, patternFilterKey, patternPairKey } from "./journalPatternConditions";
import {
  PATTERN_MIN_TRADES,
  axisCoverage,
  buildAxisConclusion,
  buildCrossConclusion,
  buildPatternReadings,
  classifyEntry,
  conditionTable,
  crossTable,
  entryAxisNote,
  patternIndexOf,
  readEntry,
  summarizePatterns,
} from "./journalPatternModel";
import { EMPTY_FILTERS, type StoredExecutionRecord } from "./journalTypes";

function context(overrides: {
  readonly price?: number;
  readonly daily?: Partial<EntryContext["daily"]>;
  readonly size?: Partial<EntryContext["size"]>;
  readonly market?: Partial<EntryContext["market"]>;
  readonly volume?: Partial<EntryContext["volume"]>;
  readonly intraday?: Partial<EntryContext["intraday"]>;
  readonly flow?: Partial<EntryContext["flow"]>;
  readonly book?: Partial<EntryContext["book"]>;
  readonly day?: string;
  readonly orderNo?: string;
  readonly code?: string;
}): EntryContext {
  return {
    day: overrides.day ?? "2026-11-25",
    orderNo: overrides.orderNo ?? "B1",
    code: overrides.code ?? "005930",
    name: "삼성전자",
    time: "09:05:00",
    price: overrides.price ?? 10_000,
    daily: {
      state: "measured",
      dayOpen: 10_000,
      prevOpen: 9_900,
      prevClose: 9_950,
      recentCloses: [9_800, 9_850, 9_900, 9_950],
      ma5: 9_900,
      ma20: 9_600,
      ma60: 9_300,
      ma120: 9_000,
      prevMa20: 9_580,
      prevMa60: 9_290,
      prevMa120: 8_990,
      vah: 9_700,
      poc: 9_500,
      val: 9_200,
      high52w: 12_000,
      low52w: 8_000,
      high60d: 10_500,
      low60d: 9_000,
      low5d: 9_700,
      ...overrides.daily,
    },
    size: { state: "measured", marketCapWon: 2e12, capBasis: "current_shares", avgValueWon20d: 5e10, market: "kospi", ...overrides.size },
    volume: { state: "measured", prevVolume: 1_000, avgVolume20d: 900, intradayState: "pending", source: null, volumeToEntry: null, prevVolumeToSameTime: null, rankState: "pending", valueRankToEntry: null, rankedStocks: null, ...overrides.volume },
    market: { state: "measured", indexCode: "001", indexPrevClose: 2_600, indexMa20: 2_550, indexMa5: 2_590, indexMa5Prev: 2_580, intradayState: "pending", source: null, indexChangePctAtEntry: null, ...overrides.market },
    intraday: { state: "pending", source: null, highToEntry: null, lowToEntry: null, vwapToEntry: null, valueWonToEntry: null, ...overrides.intraday },
    flow: { state: "pending", source: null, programNetWonToEntry: null, programNetWonLast10m: null, programNetWonPrev30m: null, programNetWonDay: null, valueWonDay: null, ...overrides.flow },
    book: { state: "pending", askTotal: null, bidTotal: null, asks: [], bids: [], snapshotAgeMs: null, ...overrides.book },
  };
}

describe("classifyEntry", () => {
  it("진입 순간의 일봉·체급·지수 값을 조건별 구간 이름으로 나눈다", () => {
    const bins = classifyEntry(context({}));
    expect(Object.fromEntries(bins)).toEqual({
      align: "정배열",
      maPos: "5일선 위 추세",
      vp: "매물대 위",
      high: "박스권",
      pat: "연속 양봉",
      cap: "중대형 1~10조",
      tv: "300~1,000억",
      board: "코스피",
      pvol: "평소 수준",
      chg: "0~3%",
      itrend: "20일선 위 · 상승",
    });
  });

  it("분봉·수급·거래량·지수 당일 등락은 진입 시점까지의 값으로 나눈다", () => {
    const bins = classifyEntry(
      context({
        intraday: { state: "measured", source: "collected", highToEntry: 10_200, lowToEntry: 9_600, vwapToEntry: 10_050, valueWonToEntry: 5e9 },
        flow: { state: "measured", source: "collected", programNetWonToEntry: 3e8, programNetWonLast10m: 4e7, programNetWonPrev30m: 3e7 },
        volume: { intradayState: "measured", source: "collected", volumeToEntry: 3_000, prevVolumeToSameTime: 1_000 },
        market: { intradayState: "measured", source: "collected", indexChangePctAtEntry: -1.2 },
      }),
    );
    expect(bins.get("pos")).toBe("60–80");
    expect(bins.get("vwap")).toBe("시가↑ · VWAP↓");
    expect(bins.get("prog")).toBe("강한 유입");
    expect(bins.get("accel")).toBe("유입 가속");
    expect(bins.get("rvol")).toBe("2~5배");
    expect(bins.get("idx")).toBe("급락 −1% 이하");
    expect(bins.get("maPos")).toBe("20일선 지지");
  });

  it("문턱 값은 규칙 글대로 경계를 포함한다", () => {
    expect(classifyEntry(context({ price: 115, daily: { prevClose: 100 } })).get("chg")).toBe("15% 이상");
    expect(classifyEntry(context({ price: 138, daily: { prevClose: 120 } })).get("chg")).toBe("15% 이상");
    const flat = classifyEntry(context({ intraday: { state: "measured", source: "collected", highToEntry: 10_100, lowToEntry: 9_900, vwapToEntry: 10_000, valueWonToEntry: 1e9 }, flow: { state: "measured", source: "collected", programNetWonToEntry: -1e7, programNetWonLast10m: 0, programNetWonPrev30m: 0 } }));
    expect(flat.get("prog")).toBe("중립");
  });

  it("거래량 축은 분봉을 채웠어도 순위를 못 잰 이유를 센다", () => {
    const trades = roundTrips(1, 1);
    const ctx = context({ orderNo: trades[0]!.buys[0]!.orderNo, code: trades[0]!.code, volume: { intradayState: "measured", source: "broker_minute", volumeToEntry: 500, prevVolumeToSameTime: 100, rankState: "before_collection" } });
    expect(axisCoverage("volume", trades, buildPatternReadings(trades, [ctx])).notes).toEqual({ before: 1 });
  });

  it("못 잰 이유가 있으면 채운 출처보다 그 이유로 센다", () => {
    const trades = roundTrips(1, 1);
    const ctx = context({ orderNo: trades[0]!.buys[0]!.orderNo, code: trades[0]!.code, volume: { intradayState: "insufficient_history", source: "broker_minute", volumeToEntry: 500, prevVolumeToSameTime: null } });
    expect(axisCoverage("volume", trades, buildPatternReadings(trades, [ctx])).notes).toEqual({ young: 1 });
  });

  it("호가창은 잔량 비와 1~3호가 벽으로 나눈다", () => {
    const level = (price: number, qty: number): [number, number] => [price, qty];
    const asks = [level(10_010, 5_000), level(10_020, 100), level(10_030, 100), level(10_040, 100), level(10_050, 100), level(10_060, 100), level(10_070, 100), level(10_080, 100), level(10_090, 100), level(10_100, 100)];
    const bids = [level(10_000, 100), level(9_990, 100), level(9_980, 100), level(9_970, 100), level(9_960, 100), level(9_950, 100), level(9_940, 100), level(9_930, 100), level(9_920, 100), level(9_910, 100)];
    const taker = classifyEntry(context({ price: 10_010, book: { state: "measured", askTotal: 5_900, bidTotal: 1_000, asks, bids, snapshotAgeMs: 500 } }));
    expect([taker.get("tot"), taker.get("near"), taker.get("wall")]).toEqual(["매도잔량 우위", "매도 우위", "매도벽 돌파"]);
    const resting = classifyEntry(context({ price: 10_000, book: { state: "measured", askTotal: 1_000, bidTotal: 1_200, asks: bids.map(([p, q]) => [p + 10, q]), bids: [level(10_000, 400), ...bids.slice(1)], snapshotAgeMs: 500 } }));
    expect([resting.get("tot"), resting.get("near"), resting.get("wall")]).toEqual(["균형", "매수 우위", "매수벽 받치기"]);
    const passive = classifyEntry(context({ price: 10_000, book: { state: "measured", askTotal: 770, bidTotal: 1_000, asks, bids, snapshotAgeMs: 500 } }));
    expect([passive.get("tot"), passive.get("wall")]).toEqual(["매수잔량 우위", "벽 없음"]);
    expect(classifyEntry(context({ book: { state: "before_collection" } })).has("tot")).toBe(false);
    const upperLimit = classifyEntry(context({ price: 10_000, book: { state: "measured", askTotal: 0, bidTotal: 1_900, asks: [], bids: [level(10_000, 1_000), ...bids.slice(1)], snapshotAgeMs: 0 } }));
    expect(upperLimit.get("wall")).toBe("매수벽 받치기");
    const thin = classifyEntry(context({ price: 10_010, book: { state: "measured", askTotal: 500, bidTotal: 1_000, asks: [level(10_010, 500), ...asks.slice(1).map(([p]) => level(p, 0))], bids, snapshotAgeMs: 0 } }));
    expect(thin.get("wall")).toBe("매도벽 돌파");
    const oneLevel = classifyEntry(context({ price: 10_010, book: { state: "measured", askTotal: 500, bidTotal: 1_000, asks: [level(10_010, 500)], bids, snapshotAgeMs: 0 } }));
    expect(oneLevel.get("wall"), "서버가 뺀 빈 호가는 잔량 0으로 10호가 중앙값을 낸다").toBe("매도벽 돌파");
    expect(classifyEntry(context({ book: { state: "measured", askTotal: 0, bidTotal: 0, asks: [], bids: [], snapshotAgeMs: 0 } })).has("wall")).toBe(false);
    expect(PATTERN_CONDITIONS.find((c) => c.id === "tot")?.name).toBe("호가비");
    expect(PATTERN_CONDITIONS.find((c) => c.id === "near")?.rule).toContain("문턱은 호가비와 같음.");
  });

  it("당일 거래대금 순위는 잰 날만 네 구간으로 나눈다", () => {
    const rankOf = (rank: number) => classifyEntry(context({ volume: { rankState: "measured", valueRankToEntry: rank, rankedStocks: 2_000 } })).get("trank");
    expect([rankOf(20), rankOf(21), rankOf(100), rankOf(300), rankOf(301)]).toEqual(["상위 20위 안", "21~100위", "21~100위", "101~300위", "300위 밖"]);
    expect(classifyEntry(context({ volume: { rankState: "before_collection", valueRankToEntry: 3 } })).has("trank")).toBe(false);
  });

  it("일 단위 수급은 강도만 재고 진입 직전 수급은 재지 않는다", () => {
    const bins = classifyEntry(context({ flow: { state: "approximate", source: "daily", programNetWonDay: -5e8, valueWonDay: 1e10 } }));
    expect(bins.get("prog")).toBe("유출");
    expect(bins.has("accel")).toBe(false);
    const turning = classifyEntry(context({ flow: { state: "measured", source: "collected", programNetWonToEntry: 0, programNetWonLast10m: -1e6, programNetWonPrev30m: 3e7 } }));
    expect(turning.get("accel")).toBe("매도 전환");
  });

  it("이평선 자리는 위에서부터 먼저 맞는 규칙을 고른다", () => {
    expect(classifyEntry(context({ price: 11_100 })).get("maPos")).toBe("이격 과열");
    expect(classifyEntry(context({ price: 9_620, daily: { prevClose: 9_500, ma5: 9_550 } })).get("maPos")).toBe("20일선 돌파");
    expect(classifyEntry(context({ price: 9_700, daily: { dayOpen: 9_650, ma5: 9_750 } })).get("maPos")).toBe("20일선 지지");
    expect(classifyEntry(context({ price: 9_500, daily: { dayOpen: 9_500, ma5: 9_550 } })).get("maPos")).toBe("20일선 아래");
    expect(classifyEntry(context({ price: 9_800, daily: { dayOpen: 9_900, ma5: 9_850 } })).get("maPos")).toBe("5·20일선 사이");
    expect(PATTERN_CONDITIONS.find((c) => c.id === "maPos")!.rule).toContain("위면 5·20일선 사이");
  });

  it("매물대는 전일 종가와 그날 시가로 상단 돌파와 하단 지지를 가른다", () => {
    expect(classifyEntry(context({ daily: { prevClose: 9_650 } })).get("vp")).toBe("상단 돌파");
    expect(classifyEntry(context({ price: 9_400, daily: { dayOpen: 9_350 } })).get("vp")).toBe("하단 지지");
    expect(classifyEntry(context({ price: 9_500, daily: { dayOpen: 9_600 } })).get("vp")).toBe("매물대 내부");
    expect(classifyEntry(context({ price: 9_100 })).get("vp")).toBe("매물대 아래");
  });

  it("일봉 패턴은 장대양봉·갭상승·바닥 반등·음봉 조정을 가른다", () => {
    expect(classifyEntry(context({ daily: { recentCloses: [9_000, 9_100, 9_200, 9_950] } })).get("pat")).toBe("장대양봉 뒤 눌림");
    expect(classifyEntry(context({ price: 10_200, daily: { recentCloses: [9_000, 9_100, 9_200, 9_950] } })).get("pat")).toBe("장대양봉 뒤 추격");
    expect(classifyEntry(context({ daily: { dayOpen: 10_300 } })).get("pat")).toBe("갭상승");
    expect(classifyEntry(context({ daily: { recentCloses: [10_000, 9_900, 9_980, 9_950], low5d: 8_900, low60d: 9_000 } })).get("pat")).toBe("바닥 반등");
    expect(classifyEntry(context({ price: 9_900, daily: { recentCloses: [10_000, 9_900, 9_980, 9_950] } })).get("pat")).toBe("음봉 조정 중");
  });

  it("신고가 거리와 체급 문턱", () => {
    expect(classifyEntry(context({ price: 12_000 })).get("high")).toBe("신고가 돌파");
    expect(classifyEntry(context({ price: 11_200 })).get("high")).toBe("전고점 근접");
    expect(classifyEntry(context({ price: 8_900, daily: { dayOpen: 8_900 } })).get("high")).toBe("바닥권");
    expect(classifyEntry(context({ size: { marketCapWon: 1e13, avgValueWon20d: 1e11, market: "kosdaq" } })).get("cap")).toBe("대형 10조 이상");
    expect(classifyEntry(context({ size: { marketCapWon: 1e13, avgValueWon20d: 1e11, market: "kosdaq" } })).get("tv")).toBe("1,000억 이상");
    expect(classifyEntry(context({ size: { market: "kosdaq" } })).get("board")).toBe("코스닥");
    expect(classifyEntry(context({ volume: { prevVolume: 3_000, avgVolume20d: 1_000 } })).get("pvol")).toBe("폭증 3배 이상");
    expect(classifyEntry(context({ volume: { prevVolume: 400, avgVolume20d: 1_000 } })).get("pvol")).toBe("급감 0.5배 미만");
    expect(classifyEntry(context({ size: { marketCapWon: 2.9e11, avgValueWon20d: 9e9 } })).get("cap")).toBe("소형 3천억 미만");
  });

  it("지수 추세는 20일선 위·아래와 5일선 방향으로 나눈다", () => {
    expect(classifyEntry(context({ market: { indexMa5: 2_570 } })).get("itrend")).toBe("20일선 위 · 꺾임");
    expect(classifyEntry(context({ market: { indexPrevClose: 2_500 } })).get("itrend")).toBe("20일선 아래 · 반등");
    expect(classifyEntry(context({ market: { indexPrevClose: 2_500, indexMa5: 2_570 } })).get("itrend")).toBe("20일선 아래 · 하락");
  });

  it("수정주가가 어긋난 일봉 축과 값이 빈 조건은 재지 않는다", () => {
    const held = classifyEntry(context({ daily: { state: "price_basis_mismatch" } }));
    expect(["align", "maPos", "vp", "high", "pat", "vwap"].some((id) => held.has(id as never))).toBe(false);
    const heldRead = readEntry(context({ daily: { state: "price_basis_mismatch", dayOpen: 5_000, prevClose: 5_000 }, intraday: { state: "out_of_retention", lowToEntry: null, highToEntry: null } }));
    expect(heldRead.dayOpen).toBeNull();
    expect(heldRead.prevClose).toBeNull();
    expect(heldRead.change).toBeNull();
    expect(heldRead.lowSeen).toBe(10_000);
    expect(held.get("cap")).toBe("중대형 1~10조");
    const young = classifyEntry(context({ daily: { state: "insufficient_history", ma120: null, vah: null, val: null } }));
    expect(young.has("align")).toBe(false);
    expect(young.has("vp")).toBe(false);
    expect(young.get("maPos")).toBe("5일선 위 추세");
    const unknown = classifyEntry(context({ daily: { state: "symbol_not_collected" }, size: { state: "symbol_not_collected", marketCapWon: null, avgValueWon20d: null, market: null }, market: { state: "symbol_not_collected" }, volume: { state: "symbol_not_collected" } }));
    expect(unknown.size).toBe(0);
  });
});

function fill(orderNo: string, code: string, side: "buy" | "sell", price: number, time: string): StoredExecutionRecord {
  return { orderNo, code, name: code, side, quantity: 10, price, time, venue: "krx", mfePct: null, maePct: null, fillAt: null };
}

function roundTrips(count: number, winEvery: number) {
  const executions: StoredExecutionRecord[] = [];
  for (let i = 0; i < count; i += 1) {
    const code = String(100_000 + i);
    const minute = String(10 + i).padStart(2, "0");
    executions.push(fill(`B${i}`, code, "buy", 10_000, `09:${minute}:00`));
    executions.push(fill(`S${i}`, code, "sell", i % winEvery === 0 ? 10_500 : 9_800, `10:${minute}:00`));
  }
  return buildRoundTrips([{ day: "2026-11-25", executions }], WEEKDAY_CALENDAR);
}

describe("집계와 거르기", () => {
  it("거래의 첫 매수 주문으로 진입 자리를 찾고, 구간 줄로 위쪽 목록까지 거른다", () => {
    const trades = roundTrips(10, 2);
    const contexts = trades.map((trade, i) => context({ orderNo: trade.buys[0]!.orderNo, code: trade.code, size: { market: i < 6 ? "kospi" : "kosdaq" } }));
    const readings = buildPatternReadings(trades, contexts);
    const index = patternIndexOf(readings);
    expect(readings.size).toBe(10);
    const key = patternFilterKey("board", "코스닥");
    const kept = trades.filter((t) => matchTradeFilter(t, { ...EMPTY_FILTERS, pattern: key }, {}, true, index));
    expect(kept.map((t) => t.code)).toEqual(trades.slice(6).map((t) => t.code));
    expect(trades.filter((t) => matchTradeFilter(t, { ...EMPTY_FILTERS, pattern: key }, {}, true, new Map()))).toEqual([]);
    expect(activeFilterTokens({ ...EMPTY_FILTERS, pattern: key }, new Map())).toEqual([{ key: "pattern", label: "시장 구분 코스닥" }]);
    expect(parsePatternFilter("board|나스닥")).toBeNull();
  });

  it("두 조건을 겹친 칸은 실제로 함께 잰 매매만 세고, 칸 거르기는 두 구간을 모두 맞춘다", () => {
    const trades = roundTrips(20, 2);
    const contexts = trades.slice(0, 18).map((trade, i) =>
      context({ orderNo: trade.buys[0]!.orderNo, code: trade.code, size: { market: i % 2 === 0 ? "kospi" : "kosdaq", marketCapWon: i < 9 ? 2e13 : 5e11 } }),
    );
    const index = patternIndexOf(buildPatternReadings(trades, contexts));
    const board = PATTERN_CONDITIONS.find((c) => c.id === "board")!;
    const cap = PATTERN_CONDITIONS.find((c) => c.id === "cap")!;
    const cross = crossTable(board, cap, trades, index, false);
    expect(cross.measured).toBe(18);
    const counts = cross.cells.map((line) => line.map((cell) => cell.agg.n));
    expect(counts).toEqual([
      cap.bins.map((bin) => (bin === "대형 10조 이상" ? 5 : bin === "중소형 3천억~1조" ? 4 : 0)),
      cap.bins.map((bin) => (bin === "대형 10조 이상" ? 4 : bin === "중소형 3천억~1조" ? 5 : 0)),
    ]);
    const text = buildCrossConclusion(cross).map((seg) => seg.text).join("");
    expect(text).toContain("실제로 가장 자주 한 조합은 코스피 × 대형 10조 이상(5건");
    expect(text).toContain(`표본 ${PATTERN_MIN_TRADES}건 이상인 조합이 아직 없습니다.`);

    const key = patternPairKey(["board", "코스닥"], ["cap", "대형 10조 이상"]);
    expect(patternPairKey(["cap", "대형 10조 이상"], ["board", "코스닥"])).toBe(key);
    const kept = trades.filter((t) => matchTradeFilter(t, { ...EMPTY_FILTERS, pattern: key }, {}, false, index));
    expect(kept).toHaveLength(4);
    expect(activeFilterTokens({ ...EMPTY_FILTERS, pattern: key }, new Map())).toEqual([{ key: "pattern", label: "시장 구분 코스닥 × 시가총액 대형 10조 이상" }]);
    expect(parsePatternFilter("board|코스닥&board|코스피")).toBeNull();
    expect(parsePatternFilter(`${key}&tv|1,000억 이상`)).toBeNull();
  });

  it("매매 한 건의 축이 왜 비었는지 상태로 알려 준다", () => {
    const ctx = context({ book: { state: "collection_gap" }, intraday: { state: "measured", source: "broker_minute" } });
    expect(entryAxisNote("book", ctx)).toBe("gap");
    expect(entryAxisNote("intra", ctx)).toBe("broker");
    expect(entryAxisNote("size", ctx)).toBeNull();
  });

  it("한 주문이 두 매매로 나뉘면 진입가가 같은 매매에만 진입 자리를 붙인다", () => {
    const trades = buildRoundTrips([
      { day: "2026-11-25", executions: [fill("A", "005930", "buy", 10_000, "09:00:00"), fill("S1", "005930", "sell", 10_100, "09:01:00"), fill("A", "005930", "buy", 10_900, "09:02:00"), fill("S2", "005930", "sell", 10_800, "09:03:00")] },
    ], WEEKDAY_CALENDAR);
    const readings = buildPatternReadings(trades, [context({ orderNo: "A", code: "005930", price: 10_000 })]);
    expect(trades.map((t) => [t.buys[0]!.price, readings.get(t.id)?.context.price])).toEqual([[10_000, 10_000], [10_900, undefined]]);
  });

  it("구간 표는 잰 매매로만 비중을 나누고 자료 없는 매매를 따로 센다", () => {
    const trades = roundTrips(10, 2);
    const contexts = trades.slice(0, 8).map((trade, i) => context({ orderNo: trade.buys[0]!.orderNo, code: trade.code, size: { market: i < 6 ? "kospi" : "kosdaq" } }));
    const readings = buildPatternReadings(trades, contexts);
    const board = PATTERN_CONDITIONS.find((c) => c.id === "board")!;
    const table = conditionTable(board, trades, patternIndexOf(readings), true);
    expect(table.missing).toBe(2);
    expect(table.measured).toBe(8);
    expect(table.rows.map((r) => [r.bin, r.agg.n, r.share])).toEqual([
      ["코스피", 6, 75],
      ["코스닥", 2, 25],
    ]);
    expect(axisCoverage("size", trades, readings)).toEqual({ total: 10, measured: 8, unmatched: 2, notes: {} });
    expect(axisCoverage("intra", trades, readings)).toEqual({ total: 10, measured: 8, unmatched: 2, notes: { pending: 8 } });
  });

  it(`요약과 결론은 표본 ${PATTERN_MIN_TRADES}건 이상인 구간만 견준다`, () => {
    const trades = roundTrips(20, 2);
    const contexts = trades.map((trade, i) => context({ orderNo: trade.buys[0]!.orderNo, code: trade.code, size: { market: i % 2 === 0 ? "kospi" : "kosdaq" } }));
    const index = patternIndexOf(buildPatternReadings(trades, contexts));
    const tables = PATTERN_CONDITIONS.map((c) => conditionTable(c, trades, index, false));
    const summary = summarizePatterns(tables);
    expect(summary.best[0]?.bin).toBe("코스피");
    expect(summary.worst[0]?.bin).toBe("코스닥");
    expect(summary.splits.map((s) => [s.condition.id, s.high.bin, s.low.bin, Math.round(s.gap)])).toEqual([["board", "코스피", "코스닥", 100]]);
    const sizeTables = tables.filter((t) => t.condition.axis === "size");
    const text = buildAxisConclusion(sizeTables).map((seg) => seg.text).join("");
    expect(text).toContain("가장 자주 산 자리는 시가총액 중대형 1~10조(20건 · 100%).");
    expect(text).toContain("가장 많이 번 자리는 시장 구분 코스피");
    expect(text).toContain("가장 많이 잃은 자리는 시장 구분 코스닥");
  });

  it("축의 첫 조건을 잴 수 없어도 잰 조건으로 결론을 쓴다", () => {
    const trades = roundTrips(1, 1);
    const young = context({ orderNo: trades[0]!.buys[0]!.orderNo, code: trades[0]!.code, daily: { state: "insufficient_history", ma120: null, vah: null, val: null } });
    const index = patternIndexOf(buildPatternReadings(trades, [young]));
    const daily = PATTERN_CONDITIONS.filter((c) => c.axis === "daily").map((c) => conditionTable(c, trades, index, true));
    expect(buildAxisConclusion(daily).map((seg) => seg.text).join("")).toContain("가장 자주 산 자리는 이평선 자리 5일선 위 추세(1건 · 100%).");
  });
});
