import { describe, expect, test } from "vitest";
import { rowKey, type WatchColumn, type WatchSection } from "../../lib/watchlist";
import {
  autoWatchColumnCount,
  capWatchLeases,
  flowAdjacentRow,
  flowColumnTailGroupId,
  planWatchColumns,
  planWatchFlow,
  WATCH_AUTO_COLUMN_WIDTH,
  WATCH_COLUMN_GAP,
  WATCH_MAX_COLUMNS,
  WATCH_MIN_COLUMN_WIDTH,
  WATCH_MULTICOL_MIN_WIDTH,
} from "./watchColumns";

const FULL_COLUMNS: readonly WatchColumn[] = ["price", "changeRate", "tradedValue", "program", "whale"];

const makeCodes = (count: number, base = 100_000): string[] =>
  Array.from({ length: count }, (_, i) => String(base + i));

describe("planWatchColumns", () => {
  test("자동 열 수는 276px 기준과 1px 간격으로 계산하고 최대 4열로 제한한다", () => {
    expect(WATCH_MIN_COLUMN_WIDTH).toBe(204);
    expect(WATCH_AUTO_COLUMN_WIDTH).toBe(276);
    expect(WATCH_COLUMN_GAP).toBe(1);
    expect(WATCH_MAX_COLUMNS).toBe(4);
    expect(WATCH_MULTICOL_MIN_WIDTH).toBe(409);

    expect(autoWatchColumnCount(400)).toBe(1);
    expect(autoWatchColumnCount(408)).toBe(1);
    expect(autoWatchColumnCount(552)).toBe(1);
    expect(autoWatchColumnCount(553)).toBe(2);
    expect(autoWatchColumnCount(820)).toBe(2);
    expect(autoWatchColumnCount(830)).toBe(3);
    expect(autoWatchColumnCount(1106)).toBe(3);
    expect(autoWatchColumnCount(1107)).toBe(4);
    expect(autoWatchColumnCount(1200)).toBe(4);
    expect(autoWatchColumnCount(2000)).toBe(4);
  });

  test("고정 열 수는 열 폭이 204px 미만이면 들어가는 최대 열 수로 줄이고 narrowed를 표시한다", () => {
    const narrowed3to2 = planWatchColumns({
      width: 500,
      choice: 3,
      chosen: FULL_COLUMNS,
      rowFontPx: 13,
      variant: "desktop",
    });
    expect(narrowed3to2.count).toBe(2);
    expect(narrowed3to2.narrowed).toBe(true);
    expect(narrowed3to2.columnWidth).toBe((500 - 1) / 2);
    expect(narrowed3to2.shown).toEqual(["price"]);
    expect(narrowed3to2.hidden).toEqual(["changeRate", "tradedValue", "program", "whale"]);

    const exact2 = planWatchColumns({
      width: 409,
      choice: 2,
      chosen: FULL_COLUMNS,
      rowFontPx: 13,
      variant: "desktop",
    });
    expect(exact2.count).toBe(2);
    expect(exact2.narrowed).toBe(false);
    expect(exact2.columnWidth).toBe(204);

    const belowMin = planWatchColumns({
      width: 408,
      choice: 2,
      chosen: FULL_COLUMNS,
      rowFontPx: 13,
      variant: "desktop",
    });
    expect(belowMin.count).toBe(1);
    expect(belowMin.narrowed).toBe(true);
    expect(belowMin.columnWidth).toBe(408);

    const fixed1BelowMin = planWatchColumns({
      width: 390,
      choice: 1,
      chosen: FULL_COLUMNS,
      rowFontPx: 13,
      variant: "desktop",
    });
    expect(fixed1BelowMin.count).toBe(1);
    expect(fixed1BelowMin.narrowed).toBe(false);
  });

  test("폰 셸은 폭과 선택에 관계없이 항상 1열로 폴백한다", () => {
    const phone = planWatchColumns({
      width: 900,
      choice: 4,
      chosen: FULL_COLUMNS,
      rowFontPx: 14,
      variant: "phone",
    });
    expect(phone.count).toBe(1);
    expect(phone.narrowed).toBe(false);
    expect(phone.shown).toEqual(FULL_COLUMNS);
    expect(phone.hidden).toEqual([]);
  });

  test("열 하나의 폭으로 표시 컬럼을 축약해 모든 열이 같은 컬럼 집합을 공유한다", () => {
    const fourAt1400 = planWatchColumns({
      width: 1400,
      choice: 4,
      chosen: FULL_COLUMNS,
      rowFontPx: 13,
      variant: "desktop",
    });
    expect(fourAt1400.count).toBe(4);
    expect(fourAt1400.columnWidth).toBeCloseTo((1400 - 3) / 4);
    expect(fourAt1400.shown).toEqual(["price", "changeRate", "tradedValue"]);
    expect(fourAt1400.hidden).toEqual(["program", "whale"]);

    const fourAt1200 = planWatchColumns({
      width: 1200,
      choice: 4,
      chosen: FULL_COLUMNS,
      rowFontPx: 13,
      variant: "desktop",
    });
    expect(fourAt1200.count).toBe(4);
    expect(fourAt1200.shown).toEqual(["price", "changeRate"]);
    expect(fourAt1200.hidden).toEqual(["tradedValue", "program", "whale"]);
  });

  test("밀도(rowFontPx·edgePx)에 맞춰 다열 임계치가 늘어나 max 밀도에서 가격 넘침과 등락률 조기 숨김을 막는다", () => {
    const maxNarrowed = planWatchColumns({
      width: 409,
      choice: 2,
      chosen: FULL_COLUMNS,
      rowFontPx: 14,
      edgePx: 18,
      variant: "desktop",
    });
    expect(maxNarrowed.count).toBe(1);
    expect(maxNarrowed.narrowed).toBe(true);

    const maxExact2 = planWatchColumns({
      width: 461,
      choice: 2,
      chosen: FULL_COLUMNS,
      rowFontPx: 14,
      edgePx: 18,
      variant: "desktop",
    });
    expect(maxExact2.count).toBe(2);
    expect(maxExact2.narrowed).toBe(false);
    expect(maxExact2.columnWidth).toBe(230);

    const maxAuto572 = planWatchColumns({
      width: 572,
      choice: "auto",
      chosen: FULL_COLUMNS,
      rowFontPx: 14,
      edgePx: 18,
      variant: "desktop",
    });
    expect(maxAuto572.count).toBe(1);
    expect(maxAuto572.shown).toContain("changeRate");

    const maxAuto615 = planWatchColumns({
      width: 615,
      choice: "auto",
      chosen: FULL_COLUMNS,
      rowFontPx: 14,
      edgePx: 18,
      variant: "desktop",
    });
    expect(maxAuto615.count).toBe(2);
    expect(maxAuto615.shown).toEqual(["price", "changeRate"]);

    const micro2 = planWatchColumns({
      width: 385,
      choice: 2,
      chosen: FULL_COLUMNS,
      rowFontPx: 11,
      edgePx: 6,
      variant: "desktop",
    });
    expect(micro2.count).toBe(2);
    expect(micro2.narrowed).toBe(false);

    const microGrouped2 = planWatchColumns({
      width: 385,
      choice: 2,
      chosen: FULL_COLUMNS,
      rowFontPx: 11,
      edgePx: 6,
      grouped: true,
      variant: "desktop",
    });
    expect(microGrouped2.count).toBe(1);
    expect(microGrouped2.narrowed).toBe(true);

    const microGroupedAuto = planWatchColumns({
      width: 529,
      choice: "auto",
      chosen: FULL_COLUMNS,
      rowFontPx: 11,
      edgePx: 6,
      grouped: true,
      variant: "desktop",
    });
    expect(microGroupedAuto.count).toBe(1);

    const ultraGrouped2 = planWatchColumns({
      width: 393,
      choice: 2,
      chosen: FULL_COLUMNS,
      rowFontPx: 12,
      edgePx: 8,
      grouped: true,
      variant: "desktop",
    });
    expect(ultraGrouped2.count).toBe(1);
    expect(ultraGrouped2.narrowed).toBe(true);

    const ultraGroupedAuto = planWatchColumns({
      width: 537,
      choice: "auto",
      chosen: FULL_COLUMNS,
      rowFontPx: 12,
      edgePx: 8,
      grouped: true,
      variant: "desktop",
    });
    expect(ultraGroupedAuto.count).toBe(1);
  });
});

describe("planWatchFlow", () => {
  test("열 우선으로 열당 K칸씩 채우고 24번째 종목을 2열 첫 줄에 배치한다", () => {
    const symbols = makeCodes(60);
    const sections: WatchSection[] = [{ group: { id: "g0", name: "기본", symbols }, symbols }];
    const plan = planWatchFlow({
      sections,
      grouped: false,
      collapsed: [],
      columnCount: 4,
      viewportHeight: 744,
      rowHeight: 32,
      scrollTop: 0,
    });

    expect(plan.rowsPerColumn).toBe(23);
    expect(plan.pageHeight).toBe(744);
    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]!.columns[0]).toHaveLength(23);
    expect(plan.pages[0]!.columns[1]).toHaveLength(23);
    expect(plan.pages[0]!.columns[2]).toHaveLength(14);
    expect(plan.pages[0]!.columns[3]).toHaveLength(0);

    expect(plan.coord(rowKey({ code: symbols[0]!, groupId: "g0" }))).toEqual({ page: 0, col: 0, row: 0 });
    expect(plan.coord(rowKey({ code: symbols[22]!, groupId: "g0" }))).toEqual({ page: 0, col: 0, row: 22 });
    expect(plan.coord(rowKey({ code: symbols[23]!, groupId: "g0" }))).toEqual({ page: 0, col: 1, row: 0 });
    expect(plan.coord(rowKey({ code: symbols[46]!, groupId: "g0" }))).toEqual({ page: 0, col: 2, row: 0 });
    expect(plan.coord(rowKey({ code: "999999", groupId: "g0" }))).toBeNull();
  });

  test("그룹 머리가 열 맨 아래에 홀로 남으면 빈 칸으로 밀고 다음 열 맨 위에 첫 종목과 함께 둔다", () => {
    const g1 = makeCodes(4, 200_000);
    const g2 = makeCodes(3, 300_000);
    const g3 = makeCodes(2, 400_000);
    const sections: WatchSection[] = [
      { group: { id: "g1", name: "첫째", symbols: g1 }, symbols: g1 },
      { group: { id: "g2", name: "둘째", symbols: g2 }, symbols: g2 },
      { group: { id: "g3", name: "셋째", symbols: g3 }, symbols: g3 },
    ];
    const plan = planWatchFlow({
      sections,
      grouped: true,
      collapsed: [],
      columnCount: 3,
      viewportHeight: 6 * 32,
      rowHeight: 32,
      scrollTop: 0,
    });

    expect(plan.rowsPerColumn).toBe(6);
    const col0 = plan.pages[0]!.columns[0]!;
    const col1 = plan.pages[0]!.columns[1]!;
    expect(col0).toHaveLength(6);
    expect(col0[0]!.kind).toBe("head");
    expect(col0[5]!.kind).toBe("spacer");
    expect(col1[0]).toEqual({ kind: "head", groupId: "g2", sectionIndex: 1 });
    expect(col1[1]).toEqual({ kind: "row", ref: { code: g2[0]!, groupId: "g2" }, index: 0, sectionIndex: 1 });
    expect(plan.coord(rowKey({ code: g2[0]!, groupId: "g2" }))).toEqual({ page: 0, col: 1, row: 1 });
  });

  test("접힌 그룹은 머리 한 칸만 차지하고 열 맨 아래여도 다음 열로 밀지 않는다", () => {
    const g1 = makeCodes(4, 200_000);
    const g2 = makeCodes(3, 300_000);
    const sections: WatchSection[] = [
      { group: { id: "g1", name: "첫째", symbols: g1 }, symbols: g1 },
      { group: { id: "g2", name: "둘째", symbols: g2 }, symbols: g2 },
    ];
    const plan = planWatchFlow({
      sections,
      grouped: true,
      collapsed: ["g2"],
      columnCount: 2,
      viewportHeight: 6 * 32,
      rowHeight: 32,
      scrollTop: 0,
    });

    const col0 = plan.pages[0]!.columns[0]!;
    expect(col0).toHaveLength(6);
    expect(col0[5]).toEqual({ kind: "head", groupId: "g2", sectionIndex: 1 });
    expect(plan.pages[0]!.columns[1]).toHaveLength(0);
    expect(plan.leased).toEqual(g1);
  });

  test("페이지 가상화는 보이는 페이지 앞뒤 1페이지만 렌더하고 lease는 보이는 페이지 종목만 잡는다", () => {
    const symbols = makeCodes(300);
    const sections: WatchSection[] = [{ group: { id: "g0", name: "기본", symbols }, symbols }];
    const pageH = 10 * 32;
    const planPage0 = planWatchFlow({
      sections,
      grouped: false,
      collapsed: [],
      columnCount: 4,
      viewportHeight: pageH,
      rowHeight: 32,
      scrollTop: 0,
    });
    expect(planPage0.pages).toHaveLength(8);
    expect(planPage0.visiblePages).toEqual([0]);
    expect(planPage0.renderPages).toEqual([0, 1]);
    expect(planPage0.leased).toEqual(symbols.slice(0, 40));

    const planPage3 = planWatchFlow({
      sections,
      grouped: false,
      collapsed: [],
      columnCount: 4,
      viewportHeight: pageH,
      rowHeight: 32,
      scrollTop: 3 * pageH,
    });
    expect(planPage3.visiblePages).toEqual([3]);
    expect(planPage3.renderPages).toEqual([2, 3, 4]);
    expect(planPage3.leased).toEqual(symbols.slice(120, 160));
  });

  test("기본 planWatchFlow와 capWatchLeases는 120종목을 넘어도 보이는 종목 전체를 lease한다", () => {
    const symbols = makeCodes(140);
    const sections: WatchSection[] = [{ group: { id: "g0", name: "기본", symbols }, symbols }];
    const plan = planWatchFlow({
      sections,
      grouped: false,
      collapsed: [],
      columnCount: 4,
      viewportHeight: 35 * 22,
      rowHeight: 22,
      scrollTop: 0,
    });

    expect(plan.visibleSymbols).toHaveLength(140);
    expect(plan.leased).toEqual(symbols);
    expect(plan.overflow).toEqual([]);

    const winA = makeCodes(90, 100_000);
    const winB = [...winA.slice(0, 20), ...makeCodes(60, 200_000)];
    const uncapped = capWatchLeases([winA, winB]);
    expect(uncapped.leased).toEqual([...winA, ...makeCodes(60, 200_000)]);
    expect(uncapped.overflow).toEqual([]);
  });

  test("명시한 lease 상한을 넘으면 앞쪽 상한 개수만 lease하고 나머지는 overflow로 분리한다", () => {
    const symbols = makeCodes(140);
    const sections: WatchSection[] = [{ group: { id: "g0", name: "기본", symbols }, symbols }];
    const plan = planWatchFlow({
      sections,
      grouped: false,
      collapsed: [],
      columnCount: 4,
      viewportHeight: 35 * 22,
      rowHeight: 22,
      scrollTop: 0,
      leaseCap: 120,
    });

    expect(plan.visibleSymbols).toHaveLength(140);
    expect(plan.leased).toHaveLength(120);
    expect(plan.leased).toEqual(symbols.slice(0, 120));
    expect(plan.overflow).toEqual(symbols.slice(120));
  });

  test("여러 창 lease를 합칠 때 중복을 제거하고 명시한 상한에서 자른다", () => {
    const winA = makeCodes(90, 100_000);
    const winB = [...winA.slice(0, 20), ...makeCodes(60, 200_000)];
    const result = capWatchLeases([winA, winB], 120);
    expect(result.leased).toHaveLength(120);
    expect(result.leased.slice(0, 90)).toEqual(winA);
    expect(result.leased.slice(90)).toEqual(makeCodes(30, 200_000));
    expect(result.overflow).toEqual(makeCodes(30, 200_030));
  });

  test("좌우 방향 이동은 같은 높이 옆 열로 이동하고 끝 열에서는 멈추며 짧은 열은 마지막 줄에 맞춘다", () => {
    const symbols = makeCodes(50);
    const sections: WatchSection[] = [{ group: { id: "g0", name: "기본", symbols }, symbols }];
    const plan = planWatchFlow({
      sections,
      grouped: false,
      collapsed: [],
      columnCount: 3,
      viewportHeight: 23 * 32,
      rowHeight: 32,
      scrollTop: 0,
    });

    const row4Col0 = rowKey({ code: symbols[4]!, groupId: "g0" });
    expect(flowAdjacentRow(plan, row4Col0, { axis: "col", delta: 1 })).toEqual({ code: symbols[27]!, groupId: "g0" });
    expect(flowAdjacentRow(plan, row4Col0, { axis: "col", delta: -1 })).toBeNull();

    const row10Col1 = rowKey({ code: symbols[23 + 10]!, groupId: "g0" });
    expect(flowAdjacentRow(plan, row10Col1, { axis: "col", delta: 1 })).toEqual({ code: symbols[49]!, groupId: "g0" });

    const lastColRow = rowKey({ code: symbols[49]!, groupId: "g0" });
    expect(flowAdjacentRow(plan, lastColRow, { axis: "col", delta: 1 })).toBeNull();
  });

  test("페이지 단위 이동은 다음·이전 페이지의 같은 열과 높이를 고른다", () => {
    const symbols = makeCodes(100);
    const sections: WatchSection[] = [{ group: { id: "g0", name: "기본", symbols }, symbols }];
    const plan = planWatchFlow({
      sections,
      grouped: false,
      collapsed: [],
      columnCount: 2,
      viewportHeight: 10 * 32,
      rowHeight: 32,
      scrollTop: 0,
    });

    const p0c1r3 = rowKey({ code: symbols[13]!, groupId: "g0" });
    expect(flowAdjacentRow(plan, p0c1r3, { axis: "page", delta: 1 })).toEqual({ code: symbols[33]!, groupId: "g0" });
    expect(flowAdjacentRow(plan, p0c1r3, { axis: "page", delta: -1 })).toEqual({ code: symbols[0]!, groupId: "g0" });

    const p1c1r3 = rowKey({ code: symbols[33]!, groupId: "g0" });
    expect(flowAdjacentRow(plan, p1c1r3, { axis: "page", delta: -1 })).toEqual({ code: symbols[13]!, groupId: "g0" });
  });

  test("열 빈 바닥 드롭 대상은 그 열의 마지막 그룹이고 빈 열이면 앞선 열의 마지막 그룹을 고른다", () => {
    const g1 = makeCodes(3, 200_000);
    const g2 = makeCodes(2, 300_000);
    const sections: WatchSection[] = [
      { group: { id: "g1", name: "반도체", symbols: g1 }, symbols: g1 },
      { group: { id: "g2", name: "2차전지", symbols: g2 }, symbols: g2 },
    ];
    const plan = planWatchFlow({
      sections,
      grouped: true,
      collapsed: [],
      columnCount: 3,
      viewportHeight: 5 * 32,
      rowHeight: 32,
      scrollTop: 0,
    });

    expect(flowColumnTailGroupId(plan, 0, 0, sections, true)).toBe("g1");
    expect(flowColumnTailGroupId(plan, 0, 1, sections, true)).toBe("g2");
    expect(flowColumnTailGroupId(plan, 0, 2, sections, true)).toBe("g2");
    expect(flowColumnTailGroupId(plan, 0, 0, [sections[0]!], false)).toBe("g1");
  });
});
