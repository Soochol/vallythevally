import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useSymbolInfo } from "../../api/queries";
import { usePublicMode } from "../../api/serverMode";
import { fetchQuotes } from "../../api/userData";
import { direction, formatPrice, formatUnsignedPercent } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import {
  appliedThemeMode,
  chooseThemeMode,
  DEFAULT_THEME_MODE,
  subscribeTheme,
} from "../../persist/theme";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useVenue } from "../../stores/ui";
import {
  BacktestIcon,
  ChartIcon,
  ChatIcon,
  DocumentIcon,
  EtfIcon,
  FunnelIcon,
  HeatmapIcon,
  JournalIcon,
  ListIcon,
  MailIcon,
  MarketIcon,
  ProgramIcon,
  RankingIcon,
  SlidersIcon,
  UserIcon,
} from "../../ui/icons";
import { CallMark } from "../community/CallMark";
import { useUnseenCallIds } from "../community/chatCalls";
import { Switch } from "../ui/Switch";
import {
  buildPhoneMenuGroups,
  type PhoneMenuItemId,
  type PhoneMenuTarget,
  type PhoneMenuTileId,
} from "./menuModel";
import { usePhoneShellStore } from "./phoneState";

const QUOTE_STALE_MS = 15_000;

const TONE_CLASS = {
  up: "text-up",
  down: "text-down",
  flat: "text-text-2",
} as const;

function menuTileIcon(id: PhoneMenuTileId): ReactNode {
  switch (id) {
    case "home":
      return <MarketIcon size={18} />;
    case "watch":
      return <ListIcon size={18} />;
    case "journal":
      return <JournalIcon size={18} />;
    case "heatmap":
      return <HeatmapIcon size={18} />;
    case "rank":
      return <RankingIcon size={18} />;
    case "flow":
      return <ProgramIcon size={18} />;
    case "etf":
      return <EtfIcon size={18} />;
    case "screener":
      return <FunnelIcon size={18} />;
    case "community":
      return <DocumentIcon size={18} />;
    case "chat":
      return <ChatIcon size={18} />;
    case "backtest":
      return <BacktestIcon size={18} />;
    case "requests":
      return <MailIcon size={18} />;
    case "me":
      return <UserIcon size={18} />;
    case "ops":
      return <SlidersIcon size={18} />;
  }
}

function formatLastStockQuote(
  symbol: string,
  price: number | null,
  changeRate: number | null,
): { readonly text: string; readonly toneClass: string } | null {
  if (price === null) return null;
  const priceText = formatPrice(price, isIndexCode(symbol));
  if (changeRate === null) {
    return { text: priceText, toneClass: TONE_CLASS.flat };
  }
  const rounded = Math.round(changeRate * 100) / 100;
  const dir = direction(rounded);
  const arrow = dir === "up" ? "▲ " : dir === "down" ? "▼ " : "";
  return {
    text: `${priceText} ${arrow}${formatUnsignedPercent(rounded)}`,
    toneClass: TONE_CLASS[dir],
  };
}

export interface PhoneMenuSheetProps {
  readonly open: boolean;
  readonly activeId: PhoneMenuItemId | null;
  readonly onSelect: (target: PhoneMenuTarget) => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

function PhoneMenuSheetDialog({
  activeId,
  onSelect,
  onClose,
}: Omit<PhoneMenuSheetProps, "open">) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const venue = useVenue();
  const called = useUnseenCallIds().length > 0;
  const lastSymbol = usePhoneShellStore((state) => state.symbol);
  const lastStockQuote = usePhoneShellStore((state) => state.lastStockQuote);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const themeMode = useSyncExternalStore(
    subscribeTheme,
    appliedThemeMode,
    () => DEFAULT_THEME_MODE,
  );

  const symbolInfo = useSymbolInfo(lastSymbol || null).data;
  const quoteQuery = useQuery({
    queryKey: ["phone-menu", "last-stock", lastSymbol, venue] as const,
    queryFn: ({ signal }) => fetchQuotes([lastSymbol], venue, signal),
    enabled: lastSymbol !== "",
    staleTime: QUOTE_STALE_MS,
  });

  const fetchedQuote = quoteQuery.data?.find((item) => item.symbol === lastSymbol) ?? null;
  const cachedQuote = lastStockQuote?.symbol === lastSymbol ? lastStockQuote : null;
  const stockName = symbolInfo?.name ?? cachedQuote?.name ?? lastSymbol;
  const quoteDisplay = formatLastStockQuote(
    lastSymbol,
    fetchedQuote?.price ?? cachedQuote?.price ?? null,
    fetchedQuote?.changeRate ?? cachedQuote?.changeRate ?? null,
  );

  const groups = useMemo(
    () => buildPhoneMenuGroups(publicMode, { operator, signedIn }),
    [publicMode, operator, signedIn],
  );

  useEffect(() => {
    closeBtnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const stockCurrent = activeId === "stock";

  return (
    <>
      <div
        className="phone-menu-scrim"
        aria-hidden="true"
        onClick={() => onClose(true)}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="사이트 메뉴"
        data-testid="phone-menu-sheet"
        className="phone-menu-sheet"
      >
        <button
          ref={closeBtnRef}
          type="button"
          className="phone-menu-handle-btn"
          aria-label="메뉴 닫기"
          onClick={() => onClose(true)}
        >
          <span className="phone-menu-handle-pill" aria-hidden="true" />
        </button>

        <div className="phone-menu-body">
          <nav aria-label="주요 화면" className="phone-menu-nav">
            {groups.map((group) => (
              <section
                key={group.id}
                className="phone-menu-group"
                aria-labelledby={`phone-menu-group-${group.id}`}
              >
                <div id={`phone-menu-group-${group.id}`} className="phone-menu-group-label">
                  {group.label}
                </div>
                {group.id === "mine" && (
                  <button
                    type="button"
                    className="phone-menu-last num"
                    data-phone-menu-item="stock"
                    data-testid="phone-menu-last-stock"
                    data-current={stockCurrent ? "true" : undefined}
                    aria-current={stockCurrent ? "page" : undefined}
                    onClick={() => {
                      onClose(false);
                      onSelect({ kind: "stock" });
                    }}
                  >
                    <span className="phone-menu-last-icon" aria-hidden="true">
                      <ChartIcon size={18} />
                    </span>
                    <span className="phone-menu-last-tag">종목</span>
                    <b className="phone-menu-last-name">{stockName}</b>
                    {quoteDisplay && (
                      <span className={`phone-menu-last-quote ${quoteDisplay.toneClass}`}>
                        {quoteDisplay.text}
                      </span>
                    )}
                  </button>
                )}
                <div className="phone-menu-grid">
                  {group.items.map((item) => {
                    const current = activeId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="phone-menu-tile"
                        data-phone-menu-item={item.id}
                        data-current={current ? "true" : undefined}
                        aria-current={current ? "page" : undefined}
                        onClick={() => {
                          onClose(false);
                          onSelect(item.target);
                        }}
                      >
                        <span className="phone-menu-tile-icon" aria-hidden="true">
                          {menuTileIcon(item.id)}
                        </span>
                        <span className="phone-menu-tile-label">{item.label}</span>
                        {item.id === "chat" && called && <CallMark />}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </nav>

          <div className="phone-menu-footer">
            <Switch
              checked={themeMode === "dark"}
              onChange={(checked) => chooseThemeMode(checked ? "dark" : "light")}
              label="다크 테마"
              className="phone-menu-switch-row"
            />
          </div>
        </div>
      </div>
    </>
  );
}

export function PhoneMenuSheet({ open, ...rest }: PhoneMenuSheetProps) {
  if (!open) return null;
  return <PhoneMenuSheetDialog {...rest} />;
}
