import { useCallback } from "react";
import { useNavigate } from "react-router";
import type { LinkColor } from "../../api/generated/LinkColor";
import { resolveChartTarget, type SymbolTarget, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { pathOfPage } from "../page-rail/pages";
import { getPhoneSurface } from "../surface/surfacePort";

export function resolvePageTargetLink(): LinkColor | null {
  const { layout, lastUsedLink, lockedWindows } = useLayoutStore.getState();
  const { activeCell } = useSelectionStore.getState();
  const target = resolveChartTarget(layout, lockedWindows, lastUsedLink, activeCell);
  return target.kind === "link" ? target.link : null;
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
  const { lastUsedLink, sendSymbolToChart } = useLayoutStore.getState();
  const { notice } = sendSymbolToChart(lastUsedLink, activeCell, target);
  if (notice) showToast(notice);
}

export function useLinkSymbol(): (target: SymbolTarget) => void {
  return linkSymbol;
}

export function useSendSymbol(): (target: SymbolTarget) => void {
  const navigate = useNavigate();
  return useCallback((target) => sendSymbolToLinkedChart(target, navigate), [navigate]);
}
