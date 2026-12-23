import { describe, expect, it } from "vitest";
import { boxesOverlap, placeRibbonLabels, ribbonLabelBox, type RibbonLabelRequest } from "./journalRibbonLabels";

const BOUNDS = { x0: 60, x1: 900, y0: 52, y1: 244 };

const request = (id: string, dotX: number, dotY: number, priority: number): RibbonLabelRequest => ({
  id,
  text: `${id} −3.7만`,
  fontSize: 12,
  dotX,
  dotY,
  preferBelow: true,
  priority,
});

function expectClear(requests: readonly RibbonLabelRequest[]) {
  const placed = placeRibbonLabels(requests, BOUNDS);
  const boxes = requests.flatMap((r) => {
    const spot = placed.get(r.id);
    return spot === undefined ? [] : [ribbonLabelBox(r.text, r.fontSize, spot)];
  });
  boxes.forEach((box, index) => {
    for (const other of boxes.slice(index + 1)) expect(boxesOverlap(box, other)).toBe(false);
    for (const { dotX, dotY } of requests) {
      expect(boxesOverlap(box, { x0: dotX - 5, x1: dotX + 5, y0: dotY - 5, y1: dotY + 5 })).toBe(false);
    }
  });
  return placed;
}

describe("시간 그래프 이름표 자리", () => {
  it("가까운 점의 이름표는 서로와 점을 피한다", () => {
    const placed = expectClear([request("한미반도체", 700, 110, 1), request("한화에어로스페이스", 740, 116, 3)]);
    expect(placed.size).toBe(2);
  });

  it("자리가 모자라면 덜 중요한 이름표부터 뺀다", () => {
    const crowd = Array.from({ length: 12 }, (_, index) => request(`종목${index}`, 400 + index * 3, 150, index));
    const placed = expectClear(crowd);
    expect(placed.size).toBeLessThan(crowd.length);
    expect(placed.has("종목11")).toBe(true);
  });
});
