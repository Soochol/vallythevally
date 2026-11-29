import { MARKET_SECTIONS, type MarketSectionId } from "./marketSections";

export function SectionNav({
  active,
  onSelect,
}: {
  active: MarketSectionId;
  onSelect: (id: MarketSectionId) => void;
}) {
  return (
    <nav className="mk-nav" aria-label="구역">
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
