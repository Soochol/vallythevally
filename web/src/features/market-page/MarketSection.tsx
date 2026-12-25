import type { ReactNode, RefObject } from "react";
import { sectionDomId, type MarketSectionDef } from "./marketSections";

export function MarketSection({
  section,
  title = section.title,
  headline,
  notice,
  actions,
  meta,
  sectionRef,
  children,
}: {
  section: MarketSectionDef;
  title?: string;
  headline?: string | null;
  notice?: string;
  actions?: ReactNode;
  meta?: ReactNode;
  sectionRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const titled = !("heading" in section) || section.heading !== false;
  const story = [headline, notice].filter(Boolean).join(" · ");
  return (
    <section ref={sectionRef} id={sectionDomId(section.id)} className="mk-section page-section" data-section={section.id} data-group={section.group} aria-label={title}>
      {titled && (
        <header className="mk-section-head">
          <div className="mk-section-story">
            <h2 className="page-section-title">{title}</h2>
            {story !== "" && <p className="mk-section-lead">{story}</p>}
          </div>
          {meta !== undefined && <span className="mk-section-meta">{meta}</span>}
          {actions !== undefined && <div className="mk-section-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export interface PillOption<T extends string> {
  value: T;
  label: string;
}
