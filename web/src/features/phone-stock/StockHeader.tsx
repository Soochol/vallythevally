import { type PointerEvent, type RefObject, useEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useSymbolInfo } from "../../api/queries";
import { usePublicMode } from "../../api/serverMode";
import type { WindowId } from "../../layout/kinds";
import { direction, formatChange, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode, MARKET_LABEL, symbolSub } from "../../lib/symbol";
import { shownVenue, venueLabel } from "../../lib/venue";
import { PHONE_SCOPE_KEY, useReplayStore } from "../../stores/replay";
import { useVenue } from "../../stores/ui";
import { resolveList, useWatchlists } from "../../stores/watchlist";
import { ChevronIcon, IndicatorIcon, StarIcon, TargetIcon } from "../../ui/icons";
import { PhoneReplayBar, PhoneTickReplayScrubber } from "../book-replay/PhoneReplayBar";
import { type ReplayBarState, type ReplayToolbarMode, usePhoneReplayToolbarMode } from "../book-replay/replayControls";
import { useTickReplayScrubber } from "../book-replay/useTickReplayScrubber";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { MoveReasonBadge } from "../move-reason/MoveReasonBadge";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { ConnectionIndicator, useConnectionView } from "../status/ConnectionIndicator";
import { useExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";
import { VenueFallbackBadge } from "../venue/VenuePicker";
import { putWatchSymbolAtEnd, removeSymbolFromWatchlist } from "../watch/watchlistEdits";
import { ChartJumpChip } from "../workspace/ChartJumpChip";
import type { StockSectionId } from "./store";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const DIR_GLYPH = { up: "▲", down: "▼", flat: "" } as const;
const SWIPE_THRESHOLD_PX = 48;

export interface DayRange {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly price: number;
  readonly prevClose: number | null;
}

export interface StockHeaderProps {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly info: SymbolInfo | undefined;
  readonly activeSection: StockSectionId;
  readonly headPrice: number | null;
  readonly headChange: number | null;
  readonly headRate: number | null;
  readonly headExpected: boolean;
  readonly barTime: string | null;
  readonly dayRange: DayRange | null;
  readonly previewName?: string;
  readonly menuOpen: boolean;
  readonly menuButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly alertLineCount: number;
  readonly indicatorCount: number;
  readonly swipeEnabled?: boolean;
  readonly listPositionLabel?: string | null;
  readonly onSwipeStep?: (delta: -1 | 1) => void;
  readonly onOpenMenu: () => void;
  readonly onOpenSearch: () => void;
  readonly onOpenSymbolSwitch: () => void;
  readonly onOpenPriceAlert: () => void;
  readonly onOpenIndicators: () => void;
}

function IntradayRangeBar({ range, isIndex }: { readonly range: DayRange; readonly isIndex: boolean }) {
  const minVal = Math.min(range.low, range.open, range.price, range.prevClose ?? range.low);
  const maxVal = Math.max(range.high, range.open, range.price, range.prevClose ?? range.high);
  const span = maxVal - minVal;
  const xOf = (value: number): number => {
    if (span <= 0) return 48;
    return 4 + ((value - minVal) / span) * 88;
  };
  const lowX = xOf(range.low);
  const highX = xOf(range.high);
  const openX = xOf(range.open);
  const closeX = xOf(range.price);
  const bodyLeft = Math.min(openX, closeX);
  const bodyWidth = Math.max(2, Math.abs(closeX - openX));
  const bodyColor = range.price > range.open ? "var(--up)" : range.price < range.open ? "var(--down)" : "var(--text-2)";
  const prevX = range.prevClose !== null ? xOf(range.prevClose) : null;

  return (
    <div className="phone-stock-day-range num" data-testid="phone-stock-day-range">
      <svg width="96" height="16" viewBox="0 0 96 16" aria-hidden="true" className="phone-stock-day-range-svg">
        <line x1={lowX} y1="8" x2={highX} y2="8" stroke="var(--text-3)" strokeWidth="1.5" strokeLinecap="round" />
        <rect x={bodyLeft} y="4" width={bodyWidth} height="8" rx="1" fill={bodyColor} />
        {prevX !== null && (
          <line x1={prevX} y1="2" x2={prevX} y2="14" stroke="var(--line-strong)" strokeWidth="1" />
        )}
      </svg>
      <div className="phone-stock-day-range-labels">
        <span>{formatPrice(range.low, isIndex)}</span>
        <span>{formatPrice(range.high, isIndex)}</span>
      </div>
    </div>
  );
}

export function StockHeader({
  cellId,
  symbol,
  info,
  activeSection,
  headPrice,
  headChange,
  headRate,
  headExpected,
  barTime,
  dayRange,
  previewName,
  menuOpen,
  menuButtonRef,
  alertLineCount,
  indicatorCount,
  swipeEnabled = false,
  listPositionLabel = null,
  onSwipeStep,
  onOpenMenu,
  onOpenSearch,
  onOpenSymbolSwitch,
  onOpenPriceAlert,
  onOpenIndicators,
}: StockHeaderProps) {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const swipeStart = useRef<{
    readonly id: number;
    readonly x: number;
    readonly y: number;
    readonly onTitleBtn: boolean;
  } | null>(null);
  const swipedRef = useRef(false);
  const clearSwipedTimerRef = useRef<number | null>(null);

  const appVenue = useVenue();
  const isIndex = isIndexCode(symbol);
  const effectiveVenue = shownVenue(symbol, appVenue, info);
  const connection = useConnectionView();
  const publicMode = usePublicMode();

  const lists = useWatchlists();
  const watchListId = usePhoneShellStore((s) => s.watchListId);
  const activeList = resolveList(lists, watchListId);
  const inWatchlist = activeList.symbols.includes(symbol);

  const toggleWatchlist = () => {
    if (inWatchlist) {
      removeSymbolFromWatchlist(activeList.id, { code: symbol, name: info?.name ?? symbol });
      return;
    }
    const targetInfo: SymbolInfo = info ?? {
      code: symbol,
      name: symbol,
      market: "kospi",
      kind: isIndex ? "index" : "common",
      nxtEnabled: false,
    };
    putWatchSymbolAtEnd(activeList, targetInfo);
  };

  const replayMode = usePhoneReplayToolbarMode();
  const activeTick = useReplayStore((s) => {
    const phase = s.replays.get(PHONE_SCOPE_KEY)?.phase;
    return phase !== undefined && phase.kind === "tick" ? phase : null;
  });
  const tickSymbol = useReplayStore((s) => s.replays.get(PHONE_SCOPE_KEY)?.symbol ?? "");
  const tickSymbolInfo = useSymbolInfo(activeTick ? tickSymbol : "").data;
  const tickSymbolName = activeTick ? (tickSymbolInfo?.name ?? tickSymbol) : "";
  const exploreActive = replayMode === "explore";
  const tickActive = replayMode === "tick" && activeTick !== null;
  const replayActive = exploreActive || tickActive;
  const phoneReplayMode: ReplayToolbarMode | null =
    replayMode === null ? null : tickActive ? "tick" : exploreActive ? "explore" : "idle";
  const exploreTarget = useExploreReplayTarget(exploreActive);
  const phoneBarState: ReplayBarState | null =
    tickActive && activeTick !== null
      ? { mode: "tick", active: activeTick, symbolName: tickSymbolName }
      : exploreActive
        ? { mode: "explore", target: exploreTarget }
        : null;
  const tickScrubber = useTickReplayScrubber(phoneBarState, { withMs: false });
  const prevModeRef = useRef<ReplayToolbarMode | null>(phoneReplayMode);

  useEffect(() => {
    const prev = prevModeRef.current;
    prevModeRef.current = phoneReplayMode;
    if (prev === null || phoneReplayMode === null || prev === phoneReplayMode) return;
    if (phoneReplayMode === "explore" || phoneReplayMode === "tick") {
      if (toolbarRef.current && toolbarRef.current.getClientRects().length > 0) {
        toolbarRef.current.focus({ preventScroll: true });
      }
    }
  }, [phoneReplayMode]);

  const displayName = info?.name ?? previewName ?? symbol;
  const subParts = isIndex
    ? [symbolSub(symbol, info)]
    : [symbolSub(symbol, info), info ? MARKET_LABEL[info.market] : null, venueLabel(symbol, effectiveVenue)];
  const subText = subParts.filter((part): part is string => Boolean(part)).join(" · ");

  const priceDir = headChange !== null ? direction(headChange) : headRate !== null ? direction(headRate) : "flat";
  const dirClass = DIR_CLASS[priceDir];
  const glyph = DIR_GLYPH[priceDir];
  const showConnectionRow = !publicMode && (connection.tone !== "mint" || connection.action !== null);

  useEffect(() => {
    const clearPendingSwipe = () => {
      swipeStart.current = null;
      swipedRef.current = false;
      if (clearSwipedTimerRef.current !== null) {
        window.clearTimeout(clearSwipedTimerRef.current);
        clearSwipedTimerRef.current = null;
      }
    };
    if (!swipeEnabled) {
      clearPendingSwipe();
      return;
    }
    const onWindowPointerEnd = (event: globalThis.PointerEvent) => {
      const start = swipeStart.current;
      if (!start || start.id !== event.pointerId) return;
      clearPendingSwipe();
    };
    window.addEventListener("pointerup", onWindowPointerEnd);
    window.addEventListener("pointercancel", onWindowPointerEnd);
    return () => {
      window.removeEventListener("pointerup", onWindowPointerEnd);
      window.removeEventListener("pointercancel", onWindowPointerEnd);
      clearPendingSwipe();
    };
  }, [swipeEnabled]);

  const handlePointerDown = (event: PointerEvent<HTMLElement>) => {
    if (clearSwipedTimerRef.current !== null) {
      window.clearTimeout(clearSwipedTimerRef.current);
      clearSwipedTimerRef.current = null;
    }
    swipedRef.current = false;
    if (!swipeEnabled || !onSwipeStep || event.button > 0) return;
    const onTitleBtn = event.target instanceof Element && event.target.closest(".phone-stock-title-btn") !== null;
    swipeStart.current = { id: event.pointerId, x: event.clientX, y: event.clientY, onTitleBtn };
  };

  const handlePointerMove = (event: PointerEvent<HTMLElement>) => {
    const start = swipeStart.current;
    if (!swipeEnabled || !start || start.id !== event.pointerId) return;
    if (Math.abs(event.clientX - start.x) > 12) {
      swipedRef.current = true;
    }
  };

  const handlePointerUp = (event: PointerEvent<HTMLElement>) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!swipeEnabled || !onSwipeStep || !start || start.id !== event.pointerId) {
      swipedRef.current = false;
      return;
    }
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const didSwipe = Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy) * 1.4;
    if (didSwipe) {
      onSwipeStep(dx < 0 ? 1 : -1);
    }
    const upOnTitleBtn = event.target instanceof Element && event.target.closest(".phone-stock-title-btn") !== null;
    if (start.onTitleBtn && upOnTitleBtn && (didSwipe || swipedRef.current)) {
      swipedRef.current = true;
      clearSwipedTimerRef.current = window.setTimeout(() => {
        clearSwipedTimerRef.current = null;
        swipedRef.current = false;
      }, 0);
    } else {
      swipedRef.current = false;
    }
  };

  return (
    <header
      className="phone-stock-header"
      data-testid="phone-stock-header"
      data-swipe-enabled={swipeEnabled ? "true" : "false"}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        swipeStart.current = null;
        swipedRef.current = false;
      }}
    >
      <PhoneShellHeader
        menuOpen={menuOpen}
        menuButtonRef={menuButtonRef}
        onOpenMenu={onOpenMenu}
        onOpenSearch={onOpenSearch}
        titleSlot={
          <button
            type="button"
            className="phone-stock-title-btn"
            data-testid="phone-stock-picker"
            aria-haspopup="dialog"
            onClick={() => {
              if (swipedRef.current) {
                swipedRef.current = false;
                return;
              }
              onOpenSymbolSwitch();
            }}
          >
            <span className="phone-stock-title-line">
              <b data-testid="phone-stock-name" className="phone-stock-name">{displayName}</b>
              <ChevronIcon size={16} />
              {listPositionLabel && (
                <span className="num phone-stock-list-pos">{listPositionLabel}</span>
              )}
            </span>
            <span className="phone-stock-sub-line">
              <small className="num phone-stock-sub">{subText}</small>
              {!isIndex && effectiveVenue !== null && effectiveVenue !== appVenue && (
                <VenueFallbackBadge />
              )}
            </span>
          </button>
        }
        statusSlot={
          !isIndex && (
            <span className="phone-stock-reason">
              <MoveReasonBadge symbol={symbol} />
            </span>
          )
        }
        actions={
          <button
            type="button"
            className="phone-shell-icon-btn phone-stock-star-btn"
            data-testid="phone-stock-star"
            aria-pressed={inWatchlist}
            aria-label={inWatchlist ? "관심종목에서 빼기" : "관심종목에 넣기"}
            onClick={toggleWatchlist}
          >
            <StarIcon size={20} />
          </button>
        }
      />

      <div
        className="phone-replay-row phone-stock-price-row"
        data-replay={phoneReplayMode ?? "idle"}
      >
        <div className="phone-replay-price" aria-hidden={replayActive || undefined}>
          <div className="phone-stock-price-group">
            {headPrice !== null ? (
              <>
                <strong
                  data-testid="phone-stock-price"
                  className="num phone-stock-price-value text-text"
                >
                  {formatPrice(headPrice, isIndex)}
                  {headExpected && <span aria-hidden="true" title="예상체결가">*</span>}
                </strong>
                {headExpected && <span className="sr-only">예상체결</span>}
                {(headChange !== null || headRate !== null || barTime !== null) && (
                  <span data-testid="phone-stock-change" className={`num phone-stock-change ${dirClass}`}>
                    {headRate !== null && (
                      <span>
                        {glyph ? `${glyph} ` : ""}
                        {formatPercent(headRate)}
                      </span>
                    )}
                    {barTime !== null ? (
                      <span data-testid="phone-stock-bar-time" className="phone-stock-bar-time">{barTime}</span>
                    ) : (
                      headChange !== null && <span>{formatChange(headChange, isIndex)}</span>
                    )}
                  </span>
                )}
              </>
            ) : (
              <strong data-testid="phone-stock-price" className="num phone-stock-price-value text-text-3">
                —
              </strong>
            )}
          </div>

          <div className="phone-stock-price-tools">
            {activeSection === "chart" ? (
              <>
                <button
                  type="button"
                  className="phone-stock-icon-btn phone-stock-tool-btn"
                  data-testid="phone-stock-alert-btn"
                  aria-label={alertLineCount > 0 ? `가격 알림선 (${alertLineCount})` : "가격 알림선"}
                  aria-pressed={alertLineCount > 0}
                  onClick={onOpenPriceAlert}
                >
                  <TargetIcon size={18} />
                </button>
                <button
                  type="button"
                  className="phone-stock-icon-btn phone-stock-tool-btn"
                  data-testid="phone-stock-indicator-btn"
                  aria-label="지표"
                  aria-haspopup="dialog"
                  onClick={onOpenIndicators}
                >
                  <IndicatorIcon size={18} />
                  {indicatorCount > 0 && (
                    <span className="num phone-stock-ind-badge">{indicatorCount}</span>
                  )}
                </button>
              </>
            ) : (
              dayRange !== null && <IntradayRangeBar range={dayRange} isIndex={isIndex} />
            )}
          </div>
        </div>

        {phoneBarState !== null && (
          <div
            ref={toolbarRef}
            className="phone-replay-morph"
            role="toolbar"
            aria-label="호가 복기 툴바"
            data-mode={phoneBarState.mode}
            tabIndex={-1}
          >
            <PhoneReplayBar
              state={phoneBarState}
              scrubber={tickScrubber}
              onSwitchToExplore={() => useReplayStore.getState().returnToExplore(PHONE_SCOPE_KEY)}
              onExit={() => closeReplay(PHONE_SCOPE_KEY)}
            />
          </div>
        )}
      </div>

      <div
        className="phone-replay-scrubrow"
        data-open={tickActive ? "true" : "false"}
        aria-hidden={!tickActive || undefined}
      >
        <div>
          {tickActive && activeTick !== null && (
            <PhoneTickReplayScrubber active={activeTick} scrubber={tickScrubber} />
          )}
        </div>
      </div>

      {showConnectionRow && (
        <div className="phone-stock-conn-row">
          <ConnectionIndicator view={connection} short className="phone-stock-conn-bar" />
        </div>
      )}

      <div className="empty:hidden">
        <ChartJumpChip cellId={cellId} variant="phone" />
      </div>
    </header>
  );
}
