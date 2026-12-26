import { create } from "zustand";
import type { WindowId } from "../layout/kinds";

export const useCodeStage = create<{ windowId: WindowId | null; element: HTMLElement | null }>()(() => ({ windowId: null, element: null }));

export function holdCodeStage(windowId: WindowId, element: HTMLElement): () => void {
  useCodeStage.setState({ windowId, element });
  return () => {
    if (useCodeStage.getState().element === element) useCodeStage.setState({ windowId: null, element: null });
  };
}

export const useCodeSheet = create<{ element: HTMLElement | null }>()(() => ({ element: null }));

export function holdCodeSheet(element: HTMLElement): () => void {
  useCodeSheet.setState({ element });
  return () => {
    if (useCodeSheet.getState().element === element) useCodeSheet.setState({ element: null });
  };
}
