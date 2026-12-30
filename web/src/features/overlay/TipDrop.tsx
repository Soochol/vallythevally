import { type ReactNode, type Ref, useCallback, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { Rect } from "../../ui/position";
import { placeTip, type TipPlacement } from "./tipPlace";

const NEIGHBOR_MS = 200;
const ONE_LINE_HEIGHT = 28;

interface LastTip {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly leftAt: number;
}

let lastTip: LastTip | null = null;

function setBox(panel: HTMLElement, box: Omit<LastTip, "leftAt">) {
  panel.style.left = `${box.left}px`;
  panel.style.top = `${box.top}px`;
  panel.style.width = `${box.width}px`;
  panel.style.height = `${box.height}px`;
}

function startFromNeighbor(panel: HTMLElement) {
  if (lastTip === null || performance.now() - lastTip.leftAt > NEIGHBOR_MS) return;
  panel.dataset.moved = "";
  setBox(panel, lastTip);
  void panel.offsetWidth;
}

function measure(body: HTMLElement) {
  delete body.dataset.lines;
  if (body.offsetHeight > ONE_LINE_HEIGHT) body.dataset.lines = "many";
  return { width: body.offsetWidth, height: body.offsetHeight };
}

export interface TipDropHandle {
  place(): void;
}

interface TipDropProps {
  readonly anchor: () => Rect | null | undefined;
  readonly within?: () => Rect | null | undefined;
  readonly placement?: TipPlacement;
  readonly contentKey: string;
  readonly follows?: boolean;
  readonly role?: "tooltip" | "status" | "presentation";
  readonly id?: string;
  readonly testId?: string;
  readonly card?: boolean;
  readonly ref?: Ref<TipDropHandle>;
  readonly children: ReactNode;
}

export function TipDrop({ anchor, within, placement = "bottom", contentKey, follows = false, role = "presentation", id, testId, card = false, ref, children }: TipDropProps) {
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const spot = useRef({ anchor, within, placement });
  spot.current = { anchor, within, placement };

  const place = useCallback(() => {
    const node = panel.current;
    const target = spot.current.anchor();
    if (node === null || body.current === null || !target) return;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const offScreen = target.bottom < 0 || target.top > viewport.height || target.right < 0 || target.left > viewport.width;
    node.toggleAttribute("data-away", offScreen);
    const size = measure(body.current);
    const { left, top, originX, originY } = placeTip(target, size, viewport, spot.current.placement, spot.current.within?.() ?? undefined);
    node.style.transformOrigin = `${originX}px ${originY}px`;
    setBox(node, { left, top, ...size });
  }, []);

  useImperativeHandle(ref, () => ({ place }), [place]);

  useLayoutEffect(() => {
    const node = panel.current!;
    node.showPopover();
    startFromNeighbor(node);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      lastTip = { left: node.offsetLeft, top: node.offsetTop, width: node.offsetWidth, height: node.offsetHeight, leftAt: performance.now() };
      if (node.matches(":popover-open")) node.hidePopover();
    };
  }, [place]);

  useLayoutEffect(place);

  useLayoutEffect(() => {
    if (!card) return;
    const contentResize = new ResizeObserver(place);
    contentResize.observe(body.current!);
    return () => contentResize.disconnect();
  }, [card, contentKey, place]);

  return createPortal(
    <div ref={panel} popover="manual" className="tip-drop" role={role} id={id} data-testid={testId} data-follows={follows ? "" : undefined}>
      <div key={contentKey} ref={body} className="tip-body" data-card={card ? "" : undefined}>{children}</div>
    </div>,
    document.body,
  );
}
