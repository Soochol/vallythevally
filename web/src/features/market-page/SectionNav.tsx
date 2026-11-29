import { useEffect, useRef } from "react";
import { MARKET_SECTIONS, type MarketSectionId } from "./marketSections";

export function SectionNav({
  active,
  onSelect,
}: {
  active: MarketSectionId;
  onSelect: (id: MarketSectionId) => void;
}) {
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const nav = navRef.current;
    if (nav === null || nav.scrollWidth <= nav.clientWidth) return;
    const item = nav.querySelector<HTMLElement>(`[data-section="${active}"]`);
    if (item === null) return;
    const left = item.offsetLeft;
    const right = left + item.offsetWidth;
    const pad = 24;
    if (left < nav.scrollLeft) {
      nav.scrollLeft = Math.max(0, left - pad);
    } else if (right > nav.scrollLeft + nav.clientWidth - pad) {
      nav.scrollLeft = right - nav.clientWidth + pad;
    }
  }, [active]);

  return (
    <nav ref={navRef} className="mk-nav" aria-label="구역">
      {MARKET_SECTIONS.map((section) => (
        <button
          key={section.id}
          type="button"
          className="mk-nav-btn"
          data-section={section.id}
          aria-current={active === section.id ? "true" : undefined}
          onClick={() => onSelect(section.id)}
        >
          {section.title}
        </button>
      ))}
    </nav>
  );
}
