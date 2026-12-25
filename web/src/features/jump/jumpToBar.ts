import type { Bar } from "../../api/generated/Bar";
import { type JumpAnchor, type JumpChart, type JumpResult, jumpAnchor, jumpNotice, jumpTargets } from "../../chart/barJump";
import type { WindowId } from "../../layout/kinds";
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
  const charts = chartWindows(useLayoutStore.getState().layout);
  const targets = jumpTargets(charts, sourceId, anchor.period);
  if (targets.length === 0) return toast(NO_JUMP_TARGET);
  const text = jumpNotice(await moveCharts(charts, targets, anchor), anchor.date);
  if (text) toast(text);
}

function moveCharts(charts: readonly JumpChart[], targets: readonly WindowId[], anchor: JumpAnchor): Promise<JumpResult[]> {
  return Promise.all(
    targets.map(async (id): Promise<JumpResult> => ({
      period: charts.find((chart) => chart.id === id)!.period,
      outcome: (await controllerFor(id)?.jumpTo({ date: anchor.date, interval: anchor.interval })) ?? "cancelled",
    })),
  );
}

export async function showDayOnMinuteCharts(dailyChartId: WindowId, bar: Pick<Bar, "t">): Promise<void> {
  const charts = chartWindows(useLayoutStore.getState().layout);
  const targets = jumpTargets(charts, dailyChartId, "D").filter((id) => controllerFor(id)?.isTickReplayActive() !== true);
  if (targets.length === 0) return;
  const daily = controllerFor(dailyChartId);
  if (daily?.jumpBadgeState() === null && daily.barsView()?.bars.at(-1)?.t === bar.t) {
    for (const id of targets) controllerFor(id)?.returnToLive();
    return;
  }
  const anchor = jumpAnchor(bar, "D");
  if (anchor === null) return;
  const unmoved = (await moveCharts(charts, targets, anchor)).filter((result) => result.outcome !== "moved");
  const text = jumpNotice(unmoved, anchor.date);
  if (text) useSelectionStore.getState().showToast(text);
}
