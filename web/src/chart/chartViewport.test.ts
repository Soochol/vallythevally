import type { Coordinate, IRange, Logical, Time } from "lightweight-charts";
import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import { toChartTime } from "../lib/time";
import { ChartViewport, type ChartViewportHost } from "./chartViewport";

const DAY = 86_400;
const START = Date.parse("2024-01-01T00:00:00+09:00") / 1000;
const BARS = 260;
const timesOf = (from: number, count: number) => Array.from({ length: count }, (_, i) => START + (from + i) * DAY);
const barsOf = (times: readonly number[]): Bar[] => times.map((t) => ({ t, o: 50_000, h: 50_100, l: 49_900, c: 50_000, v: 1_000 }));
const finite = <T extends number>(n: number): n is T => Number.isFinite(n);

function logicalRange(from: number, to: number): { from: Logical; to: Logical } {
  if (!finite<Logical>(from) || !finite<Logical>(to)) throw new Error("잘못된 범위");
  return { from, to };
}

function stage(overrides: Partial<ChartViewportHost> = {}) {
  let times = timesOf(0, BARS);
  let bars = barsOf(times);
  let offset = 6;
  let spacing = 6;
  let size = { width: 790, height: 600 };
  let rightOffset = 30;
  let visibleBars = 60;
  let endsShown = 0;
  const width = 790;
  const queue: ({ kind: "range"; value: IRange<number> } | { kind: "offset"; value: number })[] = [];
  const afterPaint: (() => void)[] = [];
  const visible = () => logicalRange(times.length - 1 + offset - width / spacing, times.length - 1 + offset);
  const scale: ReturnType<ChartViewportHost["scale"]> = {
    logicalToCoordinate: (i) => {
      const x = width - 1 + (i - visible().to) * spacing;
      return finite<Coordinate>(x) ? x : null;
    },
    coordinateToTime: (x) => {
      const t = times[Math.round(visible().to + (x - width + 1) / spacing)];
      return t === undefined ? null : toChartTime(t);
    },
    timeToIndex: (time: Time, nearest) => {
      if (typeof time !== "number") return null;
      let i = times.findIndex((t) => toChartTime(t) >= time);
      if (i < 0 && nearest) i = times.length - 1;
      const valid = (n: number): n is NonNullable<ReturnType<typeof scale.timeToIndex>> => n >= 0 && n < times.length;
      return valid(i) && (nearest || toChartTime(times[i]!) === time) ? i : null;
    },
    getVisibleLogicalRange: visible,
    scrollPosition: () => offset,
    scrollToPosition: (next) => { queue.push({ kind: "offset", value: next }); },
    setVisibleLogicalRange: (next) => { queue.push({ kind: "range", value: next }); },
    applyOptions: () => {},
    width: () => width,
  };
  const viewport = new ChartViewport({
    scale: () => scale,
    size: () => size,
    bars: () => bars,
    period: () => "D",
    visibleBars: () => visibleBars,
    narrow: () => false,
    rightOffset: () => rightOffset,
    endShown: () => { endsShown++; },
    afterNextPaint: (callback) => { afterPaint.push(callback); },
    ...overrides,
  });
  const setVisible = (range: IRange<number>) => {
    spacing = width / (range.to - range.from);
    offset = range.to - (times.length - 1);
  };
  return {
    viewport,
    paint: () => {
      for (const op of queue.splice(0)) {
        if (op.kind === "range") setVisible(op.value);
        else offset = op.value;
      }
      afterPaint.splice(0).forEach((callback) => callback());
    },
    userMoves: (range: IRange<number>) => {
      setVisible(range);
      return viewport.rangeChanged();
    },
    axisTimes: (next: readonly number[]) => { times = [...next]; },
    load: (next: readonly number[]) => {
      times = [...next];
      bars = barsOf(next);
    },
    resize: (next: { width: number; height: number }) => {
      size = next;
      viewport.hostResized();
    },
    setRightOffset: (next: number) => { rightOffset = next; },
    setVisibleBars: (next: number) => { visibleBars = next; },
    shown: visible,
    endsShown: () => endsShown,
  };
}

function expectShown(s: ReturnType<typeof stage>, from: number, to: number): void {
  expect(s.shown().from).toBeCloseTo(from, 6);
  expect(s.shown().to).toBeCloseTo(to, 6);
}

describe("첫 맞춤", () => {
  const main = timesOf(0, BARS);
  const withFuture = timesOf(0, BARS + 26);

  test("그려지기 전에 일목 미래 시각이 추가돼도 맞춘 범위를 지킨다", () => {
    const s = stage();
    s.viewport.showLatest();
    s.viewport.keep(() => s.axisTimes(withFuture));
    s.paint();
    expectShown(s, 200, 289);
  });

  test("그려진 뒤 일목 미래 시각이 추가되고 오른쪽 여백이 바뀌어도 맞춘 범위를 지킨다", () => {
    const s = stage();
    s.setRightOffset(6);
    s.viewport.showLatest();
    s.paint();
    s.setRightOffset(30);
    s.viewport.keep(() => s.axisTimes(withFuture));
    s.paint();
    expectShown(s, 200, 265);
    s.viewport.keep(() => s.axisTimes(main));
    s.paint();
    expectShown(s, 200, 265);
  });

  test("아직 그려지지 않은 사용자 이동을 함께 지킨다", () => {
    const s = stage();
    s.viewport.showLatest();
    s.paint();
    s.viewport.scrollByUser(-3);
    s.viewport.keep(() => s.axisTimes(withFuture));
    s.paint();
    expectShown(s, 197, 286);
  });

  test("사용자가 옮긴 뒤에는 옮긴 자리를 지킨다", () => {
    const s = stage();
    s.viewport.showLatest();
    s.paint();
    s.userMoves({ from: 100, to: 160 });
    s.viewport.keep(() => s.axisTimes(withFuture));
    s.paint();
    expectShown(s, 100, 160);
  });

  test("앞에 봉이 붙으면 같은 봉을 계속 보인다", () => {
    const s = stage();
    s.viewport.showLatest();
    s.paint();
    s.viewport.keep(() => s.load(timesOf(-40, BARS + 40)));
    s.paint();
    expectShown(s, 240, 329);
  });

  test("마지막 봉이 바뀌면 끝을 따라가지 않고 보던 시각을 지킨다", () => {
    const s = stage();
    s.viewport.showEndingAt(main[200]!);
    s.paint();
    expectShown(s, 141, 200);
    s.load(timesOf(0, 201));
    s.viewport.showLatest();
    s.paint();
    const before = s.shown();
    s.viewport.keep(() => s.load(main));
    s.paint();
    expectShown(s, before.from, before.to);
  });
});

describe("끝 봉에 맞추기", () => {
  const main = timesOf(0, BARS);

  test("다시 맞춰도 같은 끝 봉을 지킨다", () => {
    const s = stage();
    s.viewport.showEndingAt(main[100]!);
    s.paint();
    s.viewport.refit();
    s.paint();
    expectShown(s, 41, 100);
    expect(s.endsShown()).toBe(1);
  });

  test("사용자가 옮긴 뒤 봉 수를 바꾸면 옛 끝 봉이 아니라 최신에 맞춘다", () => {
    const s = stage();
    s.viewport.showEndingAt(main[100]!);
    s.paint();
    s.userMoves({ from: 50, to: 65 });
    s.setVisibleBars(20);
    s.viewport.refit();
    s.paint();
    expectShown(s, BARS - 20, BARS - 1 + 30);
  });

  test("크기가 없으면 기다렸다가 크기가 생긴 뒤 맞춘다", () => {
    const s = stage();
    s.resize({ width: 0, height: 0 });
    s.viewport.showEndingAt(main[100]!);
    expect(s.viewport.waitsForSize).toBe(true);
    s.resize({ width: 790, height: 600 });
    s.paint();
    s.paint();
    expect(s.viewport.waitsForSize).toBe(false);
    expectShown(s, 41, 100);
  });

  test("기다리는 동안 다른 구간을 보이면 기다리던 끝 봉은 버린다", () => {
    const s = stage();
    s.resize({ width: 0, height: 0 });
    s.viewport.showEndingAt(main[100]!);
    s.viewport.showRange({ from: 10, to: 30 });
    s.resize({ width: 790, height: 600 });
    s.paint();
    s.paint();
    expectShown(s, 10, 30);
  });
});

describe("다시 받기와 범위 알림", () => {
  test("최신을 보던 화면은 새 봉이 와도 최신을 보인다", () => {
    const s = stage();
    s.viewport.showLatest();
    s.paint();
    s.userMoves({ from: 190, to: 262 });
    s.viewport.reload(() => s.load(timesOf(0, BARS + 5)));
    s.paint();
    expectShown(s, 195, 267);
  });

  test("과거를 보던 화면은 다시 받아도 보던 시각을 지킨다", () => {
    const s = stage();
    s.viewport.showLatest();
    s.paint();
    s.userMoves({ from: 100, to: 160 });
    s.viewport.reload(() => s.load(timesOf(0, BARS + 5)));
    s.paint();
    expectShown(s, 100, 160);
  });

  test("자료를 바꾸는 동안 온 범위 변경은 스스로 만든 것으로 알린다", () => {
    const s = stage();
    let seen: unknown = null;
    s.viewport.silently(() => {
      s.viewport.silently(() => {});
      seen = s.viewport.rangeChanged();
    });
    expect(seen).toBe("own");
    expect(s.viewport.rangeChanged()).toEqual(s.shown());
  });
});

describe("오른쪽 여백 다시 맞추기", () => {
  const main = timesOf(0, BARS);

  test("최신을 보는 중에는 0봉 여백에서도 refitRightOffset이 새 여백을 즉시 반영한다", () => {
    const s = stage();
    s.setRightOffset(0);
    s.viewport.showLatest();
    s.paint();
    expectShown(s, BARS - 60, BARS - 1);

    s.setRightOffset(12);
    s.viewport.refitRightOffset();
    s.paint();
    expectShown(s, BARS - 60, BARS - 1 + 12);

    s.userMoves({ from: BARS - 40, to: BARS - 1 - 0.0005 });
    s.setRightOffset(24);
    s.viewport.refitRightOffset();
    s.paint();
    expectShown(s, BARS - 60, BARS - 1 + 24);
  });

  test("왼쪽으로 스크롤해 과거를 보는 중에는 refitRightOffset이 범위를 옮기지 않고 최신 복귀 시 새 여백을 쓴다", () => {
    const s = stage();
    s.setRightOffset(6);
    s.viewport.showLatest();
    s.paint();
    s.userMoves({ from: 100, to: 160 });

    s.setRightOffset(24);
    s.viewport.refitRightOffset();
    s.paint();
    expectShown(s, 100, 160);

    s.viewport.showLatest();
    s.paint();
    expectShown(s, BARS - 60, BARS - 1 + 24);
  });

  test("과거 날짜 이동(showEndingAt) 중에는 refitRightOffset이 범위를 옮기지 않고 최신 복귀 시 새 여백을 쓴다", () => {
    const s = stage();
    s.setRightOffset(6);
    s.viewport.showEndingAt(main[100]!);
    s.paint();
    expectShown(s, 41, 100);

    s.setRightOffset(24);
    s.viewport.refitRightOffset();
    s.paint();
    expectShown(s, 41, 100);

    s.viewport.showLatest();
    s.paint();
    expectShown(s, BARS - 60, BARS - 1 + 24);
  });
});
