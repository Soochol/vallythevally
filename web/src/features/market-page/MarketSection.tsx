import type { ReactNode, RefObject } from "react";
import { Chip } from "../ui/Chip";
import { sectionDomId, type MarketSectionDef } from "./marketSections";

export function MarketSection({
  section,
  title = section.title,
  headline,
  notice,
  actions,
  meta,
  pills,
  sectionRef,
  children,
}: {
  section: MarketSectionDef;
  title?: string;
  headline?: string | null;
  notice?: string;
  actions?: ReactNode;
  meta?: ReactNode;
  pills?: ReactNode;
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
      {pills}
      {children}
    </section>
  );
}

export interface PillOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

export function SectionPills<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly PillOption<T>[]; onChange: (next: T) => void }) {
  return (
    <div className="mk-pills" role="group" aria-label={label}>
      {options.map((option) => (
        <Chip key={option.value} size="sm" data-value={option.value} pressed={value === option.value} onPressedChange={() => onChange(option.value)}>
          {option.label}
          {option.count !== undefined && <span className="mk-pill-count mk-num">{option.count}</span>}
        </Chip>
      ))}
    </div>
  );
}
