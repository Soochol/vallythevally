import { useEffect, useRef, useState, type RefObject } from "react";
import { entryOfView, MARKET_SECTIONS, sectionDomId, type MarketView } from "./marketSections";
import { findScrollRoot } from "./useInView";

const SETTLE_MS = 3_000;
const EVERYTHING_BELOW = "0px 0px 100000px 0px";
export const USER_INPUT_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

const FIRST_VIEW: MarketView = MARKET_SECTIONS[0].group;

export function scrollBehavior(): ScrollBehavior {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "auto";
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

export function scrollToView(view: MarketView, behavior: ScrollBehavior): void {
  const target = document.getElementById(sectionDomId(entryOfView(view)));
  if (target === null) return;
  if (view === FIRST_VIEW) {
    const root = findScrollRoot(target) ?? document.scrollingElement;
    root?.scrollTo({ top: root.querySelector<HTMLElement>("[data-page-lead]")?.offsetHeight ?? 0, behavior });
    return;
  }
  target.scrollIntoView({ behavior, block: "start" });
}

let leaveView: AbortController | null = null;

export function goToView(view: MarketView): void {
  leaveView?.abort();
  const target = document.getElementById(sectionDomId(entryOfView(view)));
  if (target === null) return;
  const leave = new AbortController();
  leaveView = leave;
  const settle = () => {
    leave.abort();
    scrollToView(view, "instant");
  };
  findScrollRoot(target)?.addEventListener("scrollend", settle, { signal: leave.signal });
  window.setTimeout(() => leave.abort(), SETTLE_MS);
  for (const name of USER_INPUT_EVENTS) window.addEventListener(name, () => leave.abort(), { capture: true, passive: true, signal: leave.signal });
  scrollToView(view, scrollBehavior());
}

export function useScrolledPast(anchorRef: RefObject<HTMLElement | null>): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    const anchor = anchorRef.current;
    if (anchor === null || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (entry !== undefined) setPast(!entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0));
      },
      { root: findScrollRoot(anchor), rootMargin: EVERYTHING_BELOW },
    );
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [anchorRef]);
  return past;
}

export function useInitialScroll(view: MarketView | null, ready: boolean, contentRef: RefObject<HTMLElement | null>): void {
  const requested = useRef(view);
  const finished = useRef(false);
  useEffect(() => {
    const target = requested.current;
    const content = contentRef.current;
    if (!ready || target === null || content === null || finished.current) return;
    const settle = () => scrollToView(target, "auto");
    settle();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(settle);
    observer?.observe(content);
    const halt = () => {
      observer?.disconnect();
      for (const name of USER_INPUT_EVENTS) window.removeEventListener(name, finish, true);
    };
    const finish = () => {
      finished.current = true;
      halt();
    };
    for (const name of USER_INPUT_EVENTS) window.addEventListener(name, finish, true);
    const timer = window.setTimeout(finish, SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
      halt();
    };
  }, [ready, contentRef]);
}
