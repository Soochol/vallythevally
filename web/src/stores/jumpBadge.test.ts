import { afterEach, describe, expect, test } from "vitest";
import type { JumpBadgeState } from "../chart/jumpBadge";
import type { WindowId } from "../layout/kinds";
import { useJumpBadgeStore } from "./jumpBadge";

const CELL_1 = "cell-1" as WindowId;
const CELL_2 = "cell-2" as WindowId;

const sample: JumpBadgeState = {
  date: "2026-02-25",
  receiving: false,
  unadjustedDays: [],
  compareHidden: false,
};

afterEach(() => {
  useJumpBadgeStore.setState({ byCell: {} });
});

describe("useJumpBadgeStore", () => {
  test("창별 바로가기 상태를 저장하고 동일 값은 참조를 유지한다", () => {
    const store = useJumpBadgeStore.getState();
    store.setJumpBadge(CELL_1, sample);
    const firstMap = useJumpBadgeStore.getState().byCell;
    expect(firstMap[CELL_1]).toEqual(sample);

    store.setJumpBadge(CELL_1, { ...sample });
    expect(useJumpBadgeStore.getState().byCell).toBe(firstMap);

    store.setJumpBadge(CELL_2, { ...sample, date: "2026-02-24", receiving: true });
    expect(useJumpBadgeStore.getState().byCell[CELL_1]).toEqual(sample);
    expect(useJumpBadgeStore.getState().byCell[CELL_2]?.date).toBe("2026-02-24");

    store.setJumpBadge(CELL_1, null);
    expect(useJumpBadgeStore.getState().byCell[CELL_1]).toBeUndefined();
    expect(useJumpBadgeStore.getState().byCell[CELL_2]).toBeDefined();

    store.clearJumpBadge(CELL_2);
    expect(useJumpBadgeStore.getState().byCell).toEqual({});
  });
});
