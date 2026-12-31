import { useEffect } from "react";
import { isTypingTarget } from "../../lib/typingTarget";
import { useSelectionStore } from "../../stores/selection";
import { ownsChartKeyboard } from "../../ui/topLayer";

export function useEscapeKey(active: boolean, onEscape: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (ownsChartKeyboard(event) || useSelectionStore.getState().dialog !== null || isTypingTarget(event.target)) return;
      event.preventDefault();
      onEscape();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, onEscape]);
}
