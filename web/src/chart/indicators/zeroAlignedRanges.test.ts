import { describe, expect, test } from "vitest";
import { signedExtent, zeroAlignedRanges } from "./zeroAlignedRanges";

const zeroHeight = ({ minValue, maxValue }: { minValue: number; maxValue: number }) => (0 - minValue) / (maxValue - minValue);

describe("zeroAlignedRanges", () => {
  test.each([
    ["선과 막대가 모두 위아래로 걸친 때", { min: -200, max: 130 }, { min: -11, max: 9 }],
    ["선은 위에만 있고 막대는 아래로도 내려간 때", { min: 0, max: 100 }, { min: -4, max: 2 }],
    ["선은 아래에만 있고 막대는 위에만 있는 때", { min: -80, max: 0 }, { min: 0, max: 5 }],
  ])("%s 0선의 높이가 같고 모든 값이 범위 안에 든다", (_name, line, bars) => {
    const ranges = zeroAlignedRanges(line, bars)!;
    expect(zeroHeight(ranges.line)).toBeCloseTo(zeroHeight(ranges.bars), 10);
    for (const [extent, range] of [[line, ranges.line], [bars, ranges.bars]] as const) {
      expect(range.minValue).toBeLessThanOrEqual(extent.min + 1e-9);
      expect(range.maxValue).toBeGreaterThanOrEqual(extent.max - 1e-9);
    }
  });

  test("막대는 자기 범위를 다 쓰고, 라인이 막대가 없는 쪽으로 가면 라인 자리만큼만 양보한다", () => {
    expect(zeroAlignedRanges({ min: 0, max: 100 }, { min: -5, max: 5 })!.bars).toEqual({ minValue: -5, maxValue: 5 });
    const yielded = zeroAlignedRanges({ min: -100, max: 0 }, { min: 0, max: 4 })!;
    expect(yielded.bars.maxValue).toBeCloseTo(4, 10);
    expect(yielded.bars.minValue).toBeCloseTo(-1, 10);
    expect(yielded.line.minValue).toBeCloseTo(-100, 10);
  });

  test("한쪽이라도 값이 모두 0이면 맞추지 않는다", () => {
    expect(zeroAlignedRanges({ min: 0, max: 0 }, { min: -1, max: 1 })).toBeNull();
    expect(zeroAlignedRanges({ min: -1, max: 1 }, { min: 0, max: 0 })).toBeNull();
  });
});

test("signedExtent는 보이는 시각의 점만 보고 0을 넣는다", () => {
  const points = [{ t: 1, v: -50 }, { t: 2, v: 3 }, { t: 3, v: 7 }, { t: 4, v: 90 }];
  expect(signedExtent(points, 2, 3)).toEqual({ min: 0, max: 7 });
  expect(signedExtent(points, -Infinity, Infinity)).toEqual({ min: -50, max: 90 });
});
