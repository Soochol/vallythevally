import { useCallback } from "react";
import { useNavigate } from "react-router";
import { type SymbolTarget, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { pathOfPage } from "../page-rail/pages";
import { getPhoneSurface } from "../surface/surfacePort";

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
  const { notice } = useLayoutStore.getState().sendSymbolToLink(useUiStore.getState().prefs.pageLink, activeCell, target);
  if (notice) showToast(notice);
}

export function useLinkSymbol(): (target: SymbolTarget) => void {
  return linkSymbol;
}

export function useSendSymbol(): (target: SymbolTarget) => void {
  const navigate = useNavigate();
  return useCallback((target) => sendSymbolToLinkedChart(target, navigate), [navigate]);
}
