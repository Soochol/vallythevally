import { useCallback } from "react";
import { useNavigate } from "react-router";
import type { LinkColor } from "../../api/generated/LinkColor";
import { chartWindow, hasChartInLink, type SymbolTarget, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { pathOfPage } from "../page-rail/pages";
import { getPhoneSurface } from "../surface/surfacePort";

export function resolvePageTargetLink(): LinkColor | null {
  const { layout, lastUsedLink } = useLayoutStore.getState();
  if (lastUsedLink !== null && hasChartInLink(layout.windows, lastUsedLink)) return lastUsedLink;
  const { activeCell } = useSelectionStore.getState();
  return chartWindow(layout, activeCell)?.link ?? null;
}

export function sendSymbolToLinkedChart(target: SymbolTarget, navigate: (to: string) => void): void {
  const phoneSurface = getPhoneSurface();
  if (phoneSurface) {
    phoneSurface.openStock(target);
    return;
  }
  linkSymbol(target);
  navigate(pathOfPage("workspace"));
}

export function linkSymbol(target: SymbolTarget): void {
  const { activeCell, showToast } = useSelectionStore.getState();
  const { layout } = useLayoutStore.getState();
  const targetCell = chartWindow(layout, activeCell)?.id ?? activeCell;
  const targetLink = resolvePageTargetLink();
  const { notice } = useLayoutStore.getState().sendSymbolToLink(targetLink, targetCell, target, { requireChart: true });
  if (notice) showToast(notice);
}

export function useLinkSymbol(): (target: SymbolTarget) => void {
  return linkSymbol;
}

export function useSendSymbol(): (target: SymbolTarget) => void {
  const navigate = useNavigate();
  return useCallback((target) => sendSymbolToLinkedChart(target, navigate), [navigate]);
}
