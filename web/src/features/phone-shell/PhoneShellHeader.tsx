import type { ReactNode, RefObject } from "react";
import { MenuIcon, SearchIcon } from "../../ui/icons";
import { BRAND_WORDMARK, BrandLogo } from "../brand";
import { CallMark } from "../community/CallMark";
import { useUnseenCallIds } from "../community/chatCalls";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { usePhoneHeaderSlots } from "./headerPortal";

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
  const headerSlots = usePhoneHeaderSlots();
  const called = useUnseenCallIds().length > 0;
  const hasPortaledTitle = headerSlots?.hasCustomTitle ?? false;

  return (
    <header className="phone-shell-header" data-testid="phone-site-header" inert={menuOpen}>
      <button
        ref={menuButtonRef}
        type="button"
        className="phone-shell-icon-btn"
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        data-testid="phone-menu-button"
        onClick={onOpenMenu}
      >
        <MenuIcon size={20} />
        <span className="sr-only">메뉴</span>
        {called && <CallMark />}
      </button>
      {titleSlot !== undefined && titleSlot !== null ? (
        titleSlot
      ) : !hasPortaledTitle ? (
        showBrand ? (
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
        ) : null
      ) : null}
      {headerSlots && (
        <div
          ref={headerSlots.setTitleEl}
          className="phone-shell-header-title-slot"
          data-phone-header-slot="title"
          hidden={!hasPortaledTitle}
        />
      )}
      {statusSlot}
      {headerSlots && (
        <div
          ref={headerSlots.setStatusEl}
          className="phone-shell-header-status-slot"
          data-phone-header-slot="status"
        />
      )}
      <span className="phone-shell-header-spacer" aria-hidden="true" />
      <div className="phone-shell-header-actions">
        {actions}
        {headerSlots && (
          <div
            ref={headerSlots.setActionsEl}
            className="phone-shell-header-actions-slot"
            data-phone-header-slot="actions"
          />
        )}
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
