import { expect, test } from "vitest";
import { guidePath, labelRoom, layMix } from "./mixLines";

const covers = (shares: readonly number[], labels: readonly number[], room: number) => {
  const { pieces } = layMix(shares, labels, room, "across");
  pieces.forEach(({ label }, index) => {
    expect(label).toBeGreaterThanOrEqual(0);
    expect(label + labels[index]!).toBeLessThanOrEqual(room + 0.001);
    if (index > 0) expect(label).toBeGreaterThan(pieces[index - 1]!.label + labels[index - 1]!);
  });
  expect(pieces.at(-1)!.start + pieces.at(-1)!.size).toBeCloseTo(room);
  return pieces;
};

test("자리가 있으면 이름을 조각 가운데 아래에 놓고 곧은 선으로 잇는다", () => {
  const pieces = covers([0.5, 0.5], [100, 100], 1002);
  expect(pieces.map(({ from, to, turn }) => [from, to, turn])).toEqual([[250, 250, null], [752, 752, null]]);
  expect(guidePath(pieces[0]!, 12, "across")).toBe("M250.5 4V14");
});

test("작은 조각이 몰리면 이름이 겹치지 않게 벌리고 꺾인 선이 서로 엇갈리지 않는다", () => {
  const pieces = covers([0.65, 0.16, 0.08, 0.05, 0.04, 0.0001], Array.from({ length: 6 }, () => labelRoom(1000, 6)), 1000);
  const turns = pieces.flatMap(({ turn }) => turn ?? []);
  expect(turns.length).toBeGreaterThan(1);
  expect(turns).toEqual(turns.toSorted((a, b) => a - b));
});

test("세운 막대는 오른쪽 줄로 잇는다", () => {
  const { pieces, drop } = layMix([0.9, 0.1], [40, 40], 200, "down");
  expect(pieces[0]).toMatchObject({ turn: null });
  expect(guidePath(pieces[0]!, drop, "down")).toMatch(/^M4 [\d.]+H[\d.]+$/);
  expect(pieces[1]!.label + 40).toBeLessThanOrEqual(200);
  const crowded = layMix([0.65, 0.16, 0.08, 0.05, 0.04, 0.02], Array.from({ length: 6 }, () => 54), 384, "down");
  expect(Math.max(...crowded.pieces.map(({ turn }) => turn ?? 0))).toBeLessThan(crowded.drop);
});
