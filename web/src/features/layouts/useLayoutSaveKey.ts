import { useEffect } from "react";
import { DESKTOP_QUERY } from "../../lib/media";
import { isTypingTarget } from "../../lib/typingTarget";
import { useAccountStore } from "../../stores/account";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { useWizardStore, wizardVisible } from "../../stores/setupWizardOpen";
import { hasBlockingLayer } from "../../ui/topLayer";
import { layoutMenu, useLayoutMenuPresentation } from "./presentation";

export type LayoutSaveKeyEvent = Pick<
  KeyboardEvent,
  "code" | "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "defaultPrevented" | "isComposing"
>;

export interface LayoutSaveKeyScene {
  readonly desktop: boolean;
  readonly ready: boolean;
  readonly wizardShown: boolean;
  readonly dialogOpen: boolean;
  readonly blockingLayer: boolean;
  readonly confirming: boolean;
  readonly naming: boolean;
  readonly typing: boolean;
}

export function matchesLayoutSaveKey(event: LayoutSaveKeyEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  if (event.code !== "KeyS" && event.key.toLowerCase() !== "s") return false;
  return !event.defaultPrevented && !event.isComposing;
}

export function isLayoutSaveKey(event: LayoutSaveKeyEvent, scene: LayoutSaveKeyScene): boolean {
  if (!matchesLayoutSaveKey(event)) return false;
  return (
    scene.desktop &&
    scene.ready &&
    !scene.wizardShown &&
    !scene.dialogOpen &&
    !scene.blockingLayer &&
    !scene.confirming &&
    !scene.naming &&
    !scene.typing
  );
}

function sceneOf(event: KeyboardEvent): LayoutSaveKeyScene {
  const surface = useLayoutMenuPresentation.getState().surface;
  return {
    desktop: matchMedia(DESKTOP_QUERY).matches,
    ready: usePersistStore.getState().phase.kind === "ready",
    wizardShown: wizardVisible(useAccountStore.getState().status, useWizardStore.getState().open),
    dialogOpen: useSelectionStore.getState().dialog !== null,
    blockingLayer: hasBlockingLayer() || document.querySelector("[role=dialog], [role=alertdialog]") !== null,
    confirming: surface.kind === "confirming",
    naming: surface.kind === "menu" && surface.naming !== null,
    typing: isTypingTarget(event.target),
  };
}

export function useLayoutSaveKey(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isLayoutSaveKey(event, sceneOf(event))) return;
      event.preventDefault();
      void layoutMenu.save();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
