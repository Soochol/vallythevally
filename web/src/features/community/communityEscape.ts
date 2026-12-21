import { useEffect } from "react";
import { useSelectionStore } from "../../stores/selection";
import { ownsChartKeyboard } from "../../ui/topLayer";

export function shouldHandleCommunityEscape(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  if (ownsChartKeyboard(event)) return false;
  if (useSelectionStore.getState().dialog !== null) return false;
  if (document.querySelector("[role='dialog'], [role='alertdialog']") !== null) return false;
  if (document.querySelector("[popover]:popover-open") !== null) return false;
  if (event.target instanceof Element && event.target.closest("[popover]") !== null) return false;
  return true;
}

export function usePageLayerEscape(
  enabled: boolean,
  onEscape: () => void,
  canHandle?: () => boolean,
): void {
  useEffect(() => {
    if (!enabled) return;
    const root = document.getElementById("root");
    const shell = document.querySelector<HTMLElement>(".app-shell");
    const handle = (event: KeyboardEvent) => {
      if (!shouldHandleCommunityEscape(event)) return;
      if (canHandle && !canHandle()) return;
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    };
    const onOutsideRoot = (event: KeyboardEvent) => {
      if (root !== null && event.target instanceof Node && root.contains(event.target)) return;
      handle(event);
    };
    shell?.addEventListener("keydown", handle);
    window.addEventListener("keydown", onOutsideRoot, true);
    return () => {
      shell?.removeEventListener("keydown", handle);
      window.removeEventListener("keydown", onOutsideRoot, true);
    };
  }, [canHandle, enabled, onEscape]);
}
