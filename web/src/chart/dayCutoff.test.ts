import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { History } from "./barFeed";
import { cutHistory, cutoffAt, stepCutoff } from "./dayCutoff";

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const dayBar = (date: string, price = 70_000): Bar => ({
  t: kst(`${date}T00:00:00`),
  o: price,
  h: price + 500,
  l: price - 500,
  c: price,
  v: 1000,
});

describe("dayCutoff", () => {
  test("cutHistory는 cutoff가 null이면 원본 History를 그대로 반환한다", () => {
    const raw: History = {
      bars: [dayBar("2026-11-04"), dayBar("2026-11-05")],
      current: dayBar("2026-11-06"),
      nextBefore: kst("2026-11-04T00:00:00"),
    };
    expect(cutHistory(raw, null)).toBe(raw);
  });

  test("cutHistory는 기준일 끝 앞의 봉만 남기고 current는 null로, nextBefore는 유지한다", () => {
    const raw: History = {
      bars: [dayBar("2026-11-03"), dayBar("2026-11-04"), dayBar("2026-11-05"), dayBar("2026-11-06")],
      current: dayBar("2026-11-09"),
      nextBefore: kst("2026-11-03T00:00:00"),
    };
    const cutoff = cutoffAt(raw.bars, "2026-11-05")!;
    const cut = cutHistory(raw, cutoff);
    expect(cut.bars.map((b) => b.t)).toEqual([
      kst("2026-11-03T00:00:00"),
      kst("2026-11-04T00:00:00"),
      kst("2026-11-05T00:00:00"),
    ]);
    expect(cut.current).toBeNull();
    expect(cut.nextBefore).toBe(raw.nextBefore);
  });

  test("cutHistory는 주말·장전처럼 current.t < cutoff.end이면 current를 보존한다", () => {
    const friday = dayBar("2026-11-06");
    const raw: History = {
      bars: [dayBar("2026-11-04"), dayBar("2026-11-05")],
      current: friday,
      nextBefore: kst("2026-11-04T00:00:00"),
    };
    const cutoff = cutoffAt([...raw.bars, friday], "2026-11-06")!;
    const cut = cutHistory(raw, cutoff);
    expect(cut).toBe(raw);
    expect(cut.current).toEqual(friday);

    const earlierCutoff = cutoffAt([...raw.bars, friday], "2026-11-05")!;
    const earlierCut = cutHistory(raw, earlierCutoff);
    expect(earlierCut.current).toBeNull();
    expect(earlierCut.bars.map((b) => b.t)).toEqual([
      kst("2026-11-04T00:00:00"),
      kst("2026-11-05T00:00:00"),
    ]);
  });

  test("cutHistory는 같은 (raw, end) 입력에 WeakMap 캐시로 동일 객체를 반환한다", () => {
    const raw: History = {
      bars: [dayBar("2026-11-03"), dayBar("2026-11-04"), dayBar("2026-11-05")],
      current: dayBar("2026-11-06"),
      nextBefore: null,
    };
    const first = cutoffAt(raw.bars, "2026-11-04")!;
    const duplicate = { date: first.date, end: first.end };
    const earlier = cutoffAt(raw.bars, "2026-11-03")!;

    const cutA = cutHistory(raw, first);
    const cutB = cutHistory(raw, duplicate);
    const cutC = cutHistory(raw, earlier);

    expect(cutB).toBe(cutA);
    expect(cutC).not.toBe(cutA);
    expect(cutC.bars).toHaveLength(1);
  });

  test("cutoffAt은 휴장일이면 직전 거래일 기준을 반환하고 범위 앞이면 null을 반환한다", () => {
    const bars = [dayBar("2026-11-03"), dayBar("2026-11-04"), dayBar("2026-11-06")];
    expect(cutoffAt(bars, "2026-11-05")).toEqual({
      date: "2026-11-04",
      end: kst("2026-11-05T00:00:00"),
    });
    expect(cutoffAt(bars, "2026-11-02")).toBeNull();
    expect(cutoffAt([], "2026-11-04")).toBeNull();
  });

  test("stepCutoff(+1)은 실제 봉 기준으로 휴장일을 건너뛰고 오늘 봉에 닿으면 live를 반환한다", () => {
    const raw = [
      dayBar("2026-11-03"),
      dayBar("2026-11-05"),
      dayBar("2026-11-06"),
      dayBar("2026-11-09"),
    ];
    const atNov3 = raw.slice(0, 1);
    expect(stepCutoff(raw, atNov3, 1, "2026-11-09")).toEqual({
      kind: "moved",
      cutoff: { date: "2026-11-05", end: kst("2026-11-06T00:00:00") },
    });

    const atNov6 = raw.slice(0, 3);
    expect(stepCutoff(raw, atNov6, 1, "2026-11-09")).toEqual({ kind: "live" });

    const withoutToday = raw.slice(0, 3);
    expect(stepCutoff(withoutToday, withoutToday, 1, "2026-11-09")).toEqual({ kind: "live" });
  });

  test("stepCutoff(-1)은 잘린 봉 열의 직전 봉으로 이동하고 첫 봉이면 needOlder를 반환한다", () => {
    const raw = [
      dayBar("2026-11-03"),
      dayBar("2026-11-05"),
      dayBar("2026-11-06"),
      dayBar("2026-11-09"),
    ];
    expect(stepCutoff(raw, raw.slice(0, 2), -1, "2026-11-09")).toEqual({
      kind: "moved",
      cutoff: { date: "2026-11-03", end: kst("2026-11-04T00:00:00") },
    });
    expect(stepCutoff(raw, raw.slice(0, 1), -1, "2026-11-09")).toEqual({ kind: "needOlder" });
    expect(stepCutoff(raw, [], -1, "2026-11-09")).toEqual({ kind: "needOlder" });
  });
});
