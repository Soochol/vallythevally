import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { AccountAvatar } from "../account-menu/AccountAvatar";
import { usePublicQuoteLink } from "../account-menu/publicQuoteLink";
import { useAccountMenuView } from "../account-menu/useAccountMenuView";
import { CogIcon, SearchIcon } from "../../ui/icons";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { openSystemSettings } from "../system-settings/open";
import { formatMeHeaderStatus } from "./meModel";

export interface MeHeaderProps {
  readonly onOpenSearch: () => void;
}

export function MeHeader({ onOpenSearch }: MeHeaderProps) {
  const view = useAccountMenuView();
  const connection = useRealtimeStore((state) => state.connection);
  const link = useKiwoomLinkStore((state) => state.status);
  const account = useAccountStore((state) => state.status);
  const publicMode = usePublicMode();
  const publicLink = usePublicQuoteLink();

  const status = formatMeHeaderStatus({ connection, link, publicLink, account, publicMode });
  const mark = view?.trigger.mark ?? { kind: "local" as const };

  return (
    <header className="phone-me-header">
      <AccountAvatar mark={mark} size={32} />
      <div className="phone-me-header-meta">
        <h1 className="phone-me-header-title">내 것</h1>
        <span className="phone-me-status" data-testid="phone-me-status">
          <span className="phone-me-status-dot" data-tone={status.tone} aria-hidden="true" />
          <span>{status.text}</span>
        </span>
      </div>
      <div className="phone-shell-header-actions">
        <ShellAlertButton variant="phone" />
        <button
          type="button"
          className="phone-shell-icon-btn"
          aria-label="종목 검색"
          onClick={onOpenSearch}
        >
          <SearchIcon size={20} />
        </button>
        <button
          type="button"
          className="phone-shell-icon-btn"
          aria-label="설정"
          onClick={() => openSystemSettings()}
        >
          <CogIcon size={20} />
        </button>
      </div>
    </header>
  );
}
