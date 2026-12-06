import type { KstDate } from "../../api/generated/KstDate";
import { type JumpOutcome, periodKeepNotice } from "../../chart/barJump";
import type { WindowId } from "../../layout/kinds";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { controllerFor } from "../grid/controllers";
import { getPhoneChart } from "../surface/surfacePort";

function notifyFallback(cellId: WindowId, outcome: JumpOutcome, date: KstDate): void {
  if (outcome !== "previous" && outcome !== "empty" && outcome !== "failed") return;
  const phoneChart = getPhoneChart();
  const period = phoneChart?.snapshot.cellId === cellId
    ? phoneChart.snapshot.period
    : chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId)?.period;
  if (!period) return;
  const notice = periodKeepNotice(outcome, date, period);
  if (notice) useSelectionStore.getState().showToast(notice);
}

export async function jumpCellToDate(cellId: WindowId, date: KstDate): Promise<void> {
  useJumpBadgeStore.getState().closeCalendar();
  const outcome = await controllerFor(cellId)?.jumpToDate(date);
  if (!outcome || outcome === "live") return;
  notifyFallback(cellId, outcome, date);
}

export async function stepCellJumpDate(cellId: WindowId, dir: -1 | 1): Promise<void> {
  const result = await controllerFor(cellId)?.stepJumpDate(dir);
  if (!result) return;
  if (result.outcome === "live") {
    useSelectionStore.getState().showToast("오늘이라 실시간으로 돌아왔습니다");
    return;
  }
  if (result.outcome === "noop") {
    useSelectionStore.getState().showToast("이미 실시간입니다");
    return;
  }
  notifyFallback(cellId, result.outcome, result.date);
}

export function exitCellJumpMode(cellId: WindowId): void {
  useJumpBadgeStore.getState().closeCalendar();
  controllerFor(cellId)?.returnToLive();
}
