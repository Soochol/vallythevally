import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { usePublicMode } from "../../api/serverMode";
import {
  appliedThemeMode,
  chooseThemeMode,
  DEFAULT_THEME_MODE,
  subscribeTheme,
} from "../../persist/theme";
import { useIsOperator } from "../../session/session";
import {
  BacktestIcon,
  ChartIcon,
  CloseIcon,
  DocumentIcon,
  EtfIcon,
  FunnelIcon,
  HeatmapIcon,
  JournalIcon,
  ListIcon,
  MarketIcon,
  ProgramIcon,
  SlidersIcon,
  UserIcon,
} from "../../ui/icons";
import { BRAND_WORDMARK, BrandLogo } from "../brand";
import { Switch } from "../ui/Switch";
import {
  buildPhoneMenuItems,
  type PhoneMenuItem,
  type PhoneMenuItemId,
  type PhoneMenuTarget,
} from "./menuModel";

function menuItemIcon(id: PhoneMenuItem["id"]): ReactNode {
  switch (id) {
    case "chart":
      return <ChartIcon size={18} />;
    case "watch":
      return <ListIcon size={18} />;
    case "market":
      return <MarketIcon size={18} />;
    case "heatmap":
      return <HeatmapIcon size={18} />;
    case "etf":
      return <EtfIcon size={18} />;
    case "community":
      return <DocumentIcon size={18} />;
    case "screener":
      return <FunnelIcon size={18} />;
    case "flow":
      return <ProgramIcon size={18} />;
    case "journal":
      return <JournalIcon size={18} />;
    case "backtest":
      return <BacktestIcon size={18} />;
    case "ops":
      return <SlidersIcon size={18} />;
  }
}

export interface PhoneMenuSheetProps {
  readonly open: boolean;
  readonly activeId: PhoneMenuItemId | null;
  readonly onSelect: (target: PhoneMenuTarget) => void;
  readonly onOpenHome: () => void;
  readonly onOpenMe: () => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function PhoneMenuSheet({
  open,
  activeId,
  onSelect,
  onOpenHome,
  onOpenMe,
  onClose,
}: PhoneMenuSheetProps) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const themeMode = useSyncExternalStore(
    subscribeTheme,
    appliedThemeMode,
    () => DEFAULT_THEME_MODE,
  );

  const items = useMemo(
    () => buildPhoneMenuItems(publicMode, { operator }),
    [publicMode, operator],
  );

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="사이트 메뉴"
      data-testid="phone-menu-sheet"
      className="phone-menu-sheet"
    >
      <div className="phone-menu-head">
        <button
          type="button"
          className="phone-shell-brand-btn"
          aria-label={BRAND_WORDMARK}
          onClick={() => {
            onClose(false);
            onOpenHome();
          }}
        >
          <BrandLogo />
        </button>
        <span className="phone-shell-header-spacer" aria-hidden="true" />
        <button
          ref={closeBtnRef}
          type="button"
          className="phone-shell-icon-btn"
          aria-label="메뉴 닫기"
          onClick={() => onClose(true)}
        >
          <CloseIcon size={20} />
        </button>
      </div>

      <div className="phone-menu-body">
        <nav aria-label="주요 화면" className="phone-menu-list">
          {items.map((item) => {
            const current = activeId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className="phone-menu-row"
                data-phone-menu-item={item.id}
                data-current={current ? "true" : undefined}
                aria-current={current ? "page" : undefined}
                onClick={() => {
                  onClose(false);
                  onSelect(item.target);
                }}
              >
                <span className="phone-menu-row-icon" aria-hidden="true">
                  {menuItemIcon(item.id)}
                </span>
                <span className="phone-menu-row-label">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="phone-menu-sep" role="separator" />

        <div className="phone-menu-utils">
          <Switch
            checked={themeMode === "dark"}
            onChange={(checked) => chooseThemeMode(checked ? "dark" : "light")}
            label="다크 테마"
            className="phone-menu-switch-row"
          />
          <button
            type="button"
            className="phone-menu-row"
            data-phone-menu-item="me"
            data-current={activeId === "me" ? "true" : undefined}
            aria-current={activeId === "me" ? "page" : undefined}
            onClick={() => {
              onClose(false);
              onOpenMe();
            }}
          >
            <span className="phone-menu-row-icon" aria-hidden="true">
              <UserIcon size={18} />
            </span>
            <span className="phone-menu-row-label">계정 · 설정</span>
          </button>
        </div>
      </div>
    </div>
  );
}
