import { SlidingPlate } from "../overlay/PagePlate";
import type { ReactNode } from "react";
import { Icon } from "../../ui/icons";
import { CallMark } from "../community/CallMark";
import { useUnseenCallIds } from "../community/chatCalls";
import { useNewBuildStore } from "../../stores/newBuild";
import { NewsDot } from "../whats-new/ReleaseNews";
import { useUnreadCount } from "../whats-new/useReleaseNotes";
import { PHONE_TABS, type PhoneTabId } from "./places";

const FILL = "phone-tab-icon-fill";

const TAB_ICONS: Readonly<Record<PhoneTabId, ReactNode>> = {
  market: <path className={FILL} d="M4 13h4v7H4zM10 8h4v12h-4zM16 4h4v16h-4z" />,
  watch: <path className={FILL} d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z" />,
  find: (
    <>
      <circle className={FILL} cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  rank: <path d="M4 6h16M4 12h11M4 18h6" strokeWidth={2.4} />,
  me: (
    <>
      <circle className={FILL} cx="12" cy="8" r="4" />
      <path className={FILL} d="M4.5 20c.8-3.9 3.8-5.8 7.5-5.8s6.7 1.9 7.5 5.8z" />
    </>
  ),
};

export function PhoneTabBar({
  activeId,
  onSelect,
}: {
  readonly activeId: PhoneTabId;
  readonly onSelect: (id: PhoneTabId) => void;
}) {
  const called = useUnseenCallIds().length > 0;
  const unreadNews = useUnreadCount();
  const newBuild = useNewBuildStore((s) => s.version !== null);
  const news = newBuild || unreadNews > 0;

  return (
    <nav className="phone-tab-bar" aria-label="아래 메뉴" data-testid="phone-tab-bar">
      <SlidingPlate soft />
      {PHONE_TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className="phone-tab-bar-item"
          data-phone-tab={tab.id}
          aria-current={tab.id === activeId ? "page" : undefined}
          onClick={() => onSelect(tab.id)}
        >
          <span className="phone-bottom-bar-icon" aria-hidden="true">
            <Icon size={24} strokeWidth={1.7}>
              {TAB_ICONS[tab.id]}
            </Icon>
          </span>
          <span className="phone-bottom-bar-label">{tab.label}</span>
          {tab.id === "me" && (called ? <CallMark /> : news && <NewsDot />)}
        </button>
      ))}
    </nav>
  );
}
