import { describe, expect, test, vi } from "vitest";
import { useServerCalendarStore } from "../../api/serverMode";
import type { Bar } from "../../api/generated/Bar";
import type { ForeignBrokerSeriesPage } from "../../api/generated/ForeignBrokerSeriesPage";
import type { ProgramSeriesPage } from "../../api/generated/ProgramSeriesPage";
import type { ProgramSeriesPoint } from "../../api/generated/ProgramSeriesPoint";
import type { TapeVelocityPage } from "../../api/generated/TapeVelocityPage";
import type { TickCvdPage } from "../../api/generated/TickCvdPage";
import type { TickCvdPoint } from "../../api/generated/TickCvdPoint";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { MicroRange } from "../../api/microSeries";
import { ApiRequestError } from "../../api/http";
import { PALETTE_HEX } from "../../lib/colors";
import { kstDateOf } from "../barJump";
import { MAX_RANGE_DAYS } from "../quotes/coverage";
import type { IndicatorConfig } from "../settings";
import type { ThemeTokens } from "../theme";
import {
  applyLiveProgramToPoints,
  applyLiveTradeToPoints,
  classifyTickTier,
  formatMillionWon,
  formatSharePct,
  MicroIndicatorController,
} from "./microFamily";
import { bucketStartSec } from "./microSeries";
import { validateNonTechnicalSpec } from "./validate";

const TOKENS = {
  chartBg: "#000000",
  dayBand: "rgba(255,255,255,0.07)",
  text: "#ffffff",
  text2: "#aaaaaa",
  text3: "#888888",
  line: "#333333",
  paneLine: "#444444",
  grid: "#222222",
  gridH: "#222222",
  daySep: "#222222",
  raised: "#111111",
  onData: "#ffffff",
  accent: "#00ff00",
  accentInk: "#000000",
  warning: "#ebc470",
  warningSoft: "rgba(235, 196, 112, 0.14)",
  crosshair: "#666666",
  up: "#ff0000",
  down: "#0000ff",
  upVol: "#ff0000",
  downVol: "#0000ff",
  candleUp: "#ff0000",
  candleDown: "#0000ff",
  candleUpDim: "#4d0000",
  candleDownDim: "#00004d",
  candleUpVol: "#ff0000",
  candleDownVol: "#0000ff",
  candleUpVolDim: "#240000",
  candleDownVolDim: "#000024",
  seriesLine: "#ffffff",
  seriesFill: "#ffffff",
  fontFamily: "sans-serif",
  fontSize: 12,
  ind: {
    "ind-1": "#111111", "ind-2": "#222222", "ind-3": "#333333", "ind-4": "#444444", "ind-5": "#555555", "ind-6": "#666666",
    "ind-7": "#777777", "ind-8": "#888888", "ind-9": "#999999", "ind-10": "#AAAAAA", "ind-11": "#BBBBBB", "ind-12": "#CCCCCC",
    "ind-13": "#987949", "ind-14": "#E24701", "ind-15": "#7D77AA", "ind-16": "#AD7280", "ind-17": "#E6229C", "ind-18": "#518C00",
    "ind-19": "#058E6D", "ind-20": "#FFBCBC", "ind-21": "#F2D1FF", "ind-22": "#8661FF", "ind-23": "#FF1F6C", "ind-24": "#FE0132",
  },
  pal: PALETTE_HEX.dark,
  cmp: { 1: "#111111", 2: "#222222", 3: "#333333" },
} satisfies ThemeTokens;

const CVD_CONFIG: IndicatorConfig = {
  id: "cvd",
  spec: { kind: "tickCvd", showWhale: true, showLarge: false, showMid: false, showRetail: true },
  panel: "p-cvd",
  visible: true,
  style: { colors: ["ind-1", "ind-2"], width: 1 },
};

const PROGRAM_CONFIG: IndicatorConfig = {
  id: "prog",
  spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: false },
  panel: "p-prog",
  visible: true,
  style: { colors: ["ind-3"], width: 1 },
};

describe("classifyTickTier", () => {
  test("matches exact KRW boundaries from backend", () => {
    expect(classifyTickTier(0)).toBe("retail");
    expect(classifyTickTier(4_999_999)).toBe("retail");
    expect(classifyTickTier(5_000_000)).toBe("mid");
    expect(classifyTickTier(29_999_999)).toBe("mid");
    expect(classifyTickTier(30_000_000)).toBe("large");
    expect(classifyTickTier(99_999_999)).toBe("large");
    expect(classifyTickTier(100_000_000)).toBe("whale");
    expect(classifyTickTier(250_000_000)).toBe("whale");
  });
});

describe("live bar parity", () => {
  const day1Open = Math.floor(Date.parse("2026-11-23T09:00:00+09:00") / 1000);
  const day2Open = Math.floor(Date.parse("2026-11-24T09:00:00+09:00") / 1000);

  test("bucketStartSec aligns intraday timestamps and rejects daily", () => {
    expect(bucketStartSec(day1Open + 42, "1m")).toBe(day1Open);
    expect(bucketStartSec(day1Open + 299, "5m")).toBe(day1Open);
    expect(bucketStartSec(day1Open + 300, "5m")).toBe(day1Open + 300);
    expect(bucketStartSec(day1Open, "D")).toBeNull();
  });

  test("applyLiveTradeToPoints accumulates same day and resets next day", () => {
    const map = new Map<UnixSeconds, TickCvdPoint>();
    map.set(day1Open, {
      t: day1Open,
      whaleNetMillionWon: 150,
      largeNetMillionWon: 0,
      midNetMillionWon: 0,
      retailNetMillionWon: -20,
    });

    const sameBar = applyLiveTradeToPoints(
      map,
      { t: day1Open + 35, price: 100_000, qty: 1_200, venue: "krx", strength: null },
      "1m",
    );
    expect(sameBar?.t).toBe(day1Open);
    expect(sameBar?.whaleNetMillionWon).toBeCloseTo(270, 6);
    expect(sameBar?.retailNetMillionWon).toBeCloseTo(-20, 6);

    const auction = applyLiveTradeToPoints(
      map,
      { t: day1Open + 40, price: 100_000, qty: 50_000, venue: "krx", strength: null, unsided: true },
      "1m",
    );
    expect(auction?.whaleNetMillionWon).toBeCloseTo(270, 6);

    const nextMinute = applyLiveTradeToPoints(
      map,
      { t: day1Open + 70, price: 10_000, qty: -300, venue: "krx", strength: null },
      "1m",
    );
    expect(nextMinute?.t).toBe(day1Open + 60);
    expect(nextMinute?.whaleNetMillionWon).toBeCloseTo(270, 6);
    expect(nextMinute?.retailNetMillionWon).toBeCloseTo(-23, 6);

    const nextDay = applyLiveTradeToPoints(
      map,
      { t: day2Open + 5, price: 100_000, qty: -1_000, venue: "krx", strength: null },
      "1m",
    );
    expect(nextDay?.t).toBe(day2Open);
    expect(nextDay?.whaleNetMillionWon).toBeCloseTo(-100, 6);
    expect(nextDay?.retailNetMillionWon).toBeCloseTo(0, 6);
  });

  test("applyLiveProgramToPoints updates active bucket without refetch", () => {
    const map = new Map<UnixSeconds, ProgramSeriesPoint>();
    const pt = applyLiveProgramToPoints(
      map,
      {
        t: day1Open + 18,
        price: 70_000,
        sellQty: 100,
        sellAmount: 40,
        buyQty: 300,
        buyAmount: 120,
        netQty: 200,
        netQtyChange: 50,
        netAmount: 80,
        netAmountChange: 20,
      },
      "1m",
      400_000_000,
    );
    expect(pt).toEqual({
      t: day1Open,
      netBuyAmountMillionWon: 80,
      netBuyQty: 200,
      buyAmountMillionWon: 120,
      sellAmountMillionWon: 40,
      programSharePct: 40,
    });
  });

  test("formatters render Korean units cleanly", () => {
    expect(formatMillionWon(150)).toBe("+1.50억");
    expect(formatMillionWon(-30)).toBe("−30백만");
    expect(formatMillionWon(0)).toBe("0백만");
    expect(formatSharePct(18.54)).toBe("18.5%");
    expect(formatSharePct(null)).toBe("—");
  });
});

describe("MicroIndicatorController", () => {
  test("updates live WS frames in-place without redundant HTTP fetches and shows clean unsupported message on daily", async () => {
    const t0 = Math.floor(Date.parse("2026-11-24T09:00:00+09:00") / 1000);
    const bars: Bar[] = [{ t: t0, o: 70000, h: 70500, l: 69900, c: 70200, v: 1000 }];
    let cvdCalls = 0;
    let programCalls = 0;
    let cvdChanged = 0;
    let programChanged = 0;
    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [CVD_CONFIG, PROGRAM_CONFIG],
        onTickCvdChanged: () => { cvdChanged++; },
        onProgramChanged: () => { programChanged++; },
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: async () => {
          cvdCalls++;
          return {
            symbol: "005930",
            period: "1m",
            state: "ready",
            points: [{ t: t0, whaleNetMillionWon: 100, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: -10 }],
          };
        },
        fetchProgramSeries: async () => {
          programCalls++;
          return {
            symbol: "005930",
            period: "1m",
            state: "ready",
            points: [{ t: t0, netBuyAmountMillionWon: 200, netBuyQty: 2500, buyAmountMillionWon: 300, sellAmountMillionWon: 100, programSharePct: 25 }],
          };
        },
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    await Promise.resolve();
    await Promise.resolve();

    expect(cvdCalls).toBe(1);
    expect(programCalls).toBe(1);
    expect(ctl.tickCvdRow(CVD_CONFIG, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["초대형 +1.00억", "소형 −10백만"]);
    expect(ctl.programFlowRow(PROGRAM_CONFIG, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["+2.00억"]);

    expect(ctl.applyLiveTrade("005930", { t: t0 + 12, price: 100_000, qty: 1_500, venue: "krx", strength: null })).toBe(true);
    expect(ctl.applyLiveProgram("005930", { t: t0 + 15, price: 70_200, sellQty: 100, sellAmount: 100, buyQty: 400, buyAmount: 450, netQty: 3000, netQtyChange: 500, netAmount: 350, netAmountChange: 150 })).toBe(true);
    expect(cvdCalls).toBe(1);
    expect(programCalls).toBe(1);
    expect(cvdChanged).toBeGreaterThan(0);
    expect(programChanged).toBeGreaterThan(0);
    expect(ctl.tickCvdRow(CVD_CONFIG, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["초대형 +2.50억", "소형 −10백만"]);
    expect(ctl.programFlowRow(PROGRAM_CONFIG, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["+3.50억"]);
    const viewed = (view: "oscillator" | "lineOscillator"): IndicatorConfig => ({ ...PROGRAM_CONFIG, id: view, spec: { kind: "programFlow", view, displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: false } });
    expect(ctl.programFlowRow(viewed("oscillator"), t0, TOKENS, null)).toMatchObject({ name: "프로그램 봉별 순매수", values: [{ text: "+3.50억" }] });
    expect(ctl.programFlowRow(viewed("lineOscillator"), t0, TOKENS, null)).toMatchObject({ name: "프로그램 수급", values: [{ text: "+3.50억" }, { text: "봉별 +3.50억" }] });

    ctl.setTarget({ symbol: "005930", period: "D" });
    await Promise.resolve();
    await Promise.resolve();
    expect(cvdCalls).toBe(1);
    expect(programCalls).toBe(2);
    expect(ctl.tickCvdRow(CVD_CONFIG, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["주식·ETF 분봉 전용"]);
    expect(ctl.programFlowRow(PROGRAM_CONFIG, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["+2.00억"]);

    ctl.setTarget({ symbol: "IDX:001", period: "D" });
    expect(ctl.tickCvdRow(CVD_CONFIG, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["주식·ETF 분봉 전용"]);
    expect(ctl.programFlowRow(PROGRAM_CONFIG, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["주식·ETF 전용"]);
    ctl.dispose();
  });

  test("splits >31-day 60m initial loads into <=31-day chunks and reaches ready", async () => {
    const startSec = Math.floor(Date.parse("2026-09-15T09:00:00+09:00") / 1000);
    const endSec = Math.floor(Date.parse("2026-11-24T15:00:00+09:00") / 1000);
    const bars: Bar[] = [
      { t: startSec, o: 70000, h: 70500, l: 69900, c: 70200, v: 1000 },
      { t: endSec, o: 71000, h: 71500, l: 70900, c: 71200, v: 1000 },
    ];
    const cvdRanges: MicroRange[] = [];
    const programRanges: MicroRange[] = [];
    const spanDays = (range: MicroRange) => {
      const fromDay = Date.parse(`${kstDateOf(range.from!)}T00:00:00Z`) / 86_400_000;
      const toDay = Date.parse(`${kstDateOf(range.to!)}T00:00:00Z`) / 86_400_000;
      return toDay - fromDay + 1;
    };

    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [CVD_CONFIG, PROGRAM_CONFIG],
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: async (_symbol, period, range) => {
          cvdRanges.push(range);
          expect(spanDays(range)).toBeLessThanOrEqual(MAX_RANGE_DAYS);
          const pts: TickCvdPoint[] = [];
          if (range.from! <= startSec && startSec <= range.to!) {
            pts.push({ t: startSec, whaleNetMillionWon: 12, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: -2 });
          }
          if (range.from! <= endSec && endSec <= range.to!) {
            pts.push({ t: endSec, whaleNetMillionWon: 88, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: -5 });
          }
          return { symbol: "005930", period, state: "ready", points: pts };
        },
        fetchProgramSeries: async (_symbol, period, range) => {
          programRanges.push(range);
          expect(spanDays(range)).toBeLessThanOrEqual(MAX_RANGE_DAYS);
          const pts: ProgramSeriesPoint[] = [];
          if (range.from! <= startSec && startSec <= range.to!) {
            pts.push({ t: startSec, netBuyAmountMillionWon: 30, netBuyQty: 300, buyAmountMillionWon: 40, sellAmountMillionWon: 10, programSharePct: 15, dayTradedMillionWon: 333.3 });
          }
          if (range.from! <= endSec && endSec <= range.to!) {
            pts.push({ t: endSec, netBuyAmountMillionWon: 90, netBuyQty: 900, buyAmountMillionWon: 120, sellAmountMillionWon: 30, programSharePct: 20, dayTradedMillionWon: 750 });
          }
          return { symbol: "005930", period, state: "ready", points: pts };
        },
      },
    );

    ctl.setTarget({ symbol: "005930", period: "60m" });
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(cvdRanges.length).toBe(3);
    expect(programRanges.length).toBe(3);
    expect(ctl.cvdState()).toBe("ready");
    expect(ctl.programState()).toBe("ready");
    expect(ctl.cvdPointAt(startSec)?.whaleNetMillionWon).toBe(12);
    expect(ctl.cvdPointAt(endSec)?.whaleNetMillionWon).toBe(88);
    expect(ctl.programPointAt(startSec)?.netBuyAmountMillionWon).toBe(30);
    expect(ctl.programPointAt(endSec)?.netBuyAmountMillionWon).toBe(90);
    ctl.dispose();
  });

  test("continues fetching pan-left ranges queued while an earlier fetch is in-flight", async () => {
    const tOlder = Math.floor(Date.parse("2026-11-01T09:00:00+09:00") / 1000);
    const tNewer = Math.floor(Date.parse("2026-11-24T09:00:00+09:00") / 1000);
    let bars: Bar[] = [{ t: tNewer, o: 70000, h: 70500, l: 69900, c: 70200, v: 1000 }];
    const pending: { range: MicroRange; resolve: (page: TickCvdPage) => void }[] = [];

    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [CVD_CONFIG],
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: (_symbol, _period, range) =>
          new Promise<TickCvdPage>((resolve) => {
            pending.push({ range, resolve });
          }),
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    expect(pending).toHaveLength(1);

    bars = [{ t: tOlder, o: 68000, h: 68500, l: 67900, c: 68200, v: 1000 }, ...bars];
    ctl.cover(bars);
    expect(pending).toHaveLength(1);

    pending[0]!.resolve({
      symbol: "005930",
      period: "1m",
      state: "ready",
      points: [{ t: tNewer, whaleNetMillionWon: 50, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 }],
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(pending).toHaveLength(2);
    expect(kstDateOf(pending[1]!.range.from!)).toBe("2026-11-01");
    expect(kstDateOf(pending[1]!.range.to!)).toBe("2026-11-23");

    pending[1]!.resolve({
      symbol: "005930",
      period: "1m",
      state: "ready",
      points: [{ t: tOlder, whaleNetMillionWon: 25, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 }],
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(ctl.cvdPointAt(tOlder)?.whaleNetMillionWon).toBe(25);
    expect(ctl.cvdPointAt(tNewer)?.whaleNetMillionWon).toBe(50);
    ctl.dispose();
  });

  test("seeds mid-day programSharePct from HTTP turnover without tickCvd and avoids 100% spike", async () => {
    const t0 = Math.floor(Date.parse("2026-11-24T13:00:00+09:00") / 1000);
    const bars: Bar[] = [{ t: t0, o: 70000, h: 70500, l: 69900, c: 70200, v: 1000 }];
    const shareConfig: IndicatorConfig = {
      ...PROGRAM_CONFIG,
      spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: true },
    };
    let resolveProgram!: (page: ProgramSeriesPage) => void;

    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [shareConfig],
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchProgramSeries: () =>
          new Promise<ProgramSeriesPage>((resolve) => {
            resolveProgram = resolve;
          }),
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    ctl.applyLiveTrade("005930", { t: t0 + 10, price: 100_000, qty: 100, venue: "krx", strength: null });
    ctl.applyLiveProgram("005930", {
      t: t0 + 15,
      price: 70_200,
      sellQty: 2000,
      sellAmount: 300,
      buyQty: 5000,
      buyAmount: 500,
      netQty: 3000,
      netQtyChange: 100,
      netAmount: 200,
      netAmountChange: 20,
    });
    expect(ctl.programPointAt(t0)?.programSharePct).toBeNull();

    resolveProgram({
      symbol: "005930",
      period: "1m",
      state: "ready",
      points: [
        {
          t: t0 - 60,
          netBuyAmountMillionWon: 180,
          netBuyQty: 2900,
          buyAmountMillionWon: 480,
          sellAmountMillionWon: 300,
          programSharePct: 19.55,
          dayTradedMillionWon: 3990,
        },
      ],
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(ctl.programPointAt(t0)?.programSharePct).toBeCloseTo(20, 4);
    expect(ctl.programFlowRow(shareConfig, t0, TOKENS, null).values.map((v) => v.text)).toEqual(["+2.00억", "비중 20.0%"]);

    ctl.applyLiveTrade("005930", { t: t0 + 70, price: 100_000, qty: 10_000, venue: "krx", strength: null });
    ctl.applyLiveProgram("005930", {
      t: t0 + 75,
      price: 70_300,
      sellQty: 2500,
      sellAmount: 400,
      buyQty: 6000,
      buyAmount: 600,
      netQty: 3500,
      netQtyChange: 500,
      netAmount: 200,
      netAmountChange: 0,
    });
    expect(ctl.programPointAt(t0 + 60)?.programSharePct).toBeCloseTo(20, 4);
    ctl.dispose();
  });

  test("preserves in-flight live WS trades, rebases newer live bars onto HTTP baseline, and refetches on invalidateCoverage", async () => {
    const t1 = Math.floor(Date.parse("2026-11-24T10:04:00+09:00") / 1000);
    const t2 = t1 + 60;
    const bars: Bar[] = [
      { t: t1, o: 70000, h: 70500, l: 69900, c: 70200, v: 1000 },
      { t: t2, o: 70200, h: 70600, l: 70100, c: 70400, v: 1000 },
    ];
    const resolvers: ((page: TickCvdPage) => void)[] = [];

    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [CVD_CONFIG],
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: () =>
          new Promise<TickCvdPage>((resolve) => {
            resolvers.push(resolve);
          }),
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    expect(resolvers).toHaveLength(1);

    ctl.applyLiveTrade("005930", { t: t1 + 30, price: 100_000, qty: 1_200, venue: "krx", strength: null });
    ctl.applyLiveTrade("005930", { t: t2 + 10, price: 100_000, qty: 1_000, venue: "krx", strength: null });

    resolvers[0]!({
      symbol: "005930",
      period: "1m",
      state: "ready",
      points: [{ t: t1, whaleNetMillionWon: 200, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: -10 }],
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(ctl.cvdPointAt(t1)?.whaleNetMillionWon).toBeCloseTo(320, 6);
    expect(ctl.cvdPointAt(t1)?.retailNetMillionWon).toBeCloseTo(-10, 6);
    expect(ctl.cvdPointAt(t2)?.whaleNetMillionWon).toBeCloseTo(420, 6);
    expect(ctl.cvdPointAt(t2)?.retailNetMillionWon).toBeCloseTo(-10, 6);

    ctl.invalidateCoverage();
    ctl.cover(bars);
    expect(resolvers).toHaveLength(2);
    resolvers[1]!({
      symbol: "005930",
      period: "1m",
      state: "ready",
      points: [
        { t: t1, whaleNetMillionWon: 320, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: -10 },
        { t: t2, whaleNetMillionWon: 500, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: -15 },
      ],
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(ctl.cvdPointAt(t2)?.whaleNetMillionWon).toBeCloseTo(500, 6);
    ctl.dispose();
  });

  test("ignores live updates and clears liveLatestT when live is disabled in Jump Mode", async () => {
    const histT = Math.floor(Date.parse("2026-10-15T10:00:00+09:00") / 1000);
    const todayT = Math.floor(Date.parse("2026-11-24T10:00:15+09:00") / 1000);
    const bars: Bar[] = [{ t: histT, o: 65000, h: 65500, l: 64900, c: 65200, v: 1000 }];

    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [CVD_CONFIG, PROGRAM_CONFIG],
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: async () => ({
          symbol: "005930",
          period: "1m",
          state: "ready",
          points: [{ t: histT, whaleNetMillionWon: 75, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: -5 }],
        }),
        fetchProgramSeries: async () => ({
          symbol: "005930",
          period: "1m",
          state: "ready",
          points: [{ t: histT, netBuyAmountMillionWon: 40, netBuyQty: 400, buyAmountMillionWon: 80, sellAmountMillionWon: 40, programSharePct: 12 }],
        }),
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    await Promise.resolve();
    await Promise.resolve();

    ctl.setLiveEnabled(false);
    expect(ctl.applyLiveTrade("005930", { t: todayT, price: 100_000, qty: 2_000, venue: "krx", strength: null })).toBe(false);
    expect(
      ctl.applyLiveProgram("005930", {
        t: todayT,
        price: 70_000,
        sellQty: 100,
        sellAmount: 100,
        buyQty: 500,
        buyAmount: 500,
        netQty: 400,
        netQtyChange: 400,
        netAmount: 400,
        netAmountChange: 400,
      }),
    ).toBe(false);
    expect(ctl.cvdLiveLatestT()).toBeNull();
    expect(ctl.programLiveLatestT()).toBeNull();
    expect(ctl.tickCvdRow(CVD_CONFIG, histT, TOKENS, null).values.map((v) => v.text)).toEqual(["초대형 +75백만", "소형 −5백만"]);
    expect(ctl.programFlowRow(PROGRAM_CONFIG, histT, TOKENS, null).values.map((v) => v.text)).toEqual(["+40백만"]);
    ctl.dispose();
  });

  test("folds [20:00:00, 20:00:10) KST close-grace timestamps into closing bar and rejects empty tickCvd spec", () => {
    const close0 = Math.floor(Date.parse("2026-11-24T20:00:00+09:00") / 1000);
    const close9 = Math.floor(Date.parse("2026-11-24T20:00:09+09:00") / 1000);
    const close10 = Math.floor(Date.parse("2026-11-24T20:00:10+09:00") / 1000);

    expect(bucketStartSec(close0, "1m")).toBe(Math.floor(Date.parse("2026-11-24T19:59:00+09:00") / 1000));
    expect(bucketStartSec(close9, "1m")).toBe(Math.floor(Date.parse("2026-11-24T19:59:00+09:00") / 1000));
    expect(bucketStartSec(close0, "5m")).toBe(Math.floor(Date.parse("2026-11-24T19:55:00+09:00") / 1000));
    expect(bucketStartSec(close9, "60m")).toBe(Math.floor(Date.parse("2026-11-24T19:00:00+09:00") / 1000));
    expect(bucketStartSec(close9, "120m")).toBe(Math.floor(Date.parse("2026-11-24T18:00:00+09:00") / 1000));
    expect(bucketStartSec(close9, "240m")).toBe(Math.floor(Date.parse("2026-11-24T16:00:00+09:00") / 1000));
    expect(bucketStartSec(close10, "1m")).toBe(close0);

    const kstSec = (hhmm: string) => Math.floor(Date.parse(`2026-11-24T${hhmm}:00+09:00`) / 1000);
    expect(bucketStartSec(kstSec("09:00"), "120m")).toBe(kstSec("08:00"));
    expect(bucketStartSec(kstSec("11:30"), "120m")).toBe(kstSec("10:00"));
    expect(bucketStartSec(kstSec("13:00"), "120m")).toBe(kstSec("12:00"));
    expect(bucketStartSec(kstSec("18:30"), "120m")).toBe(kstSec("18:00"));
    expect(bucketStartSec(kstSec("09:00"), "240m")).toBe(kstSec("08:00"));
    expect(bucketStartSec(kstSec("11:30"), "240m")).toBe(kstSec("08:00"));
    expect(bucketStartSec(kstSec("13:00"), "240m")).toBe(kstSec("12:00"));
    expect(bucketStartSec(kstSec("18:30"), "240m")).toBe(kstSec("16:00"));

    expect(
      validateNonTechnicalSpec({ kind: "tickCvd", showWhale: false, showLarge: false, showMid: false, showRetail: false }).ok,
    ).toBe(false);
    expect(
      validateNonTechnicalSpec({ kind: "tickCvd", showWhale: false, showLarge: false, showMid: false, showRetail: true }).ok,
    ).toBe(true);
  });

  test("applyLiveTrades batches notifications and stops buffering pendingLive after fetch failure", async () => {
    const t0 = Math.floor(Date.parse("2026-11-24T09:05:00+09:00") / 1000);
    const bars: Bar[] = [{ t: t0, o: 100, h: 101, l: 99, c: 100, v: 1000 }];
    let cvdChangedCalls = 0;
    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [CVD_CONFIG],
        onTickCvdChanged: () => { cvdChangedCalls++; },
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: async () => Promise.reject(new Error("boom")),
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    await Promise.resolve();
    await Promise.resolve();
    cvdChangedCalls = 0;

    const ok = ctl.applyLiveTrades("005930", [
      { t: t0 + 1, price: 100_000, qty: 1_200, venue: "krx", strength: null },
      { t: t0 + 2, price: 100_000, qty: 1_500, venue: "krx", strength: null },
      { t: t0 + 61, price: 100_000, qty: 1_000, venue: "krx", strength: null },
    ]);
    expect(ok).toBe(true);
    expect(cvdChangedCalls).toBe(1);
    expect(ctl.cvdPointAt(t0)?.whaleNetMillionWon).toBeCloseTo(270, 5);
    expect(ctl.cvdPointAt(t0 + 60)?.whaleNetMillionWon).toBeCloseTo(370, 5);
    ctl.dispose();
  });

  test("fetches tapeVelocity and foreignBrokerFlow, applies live trades/brokers, and reports unsupported on daily", async () => {
    const t0 = Math.floor(Date.parse("2026-11-24T09:05:00+09:00") / 1000);
    const t1 = t0 + 60;
    const bars: Bar[] = [
      { t: t0, o: 100, h: 101, l: 99, c: 100, v: 1000 },
      { t: t1, o: 100, h: 102, l: 100, c: 101, v: 1200 },
    ];
    const tapeConfig: IndicatorConfig = {
      id: "tv",
      spec: { kind: "tapeVelocity", metric: "tps", showStrength: true },
      panel: "p-tv",
      visible: true,
      style: { colors: ["ind-1", "ind-2"], width: 1 },
    };
    const brokerConfig: IndicatorConfig = {
      id: "fb",
      spec: { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" },
      panel: "p-fb",
      visible: true,
      style: { colors: ["ind-3", "ind-4"], width: 1 },
    };
    let tapeCalls = 0;
    let brokerCalls = 0;
    let tapeChanged = 0;
    let brokerChanged = 0;
    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [tapeConfig, brokerConfig],
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => { tapeChanged++; },
        onForeignBrokerChanged: () => { brokerChanged++; },
      },
      {
        fetchTapeVelocity: async (symbol, period): Promise<TapeVelocityPage> => {
          tapeCalls++;
          return {
            symbol,
            period,
            state: "ready",
            points: [
              { t: t0, tps: 2.0, turnoverMillionWon: 80, buyRatioPct: 65, strength: 115.5 },
              { t: t1, tps: 3.0, turnoverMillionWon: 150, buyRatioPct: 70, strength: 128.0 },
            ],
          };
        },
        fetchForeignBrokerSeries: async (symbol, period): Promise<ForeignBrokerSeriesPage> => {
          brokerCalls++;
          return {
            symbol,
            period,
            state: "ready",
            points: [
              { t: t0, foreignEstNetQty: 1_000, top5ForeignNetQty: 600 },
              { t: t1, foreignEstNetQty: 2_500, top5ForeignNetQty: 1_100 },
            ],
          };
        },
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    await Promise.resolve();
    await Promise.resolve();

    expect(tapeCalls).toBe(1);
    expect(brokerCalls).toBe(1);
    expect(ctl.tapeVelocityRow(tapeConfig, t1, TOKENS, null).values.map((v) => v.text)).toEqual([
      "체결속도 3.0/초",
      "체결강도 128.0%",
    ]);
    expect(ctl.foreignBrokerFlowRow(brokerConfig, t1, TOKENS, null).values.map((v) => v.text)).toEqual([
      "분당 증감 +1,500주",
      "누적 순매수 +2,500주",
    ]);

    expect(ctl.applyLiveTrades("005930", [
      { t: t1 + 10, price: 100_000, qty: 300, venue: "krx", strength: 142.5 },
    ])).toBe(true);
    expect(ctl.applyLiveBrokers("005930", {
      t: t1 + 15,
      buys: [{ code: "044", name: "모간스탠리", qty: 5_000, qtyChange: 200 }],
      sells: [{ code: "045", name: "유비에스증권", qty: 1_000, qtyChange: 0 }],
      foreignEstNetQty: 4_000,
    })).toBe(true);

    expect(tapeChanged).toBeGreaterThanOrEqual(2);
    expect(brokerChanged).toBeGreaterThanOrEqual(2);
    expect(ctl.tapeVelocityRow(tapeConfig, t1, TOKENS, null).values.map((v) => v.text)).toEqual([
      "체결속도 3.0/초",
      "체결강도 142.5%",
    ]);
    expect(ctl.foreignBrokerFlowRow(brokerConfig, t1, TOKENS, null).values.map((v) => v.text)).toEqual([
      "분당 증감 +3,000주",
      "누적 순매수 +4,000주",
    ]);

    ctl.setTarget({ symbol: "005930", period: "D" });
    expect(ctl.tapeVelocityRow(tapeConfig, t1, TOKENS, null).values.map((v) => v.text)).toEqual(["주식·ETF 분봉 전용"]);
    expect(ctl.foreignBrokerFlowRow(brokerConfig, t1, TOKENS, null).values.map((v) => v.text)).toEqual(["주식·ETF 분봉 전용"]);
    ctl.dispose();
  });

  test("preserves 15:30 live points under regularHoursOnly when post-15:30 frames arrive", async () => {
    const t1529 = Math.floor(Date.parse("2026-11-24T15:29:00+09:00") / 1000);
    const t1530 = t1529 + 60;
    const t1531 = t1530 + 60;
    const bars: Bar[] = [{ t: t1529, o: 100, h: 101, l: 99, c: 100, v: 1000 }];
    const tapeConfig: IndicatorConfig = {
      id: "tv",
      spec: { kind: "tapeVelocity", metric: "tps", showStrength: true },
      panel: "p-tv",
      visible: true,
      style: { colors: ["ind-1", "ind-2"], width: 1 },
    };
    const brokerConfig: IndicatorConfig = {
      id: "fb",
      spec: { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" },
      panel: "p-fb",
      visible: true,
      style: { colors: ["ind-3", "ind-4"], width: 1 },
    };
    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [tapeConfig, brokerConfig],
        regularHoursOnly: () => true,
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTapeVelocity: async (symbol, period): Promise<TapeVelocityPage> => ({
          symbol,
          period,
          state: "ready",
          points: [{ t: t1529, tps: 1.0, turnoverMillionWon: 50, buyRatioPct: 50, strength: 100.0 }],
        }),
        fetchForeignBrokerSeries: async (symbol, period): Promise<ForeignBrokerSeriesPage> => ({
          symbol,
          period,
          state: "ready",
          points: [{ t: t1529, foreignEstNetQty: 1_000, top5ForeignNetQty: 1_000 }],
        }),
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    await Promise.resolve();
    await Promise.resolve();

    expect(ctl.applyLiveTrades("005930", [
      { t: t1530 + 5, price: 100_000, qty: 100, venue: "krx", strength: 120.0 },
    ])).toBe(true);
    expect(ctl.applyLiveBrokers("005930", {
      t: t1530 + 10,
      buys: [],
      sells: [],
      foreignEstNetQty: 2_500,
    })).toBe(true);

    expect(ctl.tapeLiveLatestT()).toBe(t1530);
    expect(ctl.foreignBrokerLiveLatestT()).toBe(t1530);

    expect(ctl.applyLiveTrades("005930", [
      { t: t1531 + 5, price: 100_000, qty: 100, venue: "krx", strength: 150.0 },
    ])).toBe(false);
    expect(ctl.applyLiveBrokers("005930", {
      t: t1531 + 10,
      buys: [],
      sells: [],
      foreignEstNetQty: 9_000,
    })).toBe(false);

    expect(ctl.tapeLiveLatestT()).toBe(t1530);
    expect(ctl.foreignBrokerLiveLatestT()).toBe(t1530);
    expect(ctl.tapeVelocityRow(tapeConfig, t1529, TOKENS, null).values[1]?.text).toBe("체결강도 120.0%");
    expect(ctl.foreignBrokerFlowRow(brokerConfig, t1529, TOKENS, null).values[1]?.text).toBe("누적 순매수 +2,500주");
    ctl.dispose();
  });

  test("excludes pre-HTTP live trades from dayTradedWon when programFlow loads after tickCvd and ignores stale post-HTTP ticks", async () => {
    const t1255 = Math.floor(Date.parse("2026-11-24T12:55:00+09:00") / 1000);
    const t1259 = Math.floor(Date.parse("2026-11-24T12:59:00+09:00") / 1000);
    const t1300 = Math.floor(Date.parse("2026-11-24T13:00:00+09:00") / 1000);
    const bars: Bar[] = [
      { t: t1255, o: 70000, h: 70500, l: 69900, c: 70200, v: 1000 },
      { t: t1300, o: 70200, h: 70600, l: 70100, c: 70400, v: 1000 },
    ];
    const shareConfig: IndicatorConfig = {
      ...PROGRAM_CONFIG,
      spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: true },
    };
    let configs: IndicatorConfig[] = [CVD_CONFIG];

    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => configs,
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: async () => ({
          symbol: "005930",
          period: "1m",
          state: "ready",
          points: [{ t: t1255, whaleNetMillionWon: 50, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 }],
        }),
        fetchProgramSeries: async () => ({
          symbol: "005930",
          period: "1m",
          state: "ready",
          points: [
            {
              t: t1300,
              netBuyAmountMillionWon: 200,
              netBuyQty: 3000,
              buyAmountMillionWon: 500,
              sellAmountMillionWon: 300,
              programSharePct: 20,
              dayTradedMillionWon: 4000,
            },
          ],
        }),
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    await Promise.resolve();
    await Promise.resolve();

    ctl.applyLiveTrades("005930", [
      { t: t1255 + 10, price: 100_000, qty: 10_000, venue: "krx", strength: null },
      { t: t1259 + 20, price: 100_000, qty: 5_000, venue: "krx", strength: null },
      { t: t1300 + 5, price: 100_000, qty: 2_000, venue: "krx", strength: null },
    ]);

    configs = [CVD_CONFIG, shareConfig];
    ctl.syncFeeds();
    await Promise.resolve();
    await Promise.resolve();

    ctl.applyLiveTrades("005930", [
      { t: t1255 + 30, price: 100_000, qty: 10_000, venue: "krx", strength: null },
      { t: t1300 + 20, price: 100_000, qty: 5_000, venue: "krx", strength: null },
    ]);
    ctl.applyLiveProgram("005930", {
      t: t1300 + 25,
      price: 70_400,
      sellQty: 3000,
      sellAmount: 300,
      buyQty: 6000,
      buyAmount: 600,
      netQty: 3000,
      netQtyChange: 0,
      netAmount: 300,
      netAmountChange: 100,
    });

    expect(ctl.programPointAt(t1300)?.programSharePct).toBeCloseTo(20, 4);
    expect(ctl.programFlowRow(shareConfig, t1300, TOKENS, null).values.map((v) => v.text)).toEqual(["+3.00억", "비중 20.0%"]);
    ctl.dispose();
  });

  test("retains pre-HTTP live trades newer than the latest HTTP bucket end while discarding earlier buckets", async () => {
    const t1258 = Math.floor(Date.parse("2026-11-24T12:58:00+09:00") / 1000);
    const t1259 = Math.floor(Date.parse("2026-11-24T12:59:00+09:00") / 1000);
    const t1300 = Math.floor(Date.parse("2026-11-24T13:00:00+09:00") / 1000);
    const bars: Bar[] = [{ t: t1300, o: 70000, h: 70500, l: 69900, c: 70200, v: 1000 }];
    const shareConfig: IndicatorConfig = {
      ...PROGRAM_CONFIG,
      spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: true },
    };
    let configs: IndicatorConfig[] = [CVD_CONFIG];

    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => configs,
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: async () => ({
          symbol: "005930",
          period: "1m",
          state: "ready",
          points: [{ t: t1258, whaleNetMillionWon: 0, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 }],
        }),
        fetchProgramSeries: async () => ({
          symbol: "005930",
          period: "1m",
          state: "ready",
          points: [
            {
              t: t1259,
              netBuyAmountMillionWon: 180,
              netBuyQty: 2900,
              buyAmountMillionWon: 480,
              sellAmountMillionWon: 300,
              programSharePct: 20.5,
              dayTradedMillionWon: 3800,
            },
          ],
        }),
      },
    );

    ctl.setTarget({ symbol: "005930", period: "1m" });
    await Promise.resolve();
    await Promise.resolve();

    ctl.applyLiveTrades("005930", [
      { t: t1258 + 10, price: 100_000, qty: 10_000, venue: "krx", strength: null },
      { t: t1259 + 30, price: 100_000, qty: 5_000, venue: "krx", strength: null },
      { t: t1300 + 5, price: 100_000, qty: 2_000, venue: "krx", strength: null },
    ]);

    configs = [CVD_CONFIG, shareConfig];
    ctl.syncFeeds();
    await Promise.resolve();
    await Promise.resolve();

    ctl.applyLiveProgram("005930", {
      t: t1300 + 15,
      price: 70_200,
      sellQty: 3000,
      sellAmount: 300,
      buyQty: 5000,
      buyAmount: 500,
      netQty: 2000,
      netQtyChange: 0,
      netAmount: 200,
      netAmountChange: 20,
    });

    expect(ctl.programPointAt(t1300)?.programSharePct).toBeCloseTo(20, 4);
    ctl.dispose();
  });

  test("does not notify or advance liveLatestRegularT for 15:35 ticks falling inside an open 60m regular bucket", async () => {
    const t1500 = Math.floor(Date.parse("2026-11-24T15:00:00+09:00") / 1000);
    const t153059 = Math.floor(Date.parse("2026-11-24T15:30:59+09:00") / 1000);
    const t1535 = Math.floor(Date.parse("2026-11-24T15:35:00+09:00") / 1000);
    const bars: Bar[] = [{ t: t1500, o: 100, h: 101, l: 99, c: 100, v: 1000 }];
    const cvdConfig: IndicatorConfig = {
      id: "cvd",
      spec: { kind: "tickCvd", showWhale: true, showLarge: false, showMid: false, showRetail: true },
      panel: "p-cvd",
      visible: true,
      style: { colors: ["ind-1", "ind-2", "ind-3", "ind-4"], width: 1 },
    };
    const programConfig: IndicatorConfig = {
      id: "pf",
      spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: false },
      panel: "p-pf",
      visible: true,
      style: { colors: ["ind-1", "ind-2"], width: 1 },
    };
    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [cvdConfig, programConfig],
        regularHoursOnly: () => true,
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: async (symbol, period): Promise<TickCvdPage> => ({ symbol, period, state: "ready", points: [] }),
        fetchProgramSeries: async (symbol, period): Promise<ProgramSeriesPage> => ({ symbol, period, state: "ready", points: [] }),
      },
    );
    ctl.setTarget({ symbol: "005930", period: "60m" });
    await Promise.resolve();
    await Promise.resolve();

    expect(ctl.applyLiveTrades("005930", [{ t: t153059, price: 100_000, qty: 10, venue: "krx", strength: 100 }])).toBe(true);
    expect(ctl.applyLiveTrades("005930", [{ t: t1535, price: 100_000, qty: 10, venue: "nxt", strength: 100 }])).toBe(false);
    expect(ctl.applyLiveProgram("005930", { t: t1535, price: 100_000, sellQty: 0, sellAmount: 0, buyQty: 10, buyAmount: 1, netQty: 10, netQtyChange: 10, netAmount: 1, netAmountChange: 1 })).toBe(false);
    expect(ctl.programLiveLatestT()).toBeNull();
    ctl.dispose();
  });

  test("개장 지연일 regularHoursOnly는 09:30과 16:31 체결·프로그램·거래원을 막고 16:30:59까지 통과시킨다", async () => {
    const t0930 = Math.floor(Date.parse("2026-11-19T09:30:00+09:00") / 1000);
    const t1000 = Math.floor(Date.parse("2026-11-19T10:00:00+09:00") / 1000);
    const t1630 = Math.floor(Date.parse("2026-11-19T16:30:00+09:00") / 1000);
    const t1631 = Math.floor(Date.parse("2026-11-19T16:31:00+09:00") / 1000);
    const bars: Bar[] = [{ t: t1000, o: 100, h: 101, l: 99, c: 100, v: 1000 }];
    const cvdConfig: IndicatorConfig = {
      id: "cvd",
      spec: { kind: "tickCvd", showWhale: true, showLarge: false, showMid: false, showRetail: true },
      panel: "p-cvd",
      visible: true,
      style: { colors: ["ind-1", "ind-2", "ind-3", "ind-4"], width: 1 },
    };
    const programConfig: IndicatorConfig = {
      id: "pf",
      spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: false },
      panel: "p-pf",
      visible: true,
      style: { colors: ["ind-1", "ind-2"], width: 1 },
    };
    const brokerConfig: IndicatorConfig = {
      id: "fb",
      spec: { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" },
      panel: "p-fb",
      visible: true,
      style: { colors: ["ind-3", "ind-4"], width: 1 },
    };
    useServerCalendarStore.setState({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
    });
    const ctl = new MicroIndicatorController(
      {
        bars: () => bars,
        tokens: () => TOKENS,
        configs: () => [cvdConfig, programConfig, brokerConfig],
        regularHoursOnly: () => true,
        onTickCvdChanged: () => {},
        onProgramChanged: () => {},
        onTapeVelocityChanged: () => {},
        onForeignBrokerChanged: () => {},
      },
      {
        fetchTickCvd: async (symbol, period): Promise<TickCvdPage> => ({ symbol, period, state: "ready", points: [] }),
        fetchProgramSeries: async (symbol, period): Promise<ProgramSeriesPage> => ({ symbol, period, state: "ready", points: [] }),
        fetchForeignBrokerSeries: async (symbol, period): Promise<ForeignBrokerSeriesPage> => ({ symbol, period, state: "ready", points: [] }),
      },
    );
    try {
      ctl.setTarget({ symbol: "005930", period: "1m" });
      await Promise.resolve();
      await Promise.resolve();

      expect(ctl.applyLiveTrades("005930", [{ t: t0930 + 10, price: 100_000, qty: 10, venue: "krx", strength: 100 }])).toBe(false);
      expect(ctl.applyLiveTrades("005930", [{ t: t1630 + 59, price: 100_000, qty: 10, venue: "krx", strength: 100 }])).toBe(true);
      expect(ctl.applyLiveProgram("005930", { t: t1630 + 30, price: 100_000, sellQty: 0, sellAmount: 0, buyQty: 10, buyAmount: 1, netQty: 10, netQtyChange: 10, netAmount: 1, netAmountChange: 1 })).toBe(true);
      expect(ctl.applyLiveBrokers("005930", { t: t1630 + 30, buys: [], sells: [], foreignEstNetQty: 500 })).toBe(true);
      expect(ctl.applyLiveTrades("005930", [{ t: t1631, price: 100_000, qty: 10, venue: "nxt", strength: 100 }])).toBe(false);
      expect(ctl.applyLiveProgram("005930", { t: t1631, price: 100_000, sellQty: 0, sellAmount: 0, buyQty: 10, buyAmount: 1, netQty: 10, netQtyChange: 10, netAmount: 1, netAmountChange: 1 })).toBe(false);
      expect(ctl.applyLiveBrokers("005930", { t: t1631, buys: [], sells: [], foreignEstNetQty: 600 })).toBe(false);
      expect(ctl.programLiveLatestT()).toBe(t1630);
      expect(ctl.foreignBrokerLiveLatestT()).toBe(t1630);
    } finally {
      ctl.dispose();
      useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
    }
  });

  test("retries all four micro fetchers after 429 retryAt and stops after 3 consecutive 429s or dispose", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const limited = () => new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });
    const t0 = Math.floor(Date.parse("2026-11-24T09:00:00+09:00") / 1000);
    const bars: Bar[] = [{ t: t0, o: 100, h: 101, l: 99, c: 100, v: 1000 }];
    const tapeConfig: IndicatorConfig = { id: "tv", spec: { kind: "tapeVelocity", metric: "tps", showStrength: true }, panel: "p-tv", visible: true, style: { colors: ["ind-1", "ind-2"], width: 1 } };
    const brokerConfig: IndicatorConfig = { id: "fb", spec: { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" }, panel: "p-fb", visible: true, style: { colors: ["ind-3", "ind-4"], width: 1 } };
    try {
      const counts = { cvd: 0, program: 0, tape: 0, broker: 0 };
      const ctl = new MicroIndicatorController(
        {
          bars: () => bars,
          tokens: () => TOKENS,
          configs: () => [CVD_CONFIG, PROGRAM_CONFIG, tapeConfig, brokerConfig],
          onTickCvdChanged: () => {},
          onProgramChanged: () => {},
          onTapeVelocityChanged: () => {},
          onForeignBrokerChanged: () => {},
        },
        {
          fetchTickCvd: async (symbol, period): Promise<TickCvdPage> => {
            counts.cvd += 1;
            if (counts.cvd === 1) throw limited();
            return { symbol, period, state: "ready", points: [] };
          },
          fetchProgramSeries: async (symbol, period): Promise<ProgramSeriesPage> => {
            counts.program += 1;
            if (counts.program === 1) throw limited();
            return { symbol, period, state: "ready", points: [] };
          },
          fetchTapeVelocity: async (symbol, period): Promise<TapeVelocityPage> => {
            counts.tape += 1;
            if (counts.tape === 1) throw limited();
            return { symbol, period, state: "ready", points: [] };
          },
          fetchForeignBrokerSeries: async (symbol, period): Promise<ForeignBrokerSeriesPage> => {
            counts.broker += 1;
            if (counts.broker === 1) throw limited();
            return { symbol, period, state: "ready", points: [] };
          },
        },
      );
      ctl.setTarget({ symbol: "005930", period: "1m" });
      await Promise.resolve();
      expect(ctl.cvdState()).toBe("loading");
      expect(ctl.programState()).toBe("loading");
      expect(ctl.tapeState()).toBe("loading");
      expect(ctl.foreignBrokerState()).toBe("loading");
      await vi.advanceTimersByTimeAsync(3_500);
      expect(counts).toEqual({ cvd: 2, program: 2, tape: 2, broker: 2 });
      expect(ctl.cvdState()).toBe("ready");
      expect(ctl.programState()).toBe("ready");
      expect(ctl.tapeState()).toBe("ready");
      expect(ctl.foreignBrokerState()).toBe("ready");
      ctl.dispose();

      let failCalls = 0;
      const failCtl = new MicroIndicatorController(
        {
          bars: () => bars,
          tokens: () => TOKENS,
          configs: () => [CVD_CONFIG],
          onTickCvdChanged: () => {},
          onProgramChanged: () => {},
          onTapeVelocityChanged: () => {},
          onForeignBrokerChanged: () => {},
        },
        {
          fetchTickCvd: async () => {
            failCalls += 1;
            throw limited();
          },
        },
      );
      failCtl.setTarget({ symbol: "005930", period: "1m" });
      for (let i = 0; i < 3; i += 1) await vi.advanceTimersByTimeAsync(3_500);
      expect(failCalls).toBe(3);
      expect(failCtl.cvdState()).toBe("failed");
      failCtl.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("수급 계열 재사용", () => {
  const program = (unit: "eok" | "shares"): IndicatorConfig => ({ id: "p", spec: { kind: "programFlow", view: "area", displayMode: "both", aggregation: "cumulative", unit, showShare: false }, panel: "p", visible: true, style: { colors: ["ind-1"], width: 1 } });
  const broker: IndicatorConfig = { id: "f", spec: { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" }, panel: "f", visible: true, style: { colors: ["ind-1"], width: 1 } };

  async function loaded(period: "1m" | "D", config: IndicatorConfig) {
    const t0 = Date.parse(period === "D" ? "2026-11-09T00:00:00+09:00" : "2026-11-09T09:00:00+09:00") / 1000;
    const step = period === "D" ? 86_400 : 60;
    const at = (i: number, c: number): Bar => ({ t: t0 + i * step, o: 100, h: 200, l: 50, c, v: 10 });
    const bars = [at(0, 100), at(1, 100)];
    const times = [0, 1, 2].map((i) => t0 + i * step);
    const ctl = new MicroIndicatorController(
      { bars: () => bars, tokens: () => TOKENS, configs: () => [config], onTickCvdChanged: () => {}, onProgramChanged: () => {}, onTapeVelocityChanged: () => {}, onForeignBrokerChanged: () => {} },
      {
        fetchProgramSeries: async (symbol): Promise<ProgramSeriesPage> => ({ symbol, period, state: "ready", points: times.map((t) => ({ t, netBuyAmountMillionWon: 100, netBuyQty: 0, buyAmountMillionWon: 200, sellAmountMillionWon: 100, programSharePct: 10 })) }),
        fetchForeignBrokerSeries: async (symbol): Promise<ForeignBrokerSeriesPage> => ({ symbol, period, state: "ready", points: times.map((t, i) => ({ t, foreignEstNetQty: 10 * (i + 1), top5ForeignNetQty: 5 })) }),
      },
    );
    ctl.setTarget({ symbol: "005930", period });
    await Promise.resolve();
    await Promise.resolve();
    return { ctl, bars, at };
  }

  test("분봉은 마지막 봉의 가격만 바뀌면 계산한 계열을 다시 쓰고, 새 봉이 붙으면 다시 계산한다", async () => {
    const config = program("eok");
    const p = await loaded("1m", config);
    const f = await loaded("1m", broker);
    const first = p.ctl.programSeriesFor(config);
    const firstBroker = f.ctl.foreignBrokerSeriesFor(broker);
    expect(first.cum).toHaveLength(2);
    p.bars[1] = p.at(1, 150);
    f.bars[1] = f.at(1, 150);
    expect(p.ctl.programSeriesFor(config)).toBe(first);
    expect(f.ctl.foreignBrokerSeriesFor(broker)).toBe(firstBroker);
    p.bars.push(p.at(2, 150));
    f.bars.push(f.at(2, 150));
    expect(p.ctl.programSeriesFor(config).cum).toHaveLength(3);
    expect(f.ctl.foreignBrokerSeriesFor(broker).cum).toHaveLength(3);
    p.ctl.dispose();
    f.ctl.dispose();
  });

  test("일봉 주 단위는 종가로 환산하므로 마지막 봉의 가격이 바뀌면 다시 계산한다", async () => {
    const config = program("shares");
    const { ctl, bars, at } = await loaded("D", config);
    const before = ctl.programSeriesFor(config).bar.at(-1)!.v;
    bars[1] = at(1, 200);
    expect(ctl.programSeriesFor(config).bar.at(-1)!.v).toBe(before / 2);
    ctl.dispose();
  });
});
