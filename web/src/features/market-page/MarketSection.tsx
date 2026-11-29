import { useEffect, useRef, type ReactNode } from "react";
import type { MarketSectionDef, MarketSectionId } from "./marketSections";
import { useInView } from "./useInView";

const NAV_ROOT_MARGIN = "-56px 0px 0px 0px";

export function MarketSection({
  section,
  alwaysInView = false,
  onVisibleChange,
  children,
}: {
  section: MarketSectionDef;
  alwaysInView?: boolean;
  onVisibleChange?: (id: MarketSectionId, visible: boolean) => void;
  children: ReactNode | ((inView: boolean) => ReactNode);
}) {
  const ref = useRef<HTMLElement>(null);
  const nearView = useInView(ref, { initial: alwaysInView });
  const navVisible = useInView(ref, { rootMargin: NAV_ROOT_MARGIN, initial: alwaysInView });
  const inView = alwaysInView || nearView;

  useEffect(() => {
    onVisibleChange?.(section.id, navVisible);
  }, [onVisibleChange, section.id, navVisible]);

  return (
    <section
      ref={ref}
      id={section.id}
      className="mk-section"
      data-section={section.id}
      aria-labelledby={`mk-sec-${section.id}`}
    >
      <header className="mk-section-head">
        <h2 id={`mk-sec-${section.id}`}>{section.title}</h2>
        <p>{section.subtitle}</p>
      </header>
      <div className="mk-grid">
        {typeof children === "function" ? children(inView) : children}
      </div>
    </section>
  );
}
