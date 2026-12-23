// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetDomAfterEach } from "../../../test/domSetup";
import type { JournalBar, JournalFill, JournalTrade } from "../journalTypes";
import { useReplay } from "./useReplay";

resetDomAfterEach();
afterEach(() => vi.useRealTimers());

const barAt = (minutes: number): JournalBar => ({ t: minutes, day: "2026-11-02", minutes, o: 1000, h: 1000, l: 1000, c: 1000, v: 1 }) as JournalBar;
const fill = (side: "buy" | "sell", minutes: number) => ({ day: "2026-11-02", minutes, ord: minutes, price: 1000, qty: 1, side }) as unknown as JournalFill;
const trade = { id: "t", code: "005930", qty: 1, buys: [fill("buy", 600)], sells: [fill("sell", 610)] } as unknown as JournalTrade;
const loaded = Array.from({ length: 30 }, (_, index) => barAt(590 + index));
const older = [...Array.from({ length: 100 }, (_, index) => barAt(400 + index)), ...loaded];

describe("다시 보기 중에 지난 봉이 더 들어올 때", () => {
  it.each([false, true])("보던 봉에 그대로 있다 (재생 %s)", (playing) => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ bars }) => useReplay(trade, bars, "1"), { initialProps: { bars: loaded } });
    act(() => result.current.toggle());
    act(() => {
      vi.advanceTimersByTime(600);
    });
    if (!playing) act(() => result.current.toggle());
    const before = result.current.cutTime;
    rerender({ bars: older });
    expect(result.current.cutTime).toBe(before);
    expect(result.current.playing).toBe(playing);
  });
});
