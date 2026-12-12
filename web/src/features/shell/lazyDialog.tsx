import { type ComponentType, lazy, Suspense } from "react";
import { type Dialog, useSelectionStore } from "../../stores/selection";

type DialogKind = Dialog["kind"];

export type LazyDialog = ComponentType & { readonly preload: () => void };

export function lazyDialog(kind: DialogKind, load: () => Promise<ComponentType>): LazyDialog {
  let pending: Promise<ComponentType> | null = null;
  const loadOnce = () =>
    (pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    }));
  const Body = lazy(async () => ({ default: await loadOnce() }));
  function LazyDialogHost() {
    const open = useSelectionStore((s) => s.dialog?.kind === kind);
    return open ? (
      <Suspense fallback={null}>
        <Body />
      </Suspense>
    ) : null;
  }
  return Object.assign(LazyDialogHost, { preload: () => void loadOnce().catch(() => {}) });
}
