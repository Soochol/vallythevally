import { describe, expect, it } from "vitest";
import type { PatternBar } from "../api/generated/PatternBar";
import type { PatternMatchItem } from "../api/generated/PatternMatchItem";
import type { PatternReferenceSummary } from "../api/generated/PatternReferenceSummary";
import {
  alignmentLabel,
  buildConfirmNotes,
  buildRowReason,
  countNonDefaultDetailFilters,
  DEFAULT_SIMILAR_FILTERS,
  describeBar,
  describeFlow,
  filtersSummaryText,
  formatCompactRange,
  formatRefRange,
  formatShortStartDate,
  isStrongScore,
  relaxationActions,
  stripSizeModifier,
  toMiniBars,
} from "./similarExplain";

function makeBar(overrides: Partial<PatternBar> = {}): PatternBar {
  return {
    date: "2026-10-05",
    open: 10_000,
    high: 10_300,
    low: 9_950,
    close: 10_250,
    volume: 100_000,
    ma5: 10_100,
    ma20: 9_800,
    ma60: 9_400,
    atr20: 300,
    vma20: 90_000,
    ...overrides,
  };
}

const sampleRef: PatternReferenceSummary = {
  code: "005930",
  name: "삼성전자",
  start: "2026-10-01",
  end: "2026-10-05",
  barCount: 3,
  frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
  features: [
    { body: 0.7, upperTail: 0.1, lowerTail: 0.1, gap: 0.0, volRatio: 0.2, ma5Dist: 0.2, ma20Dist: 0.6, dir: "up" },
    { body: 0.6, upperTail: 0.1, lowerTail: 0.2, gap: 0.0, volRatio: 0.1, ma5Dist: 0.4, ma20Dist: 0.8, dir: "up" },
    { body: -0.25, upperTail: 0.1, lowerTail: 0.1, gap: 0.0, volRatio: -0.2, ma5Dist: 0.3, ma20Dist: 0.7, dir: "down" },
  ],
  bars: [
    makeBar({ date: "2026-09-30", open: 9_900, close: 10_000 }),
    makeBar({ date: "2026-10-01", open: 10_000, close: 10_250, ma5: 10_100 }),
    makeBar({ date: "2026-10-02", open: 10_120, low: 10_080, close: 10_300, ma5: 10_100 }),
    makeBar({ date: "2026-10-05", open: 10_300, high: 10_320, low: 10_200, close: 10_220, ma5: 10_050 }),
  ],
  coreStartIndex: 1,
};

const sampleMatch: PatternMatchItem = {
  code: "000660",
  name: "SK하이닉스",
  start: "2026-08-25",
  end: "2026-08-27",
  score: 82.4,
  components: { body: 84, tail: 89, gap: 76, maPosition: null, volume: null },
  dtwShift: 0,
  dirMismatches: 0,
  frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
  bars: sampleRef.bars,
  coreStartIndex: 1,
};

describe("similar explain", () => {
  it("describes candle structure and last-3 flow deterministically", () => {
    expect(describeBar(makeBar({ open: 10_000, close: 10_250, ma5: 10_100 }), 10_000)).toBe("5선 돌파 양봉");
    expect(describeBar(makeBar({ open: 10_300, high: 10_320, low: 10_200, close: 10_220, ma5: 10_050 }), 10_300)).toBe("짧은 음봉");
    expect(stripSizeModifier("장대 20선 지지 양봉")).toBe("20선 지지 양봉");
    expect(describeFlow(sampleRef.bars, sampleRef.coreStartIndex)).toBe("5선 돌파 양봉 → 5선 지지 양봉 → 짧은 음봉");
  });

  it("names the single most similar factor, or says the last bar matches", () => {
    expect(buildRowReason(sampleRef, sampleMatch)).toBe("마지막 봉까지 같음");
    const diffLast: PatternMatchItem = {
      ...sampleMatch,
      dirMismatches: 1,
      bars: [...sampleRef.bars.slice(0, 3), makeBar({ open: 10_000, close: 10_400, ma5: 9_800 })],
    };
    expect(buildRowReason(sampleRef, diffLast)).toBe("꼬리 89");
    expect(buildRowReason(sampleRef, { ...diffLast, components: { ...diffLast.components, gap: 91.4 } })).toBe("시가 갭 91");
  });

  it("lists only the confirmations that hold", () => {
    expect(buildConfirmNotes(sampleRef, sampleMatch, DEFAULT_SIMILAR_FILTERS)).toEqual(["✓ 정배열", "✓ 봉 방향 모두 같음"]);
    expect(
      buildConfirmNotes(sampleRef, { ...sampleMatch, dirMismatches: 2, dtwShift: 1 }, { ...DEFAULT_SIMILAR_FILTERS, align: false }),
    ).toEqual(["시간 신축 ±1봉"]);
  });

  it("highlights only scores that round to 90 or more", () => {
    expect(isStrongScore(89.4)).toBe(false);
    expect(isStrongScore(89.5)).toBe(true);
    expect(isStrongScore(94)).toBe(true);
    expect(isStrongScore(Number.NaN)).toBe(false);
  });

  it("counts non-default detail filters and proposes relaxation actions including slope60 and barPosition", () => {
    expect(countNonDefaultDetailFilters(DEFAULT_SIMILAR_FILTERS)).toBe(0);
    expect(
      countNonDefaultDetailFilters({ ...DEFAULT_SIMILAR_FILTERS, vol: "spike", scope: "self", slope60: true, barPosition: true }),
    ).toBe(4);
    const relax = relaxationActions({ ...DEFAULT_SIMILAR_FILTERS, scope: "self" });
    expect(relax.map((r) => r.label)).toEqual(["봉 방향 80% 이상으로", "이평 배열 조건 끄기", "시간 신축 켜기", "전 종목으로"]);
    const relax60 = relaxationActions({
      ...DEFAULT_SIMILAR_FILTERS,
      dir: "any",
      align: false,
      dtw: true,
      slope60: true,
      barPosition: true,
    });
    expect(relax60.map((r) => r.id)).toEqual(["slope60-off", "barpos-off"]);
    expect(filtersSummaryText({ ...DEFAULT_SIMILAR_FILTERS, slope60: true, barPosition: true })).toContain("60선기울기");
    expect(filtersSummaryText({ ...DEFAULT_SIMILAR_FILTERS, slope60: true, barPosition: true })).toContain("끝봉위치");
  });

  it("formats dates, alignment labels, and compact ATR mini bars", () => {
    expect(alignmentLabel("full_bullish")).toBe("정배열 5>20>60");
    expect(formatRefRange("2026-10-29", "2026-11-09")).toBe("26.10.29–11.09");
    expect(formatRefRange("2025-12-29", "2026-01-09")).toBe("25.12.29–26.01.09");
    expect(formatShortStartDate("2024-07-22")).toBe("24.07.22");
    expect(formatCompactRange("2024-07-22", "2024-07-31")).toBe("2024.07.22–07.31");
    const mini = toMiniBars(sampleRef.bars, sampleRef.coreStartIndex);
    expect(mini).toHaveLength(sampleRef.bars.length);
    expect(mini[sampleRef.coreStartIndex]?.o).toBe(0);
  });

  it("guards NaN, Infinity, and out-of-bounds coreStartIndex cleanly", () => {
    expect(describeFlow(sampleRef.bars, -1)).not.toBe("");
    expect(describeFlow(sampleRef.bars, Number.NaN)).not.toBe("");
    expect(describeBar(makeBar({ open: 10_000, close: 15_000, high: 15_000, low: 10_000, ma20: 5_000, atr20: Number.POSITIVE_INFINITY }), null)).not.toContain("도지");
    const nanMatch: PatternMatchItem = {
      ...sampleMatch,
      dirMismatches: 1,
      bars: [],
      components: { body: Number.NaN, tail: 89, gap: 76, maPosition: null, volume: null },
    };
    expect(buildRowReason(sampleRef, nanMatch)).toBe("꼬리 89");
  });
});
