import { beforeEach, describe, expect, test, vi } from "vitest";
import type { KstDate } from "../../api/generated/KstDate";
import { windowId } from "../../layout/kinds";
import { useMatchedDayStore } from "../../stores/matchedDay";
import { clearCellMatchedDay, focusCellMatchedDay } from "./matchedDayAction";

interface MockController {
  focusMatchedDay: ReturnType<typeof vi.fn<(date: KstDate) => Promise<void>>>;
  clearMatchedDay: ReturnType<typeof vi.fn<(opts?: { returnToLatest?: boolean }) => void>>;
}

const controllers = vi.hoisted(() => new Map<string, MockController>());

vi.mock("../grid/controllers", () => ({ controllerFor: (id: string) => controllers.get(id) }));

const CELL = windowId("cell-0");

beforeEach(() => {
  controllers.clear();
  useMatchedDayStore.setState({ byCell: {} });
});

describe("matchedDayAction and store", () => {
  test("focusCellMatchedDay와 clearCellMatchedDay는 해당 칸 컨트롤러에 위임한다", () => {
    const ctrl: MockController = {
      focusMatchedDay: vi.fn(async () => {}),
      clearMatchedDay: vi.fn(),
    };
    controllers.set(CELL, ctrl);

    focusCellMatchedDay(CELL, "2026-11-18");
    expect(ctrl.focusMatchedDay).toHaveBeenCalledWith("2026-11-18");

    clearCellMatchedDay(CELL, { returnToLatest: true });
    expect(ctrl.clearMatchedDay).toHaveBeenCalledWith({ returnToLatest: true });

    expect(() => focusCellMatchedDay(windowId("cell-9"), "2026-11-18")).not.toThrow();
    expect(() => clearCellMatchedDay(windowId("cell-9"))).not.toThrow();
  });

  test("useMatchedDayStore는 셀별 매칭일을 설정하고 지운다", () => {
    useMatchedDayStore.getState().setMatchedDay(CELL, "2026-11-18");
    expect(useMatchedDayStore.getState().byCell[CELL]).toBe("2026-11-18");

    useMatchedDayStore.getState().setMatchedDay(CELL, null);
    expect(useMatchedDayStore.getState().byCell[CELL]).toBeUndefined();

    useMatchedDayStore.getState().setMatchedDay(CELL, "2026-11-19");
    useMatchedDayStore.getState().clearMatchedDay(CELL);
    expect(useMatchedDayStore.getState().byCell[CELL]).toBeUndefined();
  });
});
