import type { ReactNode } from "react";
import type { MarketSectionDef } from "./marketSections";

export function MarketSection({ section, children }: { section: MarketSectionDef; children: ReactNode }) {
  return (
    <section className="mk-section" data-section={section.id} aria-label={section.title}>
      <div className="mk-grid">{children}</div>
    </section>
  );
}
