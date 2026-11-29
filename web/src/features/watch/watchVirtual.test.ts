import { describe, expect, test } from "vitest";
import { rowKey, type WatchSection } from "../../lib/watchlist";
import { findWatchRowTop, planWatchVirtual, WATCH_DEFAULT_ROW_HEIGHT, WATCH_GROUP_GAP, WATCH_GROUP_HEAD_HEIGHT } from "./watchVirtual";

const METRICS = {
  rowHeight: WATCH_DEFAULT_ROW_HEIGHT,
  headHeight: WATCH_GROUP_HEAD_HEIGHT,
  groupGap: WATCH_GROUP_GAP,
};

describe("watchVirtual", () => {
  test("1,000종목 목록에서 화면 높이와 여유 줄만 선택하고 lease 목록도 그 범위로 제한한다", () => {
    const symbols = Array.from({ length: 1000 }, (_, i) => String(100_000 + i));
    const sections: WatchSection[] = [{ group: null, symbols }];
    const plan = planWatchVirtual(sections, false, [], { ...METRICS, top: 0, height: 640 }, 8);

    expect(plan.slices[0]!.start).toBe(0);
    expect(plan.slices[0]!.end).toBe(28);
    expect(plan.slices[0]!.paddingTop).toBe(0);
    expect(plan.slices[0]!.paddingBottom).toBe((1000 - 28) * WATCH_DEFAULT_ROW_HEIGHT);
    expect(plan.leasedSymbols).toHaveLength(28);
    expect(plan.leasedSymbols[0]).toBe("100000");
    expect(plan.leasedSymbols[27]).toBe("100027");
  });

  test("그룹이 있는 목록에서 접힌 그룹은 건너뛰고 보이는 구간만 자르며 오프셋을 정확히 계산한다", () => {
    const g1 = Array.from({ length: 50 }, (_, i) => String(200_000 + i));
    const g2 = Array.from({ length: 50 }, (_, i) => String(300_000 + i));
    const g3 = Array.from({ length: 50 }, (_, i) => String(400_000 + i));
    const sections: WatchSection[] = [
      { group: { id: "g1", name: "첫째", symbols: g1 }, symbols: g1 },
      { group: { id: "g2", name: "둘째", symbols: g2 }, symbols: g2 },
      { group: { id: "g3", name: "셋째", symbols: g3 }, symbols: g3 },
    ];
    const topOfG3First = findWatchRowTop(sections, true, ["g2"], rowKey({ code: g3[0]!, groupId: "g3" }), METRICS);
    expect(topOfG3First).toBe(28 + 50 * WATCH_DEFAULT_ROW_HEIGHT + 6 + 28 + 6 + 28);

    const plan = planWatchVirtual(sections, true, ["g2"], { ...METRICS, top: topOfG3First!, height: 320 }, 4);
    expect(plan.slices[1]!.end).toBe(0);
    expect(plan.slices[2]!.start).toBe(0);
    expect(plan.slices[2]!.end).toBe(14);
    expect(plan.leasedSymbols).not.toContain(g2[0]);
    expect(plan.leasedSymbols).toContain(g3[0]);
  });
});
