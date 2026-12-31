import { describe, expect, it } from "vitest";
import { computeTradeFocusRange, dayFocusRange } from "./journalFocusRange";
import type { JournalBar, JournalFill, JournalTrade } from "./journalTypes";

const bars = Array.from({ length: 12 }, (_, index) => ({ day: "2026-07-20", minutes: 540 + index, t: index }) as JournalBar);
const fill = (minutes: number) => ({ day: "2026-07-20", minutes });
const trade = { buys: [fill(542)], sells: [fill(546)] } as unknown as JournalTrade;

describe("매매에 맞춘 차트 범위", () => {
  it("복기하는 날은 장 시작부터 그날 마지막 체결 뒤까지 보인다", () => {
    const days = ["2026-07-17", "2026-07-20", "2026-07-21"].flatMap((day, at) => Array.from({ length: 200 }, (_, index) => ({ day, minutes: 540 + index, t: at * 1000 + index }) as JournalBar));
    const fills = [{ day: "2026-07-20", minutes: 640 }, { day: "2026-07-21", minutes: 700 }] as JournalFill[];
    expect(dayFocusRange(days, fills, "2026-07-20", "1")).toEqual({ from: 199, to: 321 });
    expect(dayFocusRange(days, fills, "2026-07-17", "1")).toEqual({ from: -1, to: 61 });
    expect(dayFocusRange(days, fills, "2026-07-22", "1")).toBeNull();
  });

  it("더 받을 과거 봉이 없으면 가진 봉에 맞추고 왼쪽을 비우지 않는다", () => {
    expect(computeTradeFocusRange(bars, [trade], "1", false)).toEqual({ from: -1, to: 23 });
  });

  it("과거 봉이 더 있으면 앞뒤 여백을 두어 받아 채울 자리를 남긴다", () => {
    expect(computeTradeFocusRange(bars, [trade], "1", true)).toEqual({ from: -25.5, to: 34.5 });
  });
});
