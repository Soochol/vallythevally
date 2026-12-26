import { describe, expect, test } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { kstDay } from "../../lib/kst";
import { netOfDayTotals } from "./materials";
import { alignedCloses, barWindow, completeFrameBars, frameBoundary, isLongerThan, sessionColumn, viCountColumn } from "./materialSeries";

const at = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const bar = (iso: string, c = 100): Bar => ({ t: at(iso), o: c, h: c, l: c, c, v: 1 });
const list = (column: Float64Array) => Array.from(column);
const NaNs = Number.NaN;

describe("고래 순매수", () => {
  test("하루 합은 그날 마지막 누적이고 날이 바뀌면 그날 첫 누적부터 다시 뺀다", () => {
    const first = [["2026-11-09T09:00:00", 5], ["2026-11-09T09:01:00", 12], ["2026-11-09T09:03:00", 9]] as const;
    const second = [["2026-11-10T09:00:00", 4], ["2026-11-10T09:01:00", 10]] as const;
    const net = netOfDayTotals(new Map([...second, ...first].map(([iso, total]) => [at(iso), total])));
    expect([...net.values()]).toEqual([5, 7, -3, 4, 6]);
    const sum = (day: readonly (readonly [string, number])[]) => day.reduce((total, [iso]) => total + net.get(at(iso))!, 0);
    expect(sum(first)).toBe(9);
    expect(sum(second)).toBe(10);
  });
});

describe("장 구분", () => {
  const session = (isos: string[], byDate?: Parameters<typeof sessionColumn>[2]) => list(sessionColumn(isos.map((iso) => bar(iso)), "1m", byDate));

  test("정규장 전 0, 정규장과 15:30 종가 봉 1, 뒤 2", () => {
    expect(session(["2026-11-09T08:59:00", "2026-11-09T09:00:00", "2026-11-09T15:30:00", "2026-11-09T15:31:00", "2026-11-09T19:59:00"])).toEqual([0, 1, 1, 2, 2]);
  });

  test("특별 개장일은 그날의 거래 시간을 따른다", () => {
    const byDate = { "20261119": { openMinute: 10 * 60, closeMinute: 16 * 60 + 30 } };
    expect(session(["2026-11-19T09:00:00", "2026-11-19T10:00:00", "2026-11-19T16:30:00", "2026-11-19T16:31:00"], byDate)).toEqual([0, 1, 1, 2]);
  });

  test("일봉 이상은 결측", () => {
    expect(list(sessionColumn([bar("2026-11-09T00:00:00")], "D"))).toEqual([NaNs]);
  });
});

describe("VI 횟수", () => {
  const days = new Set([kstDay(at("2026-11-09T00:00:00")), kstDay(at("2026-11-11T00:00:00"))]);

  test("분봉은 봉 구간 안의 발동을 세고 자료가 없는 날은 결측", () => {
    const bars = ["2026-11-09T09:00:00", "2026-11-09T09:03:00", "2026-11-09T09:06:00", "2026-11-10T09:00:00"].map((iso) => bar(iso));
    const triggers = [at("2026-11-09T09:03:00"), at("2026-11-09T09:05:59"), at("2026-11-09T09:06:00")];
    expect(list(viCountColumn(bars, "3m", triggers, days))).toEqual([0, 2, 1, NaNs]);
  });

  test("일봉 이상은 봉 구간 전체를 센다", () => {
    const weeks = [bar("2026-11-09T00:00:00"), bar("2026-11-16T00:00:00")];
    expect(list(viCountColumn(weeks, "W", [at("2026-11-09T10:00:00"), at("2026-11-13T15:00:00")], days))).toEqual([2, NaNs]);
  });
});

test("지수 종가는 같은 시각의 봉에만 놓고 없으면 결측이다", () => {
  const bars = ["2026-11-09T09:00:00", "2026-11-09T09:01:00", "2026-11-09T09:02:00"].map((iso) => bar(iso));
  const index = [bar("2026-11-09T08:59:00", 1), bar("2026-11-09T09:00:00", 2), bar("2026-11-09T09:02:00", 3)];
  expect(list(alignedCloses(bars, index))).toEqual([2, NaNs, 3]);
});

describe("긴 봉", () => {
  test("지금 구간의 봉은 확정 봉이 아니어서 뺀다", () => {
    const weeks = [bar("2026-11-02T00:00:00"), bar("2026-11-09T00:00:00")];
    expect(completeFrameBars(weeks, "1W", kstDay(at("2026-11-13T18:00:00")))).toEqual([weeks[0]]);
    expect(completeFrameBars(weeks, "1W", kstDay(at("2026-11-16T09:00:00")))).toEqual(weeks);
  });

  test("기본 봉이나 오늘이 새 구간에 들면 경계가 바뀐다", () => {
    const boundary = (lastBar: string, today: string) => frameBoundary("1W", "1m", at(lastBar), kstDay(at(today)));
    const week = boundary("2026-11-09T09:00:00", "2026-11-09T09:00:00");
    expect(boundary("2026-11-13T15:30:00", "2026-11-13T15:30:00")).toBe(week);
    expect(boundary("2026-11-13T15:30:00", "2026-11-16T08:00:00")).not.toBe(week);
    expect(boundary("2026-11-16T09:00:00", "2026-11-16T09:00:00")).not.toBe(week);
  });

  test("기본 주기보다 긴 것만 받고 월·분기·연 구간은 달력을 따른다", () => {
    expect([isLongerThan("1D", "240m"), isLongerThan("1D", "D"), isLongerThan("1W", "D"), isLongerThan("1M", "Q")]).toEqual([true, false, true, false]);
    expect(barWindow("Q", at("2026-11-09T00:00:00"))).toEqual([at("2026-10-01T00:00:00"), at("2027-01-01T00:00:00")]);
  });
});
