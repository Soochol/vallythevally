import type { Coordinate, IRange, Logical, Time } from "lightweight-charts";
import { expect, test } from "vitest";
import { fromScreen, timelineOf, toScreen } from "./drawings/anchor";
import { InitialRange } from "./initialRange";
import { chartTimeProjection, PendingScroll, preserveInitialOrTimeRange, preserveTimeRange, type ChartTimeScale } from "./timeAxis";
import { toChartTime } from "../lib/time";

const year = (n: number) => Date.UTC(n, 0, 1) / 1000 - 32400;
const logical = (value: number): value is Logical => Number.isFinite(value);
function range(from: number, to: number) {
  if (!logical(from) || !logical(to)) throw new Error("잘못된 범위");
  return { from, to };
}
function scaleOf(initial: number[], deferred = false) {
  let times = initial;
  let queued: number | null = null;
  const afterPaint: (() => void)[] = [];
  let offset = 2;
  let width = 1000;
  const spacing = 100;
  const visible = () => range(times.length - 1 + offset - width / spacing + 1, times.length - 1 + offset);
  const scale: ChartTimeScale = {
    logicalToCoordinate: (i) => {
      const x = width - 1 + (i - visible().to) * spacing;
      const valid = (n: number): n is Coordinate => Number.isFinite(n);
      return valid(x) ? x : null;
    },
    coordinateToTime: (x) => {
      const index = Math.round(visible().to + (x - width + 1) / spacing);
      const t = times[index];
      return t === undefined ? null : toChartTime(t);
    },
    timeToIndex: (time: Time, nearest) => {
      if (typeof time !== "number") return null;
      let i = times.findIndex((t) => toChartTime(t) >= time);
      if (i < 0 && nearest) i = times.length - 1;
      const valid = (n: number): n is NonNullable<ReturnType<ChartTimeScale["timeToIndex"]>> => Number.isInteger(n) && n >= 0 && n < times.length;
      return valid(i) && (nearest || toChartTime(times[i]!) === time) ? i : null;
    },
    getVisibleLogicalRange: visible,
    scrollPosition: () => offset,
    scrollToPosition: (next) => { if (deferred) queued = next; else offset = next; },
  };
  return { scale, spacing, width: () => width, afterNextPaint: (callback: () => void) => { afterPaint.push(callback); }, jump: (next: number) => { offset = next; }, paint: () => { if (queued !== null) offset = queued; queued = null; afterPaint.splice(0).forEach((callback) => callback()); }, change: (next: number[], nextWidth = width) => { times = next; width = nextWidth; } };
}

test("전역 금융 시각과 가격·미래 시각을 양방향으로 변환한다", () => {
  const f = scaleOf([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year));
  const projection = chartTimeProjection(f.scale, "Y");
  expect(projection.toLogical(year(2024))).toBe(5);
  expect(projection.toTime(0)).toBe(year(2015));
  expect(projection.toLogical(year(2028))).toBe(9);
  expect(projection.toTime(9)).toBe(year(2028));
  const timeline = timelineOf([2021, 2022, 2023, 2024, 2025, 2026].map((n) => ({ t: year(n), o: 1, h: 2, l: 1, c: 2, v: 100 })), "Y");
  const frame = { timeline, axes: { time: { projection, barSpacing: f.spacing, coordinateOf: (i: number) => logical(i) ? f.scale.logicalToCoordinate(i) : null, indexAt: (x: number) => Math.round(f.scale.getVisibleLogicalRange()!.to + (x - f.width() + 1) / f.spacing) }, price: { toY: (p: number) => p, toPrice: (y: number) => y } } };
  for (const t of [year(2015) + 365 * 86400 / 4, year(2024), year(2028)]) {
    const point = { t, price: 150 };
    const screen = toScreen(frame, point);
    expect(screen).not.toBeNull();
    expect(screen && fromScreen(frame, screen)).toEqual(point);
  }
  expect(projection.toLogical(year(2014))).toBe(-1);
  expect(projection.toLogical(year(2010) + 365 * 86400 / 2)).toBeCloseTo(-5 + 182.5 / 365, 12);
  expect(projection.toTime(-1)).toBe(year(2014));
  expect(projection.toTime(-0.5)).toBe(year(2014) + 365 * 86400 / 2);
});

test("과거 봉이 기존 금융 시각을 채우거나 금융 시각이 사라져도 줌과 실제 시각의 오른쪽 위치를 보존한다", () => {
  const f = scaleOf([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year));
  const distance = () => {
    const index = chartTimeProjection(f.scale, "Y").toLogical(year(2024));
    if (index === null || !logical(index)) throw new Error("기준 시각 없음");
    return f.width() - f.scale.logicalToCoordinate(index)!;
  };
  const before = distance();
  preserveTimeRange(f.scale, "Y", new PendingScroll(f.afterNextPaint), () => f.change([2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map(year), 1018));
  expect(distance()).toBeCloseTo(before, 8);
  preserveTimeRange(f.scale, "Y", new PendingScroll(f.afterNextPaint), () => f.change([2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map(year), 1000));
  expect(distance()).toBeCloseTo(before, 8);
});

test("아직 paint되지 않은 위치 명령이 있으면 그 위치를 기준으로 보정한다", () => {
  const f = scaleOf([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year), true);
  const scroll = new PendingScroll(f.afterNextPaint);
  scroll.scrollTo(f.scale, scroll.position(f.scale) - 1.2);
  preserveTimeRange(f.scale, "Y", scroll, () => f.change([2013, 2014, 2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year)));
  f.paint();
  expect(f.scale.scrollPosition()).toBeCloseTo(0.8, 8);
});

test("한 프레임에 위치 명령이 두 번 와도 이동이 쌓이고 paint 뒤에는 실제 위치를 쓴다", () => {
  const f = scaleOf([2015, 2016, 2021].map(year), true);
  const scroll = new PendingScroll(f.afterNextPaint);
  scroll.scrollTo(f.scale, scroll.position(f.scale) + 1);
  scroll.scrollTo(f.scale, scroll.position(f.scale) + 1);
  f.paint();
  expect(f.scale.scrollPosition()).toBe(4);
  expect(scroll.position(f.scale)).toBe(4);
});

test("paint로 적용된 예약은 다른 경로로 위치가 예약 전 값에 정확히 돌아와도 쓰이지 않는다", () => {
  const f = scaleOf([2015, 2016, 2021].map(year), true);
  const scroll = new PendingScroll(f.afterNextPaint);
  const start = f.scale.scrollPosition();
  scroll.scrollTo(f.scale, scroll.position(f.scale) + 3);
  f.paint();
  expect(f.scale.scrollPosition()).toBe(start + 3);
  f.jump(start);
  expect(scroll.position(f.scale)).toBe(start);
  scroll.scrollTo(f.scale, scroll.position(f.scale) + 1);
  f.paint();
  expect(f.scale.scrollPosition()).toBe(start + 1);
});

test("paint 전에 새로 예약한 명령은 이전 예약의 paint 뒤 정리에 지워지지 않는다", () => {
  const f = scaleOf([2015, 2016, 2021].map(year), true);
  const scroll = new PendingScroll(f.afterNextPaint);
  const start = f.scale.scrollPosition();
  scroll.scrollTo(f.scale, start + 1);
  scroll.scrollTo(f.scale, scroll.position(f.scale) + 1);
  expect(scroll.position(f.scale)).toBe(start + 2);
  f.paint();
  expect(scroll.position(f.scale)).toBe(start + 2);
});

test("preserveTimeRange가 예약한 보정만 있으면 사용자 이동량은 0이다", () => {
  const f = scaleOf([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year), true);
  const scroll = new PendingScroll(f.afterNextPaint);
  preserveTimeRange(f.scale, "Y", scroll, () => f.change([2013, 2014, 2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year)));
  expect(scroll.unpaintedUserShift).toBe(0);
});

test("사용자 이동 뒤 프로그램 보정이 와도 사용자 이동량은 그대로이고 paint 뒤에는 비워진다", () => {
  const f = scaleOf([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year), true);
  const scroll = new PendingScroll(f.afterNextPaint);
  const start = f.scale.scrollPosition();
  scroll.scrollByUser(f.scale, -1.2);
  scroll.scrollByUser(f.scale, -0.5);
  expect(scroll.unpaintedUserShift).toBeCloseTo(-1.7, 8);
  expect(scroll.position(f.scale)).toBeCloseTo(start - 1.7, 8);
  preserveTimeRange(f.scale, "Y", scroll, () => f.change([2013, 2014, 2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year)));
  expect(scroll.unpaintedUserShift).toBeCloseTo(-1.7, 8);
  f.paint();
  expect(scroll.unpaintedUserShift).toBe(0);
});

test("변경 중에 라이브러리가 오른쪽 오프셋을 동기로 바꿔도 예약이 없으면 그 변화를 흡수한다", () => {
  const f = scaleOf([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year), true);
  const scroll = new PendingScroll(f.afterNextPaint);
  preserveTimeRange(f.scale, "Y", scroll, () => { f.change([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026, 2027, 2028].map(year)); f.jump(f.scale.scrollPosition() - 2); });
  f.paint();
  const index = chartTimeProjection(f.scale, "Y").toLogical(year(2028))!;
  expect(f.scale.scrollPosition()).toBeCloseTo(0, 8);
  expect(f.scale.getVisibleLogicalRange()!.to - index).toBeCloseTo(0, 8);
});

test("변경 중에 라이브러리가 오른쪽 오프셋을 동기로 바꿔도 예약이 있으면 변화와 예약을 둘 다 반영한다", () => {
  const f = scaleOf([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026].map(year), true);
  const scroll = new PendingScroll(f.afterNextPaint);
  scroll.scrollTo(f.scale, scroll.position(f.scale) - 1.2);
  preserveTimeRange(f.scale, "Y", scroll, () => { f.change([2015, 2016, 2021, 2022, 2023, 2024, 2025, 2026, 2027, 2028].map(year)); f.jump(f.scale.scrollPosition() - 2); });
  f.paint();
  const index = chartTimeProjection(f.scale, "Y").toLogical(year(2028))!;
  expect(f.scale.scrollPosition()).toBeCloseTo(-1.2, 8);
  expect(f.scale.getVisibleLogicalRange()!.to - index).toBeCloseTo(-1.2, 8);
});

test("분봉 차트에서 야간·주말 갭을 넘는 미래 시각을 반복 추가·제거해도 주 봉 앵커로 위치가 이동하지 않는다", () => {
  const fridayClose = Date.parse("2026-11-06T19:55:00+09:00") / 1000;
  const mainTimes = Array.from({ length: 40 }, (_, i) => fridayClose - (39 - i) * 60);
  const bars = mainTimes.map((t) => ({ t }));
  const mondayOpen = Date.parse("2026-11-09T08:00:00+09:00") / 1000;
  const futureTimes = [
    ...Array.from({ length: 4 }, (_, i) => fridayClose + (i + 1) * 60),
    ...Array.from({ length: 21 }, (_, i) => mondayOpen + i * 60),
  ];
  const f = scaleOf(mainTimes, true);
  const scroll = new PendingScroll(f.afterNextPaint);
  const lastMain = mainTimes[mainTimes.length - 1]!;
  const lastMainX = () => {
    const idx = f.scale.timeToIndex(toChartTime(lastMain), false);
    if (idx === null || !logical(idx)) throw new Error("마지막 주 봉 인덱스 없음");
    return f.scale.logicalToCoordinate(idx);
  };
  const initialRange = f.scale.getVisibleLogicalRange()!;
  const initialX = lastMainX();

  for (let cycle = 0; cycle < 5; cycle++) {
    preserveTimeRange(f.scale, "1m", scroll, () => f.change([...mainTimes, ...futureTimes]), bars);
    f.paint();
    expect(f.scale.getVisibleLogicalRange()).toEqual(initialRange);
    expect(lastMainX()).toBeCloseTo(initialX!, 8);

    preserveTimeRange(f.scale, "1m", scroll, () => f.change(mainTimes), bars);
    f.paint();
    expect(f.scale.getVisibleLogicalRange()).toEqual(initialRange);
    expect(lastMainX()).toBeCloseTo(initialX!, 8);
  }
});

test("시간축 변화가 없고 미적용 이동도 없으면 scrollToPosition을 호출하지 않는다", () => {
  const base = Date.parse("2026-11-09T10:00:00+09:00") / 1000;
  const mainTimes = Array.from({ length: 20 }, (_, i) => base + i * 60);
  const f = scaleOf(mainTimes, true);
  let calls = 0;
  const rawScroll = f.scale.scrollToPosition;
  f.scale.scrollToPosition = (next, animated) => {
    calls++;
    rawScroll(next, animated);
  };
  const scroll = new PendingScroll(f.afterNextPaint);
  preserveTimeRange(f.scale, "1m", scroll, () => {}, mainTimes.map((t) => ({ t })));
  expect(calls).toBe(0);
});

test("첫 그리기 전에 일목 미래 시각이 추가돼도 초기 범위가 유지되면 오른쪽 오프셋이 밀리지 않는다", () => {
  const day = 86_400;
  const start = Date.parse("2024-01-01T00:00:00+09:00") / 1000;
  const mainTimes = Array.from({ length: 260 }, (_, i) => start + i * day);
  const futureTimes = Array.from({ length: 26 }, (_, i) => start + (260 + i) * day);
  const bars = mainTimes.map((t) => ({ t, o: 50_000, h: 50_100, l: 49_900, c: 50_000, v: 1_000 }));

  let times = mainTimes;
  let offset = 6;
  let spacing = 6;
  const width = 790;
  const queue: ({ kind: "range"; value: IRange<number> } | { kind: "offset"; value: number })[] = [];
  const afterPaint: (() => void)[] = [];
  const visible = () => range(times.length - 1 + offset - width / spacing, times.length - 1 + offset);
  const scale: ChartTimeScale & {
    setVisibleLogicalRange(r: IRange<number>): void;
    applyOptions(): void;
    width(): number;
  } = {
    logicalToCoordinate: (i) => {
      const x = width - 1 + (i - visible().to) * spacing;
      const valid = (n: number): n is Coordinate => Number.isFinite(n);
      return valid(x) ? x : null;
    },
    coordinateToTime: (x) => {
      const index = Math.round(visible().to + (x - width + 1) / spacing);
      const t = times[index];
      return t === undefined ? null : toChartTime(t);
    },
    timeToIndex: (time: Time, nearest) => {
      if (typeof time !== "number") return null;
      let i = times.findIndex((t) => toChartTime(t) >= time);
      if (i < 0 && nearest) i = times.length - 1;
      const valid = (n: number): n is NonNullable<ReturnType<ChartTimeScale["timeToIndex"]>> => Number.isInteger(n) && n >= 0 && n < times.length;
      return valid(i) && (nearest || toChartTime(times[i]!) === time) ? i : null;
    },
    getVisibleLogicalRange: visible,
    scrollPosition: () => offset,
    scrollToPosition: (next) => { queue.push({ kind: "offset", value: next }); },
    setVisibleLogicalRange: (next) => { queue.push({ kind: "range", value: next }); },
    applyOptions: () => {},
    width: () => width,
  };
  const paint = () => {
    for (const op of queue.splice(0)) {
      if (op.kind === "range") {
        const span = op.value.to - op.value.from;
        spacing = width / span;
        offset = op.value.to - (times.length - 1);
      } else {
        offset = op.value;
      }
    }
    afterPaint.splice(0).forEach((cb) => cb());
  };

  const initialRange = new InitialRange(() => scale, () => ({ width, height: 600 }), (cb) => afterPaint.push(cb));
  const scroll = new PendingScroll((cb) => afterPaint.push(cb));
  let rightOffset = 30;
  const fit = () => initialRange.fit({ bars, period: "D", visibleBars: 60, narrow: false, rightOffset });

  fit();
  expect(initialRange.held).toBe(true);
  expect(initialRange.pending).toBe(true);

  preserveInitialOrTimeRange(
    scale,
    "D",
    scroll,
    () => { times = [...mainTimes, ...futureTimes]; },
    bars,
    initialRange.pending ? fit : null,
  );
  paint();

  expect(initialRange.held).toBe(true);
  expect(initialRange.pending).toBe(false);
  expect(scale.getVisibleLogicalRange()!.from).toBeCloseTo(200, 6);
  expect(scale.getVisibleLogicalRange()!.to).toBeCloseTo(289, 6);

  rightOffset = 6;
  times = mainTimes;
  fit();
  paint();
  expect(initialRange.held).toBe(true);
  expect(initialRange.pending).toBe(false);
  expect(scale.getVisibleLogicalRange()!.from).toBeCloseTo(200, 6);
  expect(scale.getVisibleLogicalRange()!.to).toBeCloseTo(265, 6);

  rightOffset = 30;
  preserveInitialOrTimeRange(
    scale,
    "D",
    scroll,
    () => { times = [...mainTimes, ...futureTimes]; },
    bars,
    initialRange.pending ? fit : null,
  );
  paint();
  expect(scale.getVisibleLogicalRange()!.from).toBeCloseTo(200, 6);
  expect(scale.getVisibleLogicalRange()!.to).toBeCloseTo(265, 6);

  times = mainTimes;
  rightOffset = 30;
  fit();
  scroll.scrollByUser(scale, -3);
  preserveInitialOrTimeRange(
    scale,
    "D",
    scroll,
    () => { times = [...mainTimes, ...futureTimes]; },
    bars,
    initialRange.pending ? fit : null,
  );
  paint();
  expect(scale.getVisibleLogicalRange()!.from).toBeCloseTo(197, 6);
  expect(scale.getVisibleLogicalRange()!.to).toBeCloseTo(286, 6);

  initialRange.release();
  const scrolled = scale.getVisibleLogicalRange()!;
  preserveInitialOrTimeRange(
    scale,
    "D",
    scroll,
    () => { times = mainTimes; },
    bars,
    initialRange.pending ? fit : null,
  );
  paint();
  expect(scale.getVisibleLogicalRange()!.from).toBeCloseTo(scrolled.from, 6);
  expect(scale.getVisibleLogicalRange()!.to).toBeCloseTo(scrolled.to, 6);
});
