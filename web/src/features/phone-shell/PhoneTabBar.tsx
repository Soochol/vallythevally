import type { ReactNode } from "react";
import { MarketIcon, RankingIcon, SearchIcon, StarIcon, UserIcon } from "../../ui/icons";
import { PHONE_TABS, type PhoneTabId } from "./places";

const TAB_ICONS: Readonly<Record<PhoneTabId, ReactNode>> = {
  market: <MarketIcon size={20} />,
  watch: <StarIcon size={20} />,
  find: <SearchIcon size={20} />,
  rank: <RankingIcon size={20} />,
  me: <UserIcon size={20} />,
};

export function PhoneTabBar({
  activeId,
  onSelect,
}: {
  readonly activeId: PhoneTabId;
  readonly onSelect: (id: PhoneTabId) => void;
}) {
  return (
    <nav className="phone-tab-bar" aria-label="아래 메뉴" data-testid="phone-tab-bar">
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
            {TAB_ICONS[tab.id]}
          </span>
          <span className="phone-bottom-bar-label">{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}
