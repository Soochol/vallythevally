import { Link } from "react-router";
import { useServerModeStore } from "../../api/serverMode";
import { pathOfPage } from "../page-rail/pages";
import { railNavPagesFor } from "../page-rail/railModel";

export function SignedOutSiteNav({ openedPath, onNeedLogin }: { readonly openedPath: string | null; readonly onNeedLogin: (trigger: HTMLElement, path: string) => void }) {
  const chartOpen = useServerModeStore((s) => s.visitorAccess !== "closed");
  const loginItem = (label: string, path: string) => (
    <button
      key={path}
      type="button"
      className="site-nav-item"
      aria-haspopup="dialog"
      aria-expanded={openedPath === path}
      onClick={(event) => onNeedLogin(event.currentTarget, path)}
    >
      {label}
    </button>
  );
  return (
    <nav aria-label="상단 메뉴" className="site-nav">
      {railNavPagesFor(true).map(({ id, path, label }) =>
        id === "home" || (id === "workspace" && chartOpen) ? (
          <Link key={path} to={path} className="site-nav-item" aria-current={id === "home" ? "page" : undefined}>
            {label}
          </Link>
        ) : (
          loginItem(label, path)
        ),
      )}
      {loginItem("커뮤니티", pathOfPage("board"))}
    </nav>
  );
}
