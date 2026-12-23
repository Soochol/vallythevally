import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfo } from "../../api/queries";
import { direction } from "../../lib/format";
import { ariaShortcutsOf, matchWatchRowHotkey } from "../../lib/hotkeys";
import { rowKey, type RowStep, type WatchRowRef } from "../../lib/watchlist";
import { currentActionKeys, useActionKeys } from "../../stores/ui";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { useWatchMicro } from "../../stores/watchMicro";
import { useWatchQuote } from "../../stores/watchQuote";
import { GripIcon, MoreIcon } from "../../ui/icons";
import { listRowFill } from "../list/listRow";
import type { PhoneStockContext } from "../phone-shell";
import { PhoneStockRow } from "../phone-ui";
import { ViOnsetMark } from "../ui/ViOnsetMark";
import { useOpeningQuote } from "../watch/useOpeningQuote";
import { removeWatchRow } from "../watch/watchlistEdits";
import { WatchViBadge } from "../watch/WatchViBadge";
import { WatchReasonTag } from "./WatchReasonTag";
import { deriveWatchConsensus, formatWatchConsensusSignal } from "./model";
import { LONG_PRESS_MOVE_PX, LONG_PRESS_MS } from "./useLongPress";

const SWIPE_REVEAL_WIDTH = 68;
const SWIPE_START_PX = 8;
const SWIPE_OPEN_SNAP_PX = 40;
const SWIPE_CLOSE_SNAP_PX = SWIPE_REVEAL_WIDTH - SWIPE_OPEN_SNAP_PX;

interface SwipeGesture {
  id: number;
  startX: number;
  startY: number;
  base: number;
  axis: "x" | "y" | null;
  offset: number;
  raf: number | null;
}

interface LongPressState {
  pointerId: number;
  startX: number;
  startY: number;
  timer: ReturnType<typeof setTimeout>;
}

export interface PhoneWatchRowProps {
  readonly list: Watchlist;
  readonly listSymbols: readonly SymbolCode[];
  readonly code: SymbolCode;
  readonly groupId: string;
  readonly index: number;
  readonly rowHeight: number;
  readonly activeSymbol: string;
  readonly editing: boolean;
  readonly canReorder: boolean;
  readonly menuOpen: boolean;
  readonly swipeOpen: boolean;
  readonly onSwipeOpen: (key: string | null) => void;
  readonly dropBefore: boolean;
  readonly dragging: boolean;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly onMoveRow: (row: WatchRowRef, step: RowStep) => void;
  readonly onOpenMenu: (row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null) => void;
  readonly onPointerDragStart: (pointerId: number, clientY: number, row: WatchRowRef, name: string, onHoldRelease?: () => void) => void;
}

const PHONE_ROW_ACTION_IDS = ["watchMoveUp", "watchMoveDown", "watchRemove"] as const;

function CircleMinusIcon() {
  return (
    <svg viewBox="0 0 20 20" width={20} height={20} aria-hidden="true" className="flex-none">
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M6.5 10h7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function PhoneWatchRowFrame({
  list,
  listSymbols,
  code,
  groupId,
  index,
  rowHeight,
  activeSymbol,
  editing,
  canReorder,
  menuOpen,
  swipeOpen,
  onSwipeOpen,
  dropBefore,
  dragging,
  onOpenStock,
  onMoveRow,
  onOpenMenu,
  onPointerDragStart,
}: PhoneWatchRowProps) {
  const actionKeys = useActionKeys();
  const row: WatchRowRef = { code, groupId };
  const key = rowKey(row);
  const active = activeSymbol === code;
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const swipeRef = useRef<SwipeGesture | null>(null);
  const holdRef = useRef<LongPressState | null>(null);
  const suppressClickRef = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const infoQuery = useSymbolInfo(code);
  const info = infoQuery.data;
  const unknown = infoQuery.error instanceof ApiRequestError && infoQuery.error.code === "unknown_symbol";
  const name = info?.name ?? code;

  const watchQuote = useWatchQuote(code);
  const { priced: quote, awaitsPrice, awaitsTrade } = useOpeningQuote(code, watchQuote.quote);
  const micro = useWatchMicro(code, !editing && !unknown);
  const consensusSignal = useMemo(
    () => formatWatchConsensusSignal(deriveWatchConsensus(quote, micro)),
    [quote, micro],
  );

  const rowDirection = quote && Number.isFinite(quote.change) ? direction(quote.change) : "flat";

  const baseId = useId();
  const nameId = `${baseId}-name`;
  const kviId = `${baseId}-kvi`;
  const nviId = `${baseId}-nvi`;
  const priceId = `${baseId}-price`;
  const rateId = `${baseId}-rate`;
  const unknownId = `${baseId}-unknown`;

  const clearHold = () => {
    if (holdRef.current !== null) {
      clearTimeout(holdRef.current.timer);
      holdRef.current = null;
    }
  };

  useEffect(() => {
    if (editing) {
      setDragOffset(null);
      clearHold();
    }
  }, [editing]);

  useEffect(() => () => {
    clearHold();
    if (swipeRef.current?.raf != null) cancelAnimationFrame(swipeRef.current.raf);
  }, []);

  const swipeOffset = !editing ? (dragOffset ?? (swipeOpen ? SWIPE_REVEAL_WIDTH : 0)) : 0;
  const showSwipeActions = !editing && swipeOffset > 0;

  const onSwipeDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (editing || event.button > 0) return;
    suppressClickRef.current = false;
    clearHold();
    if (swipeRef.current?.raf != null) cancelAnimationFrame(swipeRef.current.raf);
    const base = swipeOpen ? SWIPE_REVEAL_WIDTH : 0;
    swipeRef.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      base,
      axis: null,
      offset: base,
      raf: null,
    };

    if (!swipeOpen) {
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const timer = setTimeout(() => {
        holdRef.current = null;
        if (swipeRef.current && swipeRef.current.axis !== null) return;
        swipeRef.current = null;
        suppressClickRef.current = true;
        const openMenu = () => openContext(startX, startY, buttonRef.current);
        if (canReorder) onPointerDragStart(pointerId, startY, row, name, openMenu);
        else openMenu();
      }, LONG_PRESS_MS);
      holdRef.current = { pointerId, startX, startY, timer };
    }
  };

  const onSwipeMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const hold = holdRef.current;
    if (hold && hold.pointerId === event.pointerId) {
      const dist = Math.hypot(event.clientX - hold.startX, event.clientY - hold.startY);
      if (dist > LONG_PRESS_MOVE_PX) clearHold();
    }

    const state = swipeRef.current;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (state.axis === null) {
      if (Math.abs(dx) > SWIPE_START_PX && Math.abs(dx) > Math.abs(dy)) {
        if (dx > 0 && state.base === 0) {
          state.axis = "y";
          return;
        }
        state.axis = "x";
        suppressClickRef.current = true;
        clearHold();
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {}
      } else if (Math.abs(dy) > SWIPE_START_PX) {
        state.axis = "y";
        clearHold();
        return;
      } else {
        return;
      }
    }
    if (state.axis !== "x") return;
    const next = Math.max(0, Math.min(SWIPE_REVEAL_WIDTH, state.base - dx));
    state.offset = next;
    if (state.raf === null) {
      state.raf = requestAnimationFrame(() => {
        state.raf = null;
        setDragOffset(state.offset);
      });
    }
  };

  const finishSwipe = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (holdRef.current && holdRef.current.pointerId === event.pointerId) {
      clearHold();
    }
    const state = swipeRef.current;
    if (!state || state.id !== event.pointerId) return;
    if (state.raf !== null) cancelAnimationFrame(state.raf);
    swipeRef.current = null;
    if (state.axis === "x") {
      if (!cancelled) {
        const threshold = state.base > 0 ? SWIPE_CLOSE_SNAP_PX : SWIPE_OPEN_SNAP_PX;
        onSwipeOpen(state.offset >= threshold ? key : null);
      }
      setDragOffset(null);
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {}
    }
  };

  const openStock = () => {
    const traded = tradedQuoteOf(watchQuote);
    onOpenStock(code, {
      context: {
        listSymbols,
        previewName: name,
        previewPrice: traded?.price,
        previewChangeRate: traded?.changeRate,
      },
    });
  };

  const remove = () => removeWatchRow(list, row, name);

  const openContext = (x: number, y: number, trigger: HTMLElement | null) => {
    trigger?.focus();
    onOpenMenu(row, name, x, y, trigger);
  };

  const focusNeighbor = (current: HTMLButtonElement, step: -1 | 1) => {
    const all = Array.from(current.closest("section")?.querySelectorAll<HTMLElement>("[data-main]") ?? []);
    all[all.indexOf(current) + step]?.focus();
  };

  return (
    <li
      data-code={code}
      data-row={key}
      data-group-id={groupId}
      data-row-index={index}
      data-active={active || undefined}
      data-swiped={swipeOpen || undefined}
      data-drop-before={dropBefore ? "true" : undefined}
      data-dragging={dragging ? "true" : undefined}
      style={{ height: rowHeight }}
      className="phone-watch-row"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if ((event.nativeEvent as PointerEvent).pointerType !== "touch") openContext(event.clientX, event.clientY, buttonRef.current);
      }}
    >
      <ViOnsetMark code={code} />
      {showSwipeActions && (
        <div className="phone-watch-swipe-actions">
          <button
            type="button"
            data-swipe-remove=""
            className="phone-watch-swipe-remove"
            aria-label={`${name} 빼기`}
            onClick={() => {
              onSwipeOpen(null);
              remove();
            }}
          >
            빼기
          </button>
        </div>
      )}
      <div
        data-swipe-surface=""
        onPointerDown={onSwipeDown}
        onPointerMove={onSwipeMove}
        onPointerUp={(event) => finishSwipe(event, false)}
        onPointerCancel={(event) => finishSwipe(event, true)}
        style={swipeOffset > 0 ? { transform: `translateX(${-swipeOffset}px)` } : undefined}
        data-animated={dragOffset === null ? "true" : "false"}
        className={`phone-watch-surface ${listRowFill(active)} ${editing ? "phone-watch-surface-editing" : "touch-pan-y"}`}
      >
        {editing && (
          <button
            type="button"
            data-watch-edit-remove=""
            className="phone-watch-edit-remove"
            aria-label={`${name} 빼기`}
            onClick={remove}
          >
            <CircleMinusIcon />
          </button>
        )}
        <PhoneStockRow
          code={code}
          name={name}
          kind={info?.kind}
          signalText={awaitsTrade ? null : consensusSignal}
          tradedMillionWon={awaitsTrade ? null : undefined}
          candle={awaitsTrade ? null : undefined}
          quote={quote}
          direction={rowDirection}
          badges={
            <>
              <WatchViBadge id={kviId} code={code} market="krx" />
              <WatchViBadge id={nviId} code={code} market="nxt" />
              <WatchReasonTag code={code} enabled={!editing && !unknown} />
            </>
          }
          unknown={unknown}
          hideMetrics={editing || (awaitsPrice && !unknown)}
          rowRef={buttonRef}
          nameId={nameId}
          priceId={priceId}
          rateId={rateId}
          unknownId={unknownId}
          data-main=""
          data-editing={editing ? "true" : "false"}
          aria-current={active || undefined}
          aria-labelledby={
            editing
              ? `${nameId} ${kviId} ${nviId}`
              : unknown
                ? `${nameId} ${unknownId}`
                : `${nameId} ${kviId} ${nviId} ${priceId} ${rateId}`
          }
          aria-keyshortcuts={`${ariaShortcutsOf(actionKeys, PHONE_ROW_ACTION_IDS)} Shift+F10`.trim()}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="phone-watch-main"
          onClick={() => {
            if (editing) return;
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            if (swipeOpen) {
              onSwipeOpen(null);
              return;
            }
            openStock();
          }}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              const box = event.currentTarget.getBoundingClientRect();
              openContext(box.x, box.bottom, event.currentTarget);
              return;
            }
            const act = matchWatchRowHotkey(event, currentActionKeys());
            if (act === "remove") {
              event.preventDefault();
              remove();
              return;
            }
            if (act === "moveUp" || act === "moveDown") {
              event.preventDefault();
              onMoveRow(row, act === "moveUp" ? -1 : 1);
              return;
            }
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            focusNeighbor(event.currentTarget, event.key === "ArrowUp" ? -1 : 1);
          }}
        />
        {editing && (
          <div className="phone-watch-edit-actions">
            <button
              type="button"
              className="phone-watch-edit-btn"
              aria-label={`${name} 행 동작`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                onOpenMenu(row, name, box.right, box.bottom, event.currentTarget);
              }}
            >
              <MoreIcon />
            </button>
            <button
              type="button"
              data-watch-drag-handle=""
              className="phone-watch-drag-handle"
              aria-label={`${name} 순서 끌기`}
              aria-keyshortcuts="ArrowUp ArrowDown"
              onPointerDown={(event) => {
                if (event.button > 0) return;
                event.preventDefault();
                onPointerDragStart(event.pointerId, event.clientY, row, name);
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                onMoveRow(row, event.key === "ArrowUp" ? -1 : 1);
              }}
            >
              <GripIcon size={18} />
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

export const PhoneWatchRow = memo(PhoneWatchRowFrame);
