import { type ReactNode, useEffect, useRef } from "react";
import { PageFloat } from "../../pages/PageDrop";

export function PageBlock({
  name,
  headline = null,
  lead,
  actions,
  floats = false,
  startHere = false,
  children,
}: {
  name: string;
  headline?: string | null;
  lead?: ReactNode;
  actions?: ReactNode;
  floats?: boolean;
  startHere?: boolean;
  children: ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (startHere) section.current?.scrollIntoView({ block: "start" });
  }, [startHere]);
  const controls = actions === undefined ? null : <div className="eb-actions" role={floats ? "group" : undefined} aria-label={floats ? `${name} 보기` : undefined}>{actions}</div>;
  return (
    <section ref={section} className="eb-block page-section" aria-label={name}>
      <header className="eb-head">
        <div className="eb-story">
          <h2 className="page-section-title">{name}</h2>
          {headline !== null && <p className="eb-lead">{headline}</p>}
          {lead !== undefined && <p className={headline === null ? "eb-lead" : "eb-note"}>{lead}</p>}
        </div>
        {floats ? <PageFloat>{controls}</PageFloat> : controls}
      </header>
      {children}
    </section>
  );
}
