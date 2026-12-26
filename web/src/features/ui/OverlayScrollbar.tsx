import { type PointerEvent as ReactPointerEvent, type RefObject, useLayoutEffect, useRef } from "react";
import { overlayThumb, scrollTopForDrag } from "./overlayThumb";
import "./overlay-scrollbar.css";

const SCROLL_REST_MS = 800;
const WHEEL_LINE_PX = 16;

interface DragStart {
  readonly pointerY: number;
  readonly scrollTop: number;
}

export function OverlayScrollbar({ scroller }: { readonly scroller: RefObject<HTMLElement | null> }) {
  const bar = useRef<HTMLDivElement>(null);
  const dragStart = useRef<DragStart | null>(null);

  useLayoutEffect(() => {
    const box = scroller.current;
    const element = bar.current;
    if (!box || !element) return;
    let restTimer: ReturnType<typeof setTimeout> | undefined;

    const place = () => {
      const thumb = overlayThumb(box);
      element.hidden = thumb === null;
      if (thumb === null) return;
      element.style.height = `${thumb.length}px`;
      element.style.transform = `translateY(${box.offsetTop + thumb.offset}px)`;
    };
    const onScroll = () => {
      place();
      element.dataset.scrolling = "";
      clearTimeout(restTimer);
      restTimer = setTimeout(() => { delete element.dataset.scrolling; }, SCROLL_REST_MS);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      box.scrollTop += event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * WHEEL_LINE_PX : event.deltaY;
    };

    place();
    box.addEventListener("scroll", onScroll, { passive: true });
    element.addEventListener("wheel", onWheel, { passive: false });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    const observeSizes = () => {
      sizes?.disconnect();
      sizes?.observe(box);
      for (const child of box.children) sizes?.observe(child);
    };
    observeSizes();
    const children = new MutationObserver(observeSizes);
    children.observe(box, { childList: true });
    return () => {
      clearTimeout(restTimer);
      box.removeEventListener("scroll", onScroll);
      element.removeEventListener("wheel", onWheel);
      sizes?.disconnect();
      children.disconnect();
    };
  }, [scroller]);

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = scroller.current;
    if (!box || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.dragging = "";
    dragStart.current = { pointerY: event.clientY, scrollTop: box.scrollTop };
  };
  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = scroller.current;
    const start = dragStart.current;
    if (!box || !start) return;
    box.scrollTop = scrollTopForDrag(box, start.scrollTop, event.clientY - start.pointerY);
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragStart.current = null;
    delete event.currentTarget.dataset.dragging;
  };

  return (
    <div
      ref={bar}
      hidden
      aria-hidden="true"
      data-overlay-scrollbar=""
      className="overlay-scrollbar"
      onPointerDown={startDrag}
      onPointerMove={drag}
      onLostPointerCapture={endDrag}
    />
  );
}
