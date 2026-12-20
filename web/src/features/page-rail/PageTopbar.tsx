import { useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { keyCapsLabel, searchTitle } from "../../lib/hotkeys";
import { useIsOperator } from "../../session/session";
import { useCommPanelStore } from "../../stores/commPanel";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { BellIcon, ChatIcon, ChevronIcon, SearchIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { PopItem, PopoverFrame } from "../overlay/PopoverFrame";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarClock } from "../topbar/TopbarClock";
import { BrandLink } from "./BrandLink";
import { type PageId } from "./pages";

function formatBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

export function PageTopbar({ page }: { page: PageId }) {
  const keys = useActionKeys();
  const openSearch = useSelectionStore((s) => s.openSearch);
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const navigate = useNavigate();
  const location = useLocation();

  const commPanelOpen = useCommPanelStore((s) => s.open);
  const commPanelTab = useCommPanelStore((s) => s.tab);
  const unreadChat = useCommPanelStore((s) => s.unreadChat);
  const unreadNews = useCommPanelStore((s) => s.unreadNews);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const toggleTab = useCommPanelStore((s) => s.toggleTab);

  const [commMenuOpen, setCommMenuOpen] = useState(false);
  const commBtnRef = useRef<HTMLButtonElement>(null);

  const params = new URLSearchParams(location.search);
  const boardFeed = params.get("feed");
  const boardCat = params.get("cat");
  const isPicks = page === "board" && (boardFeed === "picks" || boardFeed === "picked");
  const isNotice = page === "board" && boardCat === "notice";
  const isBoardAll = page === "board" && !isPicks && !isNotice;

  const showChatBadge = !chatBadgeMuted && unreadChat > 0;
  const showNewsBadge = unreadNews > 0;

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
        <nav aria-label="사이트 메뉴" className="site-nav">
          <Link to="/" className="site-nav-item" aria-current={page === "workspace" ? "page" : undefined}>
            차트
          </Link>
          <Link to="/market" className="site-nav-item" aria-current={page === "market" ? "page" : undefined}>
            시장 종합
          </Link>
          <Link to="/heatmap" className="site-nav-item" aria-current={page === "heatmap" ? "page" : undefined}>
            히트맵
          </Link>
          <Link to="/etf" className="site-nav-item" aria-current={page === "etf" ? "page" : undefined}>
            ETF
          </Link>
          <button
            ref={commBtnRef}
            type="button"
            className="site-nav-item"
            aria-haspopup="menu"
            aria-expanded={commMenuOpen}
            aria-current={page === "board" ? "page" : undefined}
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
                  selected={isBoardAll}
                  onClick={() => {
                    setCommMenuOpen(false);
                    navigate("/board");
                  }}
                >
                  게시판
                </PopItem>
                <PopItem
                  role="menuitem"
                  selected={isPicks}
                  onClick={() => {
                    setCommMenuOpen(false);
                    navigate("/board?feed=picks");
                  }}
                >
                  운영 추천
                </PopItem>
                <PopItem
                  role="menuitem"
                  selected={isNotice}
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
          <Link to="/journal" className="site-nav-item" aria-current={page === "journal" ? "page" : undefined}>
            매매 복기
          </Link>
          <Link to="/backtest" className="site-nav-item" aria-current={page === "backtest" ? "page" : undefined}>
            백테스트
          </Link>
          {publicMode && operator && (
            <Link to="/ops" className="site-nav-item" aria-current={page === "ops" ? "page" : undefined}>
              운영
            </Link>
          )}
        </nav>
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
        <button
          type="button"
          className="page-topbar-icon-btn"
          aria-label="채팅"
          title="채팅"
          aria-pressed={commPanelOpen && commPanelTab === "chat"}
          onClick={() => toggleTab("chat")}
        >
          <ChatIcon size={16} />
          {showChatBadge && <span className="page-topbar-badge num">{formatBadgeCount(unreadChat)}</span>}
        </button>
        <button
          type="button"
          className="page-topbar-icon-btn"
          aria-label="소식"
          title="소식"
          aria-pressed={commPanelOpen && commPanelTab === "news"}
          onClick={() => toggleTab("news")}
        >
          <BellIcon size={16} />
          {showNewsBadge && <span className="page-topbar-badge num">{formatBadgeCount(unreadNews)}</span>}
        </button>
        <ShellAlertButton variant="desktop" />
        <AccountMenuButton />
      </div>
    </header>
  );
}
