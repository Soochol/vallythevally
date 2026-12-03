import { useEffect, useRef } from "react";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useSymbolInfo } from "../../api/queries";
import type { CellStatus } from "../../chart/ChartController";
import { direction, formatChange, formatPercent, formatPrice } from "../../lib/format";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { isIndexCode, symbolSub } from "../../lib/symbol";
import { shownVenue } from "../../lib/venue";
import { usePublicMode } from "../../public-mode/serverMode";
import type { ChartWindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { exitActiveReplay, useTickReplayStore } from "../../stores/tickReplay";
import { useUiStore, useVenue } from "../../stores/ui";
import { type ReplayToolbarMode, useReplayToolbarMode } from "../book-replay/ReplayMorph";
import { PhoneReplayBar, PhoneTickReplayScrubber } from "../book-replay/PhoneReplayBar";
import type { ReplayBarState } from "../book-replay/replayControls";
import { useTickReplayScrubber } from "../book-replay/useTickReplayScrubber";
import { BookIcon, ClockIcon } from "../icons";
import { ConnectionIndicator, useConnectionView } from "../status/ConnectionIndicator";
import { useExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";
import { VenueFallbackBadge, VenuePicker } from "../venue/VenuePicker";
import { ChartJumpChip } from "../workspace/ChartJumpChip";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;

export function PhoneHeader({ cell, info, status }: { cell: ChartWindowState; info: SymbolInfo | undefined; status: CellStatus }) {
  const openSearch = useSelectionStore((s) => s.openSearch);
  const openPhoneBook = useSelectionStore((s) => s.openPhoneBook);
  const setBookReplay = useUiStore((s) => s.setBookReplay);
  const appVenue = useVenue();
  const isIndex = isIndexCode(cell.symbol);
  const effectiveVenue = shownVenue(cell.symbol, appVenue, info);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const connection = useConnectionView();
  const publicMode = usePublicMode();
  const ready = status.kind === "ready" ? status : null;
  const chg = ready?.prev ? ready.latest.c - ready.prev.c : 0;
  const dir = DIR_CLASS[direction(chg)];
  const replayMode = useReplayToolbarMode();
  const tickState = useTickReplayStore((s) => s.state);
  const activeTick = tickState.kind === "active" ? tickState : null;
  const tickSymbolInfo = useSymbolInfo(activeTick ? activeTick.target.symbol : "").data;
  const tickSymbolName = activeTick ? (tickSymbolInfo?.name ?? activeTick.target.symbol) : "";
  const exploreActive = replayMode === "explore";
  const tickActive = replayMode === "tick" && activeTick !== null;
  const replayActive = exploreActive || tickActive;
  const canShowReplayEntry = replayMode !== null && !isIndex;
  const phoneReplayMode: ReplayToolbarMode | null = replayMode === null ? null : tickActive ? "tick" : exploreActive ? "explore" : "idle";
  const exploreTarget = useExploreReplayTarget(exploreActive);
  const phoneBarState: ReplayBarState | null = tickActive && activeTick !== null
    ? { mode: "tick", active: activeTick, symbolName: tickSymbolName }
    : exploreActive
      ? { mode: "explore", target: exploreTarget }
      : null;
  const tickScrubber = useTickReplayScrubber(phoneBarState, { withMs: false });
  const idleBtnRef = useRef<HTMLButtonElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const prevModeRef = useRef<ReplayToolbarMode | null>(phoneReplayMode);

  useEffect(() => {
    const prev = prevModeRef.current;
    prevModeRef.current = phoneReplayMode;
    if (prev === null || phoneReplayMode === null || prev === phoneReplayMode) return;
    if (phoneReplayMode === "explore" || phoneReplayMode === "tick") {
      if (toolbarRef.current && toolbarRef.current.getClientRects().length > 0) {
        toolbarRef.current.focus({ preventScroll: true });
      }
    } else if (prev === "explore" || prev === "tick") {
      if (idleBtnRef.current && idleBtnRef.current.getClientRects().length > 0) {
        idleBtnRef.current.focus({ preventScroll: true });
      }
    }
  }, [phoneReplayMode]);

  return (
    <header className="hidden px-3 pb-1 pt-2 [grid-area:mhead] phone:block phone-land:flex phone-land:h-[var(--phone-head-h)] phone-land:items-center phone-land:border-b phone-land:border-line phone-land:px-2 phone-land:py-0">
      <div className="min-w-0 phone-land:flex phone-land:items-center phone-land:gap-2">
        <div className="flex items-center gap-2 phone-land:min-w-0">
          <button type="button" className="flex min-h-11 min-w-0 flex-1 items-baseline gap-1 overflow-hidden py-1.5 text-left phone-land:max-w-[160px] phone-land:flex-none phone-land:items-center phone-land:py-0" aria-haspopup="dialog" onClick={() => openSearch()}>
            <b className="min-w-0 truncate text-l font-[600]">{info?.name ?? cell.symbol}</b>
            <small className="flex-none text-s text-text-3 phone-land:hidden">{symbolSub(cell.symbol, info)}</small>
          </button>
          <div className="flex flex-none items-center gap-1.5 phone-land:hidden">
            {!isIndex && effectiveVenue !== null && effectiveVenue !== appVenue && <VenueFallbackBadge />}
            <VenuePicker variant="phone" />
            {!isIndex && (
              <button
                type="button"
                className="inline-flex h-11 min-w-11 flex-none items-center justify-center gap-1 rounded-pill border border-line bg-hover px-3 text-s font-[600] text-text hover:bg-raised"
                aria-haspopup="dialog"
                aria-label="호가"
                title="호가 · 체결 보기"
                onClick={() => openPhoneBook()}
              >
                <BookIcon size={16} />
                <span>호가</span>
              </button>
            )}
          </div>
        </div>
        <div
          className="phone-replay-row flex min-h-11 items-center justify-between gap-2 phone-land:h-auto phone-land:min-h-0 phone-land:flex-none"
          data-replay={phoneReplayMode ?? "idle"}
        >
          <div className="phone-replay-price" aria-hidden={replayActive || undefined}>
            <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden tabular-nums phone-land:flex-none">
              {ready ? (
                <>
                  <strong className={`text-xl font-[700] leading-none tracking-[-0.02em] ${dir} phone-land:text-h phone-land:font-[600]`}>{formatPrice(ready.latest.c, isIndex)}</strong>
                  {ready.prev && (
                    <span className={`truncate whitespace-pre text-b ${dir}`}>
                      <span className="phone-land:hidden">{formatChange(chg, isIndex)} </span>
                      {formatPercent((chg / ready.prev.c) * 100)}
                    </span>
                  )}
                </>
              ) : (
                <strong className="text-xl font-[700] leading-none text-text-3 phone-land:text-h">—</strong>
              )}
            </div>
            {!publicMode && <ConnectionIndicator view={connection} short className="flex-none text-xs text-text-2 phone-land:hidden" />}
          </div>
          {canShowReplayEntry && (
            <button
              ref={idleBtnRef}
              type="button"
              className="phone-replay-idle phone-land:hidden"
              data-testid="phone-replay-toggle"
              aria-label="호가 복기"
              aria-pressed={false}
              aria-hidden={replayActive || undefined}
              tabIndex={replayActive ? -1 : 0}
              title="호가 복기"
              onClick={() => setBookReplay(true)}
            >
              <ClockIcon size={18} />
            </button>
          )}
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
                onSwitchToExplore={() => useTickReplayStore.getState().returnToExplore()}
                onExit={exitActiveReplay}
              />
            </div>
          )}
        </div>
        <div className="phone-replay-scrubrow" data-open={tickActive ? "true" : "false"} aria-hidden={!tickActive || undefined}>
          <div>
            {tickActive && activeTick !== null && (
              <PhoneTickReplayScrubber active={activeTick} scrubber={tickScrubber} />
            )}
          </div>
        </div>
        <div className="empty:hidden phone-land:hidden">
          {isPhone && <ChartJumpChip cellId={cell.id} variant="phone" />}
        </div>
      </div>
    </header>
  );
}
