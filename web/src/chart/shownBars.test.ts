import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import { ShownBars } from "./shownBars";

const bar = (t: number, c = 100): Bar => ({ t, o: 100, h: 110, l: 90, c, v: 10 });

function showing(bars: Bar[], owned = true): ShownBars {
  const shown = new ShownBars();
  shown.show(bars, owned);
  return shown;
}

describe("보이는 봉", () => {
  test("빌린 목록은 고치지 않고 복사한 뒤 마지막 봉을 바꾼다", () => {
    const borrowed = [bar(60), bar(120)];
    const shown = showing(borrowed, false);
    shown.putLast(bar(120, 105), false);
    shown.putLast(bar(180), true);
    expect(borrowed).toEqual([bar(60), bar(120)]);
    expect(shown.bars).toEqual([bar(60), bar(120, 105), bar(180)]);
  });

  test("제 목록은 그 자리에서 고친다", () => {
    const own = [bar(60)];
    const shown = showing(own);
    shown.putLast(bar(120), true);
    expect(shown.bars).toBe(own);
    expect(own).toHaveLength(2);
  });
});

describe("가리킨 봉", () => {
  test("같은 곳을 다시 가리키면 바뀌지 않았다고 알린다", () => {
    const shown = showing([bar(60), bar(120)]);
    expect(shown.pointAt(120)).toBe(true);
    expect(shown.pointAt(120)).toBe(false);
    expect([shown.hoverIndex, shown.hoverTime]).toEqual([1, 120]);
  });

  test("앞에 봉이 붙으면 가리키던 시각의 봉을 다시 찾는다", () => {
    const shown = showing([bar(60), bar(120)]);
    shown.pointAt(120);
    shown.show([bar(0), bar(60), bar(120)], true);
    shown.refindHover();
    expect(shown.hoverIndex).toBe(2);
  });

  test("차트를 벗어나거나 지우면 자리와 시각이 함께 빈다", () => {
    const shown = showing([bar(60)]);
    shown.pointAt(60);
    shown.clearHover();
    expect([shown.hoverIndex, shown.hoverTime]).toEqual([null, null]);
    shown.refindHover();
    expect(shown.hoverIndex).toBeNull();
  });
});
