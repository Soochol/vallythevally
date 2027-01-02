import { type JumpAnchor, type JumpChart, jumpFailed, type JumpResult, jumpNotice, jumpTargets } from "../../chart/barJump";
import type { WindowId } from "../../layout/kinds";
import { clearJumpFailure, showJumpFailure } from "../../stores/jumpFailure";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { controllerFor } from "../grid/controllers";

export const NO_JUMP_TARGET = "같은 종목의 더 짧은 주기 차트가 없습니다";

export async function jumpToBar(sourceId: WindowId): Promise<void> {
  const anchor = controllerFor(sourceId)?.jumpAnchor();
  if (anchor) await jumpToAnchor(sourceId, anchor);
}

export async function jumpToAnchor(sourceId: WindowId, anchor: JumpAnchor): Promise<void> {
  const toast = useSelectionStore.getState().showToast;
  clearJumpFailure(sourceId);
  const charts = chartWindows(useLayoutStore.getState().layout);
  const targets = jumpTargets(charts, sourceId, anchor.period);
  if (targets.length === 0) {
    toast(NO_JUMP_TARGET);
    showJumpFailure(sourceId, NO_JUMP_TARGET);
    return;
  }
  const results = await moveCharts(charts, targets, anchor);
  const text = jumpNotice(results, anchor.date);
  if (text) toast(text);
  const failure = jumpNotice(results.filter((result) => jumpFailed(result.outcome)), anchor.date);
  if (failure) showJumpFailure(sourceId, failure);
}

function moveCharts(charts: readonly JumpChart[], targets: readonly WindowId[], anchor: JumpAnchor): Promise<JumpResult[]> {
  return Promise.all(
    targets.map(async (id): Promise<JumpResult> => ({
      period: charts.find((chart) => chart.id === id)!.period,
      outcome: (await controllerFor(id)?.jumpTo({ date: anchor.date, interval: anchor.interval })) ?? "cancelled",
    })),
  );
}
