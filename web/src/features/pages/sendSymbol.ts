import { useCallback } from "react";
import { useNavigate } from "react-router";
import type { LinkColor } from "../../api/generated/LinkColor";
import { resolveChartTarget, type SymbolTarget, useLayoutStore } from "../../stores/layout";
import { useServerModeStore } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { isVisitor } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { pathOfPage } from "../page-rail/pages";
import { getWorkspaceSurface } from "../surface/workspaceSurface";

export function resolvePageTargetLink(): LinkColor | null {
  const { layout, lastUsedLink, lockedWindows } = useLayoutStore.getState();
  const { activeCell } = useSelectionStore.getState();
  const target = resolveChartTarget(layout, lockedWindows, lastUsedLink, activeCell);
  return target.kind === "link" ? target.link : null;
}

const opensWorkspaceFromAddress = (): boolean =>
  useServerModeStore.getState().visitorAccess !== "closed" && useAccountStore.getState().status?.state === "signed_out" && !isVisitor();

export function sendSymbolToLinkedChart(target: SymbolTarget, navigate: (to: string) => void): void {
  if (getWorkspaceSurface().openStock(target)) return;
  if (opensWorkspaceFromAddress()) {
    navigate(`${pathOfPage("workspace")}?symbol=${encodeURIComponent(target.code)}`);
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
