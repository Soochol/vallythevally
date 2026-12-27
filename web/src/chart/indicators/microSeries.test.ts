import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../../api/http";
import type { MicroSeriesState } from "../../api/generated/MicroSeriesState";
import type { MicroRange } from "../../api/microSeries";
import { bucketStartSec, MicroSeries, type MicroSource, type MicroTarget } from "./microSeries";

interface Point {
  readonly t: number;
  readonly sum: number;
}

interface Row {
  readonly t: number;
  readonly add: number;
}

interface Page {
  readonly points: readonly Point[];
  readonly state: MicroSeriesState;
}

interface Asked {
  readonly target: MicroTarget;
  readonly range: MicroRange;
  readonly signal: AbortSignal;
  readonly answer: (page: Page) => void;
  readonly refuse: (error: unknown) => void;
}

const kst = (text: string) => Date.parse(`${text}+09:00`) / 1000;
const OPEN = kst("2026-11-24T09:00:00");
const DAY = { from: "2026-11-24", to: "2026-11-24" };
const NEXT_DAY = { from: "2026-11-25", to: "2026-11-25" };
const SAMSUNG: MicroTarget = { symbol: "005930", period: "1m" };
const HYNIX: MicroTarget = { symbol: "000660", period: "1m" };

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function series(extra: Partial<MicroSource<Point, Row, Page>> = {}) {
  const asked: Asked[] = [];
  const changed: (number | null)[] = [];
  const subject = new MicroSeries<Point, Row, Page>(
    {
      fetch: (symbol, period, range, signal) =>
        new Promise((answer, refuse) => asked.push({ target: { symbol, period }, range, signal, answer, refuse })),
      apply: (points, row, period) => {
        const t = bucketStartSec(row.t, period);
        if (t === null) return null;
        const point = { t, sum: (points.get(t)?.sum ?? 0) + row.add };
        points.set(t, point);
        return point;
      },
      changed: (from) => changed.push(from),
      ...extra,
    },
    (t) => t < kst("2026-11-24T15:30:00"),
  );
  return { subject, asked, changed };
}

describe("MicroSeries", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("받는 동안 온 실시간 값은 받은 값 위에 한 번만 다시 더한다", async () => {
    const { subject, asked } = series();
    subject.sync(true, SAMSUNG);
    subject.cover(SAMSUNG, DAY);
    const row = { t: OPEN + 5, add: 7 };
    subject.keepUntilFetched(row, "2026-11-24");
    subject.applyLive(row, "1m", true);
    expect(subject.points.get(OPEN)?.sum).toBe(7);
    asked[0]!.answer({ state: "ready", points: [{ t: OPEN, sum: 100 }] });
    await flush();
    expect(subject.points.get(OPEN)?.sum).toBe(107);
    expect(subject.liveLatestT(false)).toBe(OPEN);
    expect(asked).toHaveLength(1);
  });

  test("다른 날의 실시간 값은 그날을 받을 때까지 남긴다", async () => {
    const { subject, asked } = series();
    subject.sync(true, SAMSUNG);
    subject.cover(SAMSUNG, DAY);
    const nextOpen = OPEN + 86_400;
    subject.keepUntilFetched({ t: nextOpen, add: 3 }, "2026-11-25");
    asked[0]!.answer({ state: "ready", points: [{ t: OPEN, sum: 1 }] });
    await flush();
    subject.cover(SAMSUNG, NEXT_DAY);
    asked[1]!.answer({ state: "ready", points: [{ t: nextOpen, sum: 10 }] });
    await flush();
    expect(subject.points.get(nextOpen)?.sum).toBe(13);
  });

  test("종목이 바뀌면 앞 요청을 끊고 늦게 온 답을 버린다", async () => {
    const { subject, asked } = series();
    subject.sync(true, SAMSUNG);
    subject.cover(SAMSUNG, DAY);
    subject.sync(true, HYNIX);
    subject.cover(HYNIX, DAY);
    expect(asked[0]!.signal.aborted).toBe(true);
    asked[0]!.answer({ state: "ready", points: [{ t: OPEN, sum: 1 }] });
    await flush();
    expect(subject.points.size).toBe(0);
    expect(subject.state).toBe("loading");
    asked[1]!.answer({ state: "ready", points: [{ t: OPEN, sum: 2 }] });
    await flush();
    expect(subject.points.get(OPEN)?.sum).toBe(2);
  });

  test("한도 거절은 다시 묻고, 다른 실패는 멈춘 뒤 실시간 값을 쌓지 않는다", async () => {
    const onFetchFailed = vi.fn();
    const { subject, asked, changed } = series({ onFetchFailed });
    subject.sync(true, SAMSUNG);
    subject.cover(SAMSUNG, DAY);
    asked[0]!.refuse(new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 }));
    await vi.advanceTimersByTimeAsync(3_500);
    expect(asked).toHaveLength(2);
    expect(subject.state).toBe("loading");
    asked[1]!.refuse(new Error("끊김"));
    await flush();
    expect(subject.state).toBe("failed");
    expect(onFetchFailed).toHaveBeenCalledTimes(1);
    expect(changed).toEqual([null, null]);
    subject.keepUntilFetched({ t: OPEN, add: 5 }, "2026-11-24");
    subject.cover(SAMSUNG, DAY);
    asked[2]!.answer({ state: "ready", points: [{ t: OPEN, sum: 1 }] });
    await flush();
    expect(subject.points.get(OPEN)?.sum).toBe(1);
  });

  test("자료가 없는 종목은 남은 구간을 더 묻지 않는다", async () => {
    const { subject, asked } = series();
    subject.sync(true, SAMSUNG);
    subject.cover(SAMSUNG, { from: "2025-01-01", to: "2026-11-24" });
    asked[0]!.answer({ state: "not_collected", points: [] });
    await flush();
    expect(asked).toHaveLength(1);
    expect(subject.state).toBe("not_collected");
  });

  test("쓰지 않거나 지원하지 않는 종목이면 묻지 않는다", () => {
    const { subject, asked, changed } = series();
    subject.sync(false, SAMSUNG);
    subject.cover(SAMSUNG, DAY);
    expect(subject.active).toBe(false);
    subject.sync(true, null);
    subject.sync(true, null);
    subject.cover(SAMSUNG, DAY);
    expect(subject.state).toBe("unsupported");
    expect(asked).toEqual([]);
    expect(changed).toEqual([null]);
  });

  test("정규장만 볼 때의 마지막 시각은 장 뒤의 값에 밀리지 않는다", () => {
    const { subject } = series();
    subject.sync(true, SAMSUNG);
    subject.applyLive({ t: OPEN, add: 1 }, "1m", true);
    subject.applyLive({ t: kst("2026-11-24T16:00:00"), add: 1 }, "1m", false);
    expect(subject.liveLatestT(true)).toBe(OPEN);
    expect(subject.liveLatestT(false)).toBe(kst("2026-11-24T16:00:00"));
    subject.forgetLive();
    expect(subject.liveLatestT(false)).toBeNull();
  });
});
