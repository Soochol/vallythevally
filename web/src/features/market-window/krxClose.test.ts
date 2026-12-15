import { expect, test } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { SymbolKrxClose } from "../../api/generated/SymbolKrxClose";
import { kstDay } from "../../lib/kst";
import { isDailyCloseSettled, isKrxCloseAskWindow, krxCloseWindowDay, krxDailyClose, krxRegularClose, summaryBehindTradingDay } from "./krxClose";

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

test("정규장 일봉 종가 조회 창은 주말·08:00 전·15:31 뒤에만 열리고 평일 장중에는 닫힌다", () => {
  expect(isKrxCloseAskWindow(at("07:59:59", "2026-11-09"))).toBe(true);
  expect(isKrxCloseAskWindow(at("08:00:00", "2026-11-09"))).toBe(false);
  expect(isKrxCloseAskWindow(at("15:30:59", "2026-11-09"))).toBe(false);
  expect(isKrxCloseAskWindow(at("15:31:00", "2026-11-09"))).toBe(true);
  expect(isKrxCloseAskWindow(at("20:00:00", "2026-11-09"))).toBe(true);
  expect(isKrxCloseAskWindow(at("10:00:00", "2026-11-14"))).toBe(true);
  expect(isKrxCloseAskWindow(at("12:00:00", "2026-11-15"))).toBe(true);
});

test("조회 창 기준일은 평일 08:00 전에는 전날, 그 외에는 오늘로 잡는다", () => {
  const day = (date: string): number => kstDay(at("12:00:00", date));
  expect(krxCloseWindowDay(at("07:59:59", "2026-11-10"))).toBe(day("2026-11-09"));
  expect(krxCloseWindowDay(at("08:00:00", "2026-11-10"))).toBe(day("2026-11-10"));
  expect(krxCloseWindowDay(at("15:31:00", "2026-11-10"))).toBe(day("2026-11-10"));
  expect(krxCloseWindowDay(at("07:30:00", "2026-11-14"))).toBe(day("2026-11-14"));
  expect(krxCloseWindowDay(at("10:00:00", "2026-11-14"))).toBe(day("2026-11-14"));
});

test("정규장 일봉 종가는 15:31 뒤 같은 날짜의 양수 종가만 확정한다", () => {
  const daily = (date: string | null, price: number | null): SymbolKrxClose => ({ symbol: "005930", date, price });
  const nov9 = kstDay(at("00:00:00", "2026-11-09"));
  expect(krxDailyClose(daily("2026-11-09", 171_700), nov9, at("15:31:00", "2026-11-09"))).toBe(171_700);
  expect(krxDailyClose(daily("2026-11-09", 171_700), nov9, at("15:30:59", "2026-11-09"))).toBeNull();
  expect(krxDailyClose(daily("2026-11-06", 170_000), nov9, at("16:05:00", "2026-11-09"))).toBeNull();
  expect(krxDailyClose(daily("2026-11-09", null), nov9, at("16:05:00", "2026-11-09"))).toBeNull();
  expect(krxDailyClose(daily("2026-11-09", 0), nov9, at("16:05:00", "2026-11-09"))).toBeNull();
  expect(krxDailyClose(daily(null, null), nov9, at("16:05:00", "2026-11-09"))).toBeNull();
});

test("정규장 일봉 종가 확정 판정은 기준일 일치·주말·16:00 이후만 고정한다", () => {
  const day = (date: string): number => kstDay(at("12:00:00", date));
  const recv = (date: string | null, price: number | null, clock: string, recvDate = "2026-11-09") => ({
    data: { symbol: "005930", date, price } satisfies SymbolKrxClose,
    receivedAt: at(clock, recvDate),
  });
  expect(isDailyCloseSettled(recv("2026-11-09", 171_700, "15:31:00"), day("2026-11-09"))).toBe(true);
  expect(isDailyCloseSettled(recv("2026-11-06", 170_000, "15:32:00"), day("2026-11-09"))).toBe(false);
  expect(isDailyCloseSettled(recv(null, null, "15:32:00"), day("2026-11-09"))).toBe(false);
  expect(isDailyCloseSettled(recv("2026-11-09", 0, "15:32:00"), day("2026-11-09"))).toBe(false);
  expect(isDailyCloseSettled(recv("2026-11-06", 170_000, "16:00:00"), day("2026-11-09"))).toBe(true);
  expect(isDailyCloseSettled(recv(null, null, "16:05:00"), day("2026-11-09"))).toBe(true);
  expect(isDailyCloseSettled(recv("2026-11-13", 171_700, "10:00:00", "2026-11-14"), day("2026-11-14"))).toBe(true);
});
