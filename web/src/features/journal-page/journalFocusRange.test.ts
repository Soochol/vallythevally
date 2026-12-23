import { describe, expect, it } from "vitest";
import { computeTradeFocusRange } from "./journalFocusRange";
import type { JournalBar, JournalTrade } from "./journalTypes";

const bars = Array.from({ length: 12 }, (_, index) => ({ day: "2026-07-20", minutes: 540 + index, t: index }) as JournalBar);
const fill = (minutes: number) => ({ day: "2026-07-20", minutes });
const trade = { buys: [fill(542)], sells: [fill(546)] } as unknown as JournalTrade;

describe("매매에 맞춘 차트 범위", () => {
  it("더 받을 과거 봉이 없으면 가진 봉에 맞추고 왼쪽을 비우지 않는다", () => {
    expect(computeTradeFocusRange(bars, [trade], "1", false)).toEqual({ from: -1, to: 23 });
  });

  it("과거 봉이 더 있으면 앞뒤 여백을 두어 받아 채울 자리를 남긴다", () => {
    expect(computeTradeFocusRange(bars, [trade], "1", true)).toEqual({ from: -25.5, to: 34.5 });
  });
});
