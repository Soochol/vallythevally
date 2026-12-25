import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { passVisitorGate } from "../../stores/visitorGate";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { moveMenuFocus } from "../account-menu/AccountMenu";
import { formatBadgeCount } from "../community/badgeCount";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { isPageShown, pathOfPage } from "./pages";
import { BoardGlyph, ChatGlyph, NewsGlyph, RequestsGlyph } from "./railGlyphs";

const HOVER_CLOSE_MS = 160;

type OpenedBy = "hover" | "press";

function CommunityItemFace({ glyph, label, unread }: { readonly glyph: ReactNode; readonly label: string; readonly unread: number }) {
  return (
    <>
      <span className="community-item-glyph" aria-hidden="true">{glyph}</span>
      <span className="community-item-text">{label}</span>
      {unread > 0 && <span className="community-item-unread num">{formatBadgeCount(unread)}</span>}
    </>
  );
}

function CommunityPageItem({ page, onDone, children }: { readonly page: "board" | "requests"; readonly onDone: () => void; readonly children: ReactNode }) {
  return (
    <Link
      to={pathOfPage(page)}
      role="menuitem"
      className="community-item"
      onClick={(event) => {
        if (!passVisitorGate({ page })) event.preventDefault();
        onDone();
      }}
    >
      {children}
    </Link>
  );
}

export function CommunityMenu() {
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const unreadByTab = useCommPanelStore((s) => s.unreadByTab);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const openChat = useCommPanelStore((s) => s.openChat);
  const openTab = useCommPanelStore((s) => s.openTab);
  const [openedBy, setOpenedBy] = useState<OpenedBy | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const chatUnread = chatBadgeMuted ? 0 : unreadByTab.chat;
  const hasUnread = chatUnread + unreadByTab.news + unreadByTab.board > 0;
  const close = () => {
    clearTimeout(closeTimer.current);
    setOpenedBy(null);
  };
  const openOnHover = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(closeTimer.current);
    setOpenedBy((current) => current ?? "hover");
  };
  const closeOnLeave = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || openedBy !== "hover") return;
    closeTimer.current = setTimeout(close, HOVER_CLOSE_MS);
  };
  const press = () => {
    if (openedBy === "press") {
      close();
      return;
    }
    clearTimeout(closeTimer.current);
    setOpenedBy("press");
  };
  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      close();
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && moveMenuFocus(panel.current, event.key)) event.preventDefault();
  };
  const openHere = (open: () => void) => () => {
    close();
    open();
  };

  return (
    <div className="community-menu" onPointerEnter={openOnHover} onPointerLeave={closeOnLeave}>
      <button ref={trigger} type="button" className="site-nav-item" aria-haspopup="menu" aria-expanded={openedBy !== null} onClick={press}>
        커뮤니티
        {hasUnread && <span className="community-dot" data-testid="community-unread"><span className="sr-only">안 읽은 소식 있음</span></span>}
        <ChevronIcon size={12} />
      </button>
      {openedBy !== null && (
        <Popover
          key={openedBy}
          panelRef={panel}
          anchor={trigger}
          focusTarget={trigger}
          focus={openedBy === "press"}
          restoreFocus={openedBy === "press"}
          blockChartKeys={openedBy === "press"}
          role="menu"
          aria-label="커뮤니티"
          className="community-pop"
          onKeyDown={onMenuKeyDown}
          onClose={close}
        >
          <PopoverFrame>
            <button type="button" role="menuitem" className="community-item" onClick={openHere(openChat)}>
              <CommunityItemFace glyph={<ChatGlyph />} label="채팅" unread={chatUnread} />
            </button>
            <button type="button" role="menuitem" className="community-item" onClick={openHere(() => openTab("news"))}>
              <CommunityItemFace glyph={<NewsGlyph />} label="소식" unread={unreadByTab.news} />
            </button>
            <CommunityPageItem page="board" onDone={close}>
              <CommunityItemFace glyph={<BoardGlyph />} label="게시판" unread={unreadByTab.board} />
            </CommunityPageItem>
            {isPageShown("requests", publicMode, { signedIn }) && (
              <CommunityPageItem page="requests" onDone={close}>
                <CommunityItemFace glyph={<RequestsGlyph />} label="요청사항" unread={0} />
              </CommunityPageItem>
            )}
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
