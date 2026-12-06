import { useCallback } from "react";
import { useNavigate } from "react-router";
import type { LinkColor } from "../../api/generated/LinkColor";
import { readLastLink, writeLastLink } from "../../persist/lastLink";
import { chartWindow, type SymbolTarget, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { pathOfPage } from "../page-rail/pages";

useLayoutStore.subscribe((state, prev) => {
  if (state.lastUsedLink !== null && state.lastUsedLink !== prev.lastUsedLink) {
    writeLastLink(state.lastUsedLink);
  }
});

export function resolvePageTargetLink(): LinkColor | null {
  const { layout, lastUsedLink } = useLayoutStore.getState();
  if (lastUsedLink !== null) return lastUsedLink;
  const stored = readLastLink();
  if (stored !== null) return stored;
  const { activeCell } = useSelectionStore.getState();
  return chartWindow(layout, activeCell)?.link ?? null;
}

export function sendSymbolToLinkedChart(target: SymbolTarget, navigate: (to: string) => void): void {
  linkSymbol(target);
  navigate(pathOfPage("workspace"));
}

export function linkSymbol(target: SymbolTarget): void {
  const { activeCell, showToast } = useSelectionStore.getState();
  const targetLink = resolvePageTargetLink();
  const { notice } = useLayoutStore.getState().sendSymbolToLink(targetLink, activeCell, target);
  if (notice) showToast(notice);
}

export function useLinkSymbol(): (target: SymbolTarget) => void {
  return linkSymbol;
}

export function useSendSymbol(): (target: SymbolTarget) => void {
  const navigate = useNavigate();
  return useCallback((target) => sendSymbolToLinkedChart(target, navigate), [navigate]);
}
