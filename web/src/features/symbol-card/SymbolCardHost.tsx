import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { OVERLAY_GAP, type Rect } from "../../ui/position";
import { TipDrop } from "../overlay/TipDrop";

const SymbolCard = lazy(() => import("./SymbolCard").then((module) => ({ default: module.SymbolCard })));

const HOVER_DELAY_MS = 300;
const NEIGHBOR_WINDOW_MS = 300;
const LEAVE_GRACE_MS = 120;
const CARD_ROOM = 350 + 2 * OVERLAY_GAP;

interface ShownCard {
  readonly target: HTMLElement;
  readonly code: SymbolCode;
}

const cardTargetOf = (node: EventTarget | null): HTMLElement | null => (node instanceof Element ? node.closest<HTMLElement>("[data-symbol-card]") : null);

const isInCard = (node: EventTarget | null): boolean => node instanceof Element && node.closest(".tip-body[data-card]") !== null;

const cardHeight = (): number => (window.innerHeight > 700 ? 660 : window.innerHeight > 560 ? 530 : 420);

function cardSpot(target: HTMLElement): { readonly anchor: Rect; readonly placement: "right" | "bottom" } {
  const name = target.getBoundingClientRect();
  const fitsBelow = name.bottom + cardHeight() + 2 * OVERLAY_GAP <= window.innerHeight;
  const frame = target.closest("[data-canvas-window], [data-window-id]")?.getBoundingClientRect();
  if (fitsBelow || frame === undefined || Math.max(frame.left, window.innerWidth - frame.right) < CARD_ROOM) return { anchor: name, placement: "bottom" };
  return { anchor: { left: frame.left, right: frame.right, top: name.top, bottom: name.bottom }, placement: "right" };
}

function useHoveredSymbol(): { readonly shown: ShownCard | null; readonly close: () => void } {
  const [shown, setShown] = useState<ShownCard | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let leaving: ReturnType<typeof setTimeout> | undefined;
    let hovered: HTMLElement | null = null;
    let isOpen = false;
    let closedAt = -Infinity;

    const hide = () => {
      clearTimeout(timer);
      clearTimeout(leaving);
      if (isOpen) closedAt = performance.now();
      isOpen = false;
      setShown(null);
    };
    const onPointerOver = (event: PointerEvent) => {
      if (isOpen && isInCard(event.target)) {
        clearTimeout(leaving);
        return;
      }
      const target = cardTargetOf(event.target);
      if (target === hovered) {
        clearTimeout(leaving);
        return;
      }
      if (isOpen && target === null) {
        clearTimeout(leaving);
        leaving = setTimeout(() => {
          hide();
          hovered = null;
        }, LEAVE_GRACE_MS);
        return;
      }
      hide();
      hovered = target;
      if (target === null || event.pointerType === "touch" || event.buttons !== 0) return;
      const code = target.dataset.symbolCard!;
      const isNeighbor = performance.now() - closedAt < NEIGHBOR_WINDOW_MS;
      const delay = isNeighbor ? 0 : HOVER_DELAY_MS;
      timer = setTimeout(() => {
        if (!target.isConnected || target.getAttribute("aria-expanded") === "true") return;
        isOpen = true;
        setShown({ target, code });
      }, delay);
    };
    const onLeavePage = (event: PointerEvent) => {
      if (event.relatedTarget !== null) return;
      hide();
      hovered = null;
    };
    const onInterruption = (event: Event) => {
      if (!isInCard(event.target)) hide();
    };
    const interruptions = ["pointerdown", "contextmenu", "dragstart", "wheel", "keydown"] as const;
    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onLeavePage, true);
    for (const name of interruptions) document.addEventListener(name, onInterruption, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      clearTimeout(leaving);
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onLeavePage, true);
      for (const name of interruptions) document.removeEventListener(name, onInterruption, true);
    };
  }, []);
  return { shown, close: useCallback(() => setShown(null), []) };
}

function DesktopSymbolCardHost() {
  const { shown, close } = useHoveredSymbol();
  if (shown === null) return null;
  const { anchor, placement } = cardSpot(shown.target);
  return (
    <Suspense fallback={null}>
      <TipDrop anchor={() => anchor} placement={placement} contentKey={shown.code} card>
        <SymbolCard code={shown.code} onOpenPage={close} />
      </TipDrop>
    </Suspense>
  );
}

export function SymbolCardHost() {
  return useMediaQuery(DESKTOP_QUERY) ? <DesktopSymbolCardHost /> : null;
}
