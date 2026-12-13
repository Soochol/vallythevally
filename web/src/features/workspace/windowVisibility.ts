import { createContext, useContext, useSyncExternalStore } from "react";

const WindowVisibleContext = createContext(true);

export const WindowVisibleProvider = WindowVisibleContext.Provider;

export function useWindowVisible(): boolean {
  return useContext(WindowVisibleContext);
}

function subscribeDocumentVisible(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function getDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribeDocumentVisible, getDocumentVisible, () => true);
}

export function useLiveGate(enabled = true): boolean {
  const windowVisible = useWindowVisible();
  const documentVisible = useDocumentVisible();
  return enabled && windowVisible && documentVisible;
}
