import { isTypingTarget } from "../../lib/typingTarget";
import { isReplayPlaying, useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { hasBlockingLayer } from "../../ui/topLayer";

export function isScreenBusy({ ignoresDialog = false }: { readonly ignoresDialog?: boolean } = {}): boolean {
  const { dialog, chartPop, indicatorWindow } = useSelectionStore.getState();
  return (!ignoresDialog && (dialog !== null || hasBlockingLayer()))
    || chartPop !== null
    || indicatorWindow !== null
    || isTypingTarget(document.activeElement)
    || document.visibilityState === "hidden"
    || [...useReplayStore.getState().replays.values()].some(isReplayPlaying);
}
