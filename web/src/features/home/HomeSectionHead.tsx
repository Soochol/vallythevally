import type { ReactNode } from "react";
import { Link } from "react-router";

export function HomeSectionHead({
  title,
  sub,
  more,
  children,
}: {
  readonly title: string;
  readonly sub?: ReactNode;
  readonly more?: { readonly to: string; readonly label: string };
  readonly children?: ReactNode;
}) {
  return (
    <div className="home-section-head">
      <div className="home-section-heading">
        <h2 className="home-section-title">{title}</h2>
        {sub !== undefined && <p className="home-section-sub">{sub}</p>}
      </div>
      {children}
      {more !== undefined && (
        <Link to={more.to} className="home-more-link">
          {more.label}
        </Link>
      )}
    </div>
  );
}
