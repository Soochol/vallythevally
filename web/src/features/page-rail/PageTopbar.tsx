import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { keyCapsLabel, searchTitle } from "../../lib/hotkeys";
import { useIsOperator } from "../../session/session";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { ChevronIcon, SearchIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { PopItem, PopoverFrame } from "../overlay/PopoverFrame";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarClock } from "../topbar/TopbarClock";
import { BrandLink } from "./BrandLink";
import { labelOfPage, type NonWorkspacePageId } from "./pages";

export type PageTopbarStart =
  | { readonly kind: "home-nav" }
  | { readonly kind: "page-title"; readonly label: string };

export const pageTopbarStartFor = (page: NonWorkspacePageId): PageTopbarStart =>
  page === "home" ? { kind: "home-nav" } : { kind: "page-title", label: labelOfPage(page) };

function HomeSiteNav() {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const navigate = useNavigate();
  const [commMenuOpen, setCommMenuOpen] = useState(false);
  const commBtnRef = useRef<HTMLButtonElement>(null);

  return (
    <nav aria-label="사이트 메뉴" className="site-nav">
      <Link to="/" className="site-nav-item">
        차트
      </Link>
      <Link to="/market" className="site-nav-item">
        시장 종합
      </Link>
      <Link to="/heatmap" className="site-nav-item">
        히트맵
      </Link>
      <Link to="/etf" className="site-nav-item">
        ETF
      </Link>
      <button
        ref={commBtnRef}
        type="button"
        className="site-nav-item"
        aria-haspopup="menu"
        aria-expanded={commMenuOpen}
        onClick={() => setCommMenuOpen((prev) => !prev)}
      >
        <span>커뮤니티</span>
        <ChevronIcon size={12} />
      </button>
      {commMenuOpen && (
        <Popover
          anchor={commBtnRef}
          placement="bottom"
          onClose={() => setCommMenuOpen(false)}
          role="menu"
          aria-label="커뮤니티 메뉴"
          className="ui-menu"
        >
          <PopoverFrame>
            <PopItem
              role="menuitem"
              onClick={() => {
                setCommMenuOpen(false);
                navigate("/board");
              }}
            >
              게시판
            </PopItem>
            <PopItem
              role="menuitem"
              onClick={() => {
                setCommMenuOpen(false);
                navigate("/board?feed=picks");
              }}
            >
              운영 추천
            </PopItem>
            <PopItem
              role="menuitem"
              onClick={() => {
                setCommMenuOpen(false);
                navigate("/board?cat=notice");
              }}
            >
              공지
            </PopItem>
          </PopoverFrame>
        </Popover>
      )}
      <Link to="/journal" className="site-nav-item">
        매매 복기
      </Link>
      <Link to="/backtest" className="site-nav-item">
        백테스트
      </Link>
      {publicMode && operator && (
        <Link to="/ops" className="site-nav-item">
          운영
        </Link>
      )}
    </nav>
  );
}

function renderPageTopbarStart(start: PageTopbarStart) {
  switch (start.kind) {
    case "home-nav":
      return <HomeSiteNav />;
    case "page-title":
      return <span className="page-topbar-title">{start.label}</span>;
    default: {
      const _exhaustive: never = start;
      return _exhaustive;
    }
  }
}

export function PageTopbar({ page }: { page: NonWorkspacePageId }) {
  const keys = useActionKeys();
  const openSearch = useSelectionStore((s) => s.openSearch);
  const start = pageTopbarStartFor(page);

  return (
    <header
      role="toolbar"
      aria-label="사이트 메뉴"
      className="desktop-topbar page-topbar ui-island relative z-[var(--z-rail)] mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l phone:hidden"
    >
      <div className="page-topbar-start">
        <div className="topbar-zone" data-zone="app">
          <BrandLink />
          <MockBadge />
        </div>
        {renderPageTopbarStart(start)}
      </div>
      <div className="page-topbar-end">
        <button
          type="button"
          className="shell-search page-find"
          aria-haspopup="dialog"
          aria-label="종목 찾기"
          title={searchTitle(keys)}
          onClick={() => openSearch("page")}
        >
          <SearchIcon size={14} />
          <span className="page-find-label">종목 찾기</span>
          {keys.search?.slice(0, 1).map((key) => <kbd key={key}>{keyCapsLabel(key)}</kbd>)}
        </button>
        <TopbarClock />
        <ShellAlertButton variant="desktop" />
        <AccountMenuButton />
      </div>
    </header>
  );
}
