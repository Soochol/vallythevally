import { synthesizeDemoBars } from "./demoBars";
import { describe, expect, it, vi } from "vitest";
import { buildBarFillClusters, findBarIndexForFill } from "./journalChartOverlay";
import {
  aggregateSummary,
  allowedPeriodGrains,
  autoTfForTrades,
  autoTfOf,
  buildCalendarWeeks,
  buildDaySymbolGroups,
  buildPeriodPnlRows,
  buildPeriodSparkline,
  buildRoundTrips, compactWonAmount,
  buildSymbolTableRows,
  computeHistoryQueryRange,
  computePeriodRange,
  defaultPeriodGrain,
  isPeriodAtToday,
  matchTradeFilter,
  mondayOf,
  nextDrillGrain,
  resolveTradesVenue,
  tfStepMinutes,
  weekNameOf,
  sellTaxRateOn,
} from "./journalEngine";
import { loadJournalNotes } from "./journalNotes";
import { combineDayExecutionsWithForensics } from "./journalNotes";
import { useJournalStore } from "./journalStore";
import { EMPTY_FILTERS, JOURNAL_TFS, TF_TO_PERIOD, type JournalBar, type JournalFill, type StoredDayExecutions } from "./journalTypes";

const SAMPLE_HISTORY: readonly StoredDayExecutions[] = [
  {
    day: "2026-11-25",
    executions: [
      {
        orderNo: "B1",
        code: "042700",
        name: "한미반도체",
        side: "buy",
        quantity: 10,
        price: 120_000,
        time: "09:05:00",
        venue: "krx",
        mfePct: 5.5,
        maePct: -1.2,
        fillAt: null,
      },
      {
        orderNo: "B2",
        code: "042700",
        name: "한미반도체",
        side: "buy",
        quantity: 10,
        price: 124_000,
        time: "09:15:00",
        venue: "krx",
        mfePct: null,
        maePct: null,
        fillAt: null,
      },
    ],
  },
  {
    day: "2026-11-27",
    executions: [
      {
        orderNo: "S1",
        code: "042700",
        name: "한미반도체",
        side: "sell",
        quantity: 20,
        price: 130_000,
        time: "09:40:00",
        venue: "krx",
        mfePct: null,
        maePct: null,
        fillAt: null,
      },
      {
        orderNo: "B3",
        code: "000660",
        name: "SK하이닉스",
        side: "buy",
        quantity: 5,
        price: 200_000,
        time: "11:45:00",
        venue: "krx",
        mfePct: 0.4,
        maePct: -2.5,
        fillAt: null,
      },
      {
        orderNo: "B4",
        code: "000660",
        name: "SK하이닉스",
        side: "buy",
        quantity: 5,
        price: 196_000,
        time: "12:05:00",
        venue: "krx",
        mfePct: null,
        maePct: null,
        fillAt: null,
      },
      {
        orderNo: "S2",
        code: "000660",
        name: "SK하이닉스",
        side: "sell",
        quantity: 10,
        price: 192_000,
        time: "12:35:00",
        venue: "krx",
        mfePct: null,
        maePct: null,
        fillAt: null,
      },
    ],
  },
];

describe("journalEngine", () => {
  it("FIFO 라운드트립을 묶고 스윙·불타기·물타기·세후 손익을 정확히 계산한다", () => {
    const trades = buildRoundTrips(SAMPLE_HISTORY);
    expect(trades).toHaveLength(2);

    const swing = trades[0]!;
    expect(swing.code).toBe("042700");
    expect(swing.swing).toBe(true);
    expect(swing.holdDays).toBe(2);
    expect(swing.styleIdx).toBe(1);
    expect(swing.buyAmt).toBe(2_440_000);
    expect(swing.sellAmt).toBe(2_600_000);
    expect(swing.gross).toBe(160_000);
    expect(swing.net).toBe(160_000 - swing.fee - swing.tax);
    expect(autoTfOf(swing)).toBe("D");

    const intraday = trades[1]!;
    expect(intraday.code).toBe("000660");
    expect(intraday.swing).toBe(false);
    expect(intraday.holdMin).toBe(50);
    expect(intraday.styleIdx).toBe(2);
    expect(intraday.gross).toBe(-60_000);
    expect(autoTfOf(intraday)).toBe("5");
  });

  it("세후·세전 요약과 단일 조건 크로스필터가 일관되게 동작한다", () => {
    const trades = buildRoundTrips(SAMPLE_HISTORY);
    const after = aggregateSummary(trades, true);
    const before = aggregateSummary(trades, false);
    expect(before.net).toBe(100_000);
    expect(after.net).toBe(100_000 - after.cost);
    expect(after.wins).toBe(1);
    expect(after.losses).toBe(1);

    const onlySwing = trades.filter((t) => matchTradeFilter(t, { ...EMPTY_FILTERS, pair: 2 }, {}, true, new Map()));
    expect(onlySwing.map((t) => t.code)).toEqual(["042700"]);

    const exceptSym = trades.filter((t) => matchTradeFilter(t, { ...EMPTY_FILTERS, sym: "042700" }, {}, true, new Map(), "sym"));
    expect(exceptSym).toHaveLength(2);
  });

  it("달력 주간 합계와 표(일별·종목별) 집계가 기간 범위와 일치한다", () => {
    const trades = buildRoundTrips(SAMPLE_HISTORY);
    const range = computePeriodRange({ type: "month", anchor: "2026-11-27" }, trades, "2026-11-27");
    expect(range).toEqual(["2026-11-01", "2026-11-30"]);

    const cal = buildCalendarWeeks("2026-11-27", range, trades, false);
    const totalWeekCount = cal.weeks.reduce((s, w) => s + w.weekCount, 0);
    const totalWeekPnl = cal.weeks.reduce((s, w) => s + w.weekPnl, 0);
    expect(totalWeekCount).toBe(2);
    expect(totalWeekPnl).toBe(100_000);

    const bySym = buildSymbolTableRows(trades, false);
    expect(bySym.map((r) => r.code)).toEqual(["042700", "000660"]);
    expect(bySym[0]!.summary.net).toBe(160_000);
    expect(bySym[1]!.summary.net).toBe(-60_000);
  });

  it("기간별 이력 조회 범위를 계산하고 월 경계 스윙·주간·전체 기간을 빠짐없이 포함한다", () => {
    expect(computeHistoryQueryRange({ type: "day", anchor: "2026-11-27" }, "2026-11-27")).toEqual(["2026-10-18", "2026-11-30"]);
    expect(computeHistoryQueryRange({ type: "month", anchor: "2026-10-15" }, "2026-11-27")).toEqual(["2026-09-17", "2026-10-31"]);
    expect(computeHistoryQueryRange({ type: "week", anchor: "2026-12-02" }, "2026-12-02")).toEqual(["2026-11-16", "2026-12-31"]);
    expect(computeHistoryQueryRange({ type: "year", anchor: "2025-06-15" }, "2026-11-27")).toEqual(["2024-12-18", "2025-12-31"]);
    expect(computeHistoryQueryRange({ type: "all", anchor: "2026-11-27" }, "2026-11-27")).toBeNull();
  });

  it("같은 분 안의 초 단위 단타와 숫자형 주문번호 순서를 정확히 매칭한다", () => {
    const trades = buildRoundTrips([
      {
        day: "2026-11-27",
        executions: [
          { orderNo: "10", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 71_000, time: "09:05:45", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "9", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:05:10", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
    ]);
    expect(trades).toHaveLength(1);
    expect(trades[0]!.gross).toBe(10_000);
  });

  it("주말 기준일에서도 주간·일간 현재 기간 판정이 오늘로 유지된다", () => {
    const sat = "2026-11-28";
    const weekPeriod = { type: "week" as const, anchor: sat };
    const weekRange = computePeriodRange(weekPeriod, [], sat);
    expect(isPeriodAtToday(weekPeriod, weekRange, sat)).toBe(true);

    const prevWeek = { type: "week" as const, anchor: "2026-11-21" };
    expect(isPeriodAtToday(prevWeek, computePeriodRange(prevWeek, [], sat), sat)).toBe(false);

    const friDay = { type: "day" as const, anchor: "2026-11-27" };
    expect(isPeriodAtToday(friDay, computePeriodRange(friDay, [], sat), sat)).toBe(true);
  });

  it("체결 마커 위치 탐색은 일봉 실제 날짜 거리와 분봉 당일 일치 조건을 지킨다", () => {
    const dailyBars: JournalBar[] = [
      { t: 1, o: 100, h: 110, l: 90, c: 105, v: 10, day: "2026-11-01", minutes: 0 },
      { t: 2, o: 105, h: 115, l: 95, c: 110, v: 10, day: "2026-11-20", minutes: 0 },
      { t: 3, o: 110, h: 120, l: 100, c: 115, v: 10, day: "2026-11-23", minutes: 0 },
    ];
    const fillOnSat: JournalFill = { side: "buy", day: "2026-11-21", minutes: 545, timeLabel: "09:05", price: 108, qty: 10, orderNo: "1", fillAt: null };
    expect(findBarIndexForFill(dailyBars, fillOnSat, "D")).toBe(1);

    const exitDayBars: JournalBar[] = [
      { t: 100, o: 100, h: 105, l: 99, c: 102, v: 10, day: "2026-11-27", minutes: 540 },
      { t: 160, o: 102, h: 106, l: 101, c: 104, v: 10, day: "2026-11-27", minutes: 545 },
    ];
    const earlierDayFill: JournalFill = { side: "buy", day: "2026-11-25", minutes: 545, timeLabel: "09:05", price: 98, qty: 10, orderNo: "2", fillAt: null };
    expect(findBarIndexForFill(exitDayBars, earlierDayFill, "1")).toBe(-1);
  });

  it("체결 해부 지표는 같은 날짜의 동일 주문번호에만 병합된다", () => {
    const days = new Map([
      [
        "2026-11-20",
        [{ orderNo: "0001", code: "005930", name: "삼성전자", side: "buy" as const, quantity: 10, price: 70_000, time: "09:10:00", venue: "krx" as const }],
      ],
      [
        "2026-11-27",
        [{ orderNo: "0001", code: "005930", name: "삼성전자", side: "buy" as const, quantity: 10, price: 72_000, time: "09:10:00", venue: "krx" as const }],
      ],
    ]);
    const merged = combineDayExecutionsWithForensics(days, "20261120", [
      {
        orderNo: "0001",
        code: "005930",
        name: "삼성전자",
        side: "buy",
        time: "09:10:00",
        fillAt: 1_795_133_400,
        price: 70_000,
        quantity: 10,
        collected: true,
        diagnosis: "neutral",
        mfePct: 1.8,
        maePct: -0.4,
        slippageTicks: 0,
        preEntryCancelRatePct: 0,
        programDeltaMillionWon: 0,
        whaleNetDeltaMillionWon: 0,
        summary: "",
      },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.day).toBe("2026-11-20");
    expect(merged[0]!.executions[0]!.mfePct).toBe(1.8);
    expect(merged[1]!.day).toBe("2026-11-27");
    expect(merged[1]!.executions[0]!.mfePct).toBeNull();
  });

  it("초기 서버 날짜 동기화는 사용자가 과거 기간을 고른 뒤에는 기준일을 덮어쓰지 않는다", () => {
    useJournalStore.setState({ period: { type: "month", anchor: "2026-11-01" }, anchorTouched: false });
    useJournalStore.getState().syncInitialAnchor("2026-11-27");
    expect(useJournalStore.getState().period.anchor).toBe("2026-11-27");

    useJournalStore.getState().stepPeriod(-1, "2026-11-27");
    expect(useJournalStore.getState().period.anchor).toBe("2026-10-15");

    useJournalStore.getState().syncInitialAnchor("2026-11-27");
    expect(useJournalStore.getState().period.anchor).toBe("2026-10-15");
  });

  it("5개 봉 주기(1·3·5·10분·일봉) 매핑과 합성 봉 간격이 정확하다", () => {
    expect(JOURNAL_TFS.map((entry) => TF_TO_PERIOD[entry.tf])).toEqual(["1m", "3m", "5m", "10m", "D"]);
    expect([tfStepMinutes("1"), tfStepMinutes("3"), tfStepMinutes("5"), tfStepMinutes("10")]).toEqual([1, 3, 5, 10]);

    const trades = buildRoundTrips(SAMPLE_HISTORY);
    const intraday = trades[1]!;
    for (const tf of ["1", "3", "5", "10", "D"] as const) {
      const bars = synthesizeDemoBars([intraday], tf);
      expect(bars.length).toBeGreaterThan(10);
      for (let i = 1; i < bars.length; i += 1) {
        expect(bars[i]!.t).toBeGreaterThan(bars[i - 1]!.t);
      }
      if (tf !== "D") {
        expect(bars[1]!.t - bars[0]!.t).toBe(tfStepMinutes(tf) * 60);
      }
    }
  });

  it("같은 날 KRX+NXT 혼합 거래 그룹의 조회 거래소를 combined로 결정하고 전체 거래 범위를 포괄하는 데모 봉을 합성한다", () => {
    const mixed = buildRoundTrips([
      {
        day: "2026-11-27",
        executions: [
          { orderNo: "K1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "09:05:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "K1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 71_000, time: "09:20:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "N1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 71_500, time: "16:10:00", venue: "nxt", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "N1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 72_200, time: "16:35:00", venue: "nxt", mfePct: null, maePct: null, fillAt: null },
        ],
      },
    ]);
    expect(mixed).toHaveLength(2);
    expect(resolveTradesVenue([mixed[0]!])).toBe("krx");
    expect(resolveTradesVenue([mixed[1]!])).toBe("nxt");
    expect(resolveTradesVenue(mixed)).toBe("combined");

    for (const tf of ["1", "5", "10"] as const) {
      const bars = synthesizeDemoBars(mixed, tf);
      for (const trade of mixed) {
        for (const fill of [...trade.buys, ...trade.sells]) {
          const idx = findBarIndexForFill(bars, fill, tf);
          expect(idx, `${tf} ${fill.orderNo}`).toBeGreaterThanOrEqual(0);
          expect(bars[idx]!.day).toBe(fill.day);
          expect(bars[idx]!.minutes).toBe(Math.floor(fill.minutes / tfStepMinutes(tf)) * tfStepMinutes(tf));
        }
      }
    }

    const swingAndIntraday = buildRoundTrips([
      {
        day: "2026-11-24",
        executions: [
          { orderNo: "SB1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 69_000, time: "14:30:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
      {
        day: "2026-11-27",
        executions: [
          { orderNo: "SS1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 72_000, time: "09:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "NB1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 72_500, time: "17:00:00", venue: "nxt", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "NS1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 73_000, time: "17:20:00", venue: "nxt", mfePct: null, maePct: null, fillAt: null },
        ],
      },
    ]);
    const dailyBars = synthesizeDemoBars(swingAndIntraday, "D");
    expect(dailyBars.some((b) => b.day === "2026-11-24")).toBe(true);
    expect(dailyBars.some((b) => b.day === "2026-11-27")).toBe(true);
    for (const trade of swingAndIntraday) {
      for (const fill of [...trade.buys, ...trade.sells]) {
        const idx = findBarIndexForFill(dailyBars, fill, "D");
        expect(dailyBars[idx]!.day).toBe(fill.day);
      }
    }
  });

  it("같은 날짜 내 같은 종목 거래를 묶고 손익·수익률 정렬과 같은 날 청산 스윙까지 유지한다", () => {
    const trades = buildRoundTrips([
      {
        day: "2026-11-26",
        executions: [
          { orderNo: "L0B1", code: "328130", name: "루닛", side: "buy", quantity: 10, price: 50_000, time: "09:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "L0S1", code: "328130", name: "루닛", side: "sell", quantity: 10, price: 51_000, time: "09:30:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "SWB1", code: "328130", name: "루닛", side: "buy", quantity: 10, price: 52_000, time: "14:50:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
      {
        day: "2026-11-27",
        executions: [
          { orderNo: "SWS1", code: "328130", name: "루닛", side: "sell", quantity: 10, price: 55_000, time: "09:05:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "L1B1", code: "328130", name: "루닛", side: "buy", quantity: 10, price: 56_000, time: "13:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "L1S1", code: "328130", name: "루닛", side: "sell", quantity: 10, price: 55_000, time: "13:30:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "S1B1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "10:00:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "S1S1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 74_000, time: "10:20:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
    ]);

    const byTime = buildDaySymbolGroups(trades, "time", -1, false);
    expect(byTime.map((g) => g.key)).toEqual(["2026-11-27|328130", "2026-11-27|005930", "2026-11-26|328130"]);

    const lunit27 = byTime[0]!;
    expect(lunit27.trades).toHaveLength(2);
    expect(lunit27.hasSwing).toBe(true);
    expect(lunit27.wins).toBe(1);
    expect(lunit27.losses).toBe(1);
    expect(lunit27.net).toBe(20_000);
    expect(autoTfForTrades(lunit27.trades)).toBe("D");

    const byPnl = buildDaySymbolGroups(trades, "pnl", -1, false);
    expect(byPnl.map((g) => g.key)).toEqual(["2026-11-27|005930", "2026-11-27|328130", "2026-11-26|328130"]);

    const byRet = buildDaySymbolGroups(trades, "ret", -1, false);
    expect(byRet[0]!.key).toBe("2026-11-27|005930");
    expect(byRet[0]!.trades).toHaveLength(1);
    expect(byRet.find((g) => g.key === "2026-11-27|328130")?.trades).toHaveLength(2);
  });

  it("봉별 체결 클러스터는 같은 봉의 분할 체결을 건수·총수량·VWAP으로 합산하고 분봉 변경 시 재합산한다", () => {
    const trades = buildRoundTrips([
      {
        day: "2026-11-27",
        executions: [
          { orderNo: "B1", code: "328130", name: "루닛", side: "buy", quantity: 10, price: 54_000, time: "09:06:05", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "B2", code: "328130", name: "루닛", side: "buy", quantity: 20, price: 54_300, time: "09:06:25", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "B3", code: "328130", name: "루닛", side: "buy", quantity: 10, price: 54_600, time: "09:08:10", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "S1", code: "328130", name: "루닛", side: "sell", quantity: 20, price: 56_000, time: "09:12:10", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "S2", code: "328130", name: "루닛", side: "sell", quantity: 20, price: 56_400, time: "09:12:40", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
    ]);

    const bars1m: JournalBar[] = [546, 547, 548, 552].map((minutes, i) => ({
      t: 1_795_737_960 + i * 60,
      o: 54_000,
      h: 56_500,
      l: 53_800,
      c: 55_000,
      v: 1000,
      day: "2026-11-27",
      minutes,
    }));

    const clusters1m = buildBarFillClusters(bars1m, trades, "1");
    expect(clusters1m).toHaveLength(3);
    expect(clusters1m[0]).toMatchObject({ barIdx: 0, side: "buy", count: 2, totalQty: 30, vwap: 54_200 });
    expect(clusters1m[1]).toMatchObject({ barIdx: 2, side: "buy", count: 1, totalQty: 10, vwap: 54_600 });
    expect(clusters1m[2]).toMatchObject({ barIdx: 3, side: "sell", count: 2, totalQty: 40, vwap: 56_200 });

    const bars5m: JournalBar[] = [545, 550].map((minutes, i) => ({
      t: 1_795_737_900 + i * 300,
      o: 54_000,
      h: 56_500,
      l: 53_800,
      c: 55_000,
      v: 5000,
      day: "2026-11-27",
      minutes,
    }));
    const clusters5m = buildBarFillClusters(bars5m, trades, "5");
    expect(clusters5m).toHaveLength(2);
    expect(clusters5m[0]).toMatchObject({ barIdx: 0, side: "buy", count: 3, totalQty: 40, vwap: 54_300 });
    expect(clusters5m[1]).toMatchObject({ barIdx: 1, side: "sell", count: 2, totalQty: 40, vwap: 56_200 });
  });

  it("기간 묶음 허용 단위·기본 단위·다음 드릴다운 단계와 주 이름을 일관되게 계산한다", () => {
    expect(allowedPeriodGrains("day")).toEqual(["day"]);
    expect(allowedPeriodGrains("week")).toEqual(["day"]);
    expect(allowedPeriodGrains("month")).toEqual(["day", "week"]);
    expect(allowedPeriodGrains("year")).toEqual(["day", "week", "month"]);
    expect(allowedPeriodGrains("all")).toEqual(["day", "week", "month", "year"]);

    expect(defaultPeriodGrain("day")).toBe("day");
    expect(defaultPeriodGrain("week")).toBe("day");
    expect(defaultPeriodGrain("month")).toBe("day");
    expect(defaultPeriodGrain("year")).toBe("month");
    expect(defaultPeriodGrain("all")).toBe("month");

    expect(nextDrillGrain("year")).toBe("month");
    expect(nextDrillGrain("month")).toBe("week");
    expect(nextDrillGrain("week")).toBe("day");
    expect(nextDrillGrain("day")).toBeNull();

    expect(mondayOf("2026-10-01")).toBe("2026-09-28");
    expect(mondayOf("2026-11-29")).toBe("2026-11-23");
    expect(weekNameOf("2026-11-23")).toBe("11월 4주");
    expect(weekNameOf("2025-12-29")).toBe("12월 5주");
  });

  it("월 경계·연말 주 경계·청산일 귀속·세전/세후·진행 중/일부 표지를 정확히 계산한다", () => {
    const crossHistory: readonly StoredDayExecutions[] = [
      {
        day: "2025-12-30",
        executions: [
          { orderNo: "YB1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 70_000, time: "14:00:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
      {
        day: "2026-01-02",
        executions: [
          { orderNo: "YS1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 75_000, time: "09:30:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
      {
        day: "2026-09-30",
        executions: [
          { orderNo: "MB1", code: "000660", name: "SK하이닉스", side: "buy", quantity: 5, price: 200_000, time: "15:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
      {
        day: "2026-10-02",
        executions: [
          { orderNo: "MS1", code: "000660", name: "SK하이닉스", side: "sell", quantity: 5, price: 210_000, time: "10:00:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
      {
        day: "2026-10-14",
        executions: [
          { orderNo: "OB1", code: "005930", name: "삼성전자", side: "buy", quantity: 10, price: 80_000, time: "09:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "OS1", code: "005930", name: "삼성전자", side: "sell", quantity: 10, price: 78_000, time: "10:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
    ];
    const all = buildRoundTrips(crossHistory);
    expect(all.map((t) => t.exitDay)).toEqual(["2026-01-02", "2026-10-02", "2026-10-14"]);

    const octTrades = all.filter((t) => t.exitDay >= "2026-10-01" && t.exitDay <= "2026-10-31");
    const octWeeksGross = buildPeriodPnlRows({
      trades: octTrades,
      periodType: "month",
      grain: "week",
      range: ["2026-10-01", "2026-10-31"],
      today: "2026-10-15",
      afterCost: false,
      showEmpty: false,
      sortKey: "time",
      sortDir: 1,
    });
    expect(octWeeksGross).toHaveLength(2);
    expect(octWeeksGross[0]).toMatchObject({
      key: "2026-09-28",
      endDay: "2026-10-02",
      flag: "partial",
      cumPnl: 50_000,
    });
    expect(octWeeksGross[0]!.summary.buyAmt).toBe(1_000_000);
    expect(octWeeksGross[1]).toMatchObject({
      key: "2026-10-12",
      endDay: "2026-10-16",
      flag: "live",
      cumPnl: 30_000,
    });

    const octWeeksNet = buildPeriodPnlRows({
      trades: octTrades,
      periodType: "month",
      grain: "week",
      range: ["2026-10-01", "2026-10-31"],
      today: "2026-10-15",
      afterCost: true,
      showEmpty: false,
      sortKey: "pnl",
      sortDir: 1,
    });
    expect(octWeeksNet[0]!.key).toBe("2026-10-12");
    expect(octWeeksNet[0]!.summary.net).toBeLessThan(-20_000);
    expect(octWeeksNet[0]!.cumPnl).toBe(octWeeksNet[1]!.summary.net + octWeeksNet[0]!.summary.net);
    expect(octWeeksNet[1]!.cumPnl).toBe(octWeeksNet[1]!.summary.net);

    const yearWeeks = buildPeriodPnlRows({
      trades: all,
      periodType: "year",
      grain: "week",
      range: ["2026-01-01", "2026-12-31"],
      today: "2026-10-15",
      afterCost: false,
      showEmpty: false,
      sortKey: "time",
      sortDir: 1,
    });
    expect(yearWeeks[0]).toMatchObject({
      key: "2025-12-29",
      endDay: "2026-01-02",
      flag: "partial",
      label: "12월 5주 · 12.29–1.02",
    });
  });

  it("빈 기간 채우기는 일요일 시작 월에서 이전 달 유령 주를 만들지 않고 오늘 이후를 채우지 않는다", () => {
    const trades = buildRoundTrips(SAMPLE_HISTORY);
    const novWeeks = buildPeriodPnlRows({
      trades,
      periodType: "month",
      grain: "week",
      range: ["2026-11-01", "2026-11-30"],
      today: "2026-11-27",
      afterCost: false,
      showEmpty: true,
      sortKey: "time",
      sortDir: 1,
    });
    expect(novWeeks.map((r) => r.key)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"]);
    expect(novWeeks[0]!.summary.count).toBe(0);
    expect(novWeeks[3]!.summary.count).toBe(2);
    expect(novWeeks[3]!.flag).toBe("live");

    const weekDays = buildPeriodPnlRows({
      trades,
      periodType: "week",
      grain: "day",
      range: ["2026-11-23", "2026-11-27"],
      today: "2026-11-27",
      afterCost: false,
      showEmpty: true,
      sortKey: "time",
      sortDir: 1,
    });
    expect(weekDays.map((r) => r.key)).toEqual([
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
    ]);
  });

  it("기간 스파크라인은 일간은 거래순, 다일간은 일자별 누적으로 계산한다", () => {
    const trades = buildRoundTrips(SAMPLE_HISTORY);
    expect(buildPeriodSparkline(trades, "day", false)).toEqual([0, 160_000, 100_000]);
    expect(buildPeriodSparkline(trades, "month", false)).toEqual([0, 100_000]);
    expect(buildPeriodSparkline([], "month", true)).toEqual([]);
  });

  it("스토어 기간별 표 드릴다운 스택은 년→월→주→일 이동과 빵부스러기 복귀·초기화를 유지한다", () => {
    useJournalStore.setState({
      period: { type: "all", anchor: "2026-11-27" },
      periodGrain: "year",
      periodDrillStack: [],
      periodSortKey: "pnl",
      periodSortDir: 1,
    });

    useJournalStore.getState().drillPeriodRow("2026-01-01");
    expect(useJournalStore.getState().period).toEqual({ type: "year", anchor: "2026-01-01" });
    expect(useJournalStore.getState().periodGrain).toBe("month");
    expect(useJournalStore.getState().periodDrillStack).toHaveLength(1);
    expect(useJournalStore.getState().periodSortKey).toBe("time");

    useJournalStore.getState().drillPeriodRow("2026-11-01");
    expect(useJournalStore.getState().period).toEqual({ type: "month", anchor: "2026-11-01" });
    expect(useJournalStore.getState().periodGrain).toBe("week");
    expect(useJournalStore.getState().periodDrillStack).toHaveLength(2);

    useJournalStore.getState().drillPeriodRow("2026-11-23");
    expect(useJournalStore.getState().period).toEqual({ type: "week", anchor: "2026-11-23" });
    expect(useJournalStore.getState().periodGrain).toBe("day");
    expect(useJournalStore.getState().periodDrillStack).toHaveLength(3);

    useJournalStore.getState().popPeriodDrillOne();
    expect(useJournalStore.getState().period).toEqual({ type: "month", anchor: "2026-11-01" });
    expect(useJournalStore.getState().periodGrain).toBe("week");
    expect(useJournalStore.getState().periodDrillStack).toHaveLength(2);

    useJournalStore.getState().popPeriodDrillTo(0);
    expect(useJournalStore.getState().period).toEqual({ type: "all", anchor: "2026-11-27" });
    expect(useJournalStore.getState().periodGrain).toBe("year");
    expect(useJournalStore.getState().periodDrillStack).toHaveLength(0);

    useJournalStore.getState().drillPeriodRow("2026-01-01");
    expect(useJournalStore.getState().periodDrillStack).toHaveLength(1);
    useJournalStore.getState().setPeriodType("month");
    expect(useJournalStore.getState().periodDrillStack).toHaveLength(0);
    expect(useJournalStore.getState().periodGrain).toBe("day");
  });
});

describe("시간대 필터는 처음 산 시각의 구간이다", () => {
  it("다른 구간에서 팔았어도 판 구간으로는 걸리지 않는다", () => {
    const [bought] = buildRoundTrips([
      {
        day: "2026-11-02",
        executions: [
          { orderNo: "B", code: "005930", name: "삼성전자", side: "buy", quantity: 1, price: 1_000, time: "09:10:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
          { orderNo: "S", code: "005930", name: "삼성전자", side: "sell", quantity: 1, price: 1_100, time: "09:40:00", venue: "krx", mfePct: null, maePct: null, fillAt: null },
        ],
      },
    ]);
    const matches = (slot: number) => matchTradeFilter(bought!, { ...EMPTY_FILTERS, slot }, {}, false, new Map());
    expect([matches(bought!.entrySlot), matches(bought!.exitSlot)]).toEqual([true, false]);
    expect(bought!.entrySlot).not.toBe(bought!.exitSlot);
  });
});

describe("산 뒤 5분 최저와 최고", () => {
  const fillOf = (orderNo: string, side: "buy" | "sell", time: string, price: number, mfePct: number | null, maePct: number | null) =>
    ({ orderNo, code: "005930", name: "삼성전자", side, quantity: 1, price, time, venue: "krx" as const, mfePct, maePct, fillAt: null });
  const roundTrip = (buy: [number | null, number | null], sell: [number | null, number | null], sellPrice = 1_000) =>
    buildRoundTrips([{ day: "2026-11-02", executions: [fillOf("B", "buy", "09:10:00", 1_000, ...buy), fillOf("S", "sell", "09:40:00", sellPrice, ...sell)] }])[0]!;

  it("판 뒤에 오른 값은 최저를 바꾸지 않는다", () => {
    expect(roundTrip([2, -1], [0, -40]).afterBuy).toEqual({ low: -1, high: 2 });
  });

  it("최고를 넘겨 판 손익은 최고를 바꾸지 않는다", () => {
    expect(roundTrip([2, -1], [null, null], 1_100).afterBuy).toEqual({ low: -1, high: 2 });
  });

  it("잰 값이 없으면 비운다", () => {
    expect(roundTrip([null, null], [3, -3]).afterBuy).toBeNull();
  });
});

describe("거래 식별자", () => {
  const fill = (orderNo: string, side: "buy" | "sell", time: string) =>
    ({ orderNo, code: "005930", name: "삼성전자", side, quantity: 1, price: 1_000, time, venue: "krx" as const, mfePct: null, maePct: null, fillAt: null });
  const dayOf = (day: string, prefix: string) => ({ day, executions: [fill(`${prefix}B`, "buy", "09:10:00"), fill(`${prefix}S`, "sell", "09:20:00")] });

  it("앞선 날이 더해져도 이미 있던 거래의 식별자는 그대로다", () => {
    const later = buildRoundTrips([dayOf("2026-11-03", "b")]);
    const both = buildRoundTrips([dayOf("2026-11-02", "a"), dayOf("2026-11-03", "b")]);
    expect(both.map((t) => t.id)).toContain(later[0]!.id);
    expect(later[0]!.id).toBe("005930:2026-11-03:bB:bS");
  });

  it("같은 주문 짝에서 거래가 둘 나오면 식별자가 다르다", () => {
    const trades = buildRoundTrips([
      { day: "2026-11-02", executions: [fill("B", "buy", "09:00:00"), fill("S", "sell", "09:01:00"), fill("B", "buy", "09:02:00"), fill("S", "sell", "09:03:00")] },
    ]);
    expect(trades.map((t) => t.id)).toEqual(["005930:2026-11-02:B:S", "005930:2026-11-02:B:S:r2"]);
  });

  it("같은 거래에 예전 식별자가 여럿이면 메모와 태그를 모두 남긴다", () => {
    const [trade] = buildRoundTrips([dayOf("2026-11-02", "a")]);
    const saved = JSON.stringify({
      [`${trade!.id}:3`]: { memo: "긴 복기 메모", tags: ["돌파"] },
      [`${trade!.id}:7`]: { memo: "", tags: ["돌파", "눌림"] },
      [`${trade!.id}:9`]: { memo: "나중 메모", tags: [] },
    });
    vi.stubGlobal("localStorage", { getItem: () => saved });
    try {
      expect(loadJournalNotes()).toEqual({ [trade!.id]: { memo: "긴 복기 메모\n나중 메모", tags: ["돌파", "눌림"] } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("번호가 붙던 예전 식별자로 저장한 메모를 새 식별자로 찾는다", () => {
    const [trade] = buildRoundTrips([dayOf("2026-11-02", "a")]);
    const saved = JSON.stringify({ [`${trade!.id}:7`]: { memo: "눌림 매수", tags: [] } });
    vi.stubGlobal("localStorage", { getItem: () => saved });
    try {
      expect(loadJournalNotes()[trade!.id]?.memo).toBe("눌림 매수");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("줄인 금액에 붙이는 단위", () => {
  it("만과 억에는 원을 붙이고 원으로 끝난 값에는 다시 붙이지 않는다", () => {
    expect([compactWonAmount(3_017), compactWonAmount(1_400_000), compactWonAmount(250_000_000)]).toEqual(["3,017원", "140만원", "2.50억원"]);
  });
});

it.each([
  ["2022-12-29", 0.0023],
  ["2023-01-02", 0.002],
  ["2024-01-02", 0.0018],
  ["2025-01-02", 0.0015],
  ["2026-01-02", 0.002],
])("%s에 판 주식의 거래세율은 %f이다", (day, rate) => {
  expect(sellTaxRateOn(day)).toBe(rate);
});

it("증권사가 체결마다 준 수수료와 세금을 나눠 판 수량만큼 쓰고 하나라도 없으면 어림한다", () => {
  const execution = (orderNo: string, side: "buy" | "sell", quantity: number, time: string, cost?: { fee: number; tax: number }) => ({
    orderNo, code: "005930", name: "삼성전자", side, quantity, price: 70_000, time, venue: "krx" as const, mfePct: null, maePct: null, fillAt: null,
    ...(cost === undefined ? {} : { cost }),
  });
  const costsOf = (tax: { fee: number; tax: number } | undefined) =>
    buildRoundTrips([{ day: "2026-12-10", executions: [
      execution("B1", "buy", 4, "09:01:00", { fee: 40, tax: 0 }),
      execution("S1", "sell", 4, "09:02:00", { fee: 40, tax: 560 }),
      execution("B2", "buy", 6, "09:03:00", { fee: 60, tax: 0 }),
      execution("S2", "sell", 6, "09:04:00", tax),
    ] }]).map(({ fee, tax, costEstimated }) => [fee, tax, costEstimated]);
  expect(costsOf({ fee: 61, tax: 841 })).toEqual([[80, 560, false], [121, 841, false]]);
  expect(costsOf(undefined).map(([, , estimated]) => estimated)).toEqual([false, true]);
});
