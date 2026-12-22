import { describe, expect, it, test } from "vitest";
import {
  clampLabelX,
  computeFoldedTimeTicks,
  computeTimeDomain,
  computeTimeScale,
  computeTimeTicks,
  EXTENDED_END,
  EXTENDED_START,
  FOLD_WIDTH,
  formatMinuteClock,
  formatWrappedMinuteClock,
  FUTURES_DAY_END,
  FUTURES_DAY_START,
  FUTURES_NIGHT_END,
  FUTURES_NIGHT_START,
  FUTURES_STATUS_BOUNDARIES_KST,
  overlapsFoldMark,
  REGULAR_END,
  REGULAR_START,
  TIME_LABEL_WIDTH,
  timeLabelsOverlap,
} from "./intradayTimeAxis";

const REGULAR = { min: REGULAR_START, max: REGULAR_END } as const;
const minuteOf = (hour: number, minute: number) => hour * 60 + minute;

test("시간축은 기본 범위와 실제 자료 범위의 합집합을 써 수능일 연장 시간도 담는다", () => {
  expect(computeTimeDomain([540, 600, 930])).toEqual({ min: REGULAR_START, max: REGULAR_END });
  expect(computeTimeDomain([600, 990])).toEqual({ min: REGULAR_START, max: 990 });
  expect(computeTimeDomain([540, 930], { min: FUTURES_DAY_START, max: FUTURES_DAY_END })).toEqual({
    min: FUTURES_DAY_START,
    max: FUTURES_DAY_END,
  });
});

test("선물 주간 시간축(08:45~15:45)은 08:45·12:00·15:45를 기준 눈금으로 둔다", () => {
  const domain = { min: FUTURES_DAY_START, max: FUTURES_DAY_END };
  const ticks = computeTimeTicks(domain, 0, 640, 640);
  const labels = ticks.map((tick) => formatMinuteClock(tick.minute));
  expect(labels[0]).toBe("08:45");
  expect(labels).toContain("12:00");
  expect(labels.at(-1)).toBe("15:45");
});

test("확장 시간축(08:00~20:00)은 08:00·14:00·20:00을 기준 눈금으로 두고 모든 폭에서 라벨이 겹치지 않는다", () => {
  const domain = { min: EXTENDED_START, max: EXTENDED_END };
  expect(computeTimeDomain([minuteOf(8, 5), minuteOf(16, 0)], domain)).toEqual({
    min: EXTENDED_START,
    max: EXTENDED_END,
  });
  for (const width of WIDTHS) {
    const plotLeft = width >= 420 ? PLOT_LEFT : 6;
    const plotWidth = width - plotLeft - RIGHT_RESERVE;
    const ticks = computeTimeTicks(domain, plotLeft, plotWidth, width, [EXTENDED_START, 14 * 60, EXTENDED_END]);
    const labels = ticks.map((tick) => formatMinuteClock(tick.minute));
    expect(labels[0]).toBe("08:00");
    expect(labels).toContain("14:00");
    expect(labels.at(-1)).toBe("20:00");
    for (let i = 1; i < ticks.length; i++) {
      expect(timeLabelsOverlap(ticks[i - 1]!.labelX, ticks[i]!.labelX)).toBe(false);
    }
  }
});

const PLOT_LEFT = 46;
const RIGHT_RESERVE = 62;

function ticksFor(domain: { min: number; max: number }, canvasWidth: number, plotLeft = PLOT_LEFT) {
  const plotWidth = canvasWidth - plotLeft - RIGHT_RESERVE;
  return computeTimeTicks(domain, plotLeft, plotWidth, canvasWidth);
}

const WIDTHS = [280, 320, 360, 420, 520, 720, 1000] as const;
const DOMAINS = [
  { name: "정규", domain: { min: REGULAR_START, max: REGULAR_END } },
  { name: "수능일", domain: { min: REGULAR_START, max: 990 } },
] as const;

for (const width of WIDTHS) {
  for (const { name, domain } of DOMAINS) {
    test(`${name} 시간축 눈금은 ${width}px 캔버스에서 라벨이 서로 겹치지 않고 캔버스 밖으로 잘리지 않는다`, () => {
      const ticks = ticksFor(domain, width, width >= 420 ? PLOT_LEFT : 6);
      const half = TIME_LABEL_WIDTH / 2;
      for (let i = 1; i < ticks.length; i++) {
        expect(timeLabelsOverlap(ticks[i - 1]!.labelX, ticks[i]!.labelX)).toBe(false);
      }
      for (const tick of ticks) {
        expect(tick.labelX - half).toBeGreaterThanOrEqual(0);
        expect(tick.labelX + half).toBeLessThanOrEqual(width);
      }
    });
  }
}

test("주요 기준 시각 09:00·12:00·15:30은 모든 폭에서 항상 포함한다", () => {
  for (const width of WIDTHS) {
    const minutes = ticksFor({ min: REGULAR_START, max: REGULAR_END }, width).map((tick) => tick.minute);
    expect(minutes).toContain(REGULAR_START);
    expect(minutes).toContain(720);
    expect(minutes).toContain(REGULAR_END);
  }
});

test("넓어지면 더 많은 시간 눈금을 보인다", () => {
  const domain = { min: REGULAR_START, max: REGULAR_END };
  expect(ticksFor(domain, 1000).length).toBeGreaterThan(ticksFor(domain, 360).length);
});

test("호버 시간 배지와 겹치는 눈금은 걸러낼 수 있다", () => {
  const ticks = ticksFor({ min: REGULAR_START, max: REGULAR_END }, 520);
  const badgeX = clampLabelX(ticks[1]!.x + 5, 520);
  const kept = ticks.filter((tick) => !timeLabelsOverlap(tick.labelX, badgeX));
  expect(kept).not.toContain(ticks[1]);
  for (const tick of kept) expect(Math.abs(tick.labelX - badgeX)).toBeGreaterThanOrEqual(TIME_LABEL_WIDTH);
});

const SCALE_LEFT = 40;

function scaleFor(latestMinute: number, width: number) {
  return computeTimeScale(REGULAR, latestMinute, SCALE_LEFT, width - 12, width - 4);
}

for (const width of [298, 437, 730]) {
  test(`${width}px 창은 장 초반부터 마지막 자료를 접힌 자리 바로 앞에 두고 선을 넓게 편다`, () => {
    for (const latest of [REGULAR_START + 15, 10 * 60, 12 * 60]) {
      const scale = scaleFor(latest, width);
      expect(scale.fold?.x).toBe(width - 12 - FOLD_WIDTH);
      expect(scale.xOf(REGULAR_START)).toBe(SCALE_LEFT);
      expect(scale.xOf(latest)).toBeCloseTo(width - 12 - FOLD_WIDTH);
      expect(scale.minuteAt(scale.xOf(latest - 7))).toBeCloseTo(latest - 7);
    }
  });

  test(`${width}px 창은 접힌 축의 눈금과 접힘 표시가 서로 겹치지 않고 09:00과 15:30을 늘 보인다`, () => {
    for (let latest = REGULAR_START; latest <= REGULAR_END; latest += 1) {
      const scale = scaleFor(latest, width);
      if (scale.fold === null) continue;
      const ticks = computeFoldedTimeTicks(scale, scale.fold, width - 12, width - 4);
      expect(ticks[0]!.minute).toBe(REGULAR_START);
      expect(ticks.at(-1)!.minute).toBe(REGULAR_END);
      for (let i = 1; i < ticks.length; i++) expect(timeLabelsOverlap(ticks[i - 1]!.labelX, ticks[i]!.labelX)).toBe(false);
      for (const tick of ticks) {
        expect(Math.abs(tick.labelX - scale.fold.markX)).toBeGreaterThanOrEqual(TIME_LABEL_WIDTH / 2 + 5);
        expect(tick.labelX + TIME_LABEL_WIDTH / 2).toBeLessThanOrEqual(width);
      }
    }
  });
}

test("첫 자료만 있을 때는 15분 폭을 잡아 선이 한 분에 끝까지 뛰지 않는다", () => {
  const scale = scaleFor(REGULAR_START + 5, 437);
  expect(scale.shownEnd).toBe(REGULAR_START + 15);
  expect(scale.xOf(REGULAR_START + 5)).toBeCloseTo(SCALE_LEFT + (437 - 12 - FOLD_WIDTH - SCALE_LEFT) / 3);
});

test("남은 시간이 접힌 자리에 들어갈 만큼 줄면 접힘 없이 고른 축으로 이어진다", () => {
  const before = scaleFor(14 * 60 + 31, 437);
  const after = scaleFor(14 * 60 + 32, 437);
  expect(before.fold).not.toBeNull();
  expect(after.fold).toBeNull();
  expect(Math.abs(after.xOf(14 * 60 + 32) - before.xOf(14 * 60 + 31))).toBeLessThan(2);
  expect(scaleFor(REGULAR_END, 437).fold).toBeNull();
  expect(computeTimeScale({ min: REGULAR_START, max: 990 }, 990, SCALE_LEFT, 425, 433).fold).toBeNull();
});

test("접힘 표시와 겹치는 시간 배지를 알아낸다", () => {
  const { fold } = scaleFor(10 * 60, 437);
  expect(overlapsFoldMark(fold!.x, fold!.markX)).toBe(true);
  expect(overlapsFoldMark(SCALE_LEFT, fold!.markX)).toBe(false);
});

describe("computeTimeScale", () => {
  it("09:03에는 최소 15분 폭(09:15)으로 접고 09:03을 표시 영역의 3/15에 둔다", () => {
    const width = 640;
    const scale = computeTimeScale(REGULAR, minuteOf(9, 3), 0, width, width);
    expect(scale.fold).not.toBeNull();
    expect(scale.shownEnd).toBe(minuteOf(9, 15));
    expect(scale.fold!.x).toBe(width - FOLD_WIDTH);
    expect(scale.xOf(minuteOf(9, 3))).toBeCloseTo((width - FOLD_WIDTH) * (3 / 15));
  });

  it("09:36에는 09:36이 접힘 경계와 일치한다", () => {
    const width = 640;
    const latest = minuteOf(9, 36);
    const scale = computeTimeScale(REGULAR, latest, 0, width, width);
    expect(scale.fold).not.toBeNull();
    expect(scale.shownEnd).toBe(latest);
    expect(scale.xOf(latest)).toBeCloseTo(scale.fold!.x);
  });

  it("15:10에는 640px에서 접힘을 풀고 남은 폭이 58px을 넘는 넓은 폭에서는 접는다", () => {
    const latest = minuteOf(15, 10);
    const standard = computeTimeScale(REGULAR, latest, 0, 640, 640);
    expect(standard.fold).toBeNull();
    expect(standard.shownEnd).toBe(REGULAR_END);

    const wide = computeTimeScale(REGULAR, latest, 0, 1200, 1200);
    expect(wide.fold).not.toBeNull();
    expect(wide.shownEnd).toBe(latest);
    expect(wide.xOf(latest)).toBeCloseTo(wide.fold!.x);
  });

  it("15:30에는 어떤 폭에서도 접지 않는다", () => {
    for (const width of [320, 640, 1200, 2000]) {
      const scale = computeTimeScale(REGULAR, REGULAR_END, 0, width, width);
      expect(scale.fold).toBeNull();
      expect(scale.shownEnd).toBe(REGULAR_END);
    }
  });
});

describe("computeFoldedTimeTicks", () => {
  it("접힌 눈금은 09:00으로 시작해 15:30으로 끝나며 서로와 접힘 표시에 겹치지 않는다", () => {
    for (const width of [360, 640, 1000]) {
      for (const latest of [minuteOf(9, 3), minuteOf(9, 36), minuteOf(10, 30), minuteOf(12, 0), minuteOf(14, 0)]) {
        const scale = computeTimeScale(REGULAR, latest, 0, width, width);
        if (scale.fold === null) continue;
        const ticks = computeFoldedTimeTicks(scale, scale.fold, width, width);
        expect(ticks[0]!.minute).toBe(REGULAR_START);
        expect(ticks.at(-1)!.minute).toBe(REGULAR_END);
        for (let i = 1; i < ticks.length; i++) {
          expect(timeLabelsOverlap(ticks[i - 1]!.labelX, ticks[i]!.labelX)).toBe(false);
        }
        for (const tick of ticks) {
          expect(overlapsFoldMark(tick.labelX, scale.fold.markX)).toBe(false);
          expect(tick.labelX - TIME_LABEL_WIDTH / 2).toBeGreaterThanOrEqual(0);
          expect(tick.labelX + TIME_LABEL_WIDTH / 2).toBeLessThanOrEqual(width);
        }
      }
    }
  });

  it("겹치지 않는 가장 촘촘한 간격(5·10·15·30·60·120분)을 고른다", () => {
    const stepOf = (latest: number, width: number) => {
      const scale = computeTimeScale(REGULAR, latest, 0, width, width);
      const ticks = computeFoldedTimeTicks(scale, scale.fold!, width, width);
      const inner = ticks.slice(1, -1);
      return inner.length >= 2 ? inner[1]!.minute - inner[0]!.minute : inner[0]!.minute - REGULAR_START;
    };

    expect(stepOf(minuteOf(9, 3), 640)).toBe(5);
    expect(stepOf(minuteOf(9, 36), 640)).toBe(5);
    expect(stepOf(minuteOf(10, 0), 640)).toBe(10);
    expect(stepOf(minuteOf(11, 0), 640)).toBe(15);
    expect(stepOf(minuteOf(12, 0), 640)).toBe(30);
    expect(stepOf(minuteOf(14, 0), 420)).toBe(60);

    const narrowScale = computeTimeScale(REGULAR, minuteOf(14, 0), 0, 280, 280);
    const narrowTicks = computeFoldedTimeTicks(narrowScale, narrowScale.fold!, 280, 280);
    expect(narrowTicks.map((tick) => tick.minute)).toEqual([REGULAR_START, minuteOf(12, 0), REGULAR_END]);
  });

  it("분 숫자를 HH:MM 시각 문자열로 바꾼다", () => {
    expect(formatMinuteClock(REGULAR_START)).toBe("09:00");
    expect(formatMinuteClock(minuteOf(9, 3))).toBe("09:03");
    expect(formatMinuteClock(REGULAR_END)).toBe("15:30");
    expect(formatMinuteClock(-10)).toBe("00:00");
    expect(formatMinuteClock(24 * 60 + 5)).toBe("23:59");
  });

  it("야간 선물 시간축은 24시간을 감싸 18:00·00:00·06:00 눈금을 만들고 상태 경계는 오름차순이다", () => {
    expect(formatWrappedMinuteClock(FUTURES_NIGHT_START)).toBe("18:00");
    expect(formatWrappedMinuteClock(24 * 60)).toBe("00:00");
    expect(formatWrappedMinuteClock(FUTURES_NIGHT_END)).toBe("06:00");
    expect(formatWrappedMinuteClock(24 * 60 + 15)).toBe("00:15");
    expect(formatWrappedMinuteClock(-60)).toBe("23:00");

    const domain = { min: FUTURES_NIGHT_START, max: FUTURES_NIGHT_END };
    const ticks = computeTimeTicks(domain, 0, 640, 640, [FUTURES_NIGHT_START, 24 * 60, FUTURES_NIGHT_END]);
    const labels = ticks.map((tick) => formatWrappedMinuteClock(tick.minute));
    expect(labels[0]).toBe("18:00");
    expect(labels).toContain("00:00");
    expect(labels.at(-1)).toBe("06:00");

    for (let i = 1; i < FUTURES_STATUS_BOUNDARIES_KST.length; i++) {
      expect(FUTURES_STATUS_BOUNDARIES_KST[i]!).toBeGreaterThan(FUTURES_STATUS_BOUNDARIES_KST[i - 1]!);
    }
  });
});
