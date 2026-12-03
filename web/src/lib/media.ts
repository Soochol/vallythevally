import { useSyncExternalStore } from "react";

export const DESKTOP_QUERY = "(width >= 48rem) and (not ((height < 30rem) and (pointer: coarse)))";
export const PHONE_QUERY = "(width < 48rem), ((height < 30rem) and (pointer: coarse))";
export const PHONE_LANDSCAPE_QUERY = "(orientation: landscape) and (height < 30rem) and (pointer: coarse)";
export const TOUCH_QUERY = "(hover: none), (pointer: coarse)";

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}
