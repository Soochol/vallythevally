import { describe, expect, it } from "vitest";
import { drawPicture } from "./picture";

const count = (path: string) => path.split("M").length - 1;

describe("예시 그림", () => {
  it("참거짓 막대는 선 위의 점으로, 다른 막대는 막대로 그린다", () => {
    const marked = drawPicture([{ label: "선", view: "line", values: [10, 11, 12, 13] }, { label: "신호", view: "bar", values: [0, 1, 0, 1] }], null, 84, 48);
    expect([marked.bars.length, marked.dots.map((dots) => count(dots.d))]).toEqual([0, [2]]);
    const amounts = drawPicture([{ label: "금액", view: "bar", values: [5, -3, 8] }], null, 84, 48);
    expect(amounts.bars.map((bar) => bar.color)).toEqual(["var(--up)", "var(--down)", "var(--up)"]);
    expect(amounts.dots).toEqual([]);
  });

  it("계산할 수 없는 봉은 선을 끊고, 값이 하나도 없으면 아무것도 그리지 않는다", () => {
    const broken = drawPicture([{ label: "선", view: "line", values: [NaN, 1, 2, NaN, 3, 4] }], null, 84, 48);
    expect(count(broken.lines[0]!.d)).toBe(2);
    expect(drawPicture([], null, 84, 48)).toEqual({ price: null, lines: [], bars: [], dots: [], zero: null });
  });
});
