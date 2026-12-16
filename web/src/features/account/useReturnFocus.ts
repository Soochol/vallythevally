import { useEffect, useRef } from "react";

export function useReturnFocus<T extends HTMLElement>(open: boolean, always = false) {
  const ref = useRef<T>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) {
      const active = document.activeElement;
      if (always || active === null || !active.isConnected || active === document.body || active === document.documentElement) {
        ref.current?.focus();
      }
    }
    wasOpen.current = open;
  }, [open, always]);
  return ref;
}
