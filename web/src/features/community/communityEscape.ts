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
