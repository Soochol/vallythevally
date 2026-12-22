import { type ReactNode, useEffect, useRef } from "react";

export function PageBlock({
  name,
  title,
  lead,
  actions,
  startHere = false,
  children,
}: {
  name: string;
  title: string;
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
          <h2 className="page-section-title">{title}</h2>
          {lead !== undefined && <p className="eb-lead">{lead}</p>}
        </div>
        {actions !== undefined && <div className="eb-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}
