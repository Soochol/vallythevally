import { type RefObject, useEffect, useState } from "react";
import { isKeyboardInput } from "../../lib/keyboardInset";

const KEYBOARD_MIN_PX = 120;

export function useKeyboardOpen(within: RefObject<HTMLElement | null>): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let fullHeight = viewport.height;
    const measure = () => {
      const focused = document.activeElement;
      const typing = isKeyboardInput(focused) && within.current?.contains(focused) === true;
      if (!typing) fullHeight = viewport.height;
      setOpen(typing && fullHeight - viewport.height > KEYBOARD_MIN_PX);
    };
    viewport.addEventListener("resize", measure);
    return () => viewport.removeEventListener("resize", measure);
  }, [within]);
  return open;
}
