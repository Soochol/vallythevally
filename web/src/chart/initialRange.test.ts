import type { IRange } from "lightweight-charts";
import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import { InitialRange, initialRangeOf, MAX_FIRST_BARS, minuteBarsFitting, RIGHT_OFFSET, type RangeScale } from "./initialRange";
import { toChartTime } from "../lib/time";

const bars = (n: number): Bar[] => Array.from({ length: n }, (_, i) => ({ t: 1_700_000_000 + i * 86_400, o: 1, h: 1, l: 1, c: 1, v: 1 }));

function setup(n = 300) {
  const calls: string[] = [];
  let host = { width: 800, height: 400 };
  let range: IRange<number> | null = null;
  let onRange: (r: IRange<number> | null) => void = () => {};
  const scale: RangeScale = {
    timeToIndex: (t) => (n === 0 ? null : (Number(t) - Number(toChartTime(1_700_000_000))) / 86_400) as ReturnType<RangeScale["timeToIndex"]>,
    setVisibleLogicalRange: (r) => { range = r as IRange<number>; calls.push(`range ${r.from}..${r.to}`); onRange(range); },
    getVisibleLogicalRange: () => range,
    applyOptions: (o) => { calls.push(`lock ${String(o.lockVisibleTimeRangeOnResize)}`); },
    width: () => host.width,
  };
  const initial = new InitialRange(() => scale, () => host);
  onRange = (r) => initial.rangeChanged(r);
  return { initial, calls, resize: (w: number, h: number) => { host = { width: w, height: h }; initial.hostResized(); }, range: () => range };
}

describe("the first visible range", () => {
  test.each([
    ["desktop shows the last 130 bars and the right offset", { visibleBars: null, narrow: false, period: "D" as const }, { from: 170, to: 299 + RIGHT_OFFSET }],
    ["phone shows the last 90 bars", { visibleBars: null, narrow: true, period: "D" as const }, { from: 210, to: 299 + RIGHT_OFFSET }],
    ["a chosen visible bar count wins", { visibleBars: 50, narrow: true, period: "D" as const }, { from: 250, to: 299 + RIGHT_OFFSET }],
    ["yearly shows every bar", { visibleBars: null, narrow: false, period: "Y" as const }, { from: -0.5, to: 299.5 + 2 }],
  ])("%s", (_, input, expected) => {
    expect(initialRangeOf({ bars: bars(300), ...input }, 0, 299)).toEqual(expected);
  });

  test("a zero right offset puts the end bar on the right edge", () => {
    expect(initialRangeOf({ bars: bars(300), visibleBars: 50, narrow: false, period: "D", rightOffset: 0 }, 0, 299)).toEqual({ from: 250, to: 299 });
  });
});

const KST_NINE = Date.UTC(2026, 10, 2, 0, 0) / 1000;

const minuteDays = (days: number, perDay: number): Bar[] =>
  Array.from({ length: days * perDay }, (_, i) => ({ t: KST_NINE + Math.floor(i / perDay) * 86_400 + (i % perDay) * 60, o: 1, h: 1, l: 1, c: 1, v: 1 }));

const MINUTE_PERIODS: Period[] = ["1m", "3m", "5m", "10m", "15m", "30m", "60m"];

describe("the automatic minute range keeps bars readable and starts on a day boundary", () => {
  test("the right offset is paid out of the width so bars keep three pixels", () => {
    const input = { bars: minuteDays(3, 800), period: "1m" as const, visibleBars: null, narrow: false, plotWidth: 600 };
    const { from, to } = initialRangeOf(input, 0, 2399);
    expect(600 / (to - from)).toBeGreaterThanOrEqual(3 - 0.02);
    const jump = initialRangeOf({ ...input, rightOffset: 0 }, 0, 2399);
    expect(600 / (jump.to - jump.from)).toBeGreaterThanOrEqual(3);
  });

  test("a bar needs three pixels, capped at one first page", () => {
    expect(minuteBarsFitting(300)).toBe(100);
    expect(minuteBarsFitting(299)).toBe(99);
    expect(minuteBarsFitting(2)).toBe(1);
    expect(minuteBarsFitting(10_000)).toBe(MAX_FIRST_BARS);
  });

  test.each(MINUTE_PERIODS)("%s starts at the first bar of the earliest day inside the width", (period) => {
    const input = { bars: minuteDays(5, 100), period, visibleBars: null, narrow: false, plotWidth: 750 };
    expect(initialRangeOf(input, 0, 499)).toEqual({ from: 300 - 0.5, to: 499 + RIGHT_OFFSET });
  });

  test("the width alone decides the count, phone or desktop", () => {
    const input = { bars: minuteDays(3, 800), period: "1m" as const, visibleBars: null, plotWidth: 600 };
    expect(initialRangeOf({ ...input, narrow: true }, 0, 2399)).toEqual(initialRangeOf({ ...input, narrow: false }, 0, 2399));
  });

  test("when no day starts inside the width the last bars are cut at the width", () => {
    const input = { bars: minuteDays(3, 800), period: "1m" as const, visibleBars: null, narrow: false, plotWidth: 600 };
    expect(initialRangeOf(input, 0, 2399).from).toBe(2400 - 194);
  });

  test("every whole day inside the width is shown from its first bar", () => {
    const input = { bars: minuteDays(5, 100), period: "5m" as const, visibleBars: null, narrow: false, plotWidth: 1200 };
    expect(initialRangeOf(input, 0, 499).from).toBe(200 - 0.5);
  });

  test("fewer bars than the width show everything with room on the left", () => {
    const input = { bars: minuteDays(1, 100), period: "1m" as const, visibleBars: null, narrow: false, plotWidth: 600 };
    expect(initialRangeOf(input, 0, 99).from).toBe(100 - 194);
  });

  test("a history that fits the width whole is shown whole even when it starts mid-day", () => {
    const input = { bars: minuteDays(2, 100), period: "1m" as const, visibleBars: null, narrow: false, plotWidth: 660 };
    expect(initialRangeOf(input, 0, 199).from).toBe(200 - 214);
  });

  test("the logical index of the first bar is added to the day start", () => {
    const input = { bars: minuteDays(5, 100), period: "1m" as const, visibleBars: null, narrow: false, plotWidth: 750 };
    expect(initialRangeOf(input, 7, 506).from).toBe(307 - 0.5);
  });

  test("a weekend gap is one day boundary like any other", () => {
    const bars = minuteDays(4, 100).map((bar, i) => (i >= 200 ? { ...bar, t: bar.t + 2 * 86_400 } : bar));
    expect(initialRangeOf({ bars, period: "1m", visibleBars: null, narrow: false, plotWidth: 750 }, 0, 399).from).toBe(200 - 0.5);
  });

  test.each(MINUTE_PERIODS)("%s: a day boundary leaving under half the bars keeps the full count from the day before", (period) => {
    const input = { bars: minuteDays(3, 300).slice(0, 605), period, visibleBars: null, narrow: false, plotWidth: 750 };
    expect(initialRangeOf(input, 0, 604)).toEqual({ from: 605 - 244, to: 604 + RIGHT_OFFSET });
  });

  test("a day boundary leaving exactly half the bars still snaps", () => {
    const input = { bars: minuteDays(3, 300).slice(0, 722), period: "1m" as const, visibleBars: null, narrow: false, plotWidth: 750 };
    expect(initialRangeOf(input, 0, 721)).toEqual({ from: 600 - 0.5, to: 721 + RIGHT_OFFSET });
  });

  test("an unmeasured chart falls back to the bar count rules", () => {
    const input = { bars: minuteDays(5, 100), period: "1m" as const, visibleBars: null, narrow: false };
    expect(initialRangeOf(input, 0, 499).from).toBe(500 - 130);
  });

  test.each([
    ["a chosen bar count", { period: "1m" as const, visibleBars: 50 }, 150],
    ["daily bars", { period: "D" as const, visibleBars: null }, 70],
  ])("%s keeps counting bars", (_, chosen, from) => {
    const input = { bars: minuteDays(2, 100), narrow: false, plotWidth: 600, ...chosen };
    expect(initialRangeOf(input, 0, 199).from).toBe(from);
  });

  test("fitting reads the plot width from the chart", () => {
    const data = minuteDays(5, 100);
    const index = new Map(data.map((bar, i) => [Number(toChartTime(bar.t)), i]));
    const ranges: IRange<number>[] = [];
    const scale: RangeScale = {
      timeToIndex: (t) => (index.get(Number(t)) ?? null) as ReturnType<RangeScale["timeToIndex"]>,
      setVisibleLogicalRange: (r) => { ranges.push(r as IRange<number>); },
      getVisibleLogicalRange: () => null,
      applyOptions: () => {},
      width: () => 750,
    };
    new InitialRange(() => scale, () => ({ width: 900, height: 400 })).fit({ bars: data, period: "1m", visibleBars: null, narrow: false });
    expect(ranges).toEqual([{ from: 300 - 0.5, to: 499 + RIGHT_OFFSET }]);
  });
});

describe("holding the first range", () => {
  test("fitting locks the range against resizes and its own range change does not release it", () => {
    const { initial, calls } = setup();
    initial.fit({ bars: bars(300), period: "D", visibleBars: null, narrow: false });
    expect(calls).toEqual(["lock true", `range 170..${299 + RIGHT_OFFSET}`]);
    expect(initial.held).toBe(true);
  });

  test("a range drift under a thousandth keeps the hold, a real move releases and unlocks", () => {
    const { initial, calls } = setup();
    initial.fit({ bars: bars(300), period: "D", visibleBars: null, narrow: false });
    initial.rangeChanged({ from: 170.0005, to: 299 + RIGHT_OFFSET });
    expect(initial.held).toBe(true);
    initial.rangeChanged({ from: 160, to: 299 + RIGHT_OFFSET });
    expect(initial.held).toBe(false);
    expect(calls.at(-1)).toBe("lock false");
  });

  test("the host changing size releases, the same size keeps the hold", () => {
    const { initial, resize } = setup();
    initial.fit({ bars: bars(300), period: "D", visibleBars: null, narrow: false });
    resize(800, 400);
    expect(initial.held).toBe(true);
    resize(800, 380);
    expect(initial.held).toBe(false);
  });

  test("without bars there is nothing to hold", () => {
    const { initial, calls } = setup(0);
    initial.fit({ bars: [], period: "D", visibleBars: null, narrow: false });
    initial.release();
    expect([initial.held, calls]).toEqual([false, []]);
  });

  test("forgetting drops the hold without touching the chart", () => {
    const { initial, calls } = setup();
    initial.fit({ bars: bars(300), period: "D", visibleBars: null, narrow: false });
    initial.forget();
    expect([initial.held, calls.length]).toEqual([false, 2]);
  });

  function setupDeferred(initialRange: IRange<number> | null = null) {
    const calls: string[] = [];
    const host = { width: 800, height: 400 };
    const paints: (() => void)[] = [];
    let current = initialRange;
    const scale: RangeScale = {
      timeToIndex: (t) => (Number(t) - Number(toChartTime(1_700_000_000))) / 86_400 as ReturnType<RangeScale["timeToIndex"]>,
      setVisibleLogicalRange: (r) => { calls.push(`range ${r.from}..${r.to}`); },
      getVisibleLogicalRange: () => current,
      applyOptions: (o) => { calls.push(`lock ${String(o.lockVisibleTimeRangeOnResize)}`); },
      width: () => host.width,
    };
    const initial = new InitialRange(() => scale, () => host, (callback) => { paints.push(callback); });
    return { initial, calls, paints, setCurrent: (next: IRange<number> | null) => { current = next; } };
  }

  test("stale range changes before a deferred fit paints do not release the hold", () => {
    const { initial, calls, setCurrent } = setupDeferred({ from: -130, to: 7 });
    initial.fit({ bars: bars(2), period: "Y", visibleBars: null, narrow: false });
    initial.rangeChanged({ from: -130, to: 7 });
    expect(initial.held).toBe(true);
    expect(calls).toEqual(["lock true", "range -0.5..1.6"]);

    setCurrent({ from: -0.5, to: 1.6 });
    initial.rangeChanged({ from: -0.5, to: 1.6 });
    expect(initial.held).toBe(true);
    setCurrent({ from: 0.2, to: 2.3 });
    initial.rangeChanged({ from: 0.2, to: 2.3 });
    expect(initial.held).toBe(false);
    expect(calls.at(-1)).toBe("lock false");
  });

  test("refitting an already-matching range releases immediately on a same-frame user scroll", () => {
    const { initial, calls, setCurrent } = setupDeferred({ from: -0.5, to: 1.6 });
    initial.fit({ bars: bars(2), period: "Y", visibleBars: null, narrow: false });
    expect(calls).toEqual(["lock true"]);
    setCurrent({ from: -2.5, to: -0.4 });
    initial.rangeChanged({ from: -2.5, to: -0.4 });
    expect(initial.held).toBe(false);
    expect(calls.at(-1)).toBe("lock false");
  });

  test("refitting while an earlier fit is still pending re-applies the target range and stays pending", () => {
    const { initial, calls, paints, setCurrent } = setupDeferred({ from: -130, to: 7 });
    initial.fit({ bars: bars(2), period: "Y", visibleBars: null, narrow: false });
    setCurrent({ from: -0.5, to: 1.6 });
    initial.fit({ bars: bars(2), period: "Y", visibleBars: null, narrow: false });
    expect(initial.pending).toBe(true);
    expect(calls).toEqual(["lock true", "range -0.5..1.6", "lock true", "range -0.5..1.6"]);
    paints[1]!();
    expect(initial.pending).toBe(false);
  });

  test("after the deferred paint finishes, a shifted or diverged settled range releases and older paints are ignored", () => {
    const { initial, calls, paints, setCurrent } = setupDeferred({ from: -130, to: 7 });
    initial.fit({ bars: bars(2), period: "Y", visibleBars: null, narrow: false });
    initial.fit({ bars: bars(2), period: "Y", visibleBars: null, narrow: false });
    paints[0]!();
    initial.rangeChanged({ from: -130, to: 7 });
    expect(initial.held).toBe(true);

    setCurrent({ from: 0.2, to: 2.3 });
    paints[1]!();
    expect(initial.held).toBe(false);
    expect(calls.at(-1)).toBe("lock false");
  });
});

describe("refitting while the first range is held", () => {
  function setupLive(initialBars: Bar[]) {
    let data = initialBars;
    let plotWidth = 750;
    let current: IRange<number> | null = null;
    const paints: (() => void)[] = [];
    const placed: IRange<number>[] = [];
    const scale: RangeScale = {
      timeToIndex: (t) => {
        const index = data.findIndex((bar) => Number(toChartTime(bar.t)) === Number(t));
        return (index === -1 ? null : index) as ReturnType<RangeScale["timeToIndex"]>;
      },
      setVisibleLogicalRange: (r) => { current = r as IRange<number>; placed.push(current); },
      getVisibleLogicalRange: () => current,
      applyOptions: () => {},
      width: () => plotWidth,
    };
    const initial = new InitialRange(() => scale, () => ({ width: 900, height: 400 }), (callback) => { paints.push(callback); });
    const input = (visibleBars: number | null = null) => ({ bars: data, period: "1m" as const, visibleBars, narrow: false });
    return {
      initial,
      placed,
      paints,
      input,
      narrowPlot: (width: number) => { plotWidth = width; },
      setBars: (next: Bar[]) => { data = next; },
      moveRange: (range: IRange<number>) => { current = range; },
      current: () => current,
    };
  }

  const FIVE_DAYS = minuteDays(5, 100);

  test("after the plot narrows the held range stays where it was", () => {
    const { initial, placed, input, narrowPlot, paints } = setupLive(FIVE_DAYS);
    const first = initial.fit(input());
    paints[0]!();
    narrowPlot(700);
    expect(initial.refit(input())).toEqual(first);
    expect(placed).toEqual([first]);
    expect(initial.held).toBe(true);
  });

  test("after minute bars arrive the held range keeps its span and its distance from the last bar", () => {
    const { initial, input, setBars, paints } = setupLive(FIVE_DAYS.slice(0, 500));
    const first = initial.fit(input())!;
    paints[0]!();
    setBars(minuteDays(6, 100).slice(0, 530));
    expect(initial.refit(input())).toEqual({ from: first.from + 30, to: first.to + 30 });
    expect(initial.held).toBe(true);
  });

  test("changing the chosen visible bars computes the range again", () => {
    const { initial, input } = setupLive(FIVE_DAYS);
    initial.fit(input());
    expect(initial.refit(input(50))).toEqual({ from: 450, to: 499 + RIGHT_OFFSET });
  });

  test("a refit with nothing held fits from scratch", () => {
    const { initial, input, narrowPlot } = setupLive(FIVE_DAYS);
    narrowPlot(700);
    expect(initial.refit(input())).toEqual(initialRangeOf({ ...input(), plotWidth: 700 }, 0, 499));
    expect(initial.held).toBe(true);
  });

  test("older bars prepended before the deferred paint do not release the hold", () => {
    const { initial, input, setBars, moveRange, paints, current } = setupLive(FIVE_DAYS.slice(100));
    const first = initial.fit(input())!;
    setBars(FIVE_DAYS);
    moveRange({ from: first.from + 100, to: first.to + 100 });
    paints[0]!();
    expect(initial.held).toBe(true);
    initial.rangeChanged(current());
    expect(initial.held).toBe(true);
  });

  test("a range moved by the user after bars were prepended still releases", () => {
    const { initial, input, setBars, moveRange, paints } = setupLive(FIVE_DAYS.slice(100));
    const first = initial.fit(input())!;
    setBars(FIVE_DAYS);
    moveRange({ from: first.from + 100, to: first.to + 100 });
    paints[0]!();
    initial.rangeChanged({ from: first.from + 90, to: first.to + 90 });
    expect(initial.held).toBe(false);
  });
});

describe("quarter and yearly right margin rules", () => {
  test.each(["Q", "Y"] as const)("%s automatic whole-history range keeps max 2.5 bars regardless of configured rightOffset", (period) => {
    for (const rightOffset of [0, 6, 24, 40]) {
      expect(initialRangeOf({ bars: bars(300), period, visibleBars: null, narrow: false, rightOffset }, 0, 299))
        .toEqual({ from: -0.5, to: 299.5 + 2 });
      expect(initialRangeOf({ bars: bars(10), period, visibleBars: null, narrow: false, rightOffset }, 0, 9))
        .toEqual({ from: -0.5, to: 9.5 + 0.5 });
    }
  });

  test.each(["Q", "Y"] as const)("%s with explicit visibleBars applies configured rightOffset", (period) => {
    expect(initialRangeOf({ bars: bars(40), period, visibleBars: 20, narrow: false, rightOffset: 24 }, 0, 39))
      .toEqual({ from: 20, to: 39 + 24 });
    expect(initialRangeOf({ bars: bars(40), period, visibleBars: 20, narrow: false, rightOffset: 0 }, 0, 39))
      .toEqual({ from: 20, to: 39 });
  });

  test.each(["Q", "Y"] as const)("%s automatic whole-history range with flushRight ends at endIndex", (period) => {
    expect(initialRangeOf({ bars: bars(30), period, visibleBars: null, narrow: false, rightOffset: 24, flushRight: true }, 0, 29))
      .toEqual({ from: -0.5, to: 29 });
  });

  test("flushRight overrides rightOffset on non-whole-history periods too", () => {
    expect(initialRangeOf({ bars: bars(300), period: "D", visibleBars: 50, narrow: false, rightOffset: 24, flushRight: true }, 0, 299))
      .toEqual({ from: 250, to: 299 });
  });
});
