import { expect, test } from "vitest";
import { fundamentalsEpoch } from "./fundamentalsFreshness";

const kst = (iso: string): number => Date.parse(`${iso}+09:00`) / 1000;

test("받은 때를 가르는 구간은 KST 날짜가 바뀔 때와 08:00에 바뀌고 장 시작 전에는 같다", () => {
  const epoch = (iso: string): string => fundamentalsEpoch(kst(iso));
  expect(epoch("2026-12-15T23:59:59")).not.toBe(epoch("2026-12-16T00:00:00"));
  expect(epoch("2026-12-16T00:00:00")).toBe(epoch("2026-12-16T07:59:59"));
  expect(epoch("2026-12-16T07:59:59")).not.toBe(epoch("2026-12-16T08:00:00"));
});

test("키움이 08:00에 아직 전날 값을 줘도 08:30, 08:50, 09:00에 다시 받는다", () => {
  const epoch = (time: string): string => fundamentalsEpoch(kst(`2026-12-16T${time}`));
  const starts = ["08:00:00", "08:30:00", "08:50:00", "09:00:00"];
  expect(new Set(starts.map(epoch)).size).toBe(starts.length);
  expect(epoch("08:00:00")).toBe(epoch("08:29:59"));
  expect(epoch("08:30:00")).toBe(epoch("08:49:59"));
  expect(epoch("08:50:00")).toBe(epoch("08:59:59"));
});

test("09:00 뒤 구간은 UTC 날짜와 무관하게 그날 하나다", () => {
  const keys = new Set(["09:00:00", "15:30:00", "20:00:00", "23:59:59"].map((time) => fundamentalsEpoch(kst(`2026-12-16T${time}`))));
  expect(keys.size).toBe(1);
});

test("개장 지연일(수능)은 08:00·09:30·09:50·10:00에 구간이 바뀌고 08:30·08:50·09:00은 그대로이며 10:05 기본 구간과 충돌하지 않는다", () => {
  const csatHours = { openMinute: 600, closeMinute: 990 };
  const epoch = (time: string): string => fundamentalsEpoch(kst(`2026-11-19T${time}`), csatHours);
  const starts = ["08:00:00", "09:30:00", "09:50:00", "10:00:00"];
  expect(new Set(starts.map(epoch)).size).toBe(starts.length);
  expect(epoch("08:00:00")).toBe(epoch("08:30:00"));
  expect(epoch("08:00:00")).toBe(epoch("08:50:00"));
  expect(epoch("08:00:00")).toBe(epoch("09:00:00"));
  expect(epoch("08:00:00")).toBe(epoch("09:29:59"));
  expect(epoch("09:30:00")).toBe(epoch("09:49:59"));
  expect(epoch("09:50:00")).toBe(epoch("09:59:59"));
  expect(epoch("10:05:00")).not.toBe(fundamentalsEpoch(kst("2026-11-19T10:05:00")));
});
