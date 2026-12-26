import { type ReactNode } from "react";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { BacktestIcon, ChatIcon, ChevronRightIcon, DocumentIcon, GearIcon, JournalIcon, MailIcon, SlidersIcon } from "../../ui/icons";
import { type PhonePlaceId, placesOfTab } from "../phone-shell/places";
import type { PhoneScreenProps } from "../phone-shell/registry";
import "./phone-me.css";

const PLACE_ICONS: Partial<Record<PhonePlaceId, ReactNode>> = {
  journal: <JournalIcon size={18} />,
  backtest: <BacktestIcon size={18} />,
  chat: <ChatIcon size={18} />,
  board: <DocumentIcon size={18} />,
  requests: <MailIcon size={18} />,
  ops: <SlidersIcon size={18} />,
  settings: <GearIcon size={18} />,
};

export function PhoneMeMenu({ scrollRef, onOpenPlace }: Pick<PhoneScreenProps, "scrollRef" | "onOpenPlace">) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const places = placesOfTab("me", publicMode, { operator, signedIn }).filter((place) => place.id !== "menu");

  return (
    <div className="phone-shell-screen" data-testid="phone-me-screen" data-me-view="menu">
      <div ref={scrollRef} className="phone-shell-scroll">
        <nav aria-label="내 것" className="phone-me-flat">
          {places.map((place) => (
            <button
              key={place.id}
              type="button"
              className="phone-me-row"
              data-me-place={place.id}
              onClick={() => onOpenPlace?.(place.id)}
            >
              <span className="phone-me-row-label phone-me-menu-label">
                <span aria-hidden="true" className="phone-me-menu-icon">
                  {PLACE_ICONS[place.id]}
                </span>
                {place.label}
              </span>
              <span className="phone-me-row-end">
                <ChevronRightIcon size={16} />
              </span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
