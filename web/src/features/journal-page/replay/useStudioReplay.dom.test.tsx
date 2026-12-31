// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { JournalBar, JournalFill, JournalTf, JournalTrade } from "../journalTypes";
import type { BookRunState } from "./BookRun";
import { compactDay, dayOfMoment, dayStartOf, momentOf } from "./moments";
import { saveReplayPrefs } from "./replayPrefs";
import { useStudioReplay } from "./useStudioReplay";

const DAYS = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"];
const fill = (side: "buy" | "sell", day: string): JournalFill => ({ orderNo: side, side, day, minutes: 600, seconds: 36_000, timeLabel: "10:00", price: 100, qty: 1 }) as JournalFill;
const BUY = fill("buy", DAYS[1]!);
const SELL = fill("sell", DAYS[2]!);
const TRADES = [{ id: "a", code: "005930", demoSeed: null, buys: [BUY], sells: [SELL] }] as unknown as JournalTrade[];
const BARS: JournalBar[] = DAYS.map((day) => ({ t: dayStartOf(day) + 32_400, day, minutes: 540, o: 1, h: 1, l: 1, c: 1, v: 1 }));

const noBook = (day: string) => ({ active: { target: { date: compactDay(day) }, load: { kind: "empty" }, engine: null, session: null, control: { playing: false } }, retry: () => undefined }) as unknown as BookRunState;

function open(tf: JournalTf) {
  const hook = renderHook(() => useStudioReplay("a", TRADES, BARS, tf));
  act(() => hook.result.current.onRun(noBook(DAYS[1]!)));
  return hook;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

test("일봉에서 호가 없는 날도 앞뒤 체결로 오간다", () => {
  const { result } = open("D");
  expect(result.current.source).toBe("bars");
  expect(result.current.range).toEqual({ from: BARS[1]!.t, to: BARS[2]!.t });
  act(() => result.current.stepFill(1));
  expect(result.current.barAt).toBe(momentOf(BUY));
  act(() => result.current.stepFill(1));
  act(() => { vi.advanceTimersByTime(300); });
  act(() => result.current.onRun(noBook(DAYS[2]!)));
  expect(result.current.barAt).toBe(momentOf(SELL));
  act(() => result.current.stepFill(-1));
  expect(result.current.barAt).toBe(momentOf(BUY));
});

test("닫아 둔 동안에는 차트를 누르거나 재생 키를 눌러도 시작하지 않는다", () => {
  saveReplayPrefs({ open: false, speed: 5 });
  const { result } = open("D");
  act(() => result.current.seekFill(SELL));
  act(() => result.current.toggle());
  act(() => result.current.stepFill(1));
  expect(result.current.barAt).toBeNull();
  expect(result.current.started).toBe(false);
});

test("막대를 끄는 동안에는 날짜를 넘겨도 그대로 끌리고, 놓을 때 그날로 옮긴다", () => {
  const { result } = open("D");
  act(() => result.current.scrub(BARS[2]!.t));
  expect(result.current.source).toBe("bars");
  expect(result.current.target?.date).toBe(compactDay(DAYS[1]!));
  act(() => result.current.land());
  act(() => { vi.advanceTimersByTime(300); });
  expect(result.current.target?.date).toBe(compactDay(DAYS[2]!));
});

test("매매와 상관없는 날의 봉을 누르면 옮기지 않는다", () => {
  const { result } = open("D");
  act(() => result.current.seek(BARS[0]!.t));
  act(() => result.current.seek(BARS[3]!.t));
  expect(result.current.barAt).toBeNull();
  expect(dayOfMoment(result.current.range!.from)).toBe(DAYS[1]);
});
