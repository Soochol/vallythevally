import { describe, expect, test } from "vitest";
import { rowKey, type WatchSection } from "../../lib/watchlist";
import { findWatchRowTop, memoHeadsOf, planWatchVirtual, WATCH_BLANK_HEIGHT, WATCH_DEFAULT_ROW_HEIGHT } from "./watchVirtual";

const METRICS = {
  rowHeight: WATCH_DEFAULT_ROW_HEIGHT,
  memoHeight: WATCH_DEFAULT_ROW_HEIGHT,
  blankHeight: WATCH_BLANK_HEIGHT,
};

describe("watchVirtual", () => {
  test("1,000종목 목록에서 렌더 여유와 lease 범위를 분리해 기본 lease는 보이는 줄만 잡는다", () => {
    const symbols = Array.from({ length: 1000 }, (_, i) => String(100_000 + i));
    const sections: WatchSection[] = [{ group: { id: "g0", name: "", symbols }, symbols }];
    const plan = planWatchVirtual(sections, ["none"], { ...METRICS, top: 0, height: 640 }, 8);

    expect(plan.slices[0]!.start).toBe(0);
    expect(plan.slices[0]!.end).toBe(28);
    expect(plan.slices[0]!.paddingTop).toBe(0);
    expect(plan.slices[0]!.paddingBottom).toBe((1000 - 28) * WATCH_DEFAULT_ROW_HEIGHT);
    expect(plan.leasedSymbols).toHaveLength(20);
    expect(plan.leasedSymbols[0]).toBe("100000");
    expect(plan.leasedSymbols[19]).toBe("100019");

    const withLeaseOverscan = planWatchVirtual(sections, ["none"], { ...METRICS, top: 0, height: 640 }, 8, 8);
    expect(withLeaseOverscan.leasedSymbols).toHaveLength(28);
    expect(plan.leasedSymbols.every((code) => withLeaseOverscan.leasedSymbols.includes(code))).toBe(true);
  });

  test("중간 스크롤 위치에서 lease 여유 0은 렌더 범위의 진부분집합이고 보이는 줄만 포함한다", () => {
    const symbols = Array.from({ length: 200 }, (_, i) => String(100_000 + i));
    const sections: WatchSection[] = [{ group: { id: "g0", name: "", symbols }, symbols }];
    const viewport = { ...METRICS, top: 10 * WATCH_DEFAULT_ROW_HEIGHT, height: 10 * WATCH_DEFAULT_ROW_HEIGHT };
    const plan = planWatchVirtual(sections, ["none"], viewport, 8, 0);

    expect(plan.slices[0]!.start).toBe(2);
    expect(plan.slices[0]!.end).toBe(28);
    expect(plan.leasedSymbols).toEqual(symbols.slice(10, 20));
    const rendered = new Set(symbols.slice(plan.slices[0]!.start, plan.slices[0]!.end));
    expect(plan.leasedSymbols.every((code) => rendered.has(code))).toBe(true);
  });

  test("가상화 문턱 이하 목록에서도 lease는 화면에 보이는 줄만 잡는다", () => {
    const symbols = Array.from({ length: 40 }, (_, i) => String(100_000 + i));
    const sections: WatchSection[] = [{ group: { id: "g0", name: "", symbols }, symbols }];
    const plan = planWatchVirtual(sections, ["none"], { ...METRICS, top: 0, height: 10 * WATCH_DEFAULT_ROW_HEIGHT }, 8, 0);

    expect(plan.slices[0]!.start).toBe(0);
    expect(plan.slices[0]!.end).toBe(40);
    expect(plan.leasedSymbols).toEqual(symbols.slice(0, 10));
  });

  test("메모와 빈칸의 높이를 더하고 보이는 구간만 잘라 오프셋을 정확히 계산한다", () => {
    const g1 = Array.from({ length: 50 }, (_, i) => String(200_000 + i));
    const g2 = Array.from({ length: 50 }, (_, i) => String(300_000 + i));
    const g3 = Array.from({ length: 50 }, (_, i) => String(400_000 + i));
    const sections: WatchSection[] = [
      { group: { id: "g1", name: "첫째", symbols: g1 }, symbols: g1 },
      { group: { id: "g2", name: "둘째", symbols: g2 }, symbols: g2 },
      { group: { id: "g3", name: "", symbols: g3 }, symbols: g3 },
    ];
    const heads = memoHeadsOf(sections, null);
    expect(heads).toEqual(["memo", "memo", "blank"]);
    const topOfG3First = findWatchRowTop(sections, heads, rowKey({ code: g3[0]!, groupId: "g3" }), METRICS);
    expect(topOfG3First).toBe(102 * WATCH_DEFAULT_ROW_HEIGHT + WATCH_BLANK_HEIGHT);

    const plan = planWatchVirtual(sections, heads, { ...METRICS, top: topOfG3First!, height: 320 }, 4);
    expect(plan.slices[1]!.start).toBe(46);
    expect(plan.slices[1]!.end).toBe(50);
    expect(plan.slices[2]!.start).toBe(0);
    expect(plan.slices[2]!.end).toBe(14);
    expect(plan.leasedSymbols).toEqual(g3.slice(0, 10));
    expect(plan.leasedSymbols).not.toContain(g1[49]);
    expect(plan.leasedSymbols).not.toContain(g2[49]);
  });

  test("칸 맨 위의 색 없는 빈칸은 줄이 없고, 색을 고르거나 글자를 쓰는 동안에는 보인다", () => {
    const sections: WatchSection[] = ["a", "b"].map((id) => ({ group: { id, name: "", symbols: [] }, symbols: [] }));
    expect(memoHeadsOf(sections, null)).toEqual(["none", "blank"]);
    expect(memoHeadsOf(sections, "a")).toEqual(["memo", "blank"]);
    expect(memoHeadsOf([{ group: { id: "c", name: "", icon: "star", symbols: [] }, symbols: [] }], null)).toEqual(["memo"]);
    expect(memoHeadsOf([{ group: { id: "d", name: "", color: "teal", symbols: [] }, symbols: [] }], null)).toEqual(["blank"]);
    expect(memoHeadsOf([{ group: { id: "d", name: "", color: "teal", symbols: [] }, symbols: [] }], "d")).toEqual(["blank"]);
  });
});
