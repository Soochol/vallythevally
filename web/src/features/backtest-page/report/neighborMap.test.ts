import { expect, test } from "vitest";
import { largestFirst, mapPercent, previewCells, topDown } from "./neighborMap";

const param = (id: number, value: number, step: number | null) => ({ id, name: `p${id}`, label: null, value, low: 0, high: 100, step, default: value });

test("둘레 칸은 위에서 아래로 놓고, 값을 아는 칸만 누를 수 있다", () => {
  const cells = [
    { dx: 0, dy: -1, value: -0.1, isCenter: false },
    { dx: 0, dy: 0, value: 0.2, isCenter: true },
    { dx: 0, dy: 1, value: null, isCenter: false },
  ];
  const [top, middle, bottom] = previewCells(cells, [param(0, 60, 5), param(1, 2, 0.5)] as never);
  expect([top!.text, middle!.text, bottom!.text]).toEqual(["·", "+20%", "−10%"]);
  expect(top!.move).toBeNull();
  expect(middle!.current).toBe(true);
  expect(middle!.move).toBeNull();
  expect(bottom!.move).toEqual({ x: { id: 0, value: 60 }, y: { id: 1, value: 1.5 } });
});

test("간격을 모르는 숫자의 이웃은 값을 지어내지 않는다", () => {
  const [left] = previewCells([{ dx: -1, dy: 0, value: 0.1, isCenter: false }], [param(0, 60, null)] as never);
  expect(left!.move).toBeNull();
  expect(left!.where).toBeNull();
});

test("세 지도는 큰 값을 위에 두고 같은 꼴로 숫자를 쓴다", () => {
  const cells = [{ dx: 0, dy: -1 }, { dx: 1, dy: 1 }, { dx: -1, dy: 1 }, { dx: 0, dy: 0 }];
  expect(topDown(cells).map((cell) => [cell.dx, cell.dy])).toEqual([[-1, 1], [1, 1], [0, 0], [0, -1]]);
  expect(largestFirst([1, 1.5, 3, 2])).toEqual([2, 3, 1, 0]);
  expect([0.24, -0.089, 0.00001].map(mapPercent)).toEqual(["+24%", "−8.9%", "0%"]);
});
