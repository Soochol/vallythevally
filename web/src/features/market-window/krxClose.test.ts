import { expect, test } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { kstDay } from "../../lib/kst";
import { krxRegularClose, summaryBehindTradingDay } from "./krxClose";

const at = (clock: string, date = "2026-11-06"): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
const DAY = kstDay(at("00:00:00"));
const bar = (clock: string, close: number): Bar => ({ t: at(clock), o: close, h: close, l: close, c: close, v: 100 });

const REGULAR = [bar("15:18:00", 188_300), bar("15:29:00", 188_500)];
const AFTER_MARKET = [bar("16:00:00", 193_000), bar("16:40:00", 193_500)];

test("정규장 마감 1분 뒤인 15:31 전에는 15:30 봉이 있어도 확정하지 않는다", () => {
  const bars = [...REGULAR, bar("15:30:00", 188_700)];
  expect(krxRegularClose(bars, DAY, at("15:30:59"))).toEqual({ kind: "pending" });
  expect(krxRegularClose([], DAY, at("09:30:00"))).toEqual({ kind: "pending" });
});

test("15:30 봉의 종가를 쓰고 애프터마켓 체결이 와도 바뀌지 않는다", () => {
  const bars = [...REGULAR, bar("15:30:00", 188_700)];
  expect(krxRegularClose(bars, DAY, at("15:31:00"))).toEqual({ kind: "final", price: 188_700 });
  expect(krxRegularClose([...bars, ...AFTER_MARKET], DAY, at("16:41:00"))).toEqual({ kind: "final", price: 188_700 });
  expect(krxRegularClose([...bars, ...AFTER_MARKET], DAY, at("08:10:00", "2026-11-09"))).toEqual({ kind: "final", price: 188_700 });
});

test("15:30 봉이 없으면 15:35 전에는 기다리고 그 뒤에는 정규장의 마지막 봉 종가를 쓴다", () => {
  const bars = [...REGULAR, ...AFTER_MARKET];
  expect(krxRegularClose(bars, DAY, at("15:34:59"))).toEqual({ kind: "pending" });
  expect(krxRegularClose(bars, DAY, at("15:35:00"))).toEqual({ kind: "substitute", price: 188_500 });
});

test("그날 정규장 봉이 하나도 없으면 15:35 뒤에도 정하지 않는다", () => {
  expect(krxRegularClose(AFTER_MARKET, DAY, at("16:41:00"))).toEqual({ kind: "pending" });
  expect(krxRegularClose([bar("15:30:00", 190_000)], kstDay(at("00:00:00", "2026-11-05")), at("16:00:00"))).toEqual({ kind: "pending" });
});

test("15:31~15:34에 받은 자료는 그 뒤 시각에 읽어도 15:35 규칙으로 대체 값을 쓰지 않는다", () => {
  expect(krxRegularClose(REGULAR, DAY, at("15:34:59"))).toEqual({ kind: "pending" });
  expect(krxRegularClose(REGULAR, DAY, at("15:35:00"))).toEqual({ kind: "substitute", price: 188_500 });
});

test("요약 날짜가 오늘보다 앞이고 오늘이 평일이며 08:00을 지났을 때만 요약이 낡았다고 본다", () => {
  const day = (date: string): number => kstDay(at("12:00:00", date));
  expect(summaryBehindTradingDay(day("2026-11-09"), day("2026-11-10"), at("08:00:00", "2026-11-10"))).toBe(true);
  expect(summaryBehindTradingDay(day("2026-11-09"), day("2026-11-10"), at("07:59:59", "2026-11-10"))).toBe(false);
  expect(summaryBehindTradingDay(day("2026-11-13"), day("2026-11-14"), at("10:00:00", "2026-11-14"))).toBe(false);
  expect(summaryBehindTradingDay(day("2026-11-13"), day("2026-11-15"), at("10:00:00", "2026-11-15"))).toBe(false);
  expect(summaryBehindTradingDay(day("2026-11-13"), day("2026-11-16"), at("09:00:00", "2026-11-16"))).toBe(true);
  expect(summaryBehindTradingDay(day("2026-11-10"), day("2026-11-10"), at("10:00:00", "2026-11-10"))).toBe(false);
});
