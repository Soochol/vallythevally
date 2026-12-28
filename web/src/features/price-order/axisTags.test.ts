import { describe, expect, it } from "vitest";
import { AXIS_TAG_PX, type AxisLine, axisTags } from "./axisTags";

const EMPTY = { height: 300, last: null, others: [] };
const LAST = { y: 150, height: 20 };
const sell = (id: string, y: number): AxisLine => ({ id, side: "sell", y });
const buy = (id: string, y: number): AxisLine => ({ id, side: "buy", y });
const placed = (...args: Parameters<typeof axisTags>) => axisTags(...args).map(({ ids, y }) => [ids.join("+"), y]);

describe("axisTags", () => {
  it("겹치지 않는 가격은 제자리에 둔다", () => {
    expect(placed([sell("a", 100), sell("b", 130)], EMPTY)).toEqual([["a", 100], ["b", 130]]);
  });

  it("가까운 가격은 합치지 않고 가격 순서대로 가운데에서 벌린다", () => {
    expect(placed([sell("c", 108), sell("a", 100), sell("b", 104), sell("far", 200)], EMPTY)).toEqual([["a", 86], ["b", 104], ["c", 122], ["far", 200]]);
  });

  it("현재가 뱃지를 가리지 않고 높은 가격은 위로 낮은 가격은 아래로 비킨다", () => {
    expect(placed([sell("s1", 140), sell("s2", 146), buy("b1", 154), buy("b2", 160)], { ...EMPTY, last: LAST })).toEqual([["s1", 113], ["s2", 131], ["b1", 169], ["b2", 187]]);
  });

  it("현재가와 같은 가격이면 매도는 위, 매수는 아래에 둔다", () => {
    expect(placed([buy("b", 150), sell("s", 150)], { ...EMPTY, last: LAST })).toEqual([["s", 131], ["b", 169]]);
  });

  it("알림 표시도 비켜 간다", () => {
    expect(placed([sell("a", 100)], { ...EMPTY, others: [{ y: 98, height: 24 }] })).toEqual([["a", 119]]);
  });

  it("일곱 가격 이상 몰리면 그 묶음만 매매별로 합친다", () => {
    const near = (count: number) => Array.from({ length: count }, (_, i) => sell(String(i), 100 + i * 2));
    expect(axisTags(near(6), EMPTY)).toHaveLength(6);
    expect(placed([...near(7), sell("far", 280)], EMPTY)).toEqual([["0+1+2+3+4+5+6", 106], ["far", 280]]);
  });

  it("뱃지 위 자리가 모자라면 합치고, 하나도 못 들어가면 반대쪽에 둔다", () => {
    const top = [sell("a", 4), sell("b", 8), sell("c", 12)];
    expect(placed(top, { ...EMPTY, last: { y: 50, height: 20 } })).toEqual([["a+b+c", 9]]);
    expect(placed([sell("a", 4)], { ...EMPTY, last: { y: 12, height: 20 } })).toEqual([["a", 31]]);
  });

  it("어떤 배치에서도 표시끼리, 그리고 뱃지와 겹치지 않는다", () => {
    for (let lastY = 0; lastY <= 300; lastY += 7) {
      const lines = Array.from({ length: 9 }, (_, i) => (i * 37) % 300).map((y, i) => (y < lastY ? sell(String(i), y) : buy(String(i), y)));
      const last = { y: lastY, height: 20 };
      const tops = axisTags(lines, { ...EMPTY, last, others: [{ y: 60, height: 24 }] }).map(({ y }) => y);
      tops.slice(1).forEach((y, i) => expect(y - tops[i]!).toBeGreaterThanOrEqual(AXIS_TAG_PX));
      tops.forEach((y) => {
        expect(Math.abs(y - lastY)).toBeGreaterThanOrEqual((AXIS_TAG_PX + 20) / 2);
        expect(Math.abs(y - 60)).toBeGreaterThanOrEqual((AXIS_TAG_PX + 24) / 2);
        expect(y).toBeGreaterThanOrEqual(AXIS_TAG_PX / 2);
        expect(y).toBeLessThanOrEqual(300 - AXIS_TAG_PX / 2);
      });
    }
  });
});
