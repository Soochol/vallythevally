import { describe, expect, test } from "vitest";
import { WINDOW_FAMILIES, windowId } from "../../layout/kinds";
import { asideRow, boxOnPlane, cardShift, planeGeometry, stepKind, transformOnPlane } from "./geometry";

const stage = { w: 1500, h: 860 };
const rect = (w: number, h: number) => ({ x: 40, y: 60, w, h });

describe("물러난 작업 화면", () => {
  test("이름 줄 아래 가운데에 놓이고 아래에 창 줄과 찾기 칸 자리를 남긴다", () => {
    const plane = planeGeometry(stage);
    expect(plane.k).toBeCloseTo(0.7);
    expect(plane.x * 2 + plane.w).toBeCloseTo(stage.w);
    expect(stage.h - plane.y - plane.h).toBeGreaterThanOrEqual(184);
  });

  test("낮은 화면에서도 배율이 0.3보다 작아지지 않는다", () => {
    expect(planeGeometry({ w: 900, h: 240 }).k).toBe(0.3);
  });

  test("옆 카드는 화면 폭과 간격만큼 떨어진다", () => {
    const plane = planeGeometry(stage);
    expect(cardShift(2, 1, plane)).toBeCloseTo(plane.w + 36);
    expect(cardShift(0, 1, plane)).toBeCloseTo(-(plane.w + 36));
  });
});

describe("아래로 빠져나온 창", () => {
  test("같은 높이로 가운데에 놓이고 서로 겹치지 않는다", () => {
    const plane = planeGeometry(stage);
    const first = windowId("a");
    const second = windowId("b");
    const row = asideRow(stage, plane, [{ id: first, rect: rect(400, 300) }, { id: second, rect: rect(200, 300) }]);
    const left = row.get(first)!;
    const right = row.get(second)!;
    expect(left.h).toBeCloseTo(right.h);
    expect(left.y).toBeGreaterThan(plane.y + plane.h);
    expect(right.x - left.x - left.w).toBeCloseTo(18);
    expect(left.x + right.x + right.w).toBeCloseTo(stage.w);
  });

  test("창이 많으면 줄여서 한 줄에 담는다", () => {
    const plane = planeGeometry(stage);
    const row = asideRow(stage, plane, Array.from({ length: 30 }, (_, index) => ({ id: windowId(`w${index}`), rect: rect(600, 300) })));
    const boxes = [...row.values()];
    expect(boxes[0]!.x).toBeGreaterThanOrEqual(23.9);
    expect(boxes.at(-1)!.x + boxes.at(-1)!.w).toBeLessThanOrEqual(stage.w - 23.9);
  });
});

test("제자리에 있는 창은 옮길 변환이 없다", () => {
  const plane = planeGeometry(stage);
  const at = rect(400, 300);
  const [, x, y, scale] = /translate\((.+)px, (.+)px\) scale\((.+)\)/.exec(transformOnPlane(at, boxOnPlane(at, plane), plane))!;
  expect(Number(x)).toBeCloseTo(0);
  expect(Number(y)).toBeCloseTo(0);
  expect(Number(scale)).toBeCloseTo(1);
});

describe("창 종류 고르기", () => {
  test("위아래는 다음 이름으로, 좌우는 옆 묶음의 같은 줄로 간다", () => {
    expect(stepKind(WINDOW_FAMILIES, "chart", "ArrowDown")).toBe(WINDOW_FAMILIES[0]!.kinds[1]);
    expect(stepKind(WINDOW_FAMILIES, "chart", "ArrowRight")).toBe(WINDOW_FAMILIES[1]!.kinds[0]);
    expect(stepKind(WINDOW_FAMILIES, WINDOW_FAMILIES[1]!.kinds.at(-1)!, "ArrowRight")).toBe(WINDOW_FAMILIES[2]!.kinds.at(-1));
  });

  test("끝에서는 멈추고 고른 것이 없으면 첫 이름을 고른다", () => {
    expect(stepKind(WINDOW_FAMILIES, "chart", "ArrowLeft")).toBe("chart");
    expect(stepKind(WINDOW_FAMILIES, "chart", "ArrowUp")).toBe("chart");
    expect(stepKind(WINDOW_FAMILIES, null, "ArrowDown")).toBe("chart");
  });
});
