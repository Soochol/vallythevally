import { type ComponentType, lazy, Suspense, useEffect } from "react";
import { type Dialog, useSelectionStore } from "../../stores/selection";
import { loadScreenPart, ScreenPartBoundary } from "./screenPart";

type DialogKind = Dialog["kind"];

export type LazyDialog = ComponentType & { readonly preload: () => void };

export const DIALOG_LOAD_FAILED = "창을 받지 못했습니다. 새로 고침한 뒤 다시 열어 보세요.";

function DialogLoadFailure() {
  useEffect(() => {
    const { closeDialog, showToast } = useSelectionStore.getState();
    closeDialog();
    showToast(DIALOG_LOAD_FAILED, { tone: "error" });
  }, []);
  return null;
}

export function lazyDialog(kind: DialogKind, load: () => Promise<ComponentType>): LazyDialog {
  let pending: Promise<ComponentType> | null = null;
  const loadOnce = () =>
    (pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    }));
  const Body = lazy(async () => ({ default: await loadScreenPart(loadOnce) }));
  function LazyDialogHost() {
    const open = useSelectionStore((s) => s.dialog?.kind === kind);
    return open ? (
      <ScreenPartBoundary fallback={<DialogLoadFailure />}>
        <Suspense fallback={null}>
          <Body />
        </Suspense>
      </ScreenPartBoundary>
    ) : null;
  }
  return Object.assign(LazyDialogHost, { preload: () => void loadOnce().catch(() => {}) });
}
