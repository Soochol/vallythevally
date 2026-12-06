import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { Watchlist } from "../../api/generated/Watchlist";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfo } from "../../api/queries";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode, KIND_LABEL, MARKET_LABEL } from "../../lib/symbol";
import { rowKey, type WatchRowRef } from "../../lib/watchlist";
import { type PhoneShellTab } from "../../stores/selection";
import { useWatchMicro } from "../../stores/watchMicro";
import { useWatchQuote } from "../../stores/watchQuote";
import { useWatchlistStore } from "../../stores/watchlist";
import { BellIcon, GripIcon, MoreIcon } from "../icons";
import { DIRECTION_TEXT, listRowFill, PriceText, RateBadge, SymbolName } from "../list/listRow";
import { type PhoneStockContext, usePhoneShellStore } from "../phone-shell";
import { ConsensusDots, type PhoneDensity, Sparkline } from "../phone-ui";
import { ViOnsetMark } from "../ui/ViOnsetMark";
import { useWatchLeaseLimited } from "../watch/watchLease";
import { WatchViBadge } from "../watch/WatchViBadge";
import { deriveWatchConsensus } from "./model";
import { removePhoneWatchRow } from "./PhoneWatchRowMenu";
import { usePhoneSparkline } from "./sparklineBook";

const SWIPE_REVEAL_WIDTH = 136;
const SWIPE_START_PX = 8;
const SWIPE_OPEN_SNAP_PX = 40;
const SWIPE_CLOSE_SNAP_PX = SWIPE_REVEAL_WIDTH - SWIPE_OPEN_SNAP_PX;
const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 8;
const EMPTY_SPARK: readonly number[] = [];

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
  readonly density: PhoneDensity;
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
  readonly onOpenTab: (tab: PhoneShellTab) => void;
  readonly onMoved: (row: WatchRowRef) => void;
  readonly onOpenMenu: (row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null) => void;
  readonly onPointerDragStart: (pointerId: number, clientY: number, row: WatchRowRef) => void;
}

function symbolSublabel(info: SymbolInfo | undefined): string | null {
  if (!info) return null;
  if (info.kind === "index") return KIND_LABEL.index;
  if (info.kind === "etf" || info.kind === "etn") return KIND_LABEL[info.kind];
  if (info.market) return MARKET_LABEL[info.market];
  return null;
}

function PhoneWatchRowFrame({
  list,
  listSymbols,
  code,
  groupId,
  index,
  rowHeight,
  density,
  activeSymbol,
  editing,
  canReorder,
  menuOpen,
  swipeOpen,
  onSwipeOpen,
  dropBefore,
  dragging,
  onOpenStock,
  onOpenTab,
  onMoved,
  onOpenMenu,
  onPointerDragStart,
}: PhoneWatchRowProps) {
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
  const sublabel = density !== "compact" && !unknown ? symbolSublabel(info) : null;

  const { quote, limited: bookLimited } = useWatchQuote(code);
  const capLimited = useWatchLeaseLimited(code);
  const limited = bookLimited || capLimited;
  const micro = useWatchMicro(code, !editing && !unknown);
  const spark = usePhoneSparkline(code, quote);
  const consensus = useMemo(() => deriveWatchConsensus(quote, micro), [quote, micro]);

  const isIndex = isIndexCode(code);
  const priceText = quote && Number.isFinite(quote.price) ? formatPrice(quote.price, isIndex) : null;
  const rateText = quote && Number.isFinite(quote.changeRate) ? formatPercent(quote.changeRate) : null;
  const rowDirection = quote && Number.isFinite(quote.change) ? direction(quote.change) : "flat";
  const isExpected = quote?.source === "expected";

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

    if (!swipeOpen && canReorder) {
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const timer = setTimeout(() => {
        holdRef.current = null;
        if (swipeRef.current && swipeRef.current.axis !== null) return;
        swipeRef.current = null;
        suppressClickRef.current = true;
        onPointerDragStart(pointerId, startY, row);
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
    onOpenStock(code, {
      context: {
        listSymbols,
        previewName: name,
        previewPrice: quote?.price,
        previewChangeRate: quote?.changeRate,
      },
    });
  };

  const openAlert = () => {
    onSwipeOpen(null);
    usePhoneShellStore.getState().setSymbol(code);
    onOpenTab("alerts");
  };

  const move = (step: -1 | 1) => {
    useWatchlistStore.getState().moveBy(list.id, row, step);
    onMoved(row);
  };

  const remove = () => removePhoneWatchRow(list, row, name, false);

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
    >
      <ViOnsetMark code={code} />
      {showSwipeActions && (
        <div className="phone-watch-swipe-actions">
          <button
            type="button"
            data-swipe-alert=""
            className="phone-watch-swipe-alert"
            aria-label={`${name} 알림 걸기`}
            onClick={openAlert}
          >
            <BellIcon size={16} />
            <span>알림</span>
          </button>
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
        className={`phone-watch-surface ${listRowFill(active)} ${editing ? "" : "touch-pan-y"}`}
      >
        <button
          ref={buttonRef}
          type="button"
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
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Delete Shift+F10"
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
            if (event.key === "Delete") {
              event.preventDefault();
              remove();
              return;
            }
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            if (event.ctrlKey || event.metaKey || event.shiftKey) return;
            const step = event.key === "ArrowUp" ? -1 : 1;
            if (event.altKey) {
              event.preventDefault();
              move(step);
            } else {
              event.preventDefault();
              focusNeighbor(event.currentTarget, step);
            }
          }}
        >
          <span className={`phone-watch-identity ${unknown ? "opacity-50" : ""}`}>
            <span className="phone-watch-title-line">
              <SymbolName id={nameId} name={name} code={code} />
              <WatchViBadge id={kviId} code={code} market="krx" />
              <WatchViBadge id={nviId} code={code} market="nxt" />
            </span>
            {sublabel !== null && <span className="phone-watch-sublabel">{sublabel}</span>}
          </span>
          {!editing && (
            unknown ? (
              <span id={unknownId} className="text-row-sub text-text-3">
                찾을 수 없음
              </span>
            ) : (
              <span className="phone-watch-metrics">
                <Sparkline
                  values={spark?.values ?? EMPTY_SPARK}
                  prevClose={spark?.prevClose}
                  direction={rowDirection}
                  width={44}
                  height={20}
                />
                <span className="phone-watch-price-col num">
                  <PriceText id={priceId}>
                    <span className={limited ? "text-text-2" : "text-text-price"}>
                      {priceText ?? <span aria-hidden="true">—</span>}
                      {isExpected && <span aria-hidden="true" title="예상체결가">*</span>}
                    </span>
                  </PriceText>
                  {rateText !== null ? (
                    <RateBadge id={rateId} cell="changeRate" direction={rowDirection}>
                      {rateText}
                    </RateBadge>
                  ) : (
                    <span id={rateId} className={`phone-watch-rate ${DIRECTION_TEXT.flat}`}>
                      <span aria-hidden="true">—</span>
                    </span>
                  )}
                </span>
                <ConsensusDots axes={consensus} />
              </span>
            )
          )}
        </button>
        {limited && !editing && (
          <span aria-hidden="true" title="실시간 아님" className="phone-watch-limited-dot" />
        )}
      </div>
      {editing && (
        <div className="phone-watch-edit-actions">
          <button
            type="button"
            className="icon-btn h-11 w-11"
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
            className="icon-btn h-11 w-11 cursor-grab touch-none active:cursor-grabbing"
            aria-label={`${name} 순서 끌기`}
            aria-keyshortcuts="ArrowUp ArrowDown"
            onPointerDown={(event) => {
              if (event.button > 0) return;
              event.preventDefault();
              onPointerDragStart(event.pointerId, event.clientY, row);
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              move(event.key === "ArrowUp" ? -1 : 1);
            }}
          >
            <GripIcon size={18} />
          </button>
        </div>
      )}
    </li>
  );
}

export const PhoneWatchRow = memo(PhoneWatchRowFrame);
