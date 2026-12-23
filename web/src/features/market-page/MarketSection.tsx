import type { ReactNode, RefObject } from "react";
import { Chip } from "../ui/Chip";
import { sectionDomId, type MarketSectionDef } from "./marketSections";

export interface SectionFold {
  readonly open: boolean;
  readonly onToggle: () => void;
}

export function MarketSection({
  section,
  headline,
  lead,
  actions,
  meta,
  pills,
  fold,
  sectionRef,
  children,
}: {
  section: MarketSectionDef;
  headline?: string | null;
  lead?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  pills?: ReactNode;
  fold?: SectionFold;
  sectionRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const titled = !("heading" in section) || section.heading !== false;
  const open = fold?.open ?? true;
  return (
    <section ref={sectionRef} id={sectionDomId(section.id)} className="mk-section page-section" data-section={section.id} data-group={section.group} aria-label={section.title}>
      {titled && (
        <header className="mk-section-head">
          <div className="mk-section-story">
            <h2 className="page-section-title">{headline ?? section.title}</h2>
            {lead !== undefined && <p className="mk-section-lead">{lead}</p>}
          </div>
          {meta !== undefined && <span className="mk-section-meta">{meta}</span>}
          {open && actions !== undefined && <div className="mk-section-actions">{actions}</div>}
          {fold !== undefined && (
            <button type="button" className="btn btn-sm" aria-expanded={open} aria-label={`${section.title} ${open ? "접기" : "펼치기"}`} onClick={fold.onToggle}>
              {open ? "접기" : "펼치기"}
            </button>
          )}
        </header>
      )}
      {open && pills}
      {open && children}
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
