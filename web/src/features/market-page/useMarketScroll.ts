import { useEffect, useRef, useState, type RefObject } from "react";
import { entryOfView, MARKET_SECTIONS, sectionDomId, type MarketView } from "./marketSections";
import { findScrollRoot } from "./useInView";

const ACTIVE_SLACK_PX = 16;
const END_SLACK_PX = 24;
const SETTLE_MS = 3_000;
const USER_INPUT_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
const MANUAL_SCROLL_EVENTS = ["wheel", "touchmove"] as const;
const SCROLL_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab"]);

export interface ScrollSpy {
  summaryShown: boolean;
  active: MarketView;
}

const FIRST_VIEW: MarketView = MARKET_SECTIONS[0].group;
const LAST_VIEW: MarketView = MARKET_SECTIONS[MARKET_SECTIONS.length - 1]!.group;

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

export function useScrollSpy(barRef: RefObject<HTMLElement | null>, anchorRef: RefObject<HTMLElement | null>, chosen: MarketView | null, onManualScroll: () => void, active: boolean): ScrollSpy {
  const [spy, setSpy] = useState<ScrollSpy>({ summaryShown: false, active: FIRST_VIEW });
  useEffect(() => {
    const bar = barRef.current;
    if (!active || bar === null) return;
    const root = findScrollRoot(bar) ?? document.scrollingElement ?? document.documentElement;
    const update = () => {
      const barBottom = bar.getBoundingClientRect().bottom;
      const anchor = anchorRef.current;
      const summaryShown = anchor !== null && anchor.getBoundingClientRect().bottom <= barBottom;
      let current = FIRST_VIEW;
      for (const section of MARKET_SECTIONS) {
        const element = document.getElementById(sectionDomId(section.id));
        if (element !== null && element.getBoundingClientRect().top - barBottom <= ACTIVE_SLACK_PX) current = section.group;
      }
      if (chosen !== null) current = chosen;
      else if (root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - END_SLACK_PX) current = LAST_VIEW;
      setSpy((previous) => (previous.summaryShown === summaryShown && previous.active === current ? previous : { summaryShown, active: current }));
    };
    const scrollTarget: EventTarget = root === document.scrollingElement || root === document.documentElement ? window : root;
    scrollTarget.addEventListener("scroll", update, { passive: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) onManualScroll();
    };
    const onScrollbarPress = (event: Event) => {
      if (event.target === root) onManualScroll();
    };
    for (const name of MANUAL_SCROLL_EVENTS) root.addEventListener(name, onManualScroll, { passive: true });
    root.addEventListener("pointerdown", onScrollbarPress);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", update);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(root);
    if (root.firstElementChild !== null) observer?.observe(root.firstElementChild);
    update();
    return () => {
      scrollTarget.removeEventListener("scroll", update);
      for (const name of MANUAL_SCROLL_EVENTS) root.removeEventListener(name, onManualScroll);
      root.removeEventListener("pointerdown", onScrollbarPress);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, [barRef, anchorRef, chosen, onManualScroll, active]);
  return spy;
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
