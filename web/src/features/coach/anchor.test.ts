import { expect, test } from "vitest";
import { placeCoachCard, selectorsForCoachStep, unionRects } from "./anchor";
import { COACH_STEPS } from "./tour";

test("unionRects는 없거나 크기가 0인 사각형에 null을 돌려주고 여러 사각형을 합쳐 뷰포트 안으로 자른다", () => {
  const viewport = { w: 1280, h: 800 };
  expect(unionRects([], viewport)).toBeNull();
  expect(unionRects([{ x: 10, y: 10, w: 0, h: 40 }], viewport)).toBeNull();
  expect(unionRects([{ x: 10, y: 10, w: 40, h: 0 }], viewport)).toBeNull();

  const merged = unionRects(
    [
      { x: 2, y: 4, w: 100, h: 30 },
      { x: 90, y: 40, w: 200, h: 120 },
    ],
    viewport,
    6,
  );
  expect(merged).toEqual({ x: 0, y: 0, w: 296, h: 166 });

  const clippedRight = unionRects([{ x: 1220, y: 760, w: 100, h: 80 }], viewport, 6);
  expect(clippedRight).toEqual({ x: 1214, y: 754, w: 66, h: 46 });
});

test("placeCoachCard는 대상이 없으면 가운데에 두고 있으면 아래·위·옆 순서로 뷰포트 안에 둔다", () => {
  const card = { w: 320, h: 180 };
  const viewport = { w: 1280, h: 800 };

  const centered = placeCoachCard(null, card, viewport);
  expect(centered.side).toBe("center");
  expect(centered.left).toBe(480);
  expect(centered.top).toBe(310);

  const below = placeCoachCard({ x: 400, y: 40, w: 200, h: 40 }, card, viewport);
  expect(below.side).toBe("bottom");
  expect(below.top).toBe(94);
  expect(below.left).toBe(400);

  const above = placeCoachCard({ x: 1100, y: 720, w: 160, h: 60 }, card, viewport);
  expect(above.side).toBe("top");
  expect(above.top).toBe(526);
  expect(above.left).toBe(948);
  expect(above.left + card.w).toBeLessThanOrEqual(viewport.w - 12);

  const right = placeCoachCard({ x: 20, y: 60, w: 200, h: 700 }, card, viewport);
  expect(right.side).toBe("right");
  expect(right.left).toBe(234);

  const left = placeCoachCard({ x: 1040, y: 60, w: 220, h: 700 }, card, viewport);
  expect(left.side).toBe("left");
  expect(left.left).toBe(706);
  expect(left.left).toBeGreaterThanOrEqual(12);
});

test("모든 투어 단계에 선택자 규칙이 있고 레이아웃 단계는 열림 상태에서 팝오버를 합친다", () => {
  for (const step of COACH_STEPS) {
    const rule = selectorsForCoachStep(step.id, false);
    expect(rule.selectors.length).toBeGreaterThan(0);
  }
  expect(selectorsForCoachStep("layout", false).selectors).toEqual(["[data-layout-trigger]"]);
  expect(selectorsForCoachStep("layout", true).selectors).toEqual(["[data-layout-trigger]", "[data-workspace-overview]"]);
  expect(selectorsForCoachStep("replay", false).selectors[0]).toBe('[data-testid="chart-replay-toggle"]:not([aria-disabled="true"])');
});
