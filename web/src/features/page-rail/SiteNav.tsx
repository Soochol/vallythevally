import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { passVisitorGate } from "../../stores/visitorGate";
import { CommunityMenu } from "./CommunityMenu";
import type { PageId } from "./pages";
import { siteNavPagesFor } from "./railModel";

export function SiteNav({ page }: { readonly page: PageId }) {
  const publicMode = usePublicMode();
  return (
    <nav aria-label="상단 메뉴" className="site-nav">
      {siteNavPagesFor(publicMode).map(({ id, path, label }) => (
        <Link
          key={id}
          to={path}
          className="site-nav-item"
          data-opens-chart={id === "workspace" ? "hover" : undefined}
          aria-current={page === id ? "page" : undefined}
          onClick={(event) => {
            if (!passVisitorGate({ page: id })) event.preventDefault();
          }}
        >
          {label}
        </Link>
      ))}
      <CommunityMenu />
    </nav>
  );
}
