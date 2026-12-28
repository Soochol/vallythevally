import type { ReactNode } from "react";
import { Link } from "react-router";
import { passVisitorGate } from "../../stores/visitorGate";
import type { RailNavPage } from "./railModel";
import { NAV_GLYPHS } from "./railGlyphs";

export function NavItemFace({ glyph, label, children }: { readonly glyph: ReactNode; readonly label: string; readonly children?: ReactNode }) {
  return (
    <>
      <span className="site-nav-pop-glyph" aria-hidden="true">{glyph}</span>
      <span className="site-nav-pop-text">{label}</span>
      {children}
    </>
  );
}

export function NavPageItem({ page, current = false, onDone }: { readonly page: RailNavPage; readonly current?: boolean; readonly onDone: () => void }) {
  const Glyph = NAV_GLYPHS[page.id];
  return (
    <Link
      to={page.path}
      role="menuitem"
      className="site-nav-pop-item"
      aria-current={current ? "page" : undefined}
      onClick={(event) => {
        if (!passVisitorGate({ page: page.id })) event.preventDefault();
        onDone();
      }}
    >
      <NavItemFace glyph={<Glyph size={20} />} label={page.label} />
    </Link>
  );
}
