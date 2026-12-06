import { describe, expect, test, vi } from "vitest";
import {
  formatHistoryEdgeLine,
  formatHistoryStart,
  HISTORY_EDGE_TITLE,
  NO_SYMBOL_DATA_EDGE,
  resolveHistoryEdge,
  resolveHistoryEdgeNotice,
} from "./historyEdge";

describe("resolveHistoryEdge", () => {
  test("같은 해 첫 관측일 이전 날짜를 요청하면 before_earliest와 MM/DD부터 있습니다를 반환한다", () => {
    const edge = resolveHistoryEdge({
      requestedDate: "20261105",
      availableDays: ["20261109", "20261106"],
      absence: "day_not_collected",
      today: "20261109",
    });

    expect(edge).toEqual({
      kind: "before_earliest",
      title: HISTORY_EDGE_TITLE.beforeEarliest,
      detail: "11/06부터 있습니다",
    });
    expect(formatHistoryEdgeLine(edge)).toBe("이 날짜 이전 자료는 없습니다 · 11/06부터 있습니다");
  });

  test("symbol_not_collected여도 availableDays가 있으면 첫 날 이전은 before_earliest, 이후 빈 날은 missing_day를 반환한다", () => {
    const beforeEarliest = resolveHistoryEdge({
      requestedDate: "20261105",
      availableDays: ["20261109", "20261106"],
      absence: "symbol_not_collected",
      today: "20261109",
    });
    expect(beforeEarliest).toEqual({
      kind: "before_earliest",
      title: HISTORY_EDGE_TITLE.beforeEarliest,
      detail: "11/06부터 있습니다",
    });

    const singleGap = resolveHistoryEdge({
      requestedDate: "20261107",
      availableDays: ["20261106", "20261109"],
      absence: "symbol_not_collected",
      today: "20261109",
    });
    expect(singleGap).toEqual({
      kind: "missing_day",
      title: HISTORY_EDGE_TITLE.missingDay,
      detail: null,
    });
  });

  test("수집 기간 안에서 빠진 날짜를 요청하면 missing_day를 반환한다", () => {
    const edge = resolveHistoryEdge({
      requestedDate: "20261107",
      availableDays: ["20261106", "20261109"],
      absence: "day_not_collected",
      today: "20261109",
    });

    expect(edge).toEqual({
      kind: "missing_day",
      title: HISTORY_EDGE_TITLE.missingDay,
      detail: null,
    });
    expect(formatHistoryEdgeLine(edge)).toBe("이 날은 자료가 없습니다");
  });

  test("관측일이 없을 때 symbol_not_collected이거나 빈 관측일 목록이면 no_symbol_data를 반환한다", () => {
    const uncollectedNoDays = resolveHistoryEdge({
      requestedDate: "20261109",
      availableDays: [],
      absence: "symbol_not_collected",
      today: "20261109",
    });
    expect(uncollectedNoDays).toEqual({
      kind: "no_symbol_data",
      title: HISTORY_EDGE_TITLE.noSymbolData,
      detail: null,
    });
    expect(formatHistoryEdgeLine(uncollectedNoDays)).toBe("이 종목은 자료가 없습니다");

    const uncollectedUnknownDays = resolveHistoryEdge({
      requestedDate: "20261109",
      absence: "symbol_not_collected",
      today: "20261109",
    });
    expect(uncollectedUnknownDays).toEqual({
      kind: "no_symbol_data",
      title: HISTORY_EDGE_TITLE.noSymbolData,
      detail: null,
    });

    const emptyDays = resolveHistoryEdge({
      requestedDate: "20261109",
      availableDays: [],
      absence: "empty",
      today: "20261109",
    });
    expect(emptyDays).toEqual({
      kind: "no_symbol_data",
      title: HISTORY_EDGE_TITLE.noSymbolData,
      detail: null,
    });
  });

  test("today와 연도가 다른 첫 관측일은 YYYY/MM/DD부터 있습니다로 표기하고 같은 해면 MM/DD를 쓴다", () => {
    const prevYearInCurrentYear = resolveHistoryEdge({
      requestedDate: "20251105",
      availableDays: ["20251106", "20251107"],
      absence: "day_not_collected",
      today: "20260210",
    });
    expect(prevYearInCurrentYear).toEqual({
      kind: "before_earliest",
      title: HISTORY_EDGE_TITLE.beforeEarliest,
      detail: "2025/11/06부터 있습니다",
    });

    const currentYearFromPrevYearBar = resolveHistoryEdge({
      requestedDate: "20251230",
      availableDays: ["20260105", "20260106"],
      absence: "day_not_collected",
      today: "20260210",
    });
    expect(currentYearFromPrevYearBar).toEqual({
      kind: "before_earliest",
      title: HISTORY_EDGE_TITLE.beforeEarliest,
      detail: "01/05부터 있습니다",
    });

    expect(formatHistoryStart("2026-01-05", "2025-12-30")).toBe("2026/01/05부터 있습니다");
    expect(formatHistoryStart("2026-06-15", "2026-11-09")).toBe("06/15부터 있습니다");
  });

  test("availableDays가 없거나 비어 있어도 day_not_collected는 missing_day로 안전하게 떨어진다", () => {
    const unmocked = resolveHistoryEdge({
      requestedDate: "20261105",
      absence: "day_not_collected",
      today: "20261109",
    });
    expect(unmocked).toEqual({
      kind: "missing_day",
      title: HISTORY_EDGE_TITLE.missingDay,
      detail: null,
    });

    const emptyArray = resolveHistoryEdge({
      requestedDate: "20261105",
      availableDays: [],
      absence: "day_not_collected",
      today: "20261109",
    });
    expect(emptyArray).toEqual({
      kind: "missing_day",
      title: HISTORY_EDGE_TITLE.missingDay,
      detail: null,
    });
  });

  test("resolveHistoryEdgeNotice는 edge와 한 줄 reason을 함께 반환하고 시스템 시계에 의존하지 않는다", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse("2030-06-15T10:00:00+09:00"));
      expect(
        resolveHistoryEdgeNotice({
          requestedDate: "20261105",
          availableDays: ["20261106", "20261109"],
          absence: "day_not_collected",
          today: "20261109",
        }),
      ).toEqual({
        edge: {
          kind: "before_earliest",
          title: HISTORY_EDGE_TITLE.beforeEarliest,
          detail: "11/06부터 있습니다",
        },
        reason: "이 날짜 이전 자료는 없습니다 · 11/06부터 있습니다",
      });
      expect(
        resolveHistoryEdgeNotice({
          requestedDate: "20261107",
          availableDays: ["20261106", "20261109"],
          absence: "day_not_collected",
          today: "20261109",
        }),
      ).toEqual({
        edge: {
          kind: "missing_day",
          title: HISTORY_EDGE_TITLE.missingDay,
          detail: null,
        },
        reason: "이 날은 자료가 없습니다",
      });
      expect(resolveHistoryEdgeNotice({ absence: "symbol_not_collected", today: "20261109" })).toEqual({
        edge: NO_SYMBOL_DATA_EDGE,
        reason: "이 종목은 자료가 없습니다",
      });
      expect(NO_SYMBOL_DATA_EDGE).toEqual({
        kind: "no_symbol_data",
        title: HISTORY_EDGE_TITLE.noSymbolData,
        detail: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
