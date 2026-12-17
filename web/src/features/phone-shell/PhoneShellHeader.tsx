import type { ReactNode } from "react";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { ArrowLeftIcon, SearchIcon } from "../../ui/icons";

export interface PhoneShellHeaderProps {
  readonly title: string;
  readonly onOpenSearch: () => void;
  readonly onBack?: () => void;
  readonly actions?: ReactNode;
}

export function PhoneShellHeader({ title, onOpenSearch, onBack, actions }: PhoneShellHeaderProps) {
  return (
    <header className="phone-shell-header">
      {onBack && (
        <button
          type="button"
          className="phone-shell-icon-btn"
          aria-label="뒤로"
          onClick={onBack}
        >
          <ArrowLeftIcon size={20} />
        </button>
      )}
      <h1 className="phone-shell-title">{title}</h1>
      <div className="phone-shell-header-actions">
        <ShellAlertButton variant="phone" />
        {actions}
        <button
          type="button"
          className="phone-shell-icon-btn"
          aria-label="종목 검색"
          onClick={onOpenSearch}
        >
          <SearchIcon size={20} />
        </button>
      </div>
    </header>
  );
}
