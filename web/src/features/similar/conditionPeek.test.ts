import { describe, expect, it } from "vitest";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { PatternReferenceSummary } from "../../api/generated/PatternReferenceSummary";
import type { VisibleMatchRow } from "../../stores/similar";
import { leavesUnder, type FilterPatch } from "./conditionPeek";

const frame = { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" } as const;

const reference: PatternReferenceSummary = {
  code: "005930",
  name: "삼성전자",
  start: "2026-11-02",
  end: "2026-11-06",
  barCount: 5,
  frame,
  features: [],
  bars: [],
  coreStartIndex: 0,
};

const matching: PatternMatchItem = {
  code: "005930",
  name: "삼성전자",
  start: "2026-09-07",
  end: "2026-09-11",
  score: 90,
  components: { body: 90, tail: 90, gap: 90, maPosition: null, volume: null },
  dtwShift: 0,
  dirMismatches: 0,
  frame,
  bars: [],
  coreStartIndex: 0,
};

const leaves = (patch: FilterPatch, changed: Partial<PatternMatchItem> = {}) => {
  const row: VisibleMatchRow = { match: { ...matching, ...changed }, key: "005930@2026-09-11", rank: 1, bookmarked: false, isNew: false, isSavedOnly: false, extraMeta: null };
  return leavesUnder(patch, { reference, lastDay: "2026-11-06" }, row);
};

describe("leavesUnder", () => {
  it.each<[string, FilterPatch, Partial<PatternMatchItem>]>([
    ["이동평균 순서", { align: true }, { frame: { ...frame, alignment: "bearish" } }],
    ["20일선 방향", { slope: "same" }, { frame: { ...frame, slope20: "down" } }],
    ["60일선 방향", { slope60: true }, { frame: { ...frame, slope60: "flat" } }],
    ["마지막 봉 위치", { barPosition: true }, { frame: { ...frame, position: "below60" } }],
    ["길이", { dtw: false }, { dtwShift: 1 }],
    ["모든 봉 색", { dir: "all" }, { dirMismatches: 1 }],
    ["종목", { scope: "self" }, { code: "000660" }],
    ["같은 날짜", { sameDates: false }, { start: "2026-11-06", end: "2026-11-12" }],
    ["기간", { period: "1y" }, { end: "2025-11-05" }],
  ])("%s 조건을 좁히면 어긋나는 사례만 빠진다", (_, patch, differing) => {
    expect(leaves(patch)).toBe(false);
    expect(leaves(patch, differing)).toBe(true);
  });

  it("봉 색 80%는 다섯 봉에서 한 봉까지 다른 것을 남긴다", () => {
    expect(leaves({ dir: "most" }, { dirMismatches: 1 })).toBe(false);
    expect(leaves({ dir: "most" }, { dirMismatches: 2 })).toBe(true);
  });

  it("조건을 넓히거나 미리 알 수 없는 조건이면 아무 사례도 빼지 않는다", () => {
    const far = { frame: { ...frame, alignment: "bearish" as const }, dirMismatches: 3, dtwShift: 2 };
    expect(leaves({ align: false }, far)).toBe(false);
    expect(leaves({ vol: "spike" }, far)).toBe(false);
    expect(leaves({ pos: true }, far)).toBe(false);
  });
});
