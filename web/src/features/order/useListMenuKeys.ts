import { type KeyboardEvent, type RefObject, useRef } from "react";
import { menuIndex } from "../../ui/position";

const TYPING_GAP_MS = 600;

export function useListMenuKeys(buttons: RefObject<(HTMLButtonElement | null)[]>, onClose: () => void): (e: KeyboardEvent) => void {
  const typed = useRef({ text: "", at: 0 });
  return (e) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    const all = buttons.current.filter((b): b is HTMLButtonElement => b !== null && !b.disabled);
    const labels = () => all.map((b) => b.textContent?.trim() ?? "");
    const at = all.findIndex((el) => el === document.activeElement);
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      all[menuIndex(labels(), at, e.key)]?.focus();
    } else if (e.key === "Tab") onClose();
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && e.key !== " ") {
      e.preventDefault();
      const now = Date.now();
      typed.current = { text: now - typed.current.at < TYPING_GAP_MS ? typed.current.text + e.key : e.key, at: now };
      all[menuIndex(labels(), at, e.key, typed.current.text)]?.focus();
    }
  };
}
