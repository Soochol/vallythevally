import { useEffect, useRef, useState } from "react";
import { reducesMotion } from "../../lib/motion";
import { findScrollRoot } from "../market-page/useInView";
import { activeHomeSection, type HomeNavItem, type HomeNavSection, type HomeSectionTop } from "./homeModel";

const ACTIVE_LINE_SLACK = 8;
const END_SLACK = 2;
const SETTLE_MS = 5000;
const USER_SCROLL_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

const sectionOf = (home: Element, id: string): Element | null => home.querySelector(`[data-home-section='${id}']`);

export function HomeSectionNav({ items }: { readonly items: readonly HomeNavItem[] }) {
  const ref = useRef<HTMLElement>(null);
  const [stuck, setStuck] = useState(false);
  const [active, setActive] = useState<HomeNavSection | null>(null);
  const settleRef = useRef<(() => void) | null>(null);

  useEffect(() => () => settleRef.current?.(), []);

  useEffect(() => {
    const nav = ref.current;
    const home = nav?.closest(".home-page") ?? null;
    if (nav === null || nav === undefined || home === null) return;
    const root = findScrollRoot(nav);
    const scroller = root ?? document.scrollingElement;
    const read = () => {
      const rootTop = root === null ? 0 : root.getBoundingClientRect().top;
      const navRect = nav.getBoundingClientRect();
      const hero = sectionOf(home, "hero");
      const heroGone = hero === null || hero.getBoundingClientRect().bottom <= rootTop;
      setStuck(heroGone && navRect.top <= rootTop + 1);
      const tops: HomeSectionTop[] = [];
      for (const item of items) {
        const section = sectionOf(home, item.id);
        if (section !== null) tops.push({ id: item.id, top: section.getBoundingClientRect().top });
      }
      const navRoom = parseFloat(getComputedStyle(home).getPropertyValue("--home-nav-room")) || navRect.height;
      const atEnd =
        scroller !== null && scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - END_SLACK;
      setActive(activeHomeSection(tops, rootTop + navRoom + ACTIVE_LINE_SLACK, atEnd));
    };
    const target: Element | Window = root ?? window;
    read();
    target.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      target.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, [items]);

  const go = (id: HomeNavSection) => {
    settleRef.current?.();
    const home = ref.current?.closest(".home-page") ?? null;
    const section = home === null ? null : sectionOf(home, id);
    if (home === null || section === null) return;
    const behavior: ScrollBehavior = reducesMotion() ? "auto" : "smooth";
    section.scrollIntoView({ behavior, block: "start" });
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => section.scrollIntoView({ behavior, block: "start" }));
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const type of USER_SCROLL_EVENTS) window.removeEventListener(type, stop, true);
      settleRef.current = null;
    };
    const timer = setTimeout(stop, SETTLE_MS);
    for (const type of USER_SCROLL_EVENTS) window.addEventListener(type, stop, { capture: true, passive: true });
    observer.observe(home);
    settleRef.current = stop;
  };

  return (
    <nav ref={ref} className="home-section-nav" aria-label="홈 구획 바로가기" data-stuck={stuck ? "true" : "false"}>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="home-nav-btn"
              data-home-nav={item.id}
              aria-current={active === item.id ? "true" : undefined}
              onClick={() => go(item.id)}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
