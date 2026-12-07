import { describe, expect, it } from "vitest";
import { computeRrgBounds, projectRrgPoint } from "./proFormat";
import {
  QUADRANT_BADGE_BOXES,
  RRG_PAD_B,
  RRG_PAD_L,
  RRG_PAD_R,
  RRG_PAD_T,
  RRG_SVG_H,
  RRG_SVG_W,
  boxesOverlap,
  labelBoxOf,
  pickTrailCodes,
  placeNodeLabels,
  resolveActiveLabel,
} from "./rrgPlotModel";

const items = (count: number) =>
  Array.from({ length: count }, (_, idx) => ({ code: `T${String(idx + 1).padStart(3, "0")}` }));

describe("pickTrailCodes", () => {
  it("받은 순서에서 앞의 limit개만 고른다", () => {
    const list = items(60);
    const top12 = pickTrailCodes(list, 12, null, null);
    expect(top12.size).toBe(12);
    expect(top12.has("T001")).toBe(true);
    expect(top12.has("T012")).toBe(true);
    expect(top12.has("T013")).toBe(false);

    const top30 = pickTrailCodes(list, 30, null, null);
    expect(top30.size).toBe(30);
    expect(top30.has("T030")).toBe(true);
    expect(top30.has("T031")).toBe(false);

    const all = pickTrailCodes(list, "all", null, null);
    expect(all.size).toBe(60);
    expect(all.has("T060")).toBe(true);
  });

  it("고정·올린 계열은 상위 밖이라도 포함하고 목록에 없는 코드는 넣지 않는다", () => {
    const list = items(60);
    const picked = pickTrailCodes(list, 12, "T040", "T055");
    expect(picked.size).toBe(14);
    expect(picked.has("T040")).toBe(true);
    expect(picked.has("T055")).toBe(true);

    const dup = pickTrailCodes(list, 12, "T003", "T003");
    expect(dup.size).toBe(12);

    const filtered = list.slice(20, 35);
    const inFiltered = pickTrailCodes(filtered, 12, "T001", "T035");
    expect(inFiltered.size).toBe(13);
    expect(inFiltered.has("T001")).toBe(false);
    expect(inFiltered.has("T021")).toBe(true);
    expect(inFiltered.has("T032")).toBe(true);
    expect(inFiltered.has("T035")).toBe(true);
  });
});

describe("placeNodeLabels and resolveActiveLabel", () => {
  const center = { x: (RRG_PAD_L + RRG_SVG_W - RRG_PAD_R) / 2, y: (RRG_PAD_T + RRG_SVG_H - RRG_PAD_B) / 2 };

  it("기본 견본의 HBM·AI반도체 이름표는 주도 사분면 배지와 겹치지 않는다", () => {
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
    const placed = placeNodeLabels(entries, project({ rsRatio: 100, rsMomentum: 100 }));

    const label = placed.get("301");
    expect(label).toBeDefined();
    const box = labelBoxOf(label!, "HBM·AI반도체");
    for (const badge of QUADRANT_BADGE_BOXES) {
      expect(boxesOverlap(box, badge)).toBe(false);
    }
  });

  it("점이 네 사분면 배지 한가운데 놓여도 활성 이름표는 배지와 겹치지 않는다", () => {
    for (const badge of QUADRANT_BADGE_BOXES) {
      const head = { x: (badge.x1 + badge.x2) / 2, y: (badge.y1 + badge.y2) / 2 };
      const label = resolveActiveLabel("HBM·AI반도체", head, center);
      const box = labelBoxOf(label, "HBM·AI반도체");
      for (const other of QUADRANT_BADGE_BOXES) {
        expect(boxesOverlap(box, other)).toBe(false);
      }
      expect(box.x1).toBeGreaterThanOrEqual(RRG_PAD_L + 4);
      expect(box.x2).toBeLessThanOrEqual(RRG_SVG_W - RRG_PAD_R - 4);
      expect(box.y1).toBeGreaterThanOrEqual(RRG_PAD_T + 4);
      expect(box.y2).toBeLessThanOrEqual(RRG_SVG_H - RRG_PAD_B - 4);
    }
  });

  it("활성 이름표는 이미 배치된 인접 이름표 상자를 피해 겹치지 않게 놓는다", () => {
    const head = { x: 480, y: 180 };
    const occupied = [
      labelBoxOf({ x: head.x + 12, y: head.y + 4, anchor: "start" }, "인접계열A"),
      labelBoxOf({ x: head.x - 12, y: head.y + 4, anchor: "end" }, "인접계열B"),
    ];
    const resolved = resolveActiveLabel("활성계열", head, center, occupied);
    const box = labelBoxOf(resolved, "활성계열");
    for (const existing of occupied) {
      expect(boxesOverlap(box, existing)).toBe(false);
    }
  });
});
