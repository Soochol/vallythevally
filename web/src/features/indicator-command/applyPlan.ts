import { periodProfileOf, type IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { restoreIndicators } from "../indicator-inspector/removalUndo";
import { addIndicatorCommand } from "./execute";
import type { AddPlan } from "./finderModel";
import { forgetRemembered, rememberRemoved } from "./memory";
import { flashLegendRows } from "./open";

const cellOf = (cellId: WindowId) => chartWindows(useLayoutStore.getState().layout).find((item) => item.id === cellId) ?? null;

const indicatorsOf = (cellId: WindowId): readonly IndicatorConfig[] => cellOf(cellId)?.chartSettings.indicators ?? [];

function insert(cellId: WindowId, plan: Exclude<AddPlan, { type: "present" }>): string[] {
  if (plan.type === "add") {
    const id = addIndicatorCommand(cellId, plan.spec, plan.style, plan.placement);
    return id === null ? [] : [id];
  }
  const cell = cellOf(cellId);
  if (!cell) return [];
  if (plan.forget !== null) forgetRemembered(cellId, periodProfileOf(cell.period), plan.forget);
  const before = new Set(cell.chartSettings.indicators.map((item) => item.id));
  restoreIndicators(cellId, plan.configs);
  return indicatorsOf(cellId).flatMap((item) => (before.has(item.id) ? [] : [item.id]));
}

export interface Applied {
  added: boolean;
  noticeId: number | null;
}

const announce = (text: string, undo?: ToastUndo): number | null => {
  useSelectionStore.getState().showToast(text, undo);
  return useSelectionStore.getState().toasts.at(-1)?.id ?? null;
};

export function applyPlan(cellId: WindowId, plan: AddPlan, name: (added: readonly IndicatorConfig[]) => string): Applied {
  if (plan.type === "present") {
    flashLegendRows(cellId, plan.ids);
    return { added: false, noticeId: announce("이미 차트에 있습니다") };
  }
  const ids = insert(cellId, plan);
  if (ids.length === 0) return { added: false, noticeId: null };
  const added = indicatorsOf(cellId).filter((item) => ids.includes(item.id));
  const many = added.length > 1 ? ` ${added.length}개` : "";
  const stillThere = () => ids.every((id) => indicatorsOf(cellId).some((item) => item.id === id));
  const noticeId = announce(`‘${name(added)}’ 지표${many}를 넣었습니다`, {
    available: stillThere,
    run: () => {
      const cell = cellOf(cellId);
      if (!cell || !stillThere()) return;
      if (plan.type === "restore") rememberRemoved(cellId, periodProfileOf(cell.period), plan.configs);
      for (const id of ids) useLayoutStore.getState().removeIndicator(cellId, id);
    },
  });
  return { added: true, noticeId };
}
