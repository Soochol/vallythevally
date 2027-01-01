import { type ReactNode, useEffect, useRef, useState } from "react";
import { PageFloat } from "../../pages/PageDrop";

const BELOW_TOP_EDGE = "-20% 0px 0px 0px";

export function PageBlock({
  name,
  headline = null,
  lead,
  actions,
  floats = false,
  hidesFloatWhenPast = false,
  startHere = false,
  nested = false,
  children,
}: {
  name: string;
  headline?: string | null;
  lead?: ReactNode;
  actions?: ReactNode;
  floats?: boolean;
  hidesFloatWhenPast?: boolean;
  startHere?: boolean;
  nested?: boolean;
  children: ReactNode;
}) {
  const section = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (startHere) section.current?.scrollIntoView({ block: "start" });
  }, [startHere]);
  const [scrolledPast, setScrolledPast] = useState(false);
  useEffect(() => {
    if (!hidesFloatWhenPast || section.current === null || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const latest = entries.at(-1);
      if (latest !== undefined) setScrolledPast(!latest.isIntersecting && latest.boundingClientRect.top < 0);
    }, { rootMargin: BELOW_TOP_EDGE });
    observer.observe(section.current);
    return () => observer.disconnect();
  }, [hidesFloatWhenPast]);
  const controls = actions === undefined ? null : <div className="eb-actions" hidden={scrolledPast} role={floats ? "group" : undefined} aria-label={floats ? `${name} 보기` : undefined}>{actions}</div>;
  const Frame = nested ? "div" : "section";
  return (
    <Frame ref={section} className={nested ? "eb-block" : "eb-block page-section"} aria-label={nested ? undefined : name}>
      <header className="eb-head">
        <div className="eb-story">
          <h2 className="page-section-title">{name}</h2>
          {headline !== null && <p className="eb-lead">{headline}</p>}
          {lead !== undefined && <p className={headline === null ? "eb-lead" : "eb-note"}>{lead}</p>}
        </div>
        {floats ? <PageFloat>{controls}</PageFloat> : controls}
      </header>
      {children}
    </Frame>
  );
}
