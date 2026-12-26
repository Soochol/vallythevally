import { useEffect } from "react";
import type { LinkColor } from "../../api/generated/LinkColor";
import { windowIdFromTarget } from "../../stores/activeWindow";
import { useLayoutStore } from "../../stores/layout";

function linkUnder(target: EventTarget | null): LinkColor | null {
  if (!(target instanceof Element)) return null;
  const tucked = target.closest<HTMLElement>("[data-tucked-tag], [data-tucked-peek]");
  const id = tucked?.dataset.tuckedTag ?? tucked?.dataset.tuckedPeek ?? windowIdFromTarget(target);
  return useLayoutStore.getState().layout.windows.find((window) => window.id === id)?.link ?? null;
}

export function usePointedLink(): void {
  useEffect(() => {
    const root = document.documentElement;
    const show = (link: LinkColor | null) => {
      if (link === null) delete root.dataset.pointedLink;
      else if (root.dataset.pointedLink !== link) root.dataset.pointedLink = link;
    };
    const follow = (event: PointerEvent) => show(linkUnder(event.target));
    const leave = () => show(null);
    document.addEventListener("pointerover", follow, { passive: true });
    root.addEventListener("pointerleave", leave);
    return () => {
      document.removeEventListener("pointerover", follow);
      root.removeEventListener("pointerleave", leave);
      leave();
    };
  }, []);
}
