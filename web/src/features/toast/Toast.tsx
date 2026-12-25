import { useEffect } from "react";
import { isTypingTarget } from "../../lib/typingTarget";
import { runLatestToastUndo, useSelectionStore, visibleToasts } from "../../stores/selection";

const isUndoKey = (event: KeyboardEvent) =>
  (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === "KeyZ";

export function Toast() {
  const toasts = useSelectionStore((s) => visibleToasts(s));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isUndoKey(event) || isTypingTarget(event.target)) return;
      if (!runLatestToastUndo()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return <div className="sr-only" data-testid="toasts">
    {toasts.map((toast) => <p key={toast.id} role={toast.tone === "error" ? "alert" : "status"} data-tone={toast.tone}>{toast.text}</p>)}
  </div>;
}
