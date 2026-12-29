import { SlidingPlate } from "../overlay/PagePlate";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import { useSymbolInfos } from "../../api/queries";
import { fetchQuotes } from "../../api/userData";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { useUiStore, useVenue } from "../../stores/ui";
import { CloseIcon, SearchIcon } from "../../ui/icons";

const VENUE_OPTIONS: readonly { readonly value: Venue; readonly label: string }[] = [
  { value: "combined", label: "통합" },
  { value: "krx", label: "KRX" },
  { value: "nxt", label: "NXT" },
];

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const MAX_RECENT = 5;

export interface PhoneSymbolSwitchSheetProps {
  readonly open: boolean;
  readonly currentSymbol: SymbolCode;
  readonly onSelectSymbol: (symbol: SymbolCode) => void;
  readonly onOpenSearch: () => void;
  readonly onClose: () => void;
}

export function PhoneSymbolSwitchSheet({
  open,
  currentSymbol,
  onSelectSymbol,
  onOpenSearch,
  onClose,
}: PhoneSymbolSwitchSheetProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const skipRestoreFocusRef = useRef(false);
  const recentSymbols = useUiStore((s) => s.prefs.recentSymbols);
  const venue = useVenue();

  const codes = useMemo<readonly SymbolCode[]>(() => {
    const deduped: SymbolCode[] = [];
    for (const code of recentSymbols) {
      if (!code || deduped.includes(code)) continue;
      deduped.push(code);
      if (deduped.length >= MAX_RECENT) break;
    }
    if (deduped.length === 0) return [currentSymbol];
    return deduped;
  }, [recentSymbols, currentSymbol]);

  const codesKey = codes.join(",");
  const infos = useSymbolInfos(codes, { enabled: open });
  const infoByCode = useMemo(() => new Map(infos.map((item) => [item.code, item])), [infos]);

  const quotesQuery = useQuery({
    queryKey: ["phone-symbol-switch", codesKey, venue],
    queryFn: ({ signal }) => fetchQuotes(codes, venue, signal),
    enabled: open && codes.length > 0,
    staleTime: 15_000,
  });

  const quoteByCode = useMemo(
    () => new Map((quotesQuery.data ?? []).map((item) => [item.symbol, item])),
    [quotesQuery.data],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    skipRestoreFocusRef.current = false;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    sheetRef.current?.focus();
    return () => {
      if (!skipRestoreFocusRef.current && previousFocus?.isConnected) {
        previousFocus.focus();
      }
    };
  }, [open]);

  if (!open) return null;

  return (
    <>
      <div className="phone-menu-scrim" aria-hidden="true" onClick={onClose} />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="종목 바꾸기"
        data-testid="phone-symbol-switch-sheet"
        tabIndex={-1}
        className="phone-menu-sheet"
      >
        <button
          type="button"
          className="phone-menu-handle-btn"
          aria-label="종목 바꾸기 닫기"
          onClick={onClose}
        >
          <span className="phone-menu-handle-pill" aria-hidden="true" />
        </button>

        <div className="phone-stock-switch-top">
          <h2 className="phone-stock-switch-title">종목 바꾸기</h2>
          <button
            type="button"
            className="phone-stock-icon-btn"
            aria-label="닫기"
            onClick={onClose}
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="phone-menu-body">
          <section className="phone-stock-switch-group" aria-label="최근 본 종목">
            <span className="phone-menu-group-label">최근 본 종목</span>
            <div className="phone-stock-switch-list">
              {codes.map((code) => {
                const name = infoByCode.get(code)?.name ?? code;
                const quote = quoteByCode.get(code);
                const isCurrent = code === currentSymbol;
                const rate = quote?.changeRate ?? null;
                const dir = rate === null ? "flat" : direction(rate);
                const initial = [...name][0] ?? code[0] ?? "";
                return (
                  <button
                    key={code}
                    type="button"
                    data-recent-symbol={code}
                    aria-current={isCurrent ? "true" : undefined}
                    className="phone-stock-switch-row"
                    onClick={() => {
                      onSelectSymbol(code);
                      onClose();
                    }}
                  >
                    <span className="phone-stock-switch-mark" aria-hidden="true">
                      {initial}
                    </span>
                    <span className="phone-stock-switch-id">
                      <b className="phone-stock-switch-name">{name}</b>
                      <small className="num phone-stock-switch-code">{code}</small>
                    </span>
                    <span className="num phone-stock-switch-quote">
                      {quote ? (
                        <>
                          <b className="phone-stock-switch-price">
                            {formatPrice(quote.price, isIndexCode(code))}
                          </b>
                          {rate !== null && (
                            <small className={DIR_CLASS[dir]}>{formatPercent(rate)}</small>
                          )}
                        </>
                      ) : (
                        <small className="text-text-3">—</small>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="phone-stock-switch-search-btn"
              onClick={() => {
                skipRestoreFocusRef.current = true;
                onClose();
                onOpenSearch();
              }}
            >
              <SearchIcon size={16} />
              <span>다른 종목 검색</span>
            </button>
          </section>

          <section className="phone-stock-switch-group" aria-label="시세">
            <span className="phone-menu-group-label">시세</span>
            <div className="phone-stock-venue-seg" role="group" aria-label="시세 선택">
              <SlidingPlate />
              {VENUE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  data-venue-option={option.value}
                  aria-pressed={venue === option.value}
                  className="phone-stock-venue-btn"
                  onClick={() => useUiStore.getState().setVenue(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
