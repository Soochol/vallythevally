import { describe, expect, it } from "vitest";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import { computeRrgBounds, projectRrgPoint } from "./proFormat";
import {
  QUADRANT_CORNER_BOXES,
  RRG_PAD_B,
  RRG_PAD_L,
  RRG_PAD_R,
  RRG_PAD_T,
  RRG_SVG_H,
  RRG_SVG_W,
  boxesOverlap,
  defaultTrailCodes,
  groupAndSortRrgSeries,
  labelBoxOf,
  placeNodeLabels,
  resolveActiveLabel,
  resolveActiveTrailCodes,
  rrgAxisTicks,
  toggleSort,
  toggleTrailSelection,
  trailSlotMap,
  type RrgSelection,
} from "./rrgPlotModel";

const sampleList: MarketOverviewRrgSeries[] = [
  { code: "A", name: "주도강함", quadrant: "leading", changeRate: 3.45, memberCount: 10, points: [{ date: "2026-11-09", rsRatio: 102.4, rsMomentum: 101.9 }] },
  { code: "B", name: "힘빠짐", quadrant: "weakening", changeRate: 0.65, memberCount: 8, points: [{ date: "2026-11-09", rsRatio: 101.1, rsMomentum: 99.2 }] },
  { code: "C", name: "소외급락", quadrant: "lagging", changeRate: -2.85, memberCount: 9, points: [{ date: "2026-11-09", rsRatio: 98.0, rsMomentum: 98.4 }] },
  { code: "D", name: "강해짐", quadrant: "improving", changeRate: 1.42, memberCount: 7, points: [{ date: "2026-11-09", rsRatio: 99.5, rsMomentum: 101.3 }] },
  { code: "E", name: "주도약함", quadrant: "leading", changeRate: 0.9, memberCount: 6, points: [{ date: "2026-11-09", rsRatio: 100.8, rsMomentum: 100.4 }] },
];

describe("rrgPlotModel selection and slots", () => {
  it("기본 궤적은 1일 수익률 절댓값 상위 3개다", () => {
    expect(defaultTrailCodes(sampleList)).toEqual(["A", "C", "D"]);
    expect(resolveActiveTrailCodes({ kind: "default" }, sampleList)).toEqual(["A", "C", "D"]);
  });

  it("직접 하나라도 고르면 기본 3개는 사라지고 다시 누르면 꺼지며 5번째는 가장 먼저 켠 것을 밀어낸다", () => {
    let sel: RrgSelection = { kind: "default" };
    sel = toggleTrailSelection(sel, "B");
    expect(sel).toEqual({ kind: "custom", codes: ["B"] });
    sel = toggleTrailSelection(sel, "E");
    sel = toggleTrailSelection(sel, "A");
    sel = toggleTrailSelection(sel, "C");
    expect(sel).toEqual({ kind: "custom", codes: ["B", "E", "A", "C"] });

    sel = toggleTrailSelection(sel, "D");
    expect(sel).toEqual({ kind: "custom", codes: ["E", "A", "C", "D"] });

    sel = toggleTrailSelection(sel, "A");
    expect(sel).toEqual({ kind: "custom", codes: ["E", "C", "D"] });

    expect(resolveActiveTrailCodes(sel, sampleList.filter((item) => item.quadrant === "leading"))).toEqual(["E"]);
    const filteredToggle = toggleTrailSelection(sel, "A", new Set(["E"]));
    expect(filteredToggle).toEqual({ kind: "custom", codes: ["E", "A"] });
    expect(Array.from(trailSlotMap(["E", "A", "C", "D"]).entries())).toEqual([
      ["E", 0],
      ["A", 1],
      ["C", 2],
      ["D", 3],
    ]);
  });
});

describe("groupAndSortRrgSeries and toggleSort", () => {
  it("사분면 순서대로 묶고 빈 사분면은 빼며 열 머리 정렬 방향을 전환한다", () => {
    const grouped = groupAndSortRrgSeries(sampleList, { key: "changeRate", dir: "descending" });
    expect(grouped.map((group) => group.quadrant)).toEqual(["leading", "improving", "weakening", "lagging"]);
    expect(grouped[0]!.items.map((item) => item.code)).toEqual(["A", "E"]);

    const flipped = toggleSort({ key: "changeRate", dir: "descending" }, "changeRate");
    expect(flipped).toEqual({ key: "changeRate", dir: "ascending" });
    expect(groupAndSortRrgSeries(sampleList, flipped)[0]!.items.map((item) => item.code)).toEqual(["E", "A"]);

    const byRatio = toggleSort(flipped, "rsRatio");
    expect(byRatio).toEqual({ key: "rsRatio", dir: "descending" });
    expect(groupAndSortRrgSeries(sampleList, byRatio)[0]!.items.map((item) => item.code)).toEqual(["A", "E"]);

    const onlyLeading = groupAndSortRrgSeries(
      sampleList.filter((item) => item.quadrant === "leading"),
      { key: "rsMomentum", dir: "ascending" },
    );
    expect(onlyLeading).toHaveLength(1);
    expect(onlyLeading[0]!.items.map((item) => item.code)).toEqual(["E", "A"]);
  });
});

describe("rrgAxisTicks", () => {
  it("폭에 맞는 간격으로 눈금을 만들고 범위 안에 100이 있으면 포함한다", () => {
    expect(rrgAxisTicks(99.75, 101.25)).toEqual([99.75, 100, 100.25, 100.5, 100.75, 101, 101.25]);
    expect(rrgAxisTicks(98.4, 101.6)).toEqual([98.5, 99, 99.5, 100, 100.5, 101, 101.5]);
    const wide = rrgAxisTicks(94.2, 106.8);
    expect(wide).toContain(100);
    expect(wide.every((tick) => tick >= 94.2 && tick <= 106.8)).toBe(true);
  });
});

describe("placeNodeLabels and resolveActiveLabel", () => {
  it("기본 견본의 이름표는 사분면 모서리 글자와 겹치지 않는다", () => {
    const series = [
      { code: "301", name: "HBM·AI반도체", quadrant: "leading" as const, changeRate: 3.45, memberCount: 24, points: [{ date: "2026-11-09", rsRatio: 102.4, rsMomentum: 101.9 }] },
      { code: "302", name: "조선·방산", quadrant: "weakening" as const, changeRate: 0.65, memberCount: 16, points: [{ date: "2026-11-09", rsRatio: 101.1, rsMomentum: 99.2 }] },
      { code: "303", name: "2차전지 소재", quadrant: "lagging" as const, changeRate: -1.85, memberCount: 18, points: [{ date: "2026-11-09", rsRatio: 98.0, rsMomentum: 98.4 }] },
      { code: "304", name: "바이오 신약", quadrant: "improving" as const, changeRate: 1.42, memberCount: 15, points: [{ date: "2026-11-09", rsRatio: 99.5, rsMomentum: 101.3 }] },
    ];
    const bounds = computeRrgBounds(series);
    const innerW = RRG_SVG_W - RRG_PAD_L - RRG_PAD_R;
    const innerH = RRG_SVG_H - RRG_PAD_T - RRG_PAD_B;
    const project = (pt: { rsRatio: number; rsMomentum: number }) => {
      const raw = projectRrgPoint(pt, bounds, innerW, innerH, 0);
      return { x: RRG_PAD_L + raw.x, y: RRG_PAD_T + raw.y };
    };
    const entries = series.map((item) => ({ series: item, head: project(item.points[0]!) }));
    const placed = placeNodeLabels(entries);

    expect(placed.size).toBe(4);
    for (const item of series) {
      const label = placed.get(item.code)!;
      const box = labelBoxOf(label, item.name);
      for (const corner of QUADRANT_CORNER_BOXES) {
        expect(boxesOverlap(box, corner)).toBe(false);
      }
    }
  });

  it("점이 네 사분면 모서리 한가운데 놓여도 이름표는 모서리 글자와 겹치지 않는다", () => {
    for (const corner of QUADRANT_CORNER_BOXES) {
      const head = { x: (corner.x1 + corner.x2) / 2, y: (corner.y1 + corner.y2) / 2 };
      const label = resolveActiveLabel("HBM·AI반도체", head);
      const box = labelBoxOf(label, "HBM·AI반도체");
      for (const other of QUADRANT_CORNER_BOXES) {
        expect(boxesOverlap(box, other)).toBe(false);
      }
      expect(box.x1).toBeGreaterThanOrEqual(RRG_PAD_L + 4);
      expect(box.x2).toBeLessThanOrEqual(RRG_SVG_W - RRG_PAD_R - 4);
      expect(box.y1).toBeGreaterThanOrEqual(RRG_PAD_T + 4);
      expect(box.y2).toBeLessThanOrEqual(RRG_SVG_H - RRG_PAD_B - 4);
    }
  });

  it("활성 이름표는 이미 배치된 인접 이름표 상자를 피해 겹치지 않게 놓는다", () => {
    const head = { x: 260, y: 180 };
    const occupied = [
      labelBoxOf({ x: head.x + 10, y: head.y - 6, anchor: "start" }, "인접계열A"),
      labelBoxOf({ x: head.x - 10, y: head.y - 6, anchor: "end" }, "인접계열B"),
    ];
    const resolved = resolveActiveLabel("활성계열", head, occupied);
    const box = labelBoxOf(resolved, "활성계열");
    for (const existing of occupied) {
      expect(boxesOverlap(box, existing)).toBe(false);
    }
  });
});
