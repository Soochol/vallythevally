import { describe, expect, test } from "vitest";
import {
  formatDayShortLabel,
  formatHistoryEdgeLine,
  formatHistoryStart,
  HISTORY_EDGE_TITLE,
  resolveHistoryEdge,
} from "./historyEdge";

describe("resolveHistoryEdge", () => {
  test("같은 해 첫 관측일 이전 날짜를 요청하면 before_earliest와 MM/DD부터 있습니다를 반환한다", () => {
    const edge = resolveHistoryEdge({
      requestedDate: "20261105",
      availableDays: ["20261109", "20261106"],
      absence: "day_not_collected",
    });

    expect(edge).toEqual({
      kind: "before_earliest",
      title: HISTORY_EDGE_TITLE.beforeEarliest,
      detail: "11/06부터 있습니다",
      earliestDay: "20261106",
      nearestDay: "20261106",
    });
    expect(formatHistoryEdgeLine(edge)).toBe("이 날짜 이전 자료는 없습니다 · 11/06부터 있습니다");
  });

  test("수집 기간 안에서 빠진 날짜를 요청하면 missing_day와 가장 가까운 관측일을 반환한다", () => {
    const edge = resolveHistoryEdge({
      requestedDate: "20261107",
      availableDays: ["20261106", "20261109"],
      absence: "day_not_collected",
    });

    expect(edge).toEqual({
      kind: "missing_day",
      title: HISTORY_EDGE_TITLE.missingDay,
      detail: null,
      nearestDay: "20261106",
    });
    expect(formatHistoryEdgeLine(edge)).toBe("이 날은 자료가 없습니다");

    const tieEdge = resolveHistoryEdge({
      requestedDate: "20261108",
      availableDays: ["20261106", "20261110"],
      absence: "day_not_collected",
    });
    expect(tieEdge.kind).toBe("missing_day");
    expect(tieEdge.nearestDay).toBe("20261106");
  });

  test("종목 자료가 없거나 빈 관측일 목록이면 no_symbol_data를 반환한다", () => {
    const uncollected = resolveHistoryEdge({
      requestedDate: "20261109",
      availableDays: ["20261106", "20261109"],
      absence: "symbol_not_collected",
    });
    expect(uncollected).toEqual({
      kind: "no_symbol_data",
      title: HISTORY_EDGE_TITLE.noSymbolData,
      detail: null,
      nearestDay: null,
    });
    expect(formatHistoryEdgeLine(uncollected)).toBe("이 종목은 자료가 없습니다");

    const emptyDays = resolveHistoryEdge({
      requestedDate: "20261109",
      availableDays: [],
      absence: "empty",
    });
    expect(emptyDays).toEqual({
      kind: "no_symbol_data",
      title: HISTORY_EDGE_TITLE.noSymbolData,
      detail: null,
      nearestDay: null,
    });
  });

  test("연도가 다른 첫 관측일은 YYYY/MM/DD부터 있습니다로 표기하고 ISO 날짜도 지원한다", () => {
    const compactCrossYear = resolveHistoryEdge({
      requestedDate: "20251230",
      availableDays: ["20260105", "20260106"],
      absence: "day_not_collected",
    });
    expect(compactCrossYear).toEqual({
      kind: "before_earliest",
      title: HISTORY_EDGE_TITLE.beforeEarliest,
      detail: "2026/01/05부터 있습니다",
      earliestDay: "20260105",
      nearestDay: "20260105",
    });
    expect(formatHistoryStart("2026-01-05", "2025-12-30")).toBe("2026/01/05부터 있습니다");
    expect(formatHistoryStart("2026-06-15", "2026-11-09")).toBe("06/15부터 있습니다");
    expect(formatDayShortLabel("2026-01-05", "2025-12-30")).toBe("2026/01/05");
  });

  test("availableDays가 없거나 비어 있어도 day_not_collected는 missing_day로 안전하게 떨어진다", () => {
    const unmocked = resolveHistoryEdge({
      requestedDate: "20261105",
      absence: "day_not_collected",
    });
    expect(unmocked).toEqual({
      kind: "missing_day",
      title: HISTORY_EDGE_TITLE.missingDay,
      detail: null,
      nearestDay: null,
    });

    const emptyArray = resolveHistoryEdge({
      requestedDate: "20261105",
      availableDays: [],
      absence: "day_not_collected",
    });
    expect(emptyArray).toEqual({
      kind: "missing_day",
      title: HISTORY_EDGE_TITLE.missingDay,
      detail: null,
      nearestDay: null,
    });
  });
});
