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
    expect(drawPicture([], null, 84, 48)).toEqual({ price: null, lines: [], bars: [], dots: [], fills: [], signals: [], zero: null });
  });

  it("표시는 참인 봉의 선 곁에 삼각형으로, 채움은 위아래 색으로, 색 조건 선은 참과 거짓 색으로 나눠 그린다", () => {
    const picture = drawPicture([
      { label: "선", view: "line", values: [10, 11, 12, 13], tones: [1, 1, 0, 1] },
      { label: "돌파", view: "below", values: [0, 1, 0, 1] },
      { label: "추세", view: "fill", values: [9, 12, NaN, 8], other: [10, 10, 10, 10] },
    ], [10, 11, 12, 13], 84, 48);

    expect(picture.signals.map((signal) => count(signal.d))).toEqual([2]);
    expect(picture.fills.map((area) => [area.color, count(area.d)])).toEqual([["var(--up)", 1], ["var(--down)", 0]]);
    expect(picture.lines.map((line) => [line.color, count(line.d)])).toEqual([["var(--up)", 2], ["var(--down)", 1], ["var(--ind-6)", 0]]);
  });
});
