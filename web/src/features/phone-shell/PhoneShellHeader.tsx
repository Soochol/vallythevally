import type { ReactNode, RefObject } from "react";
import { MenuIcon, SearchIcon } from "../../ui/icons";
import { BRAND_WORDMARK, BrandLogo } from "../brand";
import { ShellAlertButton } from "../status/ShellAlertButton";

export interface PhoneShellHeaderProps {
  readonly menuOpen: boolean;
  readonly menuButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly title?: string;
  readonly showBrand?: boolean;
  readonly titleSlot?: ReactNode;
  readonly statusSlot?: ReactNode;
  readonly actions?: ReactNode;
  readonly hideSearch?: boolean;
  readonly onOpenMenu: () => void;
  readonly onOpenHome?: () => void;
  readonly onOpenSearch: () => void;
}

export function PhoneShellHeader({
  menuOpen,
  menuButtonRef,
  title,
  showBrand = false,
  titleSlot,
  statusSlot,
  actions,
  hideSearch = false,
  onOpenMenu,
  onOpenHome,
  onOpenSearch,
}: PhoneShellHeaderProps) {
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
      {titleSlot !== undefined && titleSlot !== null ? (
        titleSlot
      ) : showBrand ? (
        <button
          type="button"
          className="phone-shell-brand-btn"
          data-testid="phone-brand-home"
          aria-label={BRAND_WORDMARK}
          onClick={onOpenHome}
        >
          <BrandLogo />
        </button>
      ) : title ? (
        <h1 className="phone-shell-title" data-testid="phone-header-title">
          {title}
        </h1>
      ) : null}
      {statusSlot}
      <span className="phone-shell-header-spacer" aria-hidden="true" />
      <div className="phone-shell-header-actions">
        {actions}
        <ShellAlertButton variant="phone" />
        {!hideSearch && (
          <button
            type="button"
            className="phone-shell-icon-btn"
            aria-label="종목 검색"
            onClick={onOpenSearch}
          >
            <SearchIcon size={20} />
          </button>
        )}
      </div>
    </header>
  );
}
