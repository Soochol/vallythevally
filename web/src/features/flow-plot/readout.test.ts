import { expect, test } from "vitest";
import { flowGeometry } from "./geometry";
import { indexAtPointer, readoutAt, stepIndex } from "./readout";
import { frameFromRows } from "./sampleFrames";

const frame = frameFromRows([
  { minute: 540, main: 100, aux: 101, up: 3, down: 1 },
  { minute: 541, main: 110, aux: null, up: 2, down: 4 },
  { minute: 600, main: 120, aux: 99, up: 0, down: 0 },
]);

test("포인터가 없으면 마지막 값을 읽는다", () => {
  expect(readoutAt(frame, 3, null)).toMatchObject({ index: 2, minute: 600, main: 120, aux: 99 });
  expect(readoutAt(frame, 2, null)).toMatchObject({ index: 1, minute: 541, main: 110, aux: null, up: 2, down: 4 });
  expect(readoutAt(frame, 0, null)).toBeNull();
});

test("읽는 자리는 보이는 점 안으로 묶인다", () => {
  expect(readoutAt(frame, 2, 5)?.index).toBe(1);
  expect(readoutAt(frame, 2, -3)?.index).toBe(0);
});

test("포인터 가로 위치를 가장 가까운 점으로 바꾸고 그림 밖은 비운다", () => {
  const geometry = flowGeometry(400, 120);
  expect(indexAtPointer(frame, 3, geometry, -1)).toBeNull();
  expect(indexAtPointer(frame, 3, geometry, geometry.plot.w + 1)).toBeNull();
  expect(indexAtPointer(frame, 3, geometry, geometry.plot.w)).toBe(2);
  expect(indexAtPointer(frame, 3, geometry, 0)).toBe(0);
  expect(indexAtPointer(frame, 0, geometry, 10)).toBeNull();
});

test("방향키는 1분씩 읽고 처음과 끝으로 간다", () => {
  expect(stepIndex(null, 3, "ArrowLeft")).toBe(1);
  expect(stepIndex(1, 3, "ArrowRight")).toBe(2);
  expect(stepIndex(2, 3, "ArrowRight")).toBe(2);
  expect(stepIndex(0, 3, "ArrowLeft")).toBe(0);
  expect(stepIndex(1, 3, "Home")).toBe(0);
  expect(stepIndex(1, 3, "End")).toBe(2);
  expect(stepIndex(1, 3, "a")).toBe(1);
  expect(stepIndex(null, 0, "ArrowLeft")).toBeNull();
});
