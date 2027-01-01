import { create } from "zustand";
import { useLayoutStore } from "../../stores/layout";

const DONE_MS = 3500;
const PROBLEM_MS = 6000;

export type LayoutServerNotice =
  | { readonly kind: "saved"; readonly undo: (() => void) | null }
  | { readonly kind: "loaded"; readonly undo: () => void }
  | { readonly kind: "problem"; readonly text: string };

interface ShownNotice {
  readonly layoutId: string;
  readonly notice: LayoutServerNotice;
}

const useShownNotice = create<{ shown: ShownNotice | null }>()(() => ({ shown: null }));

let expiry: ReturnType<typeof setTimeout> | undefined;

export function dismissLayoutServerNotice(): void {
  clearTimeout(expiry);
  useShownNotice.setState({ shown: null });
}

export function showLayoutServerNotice(notice: LayoutServerNotice): void {
  clearTimeout(expiry);
  useShownNotice.setState({ shown: { layoutId: useLayoutStore.getState().layout.id, notice } });
  expiry = setTimeout(dismissLayoutServerNotice, notice.kind === "problem" ? PROBLEM_MS : DONE_MS);
}

export function useLayoutServerNotice(): LayoutServerNotice | null {
  const layoutId = useLayoutStore((s) => s.layout.id);
  const dirty = useLayoutStore((s) => s.dirty);
  const shown = useShownNotice((s) => s.shown);
  if (shown === null || shown.layoutId !== layoutId) return null;
  return shown.notice.kind === "loaded" && dirty ? null : shown.notice;
}
