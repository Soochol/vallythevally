import type { RefObject } from "react";
import { MenuIcon, SearchIcon } from "../../ui/icons";
import { AccountAvatar } from "../account-menu/AccountAvatar";
import { useAccountMenuView } from "../account-menu/useAccountMenuView";
import { BRAND_WORDMARK, BrandLogo } from "../brand";
import { ShellAlertButton } from "../status/ShellAlertButton";

export interface PhoneShellHeaderProps {
  readonly menuOpen: boolean;
  readonly menuButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly onOpenMenu: () => void;
  readonly onOpenHome: () => void;
  readonly onOpenSearch: () => void;
  readonly onOpenMe: () => void;
}

export function PhoneShellHeader({
  menuOpen,
  menuButtonRef,
  onOpenMenu,
  onOpenHome,
  onOpenSearch,
  onOpenMe,
}: PhoneShellHeaderProps) {
  const view = useAccountMenuView();
  const mark = view?.trigger.mark ?? { kind: "local" as const };
  const dot = view?.trigger.dot ?? null;

  return (
    <header className="phone-shell-header" data-testid="phone-site-header" inert={menuOpen}>
      <button
        ref={menuButtonRef}
        type="button"
        className="phone-shell-icon-btn"
        aria-label="메뉴"
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        data-testid="phone-menu-button"
        onClick={onOpenMenu}
      >
        <MenuIcon size={20} />
      </button>
      <button
        type="button"
        className="phone-shell-brand-btn"
        data-testid="phone-brand-home"
        aria-label={BRAND_WORDMARK}
        onClick={onOpenHome}
      >
        <BrandLogo />
      </button>
      <span className="phone-shell-header-spacer" aria-hidden="true" />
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
          className="phone-shell-icon-btn phone-shell-avatar-btn"
          data-testid="phone-header-avatar"
          aria-label={view?.trigger.label ?? "계정 · 설정"}
          onClick={onOpenMe}
        >
          <AccountAvatar mark={mark} dot={dot} size={28} />
        </button>
      </div>
    </header>
  );
}
