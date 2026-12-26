import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { useCommPanelStore } from "../../stores/commPanel";
import { passVisitorGate } from "../../stores/visitorGate";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { moveMenuFocus } from "../account-menu/AccountMenu";
import { formatBadgeCount } from "../community/badgeCount";
import { CallMark } from "../community/CallMark";
import { useUnseenCallIds } from "../community/chatCalls";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { isPageShown, pathOfPage } from "./pages";
import { AlertsGlyph, BoardGlyph, ChatGlyph, RequestsGlyph } from "./railGlyphs";

const HOVER_CLOSE_MS = 160;

type OpenedBy = "hover" | "press";

function CommunityItemFace({ glyph, label, unread = 0, called = false }: { readonly glyph: ReactNode; readonly label: string; readonly unread?: number; readonly called?: boolean }) {
  return (
    <>
      <span className="community-item-glyph" aria-hidden="true">{glyph}</span>
      <span className="community-item-text">{label}</span>
      {called && <CallMark />}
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
  const unreadChat = useCommPanelStore((s) => s.unreadChat);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const openChat = useCommPanelStore((s) => s.openChat);
  const chatOpen = useCommPanelStore((s) => s.chatOpen);
  const called = useUnseenCallIds().length > 0 && !chatOpen;
  const showAlerts = useAlertCenterStore((s) => s.show);
  const [openedBy, setOpenedBy] = useState<OpenedBy | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const chatUnread = chatBadgeMuted ? 0 : unreadChat;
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
        {chatUnread > 0 && <span className="community-dot" data-testid="community-unread"><span className="sr-only">안 읽은 채팅 있음</span></span>}
        {called && <CallMark />}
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
              <CommunityItemFace glyph={<ChatGlyph />} label="채팅" unread={chatUnread} called={called} />
            </button>
            <button type="button" role="menuitem" className="community-item" onClick={openHere(() => showAlerts())}>
              <CommunityItemFace glyph={<AlertsGlyph />} label="알림" />
            </button>
            <CommunityPageItem page="board" onDone={close}>
              <CommunityItemFace glyph={<BoardGlyph />} label="게시판" />
            </CommunityPageItem>
            {isPageShown("requests", publicMode, { signedIn }) && (
              <CommunityPageItem page="requests" onDone={close}>
                <CommunityItemFace glyph={<RequestsGlyph />} label="요청사항" />
              </CommunityPageItem>
            )}
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
