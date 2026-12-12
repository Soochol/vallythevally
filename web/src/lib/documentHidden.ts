import { useSyncExternalStore } from "react";

function subscribeDocumentVisibility(onChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

function readDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

export function useDocumentHidden(): boolean {
  return useSyncExternalStore(subscribeDocumentVisibility, readDocumentHidden, () => false);
}
