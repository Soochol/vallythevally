import type { CSSProperties, RefObject } from "react";
import { useMediaQuery } from "../../../lib/media";
import { useSectionOutline } from "./useSectionOutline";
import "./outline.css";

const OUTLINE_QUERY = "(width >= 117rem) and (height >= 30rem)";
const STRANDS = ["individual", "foreign", "institution"] as const;

function Outline({ sectionsRef }: { readonly sectionsRef: RefObject<HTMLElement | null> }) {
  const { items, current, moving, goTo } = useSectionOutline(sectionsRef);
  if (items.length < 2) return null;
  const place = { "--mo-count": items.length, "--mo-current": current } as CSSProperties;
  return (
    <div className="mo-track">
      <nav className="mo" aria-label="시장 목차" data-moving={moving || undefined} style={place}>
        <div className="mo-river" aria-hidden="true">
          {STRANDS.map((strand) => (
            <i key={strand} className="mo-strand" data-strand={strand} />
          ))}
        </div>
        <ol className="mo-list">
          {items.map((item, index) => (
            <li key={item.id}>
              <button type="button" className="mo-item" aria-current={index === current ? "location" : undefined} onClick={() => goTo(item.id)}>
                {item.title}
              </button>
            </li>
          ))}
        </ol>
      </nav>
    </div>
  );
}

export function MarketOutline({ sectionsRef }: { readonly sectionsRef: RefObject<HTMLElement | null> }) {
  return useMediaQuery(OUTLINE_QUERY) ? <Outline sectionsRef={sectionsRef} /> : null;
}
