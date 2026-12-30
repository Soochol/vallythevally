import { describe, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { dropCenter, followGrips, stepDrop, type Drop, type EdgeGrips, type GrippedEdge } from "./edgeDropMotion";

const LEFT: GrippedEdge = { window: windowId("cell-0"), side: "end", edge: 400, start: 0, length: 600 };
const TOP_RIGHT: GrippedEdge = { window: windowId("cell-1"), side: "start", edge: 408, start: 0, length: 296 };
const BOTTOM_RIGHT: GrippedEdge = { window: windowId("watchlist"), side: "start", edge: 408, start: 304, length: 296 };
const grips = (edges: readonly GrippedEdge[]): EdgeGrips => ({ axis: "x", at: 100, edges });

function run(drops: Map<string, Drop>, frames: number) {
  for (let frame = 0; frame < frames; frame += 1) {
    for (const [key, drop] of drops) {
      stepDrop(drop, 0.016, 0);
      if (drop.leaving && drop.opacity < 0.04) drops.delete(key);
    }
  }
}

describe("경계의 물방울", () => {
  test("틈 가운데 한 자리에서 나와 바뀔 창마다 안쪽 가장자리로 갈라진다", () => {
    const drops = new Map<string, Drop>();
    followGrips(drops, grips([LEFT, TOP_RIGHT, BOTTOM_RIGHT]), 0);
    expect([...drops.values()].map((drop) => [dropCenter(drop), drop.at.along])).toEqual([[404, 100], [404, 100], [404, 100]]);
    run(drops, 120);
    const [left, top, bottom] = [...drops.values()];
    expect(dropCenter(left!)).toBeCloseTo(395, 0);
    expect(dropCenter(top!)).toBeCloseTo(413, 0);
    expect(top!.at.along).toBeCloseTo(100, 0);
    expect(bottom!.at.along).toBeCloseTo(325, 0);
  });

  test("한 창만 잡으면 나머지가 그 창의 물방울로 모이고 사라진다", () => {
    const drops = new Map<string, Drop>();
    followGrips(drops, grips([LEFT, TOP_RIGHT]), 0);
    run(drops, 120);
    followGrips(drops, grips([LEFT]), 0);
    const leaving = [...drops.values()].find((drop) => drop.leaving)!;
    expect(leaving.window).toBe(TOP_RIGHT.window);
    expect(dropCenter({ ...leaving, at: leaving.goal })).toBeCloseTo(395, 5);
    run(drops, 120);
    expect([...drops.values()].map((drop) => drop.window)).toEqual([LEFT.window]);
  });

  test("경계를 벗어나면 모두 틈으로 돌아가 사라진다", () => {
    const drops = new Map<string, Drop>();
    followGrips(drops, grips([LEFT, TOP_RIGHT]), 0);
    run(drops, 120);
    followGrips(drops, null, 100);
    expect([...drops.values()].map((drop) => dropCenter({ ...drop, at: drop.goal }))).toEqual([404, 404]);
    run(drops, 120);
    expect(drops.size).toBe(0);
  });
});
