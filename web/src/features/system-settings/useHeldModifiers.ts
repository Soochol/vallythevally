import { useEffect, useState } from "react";
import { NO_MODIFIERS, type Modifiers, sameModifiers } from "./hotkeyKeymap";

const isTextTarget = (target: EventTarget | null): boolean => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function useHeldModifiers(suspended: boolean): Modifiers {
  const [held, setHeld] = useState<Modifiers>(NO_MODIFIERS);

  useEffect(() => {
    const release = () => setHeld(NO_MODIFIERS);
    if (suspended) return release();
    const follow = (e: KeyboardEvent) => {
      const next: Modifiers = isTextTarget(e.target) ? NO_MODIFIERS : { Ctrl: e.ctrlKey || e.metaKey, Alt: e.altKey, Shift: e.shiftKey };
      setHeld((prev) => (sameModifiers(prev, next) ? prev : next));
    };
    window.addEventListener("keydown", follow, true);
    window.addEventListener("keyup", follow, true);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", follow, true);
      window.removeEventListener("keyup", follow, true);
      window.removeEventListener("blur", release);
    };
  }, [suspended]);

  return held;
}
