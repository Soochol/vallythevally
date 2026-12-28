import { useCommPanelStore } from "../../stores/commPanel";
import { formatBadgeCount } from "../community/badgeCount";
import { CallMark } from "../community/CallMark";
import { useUnseenCallIds } from "../community/chatCalls";
import { NavMenu } from "./NavMenu";
import { NavItemFace, NavPageItem } from "./NavPageItem";
import { ChatGlyph } from "./railGlyphs";
import type { RailNavPage } from "./railModel";

export function CommunityMenu({ pages }: { readonly pages: readonly RailNavPage[] }) {
  const unreadChat = useCommPanelStore((s) => s.unreadChat);
  const chatBadgeMuted = useCommPanelStore((s) => s.chatBadgeMuted);
  const openChat = useCommPanelStore((s) => s.openChat);
  const chatOpen = useCommPanelStore((s) => s.chatOpen);
  const called = useUnseenCallIds().length > 0 && !chatOpen;
  const chatUnread = chatBadgeMuted ? 0 : unreadChat;

  return (
    <NavMenu
      label="커뮤니티"
      mark={
        <>
          {chatUnread > 0 && <span className="community-dot" data-testid="community-unread"><span className="sr-only">안 읽은 채팅 있음</span></span>}
          {called && <CallMark />}
        </>
      }
    >
      {(close) => (
        <>
          {pages.map((page) => <NavPageItem key={page.id} page={page} onDone={close} />)}
          <button type="button" role="menuitem" className="site-nav-pop-item" onClick={() => { close(); openChat(); }}>
            <NavItemFace glyph={<ChatGlyph />} label="채팅">
              {called && <CallMark />}
              {chatUnread > 0 && <span className="community-item-unread num">{formatBadgeCount(chatUnread)}</span>}
            </NavItemFace>
          </button>
        </>
      )}
    </NavMenu>
  );
}
