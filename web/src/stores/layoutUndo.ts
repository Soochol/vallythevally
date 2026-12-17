import { useLayoutStore } from "./layout";
import type { ToastUndo } from "./selection";

export function undoUntilLayoutChanges(restore: () => void): ToastUndo {
  const { revision, layout } = useLayoutStore.getState();
  let used = false;
  const available = () => {
    const state = useLayoutStore.getState();
    return !used && state.layout.id === layout.id && state.revision === revision;
  };
  return {
    available,
    run: () => {
      if (!available()) return;
      used = true;
      restore();
    },
    subscribe: (listener) => useLayoutStore.subscribe(listener),
  };
}
