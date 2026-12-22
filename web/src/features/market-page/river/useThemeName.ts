import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

const themeName = (): string => document.documentElement.dataset.theme ?? "";

export const useThemeName = (): string => useSyncExternalStore(subscribe, themeName, () => "");
