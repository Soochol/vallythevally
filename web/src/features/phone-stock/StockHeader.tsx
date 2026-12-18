import { type PointerEvent, useEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useSymbolInfo } from "../../api/queries";
import type { CellStatus } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { direction, formatChange, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode, MARKET_LABEL, symbolSub } from "../../lib/symbol";
import { shownVenue } from "../../lib/venue";
import { usePublicMode } from "../../api/serverMode";
import { PHONE_SCOPE_KEY, useReplayStore } from "../../stores/replay";
import { useVenue } from "../../stores/ui";
import { PhoneReplayBar, PhoneTickReplayScrubber } from "../book-replay/PhoneReplayBar";
import { type ReplayBarState, type ReplayToolbarMode, usePhoneReplayToolbarMode } from "../book-replay/replayControls";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { useTickReplayScrubber } from "../book-replay/useTickReplayScrubber";
import { ArrowLeftIcon, CameraIcon, MoreIcon, SearchIcon } from "../../ui/icons";
import { Menu } from "../menu/Menu";
import { ConsensusDots, type ConsensusAxisPoint } from "../phone-ui";
import { saveSnapshot } from "../snapshot/saveSnapshot";
import { ConnectionIndicator, useConnectionView } from "../status/ConnectionIndicator";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { useExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";
import { VenueFallbackBadge, VenuePicker } from "../venue/VenuePicker";
import { ChartJumpChip } from "../workspace/ChartJumpChip";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const DIR_GLYPH = { up: "▲", down: "▼", flat: "" } as const;

const NEUTRAL_CONSENSUS: readonly ConsensusAxisPoint[] = [
  { key: "whale", label: "고래", direction: "flat", strength: 0 },
  { key: "program", label: "프로그램", direction: "flat", strength: 0 },
  { key: "broker", label: "외국계 창구", direction: "flat", strength: 0 },
  { key: "etf", label: "ETF", direction: "flat", strength: 0 },
  { key: "pressure", label: "체결 압력", direction: "flat", strength: 0 },
];

export interface StockHeaderProps {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly info: SymbolInfo | undefined;
  readonly status: CellStatus;
  readonly previewName?: string;
  readonly previewPrice?: number;
  readonly previewChangeRate?: number;
  readonly consensusAxes?: readonly ConsensusAxisPoint[];
  readonly swipeEnabled?: boolean;
  readonly listPositionLabel?: string | null;
  readonly onSwipeStep?: (delta: -1 | 1) => void;
  readonly onBack: () => void;
  readonly onOpenSearch: () => void;
}

const SWIPE_THRESHOLD_PX = 48;

export function StockHeader({
  cellId,
  symbol,
  info,
  status,
  previewName,
  previewPrice,
  previewChangeRate,
  consensusAxes = NEUTRAL_CONSENSUS,
  swipeEnabled = false,
  listPositionLabel = null,
  onSwipeStep,
  onBack,
  onOpenSearch,
}: StockHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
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

  const ready = status.kind === "ready" ? status : null;
  const displayName = info?.name ?? previewName ?? symbol;
  const marketText = info && !isIndex ? `${symbolSub(symbol, info)} · ${MARKET_LABEL[info.market]}` : symbolSub(symbol, info);

  const livePrice = ready ? ready.latest.c : (previewPrice ?? null);
  const liveChange = ready?.prev ? ready.latest.c - ready.prev.c : null;
  const liveRate =
    ready?.prev && ready.prev.c > 0
      ? ((ready.latest.c - ready.prev.c) / ready.prev.c) * 100
      : (previewChangeRate ?? null);
  const priceDir = liveChange !== null ? direction(liveChange) : liveRate !== null ? direction(liveRate) : "flat";
  const dirClass = DIR_CLASS[priceDir];
  const glyph = DIR_GLYPH[priceDir];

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
      <div className="phone-stock-head-row">
        <button
          type="button"
          className="phone-stock-icon-btn"
          aria-label="뒤로"
          onClick={onBack}
        >
          <ArrowLeftIcon size={20} />
        </button>

        <button
          type="button"
          className="phone-stock-title-btn"
          aria-haspopup="dialog"
          onClick={() => {
            if (swipedRef.current) {
              swipedRef.current = false;
              return;
            }
            onOpenSearch();
          }}
        >
          <span className="phone-stock-title-line">
            <b data-testid="phone-stock-name" className="phone-stock-name">{displayName}</b>
            {listPositionLabel && (
              <span className="num phone-stock-list-pos">{listPositionLabel}</span>
            )}
          </span>
          <small className="num phone-stock-sub">{marketText}</small>
        </button>

        <div className="phone-stock-head-actions">
          <ShellAlertButton variant="phone" />
          {!isIndex && effectiveVenue !== null && effectiveVenue !== appVenue && <VenueFallbackBadge />}
          <VenuePicker variant="phone" />
          <button
            ref={moreRef}
            type="button"
            className="phone-stock-icon-btn"
            aria-label="종목 더 보기"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            <MoreIcon size={20} />
          </button>
          {menuOpen && (
            <Menu
              root={moreRef}
              placement="bottom"
              label="종목 더 보기"
              onClose={() => setMenuOpen(false)}
              items={[
                {
                  kind: "action",
                  label: "종목 검색",
                  icon: <SearchIcon size={16} />,
                  onSelect: () => {
                    setMenuOpen(false);
                    onOpenSearch();
                  },
                },
                {
                  kind: "action",
                  label: "차트 이미지 내려받기",
                  icon: <CameraIcon size={16} />,
                  onSelect: () => {
                    setMenuOpen(false);
                    void saveSnapshot(cellId, "download");
                  },
                },
              ]}
            />
          )}
        </div>
      </div>

      <div
        className="phone-replay-row phone-stock-price-row"
        data-replay={phoneReplayMode ?? "idle"}
      >
        <div className="phone-replay-price" aria-hidden={replayActive || undefined}>
          <div className="phone-stock-price-group">
            {livePrice !== null ? (
              <>
                <strong
                  data-testid="phone-stock-price"
                  className="num phone-stock-price-value text-text"
                >
                  {formatPrice(livePrice, isIndex)}
                </strong>
                {(liveChange !== null || liveRate !== null) && (
                  <span data-testid="phone-stock-change" className={`num phone-stock-change ${dirClass}`}>
                    {glyph && <span aria-hidden="true">{glyph} </span>}
                    {liveChange !== null && <span>{formatChange(liveChange, isIndex)} </span>}
                    {liveRate !== null && <span>{formatPercent(liveRate)}</span>}
                  </span>
                )}
              </>
            ) : (
              <strong data-testid="phone-stock-price" className="num phone-stock-price-value text-text-3">
                —
              </strong>
            )}
          </div>

          {!isIndex && <ConsensusDots axes={consensusAxes} />}
          {!publicMode && (
            <ConnectionIndicator view={connection} short className="phone-stock-conn" />
          )}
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

      <div className="empty:hidden">
        <ChartJumpChip cellId={cellId} variant="phone" />
      </div>
    </header>
  );
}
