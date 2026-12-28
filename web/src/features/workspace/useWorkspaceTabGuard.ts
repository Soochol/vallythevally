import { useEffect } from "react";
import { DESKTOP_QUERY } from "../../lib/media";
import { useSelectionStore } from "../../stores/selection";
import { ownsWorkspaceTab, SCREEN_EDITOR } from "../../ui/topLayer";

export type WorkspaceTabEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "defaultPrevented" | "isComposing" | "keyCode">;

export type WorkspaceTabScene = {
  ownsKeyboard: boolean;
  dialogOpen: boolean;
  inDialog: boolean;
  desktop: boolean;
};

const DIALOG_ANCESTOR = '[role="dialog"], [role="alertdialog"]';

export function isWorkspaceTabKey(event: WorkspaceTabEvent): boolean {
  if (event.key !== "Tab") return false;
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  return !event.ctrlKey && !event.metaKey && !event.altKey;
}

export function shouldBlockWorkspaceTab(event: WorkspaceTabEvent, scene: WorkspaceTabScene): boolean {
  if (!isWorkspaceTabKey(event)) return false;
  return scene.desktop && !scene.ownsKeyboard && !scene.dialogOpen && !scene.inDialog;
}

export const workspaceTabScene = (event: Pick<KeyboardEvent, "target">): WorkspaceTabScene => ({
  ownsKeyboard: ownsWorkspaceTab(event.target),
  dialogOpen: useSelectionStore.getState().dialog !== null,
  inDialog: event.target instanceof Element && (event.target.closest(DIALOG_ANCESTOR) !== null || event.target.closest(SCREEN_EDITOR) !== null),
  desktop: matchMedia(DESKTOP_QUERY).matches,
});

export function useWorkspaceTabGuard(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (!isWorkspaceTabKey(event)) return;
      if (shouldBlockWorkspaceTab(event, workspaceTabScene(event))) event.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}
