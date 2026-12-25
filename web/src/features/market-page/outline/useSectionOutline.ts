import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { MARKET_SECTIONS, sectionDomId } from "../marketSections";
import { findScrollRoot } from "../useInView";
import { scrollBehavior, scrollToView, USER_INPUT_EVENTS } from "../useMarketScroll";
import { activeIndex, readingLine } from "./outlineModel";

export interface OutlineItem {
  readonly id: string;
  readonly title: string;
}

const MOVING_MS = 500;
const FIRST_ID = sectionDomId(MARKET_SECTIONS[0].id);

const sectionsIn = (container: Element): HTMLElement[] => [...container.querySelectorAll<HTMLElement>(":scope > .mk-section")];

const itemOf = (section: HTMLElement): OutlineItem => ({ id: section.id, title: section.getAttribute("aria-label") ?? "" });

const sameItems = (a: readonly OutlineItem[], b: readonly OutlineItem[]) =>
  a.length === b.length && a.every((item, index) => item.id === b[index]?.id && item.title === b[index]?.title);

function scrollToSection(id: string, behavior: ScrollBehavior) {
  if (id === FIRST_ID) scrollToView(MARKET_SECTIONS[0].group, behavior);
  else document.getElementById(id)?.scrollIntoView({ behavior, block: "start" });
}

function useOutlineItems(containerRef: RefObject<HTMLElement | null>): readonly OutlineItem[] {
  const [items, setItems] = useState<readonly OutlineItem[]>([]);
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const observer = new MutationObserver(() => read());
    const read = () => {
      const sections = sectionsIn(container);
      observer.disconnect();
      observer.observe(container, { childList: true });
      for (const section of sections) observer.observe(section, { attributeFilter: ["aria-label"] });
      const next = sections.map(itemOf);
      setItems((current) => (sameItems(current, next) ? current : next));
    };
    read();
    return () => observer.disconnect();
  }, [containerRef]);
  return items;
}

export function useSectionOutline(containerRef: RefObject<HTMLElement | null>) {
  const items = useOutlineItems(containerRef);
  const [readingId, setReadingId] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const picked = useRef<string | null>(null);

  const pick = useCallback((id: string | null) => {
    picked.current = id;
    setPickedId(id);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const root = container === null ? null : findScrollRoot(container);
    if (container === null || root === null) return;
    let frame = 0;
    let rest = 0;
    const measure = () => {
      frame = 0;
      const sections = sectionsIn(container);
      const origin = root.getBoundingClientRect().top - root.scrollTop;
      const tops = sections.map((section) => section.getBoundingClientRect().top - origin);
      const line = readingLine({ top: root.scrollTop, viewport: root.clientHeight, content: root.scrollHeight });
      setReadingId(sections[activeIndex(tops, line)]?.id ?? null);
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    const onScroll = () => {
      schedule();
      setMoving(true);
      window.clearTimeout(rest);
      rest = window.setTimeout(() => setMoving(false), MOVING_MS);
    };
    const onSettled = () => {
      if (picked.current !== null) scrollToSection(picked.current, "instant");
    };
    const release = () => pick(null);
    const resized = new ResizeObserver(schedule);
    resized.observe(container);
    root.addEventListener("scroll", onScroll, { passive: true });
    root.addEventListener("scrollend", onSettled);
    for (const name of USER_INPUT_EVENTS) window.addEventListener(name, release, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(rest);
      resized.disconnect();
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("scrollend", onSettled);
      for (const name of USER_INPUT_EVENTS) window.removeEventListener(name, release, true);
    };
  }, [containerRef, pick]);

  const goTo = useCallback(
    (id: string) => {
      pick(id);
      scrollToSection(id, scrollBehavior());
    },
    [pick],
  );

  const currentId = pickedId ?? readingId;
  return { items, current: Math.max(0, items.findIndex((item) => item.id === currentId)), moving, goTo };
}
