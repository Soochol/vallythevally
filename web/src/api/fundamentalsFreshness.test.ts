import { expect, test } from "vitest";
import { fundamentalsFreshness } from "./fundamentalsFreshness";

const kst = (iso: string): number => Date.parse(`${iso}+09:00`) / 1000;

test("상·하한가는 08:00 전에는 받았어도 쓰지 않고 08:00부터 그 뒤에 받은 값일 때만 쓴다", () => {
  expect(fundamentalsFreshness(kst("2026-12-16T00:00:00"), true).limitsUsable).toBe(false);
  expect(fundamentalsFreshness(kst("2026-12-16T07:59:59"), true).limitsUsable).toBe(false);
  expect(fundamentalsFreshness(kst("2026-12-16T08:00:00"), false).limitsUsable).toBe(false);
  expect(fundamentalsFreshness(kst("2026-12-16T08:00:00"), true).limitsUsable).toBe(true);
  expect(fundamentalsFreshness(kst("2026-12-16T23:59:59"), true).limitsUsable).toBe(true);
});

test("쿼리 키는 KST 날짜가 바뀔 때와 08:00에 바뀌고 장 시작 전에는 같다", () => {
  const epoch = (iso: string): string => fundamentalsFreshness(kst(iso), false).epoch;
  expect(epoch("2026-12-15T23:59:59")).not.toBe(epoch("2026-12-16T00:00:00"));
  expect(epoch("2026-12-16T00:00:00")).toBe(epoch("2026-12-16T07:59:59"));
  expect(epoch("2026-12-16T07:59:59")).not.toBe(epoch("2026-12-16T08:00:00"));
});

test("키움이 08:00에 아직 전날 값을 줘도 08:30, 08:50, 09:00에 다시 받는다", () => {
  const epoch = (time: string): string => fundamentalsFreshness(kst(`2026-12-16T${time}`), false).epoch;
  const starts = ["08:00:00", "08:30:00", "08:50:00", "09:00:00"];
  expect(new Set(starts.map(epoch)).size).toBe(starts.length);
  expect(epoch("08:00:00")).toBe(epoch("08:29:59"));
  expect(epoch("08:30:00")).toBe(epoch("08:49:59"));
  expect(epoch("08:50:00")).toBe(epoch("08:59:59"));
});

test("09:00 뒤 키는 UTC 날짜와 무관하게 그날 하나다", () => {
  const keys = new Set(["09:00:00", "15:30:00", "20:00:00", "23:59:59"].map((time) => fundamentalsFreshness(kst(`2026-12-16T${time}`), false).epoch));
  expect(keys.size).toBe(1);
});
