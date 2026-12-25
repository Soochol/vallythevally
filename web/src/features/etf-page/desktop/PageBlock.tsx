import { type ReactNode, useEffect, useRef } from "react";

export function PageBlock({
  name,
  headline = null,
  lead,
  actions,
  startHere = false,
  children,
}: {
  name: string;
  headline?: string | null;
  lead?: ReactNode;
  actions?: ReactNode;
  startHere?: boolean;
  children: ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (startHere) section.current?.scrollIntoView({ block: "start" });
  }, [startHere]);
  return (
    <section ref={section} className="eb-block page-section" aria-label={name}>
      <header className="eb-head">
        <div className="eb-story">
          <h2 className="page-section-title">{name}</h2>
          {headline !== null && <p className="eb-lead">{headline}</p>}
          {lead !== undefined && <p className={headline === null ? "eb-lead" : "eb-note"}>{lead}</p>}
        </div>
        {actions !== undefined && <div className="eb-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}
