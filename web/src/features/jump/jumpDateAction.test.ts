import { beforeEach, describe, expect, test, vi } from "vitest";
import type { KstDate } from "../../api/generated/KstDate";
import type { Period } from "../../api/generated/Period";
import type { JumpOutcome } from "../../chart/barJump";
import { windowId } from "../../layout/kinds";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { exitCellJumpMode, jumpCellToDate, stepCellJumpDate } from "./jumpDateAction";

interface MockController {
  jumpToDate: ReturnType<typeof vi.fn<(date: KstDate) => Promise<JumpOutcome | "live">>>;
  stepJumpDate: ReturnType<typeof vi.fn<(dir: -1 | 1) => Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }>>>;
  returnToLive: ReturnType<typeof vi.fn<() => void>>;
}

const charts = vi.hoisted(() => ({ list: [] as { id: string; symbol: string; period: Period }[] }));
const controllers = vi.hoisted(() => new Map<string, MockController>());
const toast = vi.hoisted(() => vi.fn());

vi.mock("../grid/controllers", () => ({ controllerFor: (id: string) => controllers.get(id) }));
vi.mock("../../stores/layout", () => ({ chartWindows: () => charts.list, isWindowLocked: () => false, useLayoutStore: { getState: () => ({ layout: {}, lockedWindows: [] }) } }));
vi.mock("../../stores/selection", () => ({ useSelectionStore: { getState: () => ({ showToast: toast }) } }));

const CELL = windowId("cell-0");

function makeController(overrides?: Partial<{
  jumpOutcome: JumpOutcome | "live";
  stepResult: { readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" };
}>): MockController {
  return {
    jumpToDate: vi.fn(async () => overrides?.jumpOutcome ?? "moved"),
    stepJumpDate: vi.fn(async () => overrides?.stepResult ?? { date: "2026-11-06", outcome: "moved" }),
    returnToLive: vi.fn(),
  };
}

beforeEach(() => {
  controllers.clear();
  toast.mockClear();
  charts.list = [{ id: CELL, symbol: "005930", period: "5m" }];
  useJumpBadgeStore.setState({ byCell: {}, calendarCellId: null });
});

describe("jumpDateAction", () => {
  test("jumpCellToDate는 달력을 닫고 정상 이동·실시간 복귀에는 토스트를 띄우지 않는다", async () => {
    const ctrl = makeController({ jumpOutcome: "moved" });
    controllers.set(CELL, ctrl);
    useJumpBadgeStore.getState().openCalendar(CELL);

    await jumpCellToDate(CELL, "2026-11-05");
    expect(useJumpBadgeStore.getState().calendarCellId).toBeNull();
    expect(ctrl.jumpToDate).toHaveBeenCalledWith("2026-11-05");
    expect(toast).not.toHaveBeenCalled();

    ctrl.jumpToDate.mockResolvedValueOnce("live");
    await jumpCellToDate(CELL, "2026-11-09");
    expect(toast).not.toHaveBeenCalled();
  });

  test("jumpCellToDate는 previous·empty·failed 결과를 periodKeepNotice 토스트로 알린다", async () => {
    const ctrl = makeController({ jumpOutcome: "previous" });
    controllers.set(CELL, ctrl);

    await jumpCellToDate(CELL, "2026-11-05");
    expect(toast).toHaveBeenLastCalledWith("5분 차트는 그 날 분봉이 없어 직전 봉까지 보입니다");

    ctrl.jumpToDate.mockResolvedValueOnce("empty");
    await jumpCellToDate(CELL, "2024-11-05");
    expect(toast).toHaveBeenLastCalledWith("2024-11-05 분봉을 받을 수 없습니다 · 분봉은 대개 최근 1년까지입니다");

    ctrl.jumpToDate.mockResolvedValueOnce("failed");
    await jumpCellToDate(CELL, "2026-11-05");
    expect(toast).toHaveBeenLastCalledWith("분봉을 받지 못했습니다");
  });

  test("일봉 차트에서 jumpCellToDate 폴백은 일봉 문구를 토스트로 알린다", async () => {
    charts.list = [{ id: CELL, symbol: "005930", period: "D" }];
    const ctrl = makeController({ jumpOutcome: "previous" });
    controllers.set(CELL, ctrl);

    await jumpCellToDate(CELL, "2026-11-05");
    expect(toast).toHaveBeenLastCalledWith("일 차트는 그 날 일봉이 없어 직전 봉까지 보입니다");

    ctrl.jumpToDate.mockResolvedValueOnce("empty");
    await jumpCellToDate(CELL, "2010-01-04");
    expect(toast).toHaveBeenLastCalledWith("2010-01-04 일봉을 받을 수 없습니다");

    ctrl.jumpToDate.mockResolvedValueOnce("failed");
    await jumpCellToDate(CELL, "2026-11-05");
    expect(toast).toHaveBeenLastCalledWith("일봉을 받지 못했습니다");
  });

  test("stepCellJumpDate는 live·noop·폴백 결과를 각각 알맞은 토스트로 알린다", async () => {
    const ctrl = makeController();
    controllers.set(CELL, ctrl);

    ctrl.stepJumpDate.mockResolvedValueOnce({ date: "2026-11-09", outcome: "live" });
    await stepCellJumpDate(CELL, 1);
    expect(toast).toHaveBeenLastCalledWith("오늘이라 실시간으로 돌아왔습니다");

    ctrl.stepJumpDate.mockResolvedValueOnce({ date: "2026-11-09", outcome: "noop" });
    await stepCellJumpDate(CELL, 1);
    expect(toast).toHaveBeenLastCalledWith("이미 실시간입니다");

    ctrl.stepJumpDate.mockResolvedValueOnce({ date: "2026-11-05", outcome: "previous" });
    await stepCellJumpDate(CELL, -1);
    expect(toast).toHaveBeenLastCalledWith("5분 차트는 그 날 분봉이 없어 직전 봉까지 보입니다");

    toast.mockClear();
    ctrl.stepJumpDate.mockResolvedValueOnce({ date: "2026-11-04", outcome: "moved" });
    await stepCellJumpDate(CELL, -1);
    expect(toast).not.toHaveBeenCalled();
  });

  test("exitCellJumpMode는 달력을 닫고 returnToLive를 부른다", () => {
    const ctrl = makeController();
    controllers.set(CELL, ctrl);
    useJumpBadgeStore.getState().openCalendar(CELL);

    exitCellJumpMode(CELL);
    expect(useJumpBadgeStore.getState().calendarCellId).toBeNull();
    expect(ctrl.returnToLive).toHaveBeenCalledTimes(1);
  });
});
