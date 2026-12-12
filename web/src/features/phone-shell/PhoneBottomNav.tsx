import type { ReactNode } from "react";
import type { PhoneShellTab } from "../../stores/selection";
import { BellIcon, Icon, StarIcon, UserIcon } from "../../ui/icons";
import { PHONE_TAB_META, PHONE_TABS } from "./routes";

const HomeTabIcon = () => (
  <Icon size={20} path="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z" />
);

const ExploreTabIcon = () => (
  <Icon size={20}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M15.5 8.5l-2 5-5 2 2-5z" />
  </Icon>
);

const TAB_ICON: Readonly<Record<PhoneShellTab, () => ReactNode>> = {
  home: HomeTabIcon,
  watch: () => <StarIcon size={20} />,
  explore: ExploreTabIcon,
  alerts: () => <BellIcon size={20} />,
  me: () => <UserIcon size={20} />,
};

export interface PhoneBottomNavProps {
  readonly activeTab: PhoneShellTab | null;
  readonly unreadAlerts: number;
  readonly onSelect: (tab: PhoneShellTab) => void;
  readonly onRetap: (tab: PhoneShellTab) => void;
}

export function PhoneBottomNav({ activeTab, unreadAlerts, onSelect, onRetap }: PhoneBottomNavProps) {
  return (
    <nav aria-label="휴대폰 탭" className="phone-bottom-nav">
      {PHONE_TABS.map((tab) => {
        const meta = PHONE_TAB_META[tab];
        const current = activeTab === tab;
        const TabIcon = TAB_ICON[tab];
        const hasUnread = tab === "alerts" && unreadAlerts > 0;
        const accessibleName = hasUnread ? `${meta.ariaLabel} · 읽지 않은 알림 ${unreadAlerts}건` : meta.ariaLabel;

        return (
          <button
            key={tab}
            type="button"
            data-phone-tab={tab}
            aria-label={accessibleName}
            aria-current={current ? "page" : undefined}
            className="phone-bottom-tab"
            onClick={() => (current ? onRetap(tab) : onSelect(tab))}
          >
            <TabIcon />
            {tab === "alerts" && (
              <span
                aria-hidden="true"
                data-unread-dot={hasUnread ? "true" : "false"}
                className="phone-bottom-dot"
              />
            )}
            <span aria-hidden="true" className="phone-bottom-label">
              {meta.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
