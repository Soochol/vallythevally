import { useEffect } from "react";
import { create } from "zustand";

const REST_MS = 50;

const useAwake = create(() => false);

export const wakeWorkspace = (): void => useAwake.setState(true, true);
export const useWorkspaceAwake = (): boolean => useAwake();

const wakingOn = ({ target }: Event): string | null | undefined => (target instanceof Element ? target.closest("[data-opens-chart]")?.getAttribute("data-opens-chart") : null);

export function useWakeWorkspace(onWorkspace: boolean): boolean {
  const awake = useAwake();
  useEffect(() => {
    if (awake) return;
    if (onWorkspace) return wakeWorkspace();
    let resting: ReturnType<typeof setTimeout> | undefined;
    const point = (event: Event) => {
      clearTimeout(resting);
      const way = wakingOn(event);
      if (way === "hover") wakeWorkspace();
      if (way === "") resting = setTimeout(wakeWorkspace, REST_MS);
    };
    const reach = (event: Event) => {
      if (typeof wakingOn(event) === "string") wakeWorkspace();
    };
    document.addEventListener("pointerover", point, true);
    document.addEventListener("pointerdown", reach, true);
    document.addEventListener("focusin", reach, true);
    return () => {
      clearTimeout(resting);
      document.removeEventListener("pointerover", point, true);
      document.removeEventListener("pointerdown", reach, true);
      document.removeEventListener("focusin", reach, true);
    };
  }, [awake, onWorkspace]);
  return awake;
}
