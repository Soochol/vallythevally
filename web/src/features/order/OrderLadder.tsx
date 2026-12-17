import { type ComponentProps, type CSSProperties, memo, type MutableRefObject, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatPrice } from "../../lib/format";
import { useStoreValue, type ValueStore } from "../../lib/valueStore";
import type { CallAuctionViewState } from "../../stores/callAuctionSession";
import type { ViViewState } from "../../stores/viSession";
import { ColHead } from "../ui/ColHead";
import { buildLadderRows, chipVisible, type LadderQuotes, type LadderRow, maxBookQuantity, repeatedPrices } from "../market-window/ladder";
import type { LadderBounds } from "../market-window/ladderMarket";
import { type DayPrices, ladderColumns, type LadderRowSlots, PriceLadder } from "../market-window/PriceLadder";
import { formatShares } from "../market-window/format";
import { ExpectedDockedPanel, ExpectedMiniPanelAnchor } from "../expected-history/ExpectedPanelView";
import { type ExpectedEndedControl, type ExpectedHeaderPanelControl, useExpectedPanel } from "../expected-history/useExpectedPanel";
import type { EndedSessionSnapshot } from "../expected-history/useExpectedSessionLatch";
import { ExpectedEndedChip, ExpectedEndedHeaderBar, ExpectedHeaderBar, type OrderExplorerControl } from "./ExpectedHeaderBar";
import { ReplayHeadTime, type ReplayHeadTimeView } from "../market-window/ReplayHead";
import { type BuyingPower, buyPreview, type BuyRatioPercent, groupKey, orderQuantityForPrice, type PriceGroup, type PriceKey, previewText } from "./orderRules";
import { SIDE_LABEL } from "../../lib/orderSide";
import { PENDING_CHIP_TEXT, PENDING_TEXT, REPLAY_LOCKED_TEXT } from "./statusText";
import { findCenterPriceIndex, LADDER_ROW_HEIGHT_PX, type RowRange, scrollTopToCenter, visibleRowRange } from "./priceRange";
import { OrderList, type OrderListItem } from "./OrderList";
import { useFilledGhosts } from "./useFilledGhosts";
import { departureOf, dropQuantityAt, dropText } from "./dragView";
import { resolveOrderCellAt } from "./nearestCell";
import type { OrderDrag } from "./useOrderDrag";
import { FillMark } from "../replay-fills/FillMark";
import { fillQuantityAt, type LadderFills } from "../replay-fills/rowFills";

export interface HoverCell {
  readonly side: OrderSide;
  readonly price: number;
  readonly rowKey: string;
}

export interface LadderActions {
  place(side: OrderSide, price: number): void;
  cancelOne(orderNo: string): void;
  cancelGroups(keys: readonly PriceKey[]): void;
}

export interface LadderScrollMemory {
  top: number | null;
  restore: boolean;
}

export const emptyScrollMemory = (): LadderScrollMemory => ({ top: null, restore: false });

export interface ExplorerSource {
  readonly prices: readonly number[];
  readonly quotes: LadderQuotes;
  readonly centerPrice: number | null;
}

interface Props {
  readonly windowId?: string;
  readonly sessionScope?: string;
  readonly lastPrice?: number | null;
  readonly lastPriceAt?: UnixSeconds | null;
  readonly rows: readonly LadderRow[];
  readonly previousClose: number | null;
  readonly groups: ReadonlyMap<string, PriceGroup>;
  readonly writable: boolean;
  readonly replayLocked?: boolean;
  readonly amendable?: boolean;
  readonly onReplayBlocked?: () => void;
  readonly replayTime?: ReplayHeadTimeView | null;
  readonly scrollMemory?: MutableRefObject<LadderScrollMemory>;
  readonly previewQuantity: number;
  readonly buyRatio?: BuyRatioPercent | null;
  readonly buying: BuyingPower | null;
  readonly hover: ValueStore<HoverCell | null>;
  readonly hoveredPrice?: ValueStore<number | null>;
  readonly actions: LadderActions;
  readonly averagePrice: number | null;
  readonly averageLabel?: string;
  readonly fills?: LadderFills | null;
  readonly dayPrices?: DayPrices | null;
  readonly limits?: LadderBounds | null;
  readonly limitRows?: boolean;
  readonly limitRowBounds?: LadderBounds | null;
  readonly divider: boolean;
  readonly rateShown: boolean;
  readonly rowHeightPx?: number;
  readonly explorerSource: ExplorerSource | null;
  readonly explorerUnavailable: boolean;
  readonly explorerTitle: string | undefined;
  readonly onToggleExplorer: () => void;
  readonly ladder: RefObject<HTMLDivElement | null>;
  readonly drag: OrderDrag;
  readonly rowSlots?: LadderRowSlots;
  readonly expectedPrice?: number | null;
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
}

type MenuState = { readonly x: number; readonly y: number; readonly group: PriceKey | null };

const SIDE_OF_SLOT: Readonly<Record<"left" | "right", OrderSide>> = { left: "sell", right: "buy" };

interface CellApi {
  readonly hover: ValueStore<HoverCell | null>;
  readonly hoveredPrice?: ValueStore<number | null>;
  readonly drag: OrderDrag;
  readonly actions: LadderActions;
  readonly openMenu: (menu: MenuState) => void;
  readonly onReplayBlocked?: () => void;
}

interface CellProps {
  readonly rowKey: string;
  readonly side: OrderSide;
  readonly price: number;
  readonly group: PriceGroup | undefined;
  readonly writable: boolean;
  readonly replayLocked: boolean;
  readonly previewQuantity: number;
  readonly buyRatio: BuyRatioPercent | null;
  readonly buying: BuyingPower | null;
  readonly fill: FillView | undefined;
  readonly fillQuantity: number;
  readonly fillNote: string | null;
  readonly api: CellApi;
}

const HEAD_COLUMNS = ladderColumns(true, true);

const SETTLE_MS = 600;

type FillView = { readonly kind: "partial" | "full"; readonly ratio: number };

function fillViewOf(group: PriceGroup, ghost: boolean): FillView | undefined {
  if (ghost) return { kind: "full", ratio: 1 };
  if (group.pending) return undefined;
  let total = 0;
  let open = 0;
  for (const order of group.orders) {
    total += order.quantity;
    open += order.openQuantity;
  }
  return total > open && total > 0 ? { kind: "partial", ratio: (total - open) / total } : undefined;
}

function useSettled(pending: PriceGroup["pending"], present: boolean): boolean {
  const [settled, setSettled] = useState(false);
  const wasSending = useRef(false);
  useEffect(() => {
    const accepted = wasSending.current && pending === undefined && present;
    wasSending.current = pending === "sending";
    if (!accepted) return;
    setSettled(true);
    const timer = setTimeout(() => setSettled(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [pending, present]);
  return settled;
}

type LadderHeadSlot =
  | { readonly kind: "expected"; readonly viState: ViViewState; readonly auctionState: CallAuctionViewState }
  | { readonly kind: "ended"; readonly ended: EndedSessionSnapshot }
  | { readonly kind: "columns"; readonly endedChip: EndedSessionSnapshot | null; readonly replayTime: ReplayHeadTimeView | null };

function resolveHeadSlot({
  replayTime,
  viState,
  auctionState,
  endedHold,
  endedChip,
}: {
  readonly replayTime: ReplayHeadTimeView | null;
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
  readonly endedHold: EndedSessionSnapshot | null;
  readonly endedChip: EndedSessionSnapshot | null;
}): LadderHeadSlot {
  if (replayTime !== null) return { kind: "columns", endedChip: null, replayTime };
  if (viState.kind === "active" || auctionState.kind === "active") return { kind: "expected", viState, auctionState };
  if (endedHold !== null) return { kind: "ended", ended: endedHold };
  return { kind: "columns", endedChip, replayTime: null };
}

const LadderHead = memo(function LadderHead({
  explorerOn,
  explorerUnavailable,
  explorerTitle,
  onToggleExplorer,
  endedChip,
  endedExpanded,
  onToggleEnded,
  replayTime,
}: OrderExplorerControl & {
  readonly replayTime: ReplayHeadTimeView | null;
  readonly endedChip: EndedSessionSnapshot | null;
  readonly endedExpanded: boolean;
  readonly onToggleEnded: () => void;
}) {
  return (
    <ColHead className="od-colhead" role="row" data-testid="order-colhead" style={{ gridTemplateColumns: HEAD_COLUMNS }}>
      <span role="columnheader" data-short="매도"><i>매도주문</i></span>
      <span role="columnheader" data-short="잔량"><i>매도잔량</i></span>
      {replayTime !== null ? (
        <ReplayHeadTime {...replayTime} />
      ) : endedChip !== null ? (
        <div className="od-colhead-center">
          <button type="button" className="od-colhead-explorer" data-testid="order-explorer" aria-pressed={explorerOn} disabled={explorerUnavailable} title={explorerTitle} data-short="전체" onClick={onToggleExplorer}><i>전체호가</i></button>
          <ExpectedEndedChip ended={endedChip} expanded={endedExpanded} onToggle={onToggleEnded} />
        </div>
      ) : (
        <button type="button" className="od-colhead-explorer" data-testid="order-explorer" aria-pressed={explorerOn} disabled={explorerUnavailable} title={explorerTitle} onClick={onToggleExplorer}>전체호가</button>
      )}
      <span role="columnheader" data-short="잔량"><i>매수잔량</i></span>
      <span role="columnheader" data-short="매수"><i>매수주문</i></span>
    </ColHead>
  );
});

function OrderLadderHead({
  slot,
  previousClose,
  explorer,
  panelControl,
  endedControl,
}: {
  readonly slot: LadderHeadSlot;
  readonly previousClose: number | null;
  readonly explorer: OrderExplorerControl;
  readonly panelControl?: ExpectedHeaderPanelControl;
  readonly endedControl: ExpectedEndedControl;
}) {
  switch (slot.kind) {
    case "expected":
      return (
        <ExpectedHeaderBar
          viState={slot.viState}
          auctionState={slot.auctionState}
          previousClose={previousClose}
          panelControl={panelControl}
          variant="order"
          explorerOn={explorer.explorerOn}
          explorerUnavailable={explorer.explorerUnavailable}
          explorerTitle={explorer.explorerTitle}
          onToggleExplorer={explorer.onToggleExplorer}
        />
      );
    case "ended":
      return (
        <ExpectedEndedHeaderBar
          ended={slot.ended}
          control={endedControl}
          variant="order"
          explorerOn={explorer.explorerOn}
          explorerUnavailable={explorer.explorerUnavailable}
          explorerTitle={explorer.explorerTitle}
          onToggleExplorer={explorer.onToggleExplorer}
        />
      );
    case "columns":
      return (
        <LadderHead
          explorerOn={explorer.explorerOn}
          explorerUnavailable={explorer.explorerUnavailable}
          explorerTitle={explorer.explorerTitle}
          onToggleExplorer={explorer.onToggleExplorer}
          endedChip={slot.endedChip}
          endedExpanded={endedControl.expanded}
          onToggleEnded={endedControl.onToggle}
          replayTime={slot.replayTime}
        />
      );
    default: {
      const _exhaustive: never = slot;
      return _exhaustive;
    }
  }
}

const NOOP = (): void => undefined;

export function OrderReplayHead({ replayTime }: { readonly replayTime: ReplayHeadTimeView }) {
  return <LadderHead explorerOn={false} explorerUnavailable explorerTitle={undefined} onToggleExplorer={NOOP} endedChip={null} endedExpanded={false} onToggleEnded={NOOP} replayTime={replayTime} />;
}

const EMPTY_GROUPS: ReadonlyMap<string, PriceGroup> = new Map();

const centerRowOffset = (element: HTMLElement, fallbackToBid: boolean): number | null => {
  const row = element.querySelector<HTMLElement>(".mw-lr[data-current]") ?? (fallbackToBid ? element.querySelector<HTMLElement>('.mw-lr[data-side="bid"]') : null);
  if (row === null) return null;
  const head = element.querySelector<HTMLElement>(".od-colhead")?.offsetHeight ?? 0;
  const rowCenter = row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop + row.offsetHeight / 2;
  return Math.max(0, rowCenter - head - (element.clientHeight - head) / 2);
};

const CHIP_TITLE = "끌어서 정정 · 밖에 놓으면 취소 · 우클릭 목록";

function openChipMenuAt(element: HTMLButtonElement, group: PriceGroup, openMenu: (state: MenuState) => void): void {
  const rect = element.getBoundingClientRect();
  openMenu({ x: rect.left + rect.width / 2, y: rect.bottom, group });
}

const OrderCell = memo(function OrderCell({ rowKey, side, price, group, writable, replayLocked, previewQuantity, buyRatio, buying, fill, fillQuantity, fillNote, api }: CellProps) {
  const settled = useSettled(group?.pending, group !== undefined);
  const canEdit = writable && !replayLocked;
  const hovered = useStoreValue(api.hover, (cell) => cell !== null && cell.side === side && cell.rowKey === rowKey);
  const dropping = useStoreValue(api.drag.views, (view) => dropQuantityAt(view, side, price, rowKey));
  const dropLabel = dropping === null ? null : dropText(api.drag.views.get()!.source, group?.quantity ?? null, dropping);
  const departure = useStoreValue(api.drag.views, (view) => (group === undefined ? null : departureOf(view?.source, side, price, group.quantity)));
  const cellQuantity = orderQuantityForPrice(side, price, previewQuantity, buying, buyRatio);
  const buyRatioZero = side === "buy" && buyRatio !== null && buying !== null && cellQuantity === 0;
  const showsPreview = hovered && canEdit && group === undefined && (cellQuantity > 0 || buyRatioZero);
  const previewTone = showsPreview && side === "buy"
    ? (buyRatioZero ? "over" : buyPreview(price, cellQuantity, buying))
    : null;
  return (
    <div
      className="od-cell"
      data-order-cell=""
      data-side={side}
      data-price={price}
      data-row-key={rowKey}
      data-disabled={canEdit ? undefined : ""}
      data-target={dropping === null ? undefined : ""}
      title={replayLocked ? REPLAY_LOCKED_TEXT : undefined}
      onPointerEnter={() => {
        api.hover.set({ side, price, rowKey });
        api.hoveredPrice?.set(price);
      }}
      onPointerLeave={(event) => {
        const current = api.hover.get();
        if (current !== null && current.side === side && current.rowKey === rowKey) api.hover.set(null);
        if (api.hoveredPrice?.get() !== price) return;
        const related = event.relatedTarget;
        if (!related || !(related instanceof Node) || !event.currentTarget.closest(".mw-lr, .mw-limit")?.contains(related)) {
          api.hoveredPrice.set(null);
        }
      }}
    >
      {group
        ? <button type="button" className="od-chip" data-testid="order-chip" data-side={side} data-price={price} data-disabled={canEdit ? undefined : ""} data-departing={departure === null ? undefined : ""} data-failed={group.failed ? "" : undefined} data-pending={group.pending} data-settled={settled ? "" : undefined} data-fill={fill?.kind} style={fill ? { "--fill-ratio": fill.ratio } as CSSProperties : undefined}
            title={replayLocked ? REPLAY_LOCKED_TEXT : CHIP_TITLE}
            aria-label={`${SIDE_LABEL[side]} ${formatPrice(price, false)}원 ${formatShares(group.quantity)} 주문${group.pending ? ` ${PENDING_TEXT[group.pending]}` : ""}`}
            onPointerDown={(e) => {
              if (group.pending || !writable) return;
              if (replayLocked) {
                if (e.button === 0) api.onReplayBlocked?.();
                return;
              }
              api.drag.begin({ source: { kind: "chip", group }, origin: null }, e);
            }}
            onClick={(e) => {
              if (e.detail !== 0 || group.pending) return;
              e.stopPropagation();
              openChipMenuAt(e.currentTarget, group, api.openMenu);
            }}
            onKeyDown={(e) => {
              if (group.pending) return;
              if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
              e.preventDefault();
              e.stopPropagation();
              openChipMenuAt(e.currentTarget, group, api.openMenu);
            }}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!group.pending) api.openMenu({ x: e.clientX, y: e.clientY, group }); }}>
            {group.quantity.toLocaleString("ko-KR")}{typeof departure === "number" && ` → ${departure.toLocaleString("ko-KR")}`}{group.pending && <span className="od-chip-state"> {PENDING_CHIP_TEXT[group.pending]}</span>}{settled && <span className="od-chip-check" aria-hidden="true">✓</span>}
          </button>
        : showsPreview
          ? <span className="od-preview" data-testid="order-preview" data-over={previewTone === "over" ? "" : undefined} data-margin={previewTone === "margin" ? "" : undefined}>{previewText(side, cellQuantity)}</span>
          : fillQuantity > 0 && <FillMark side={side} price={price} quantity={fillQuantity} note={fillNote} />}
      {dropLabel !== null && <span className="od-drop" data-testid="order-drop" aria-hidden="true">{dropLabel}</span>}
    </div>
  );
});

export function OrderLadder({ windowId = "order", sessionScope = "order", lastPrice = null, lastPriceAt = null, rows, previousClose, groups, writable, replayLocked = false, amendable = true, onReplayBlocked, replayTime = null, scrollMemory, previewQuantity, buyRatio = null, buying, hover, hoveredPrice, actions, averagePrice, averageLabel = "평단가", fills = null, dayPrices = null, limits = null, limitRows = false, limitRowBounds = null, divider, rateShown, rowHeightPx = LADDER_ROW_HEIGHT_PX, explorerSource, explorerUnavailable, explorerTitle, onToggleExplorer, ladder, drag, rowSlots, expectedPrice, viState, auctionState }: Props) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const dragging = useStoreValue(drag.views, (view) => view !== null);
  const canEdit = writable && !replayLocked;
  const api = useMemo<CellApi>(() => ({ hover, hoveredPrice, drag, actions, openMenu: setMenu, onReplayBlocked }), [hover, hoveredPrice, drag, actions, onReplayBlocked]);
  const handleRowEnter = useCallback((price: number) => {
    hoveredPrice?.set(price);
  }, [hoveredPrice]);
  const handleRowLeave = useCallback((price: number) => {
    if (hoveredPrice?.get() === price) hoveredPrice.set(null);
  }, [hoveredPrice]);
  useEffect(() => () => {
    hover.set(null);
    hoveredPrice?.set(null);
  }, [hover, hoveredPrice]);

  const exploring = explorerSource !== null;
  const [range, setRange] = useState<RowRange>({ start: 0, end: 0 });
  const rowCount = exploring ? explorerSource.prices.length : rows.length;
  const centerIndex = !exploring || explorerSource.centerPrice === null ? -1 : findCenterPriceIndex(explorerSource.prices, explorerSource.centerPrice);

  const measureRange = useCallback(() => {
    const element = ladder.current;
    if (!element) return;
    const next = visibleRowRange(element.scrollTop, element.clientHeight, rowCount, rowHeightPx);
    setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, [rowCount, rowHeightPx]);

  useLayoutEffect(() => {
    if (!exploring) return;
    measureRange();
    const element = ladder.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureRange);
    observer.observe(element);
    return () => observer.disconnect();
  }, [exploring, measureRange]);

  useLayoutEffect(() => {
    const element = ladder.current;
    if (!exploring || !element || centerIndex < 0) return;
    element.scrollTop = scrollTopToCenter(centerIndex, element.clientHeight, rowHeightPx);
    measureRange();
  }, [exploring, rowHeightPx]);

  useLayoutEffect(() => { drag.remeasure(); }, [drag, exploring, range.start, range.end, rowHeightPx]);

  const hasCurrent = !exploring && rows.some((row) => row.current);
  const hasPricedRows = !exploring && rows.some((row) => row.price !== null);
  const placed = useRef<number | null>(null);
  const restoredScroll = useRef(scrollMemory !== undefined && scrollMemory.current.restore ? scrollMemory.current.top : null);
  const wasExploring = useRef(exploring);
  const centerCurrentRow = useCallback((fallbackToBid: boolean) => {
    const element = ladder.current;
    if (!element) return;
    const top = centerRowOffset(element, fallbackToBid);
    if (top === null) {
      if (fallbackToBid) placed.current = element.scrollTop;
      return;
    }
    element.scrollTop = top;
    placed.current = element.scrollTop;
    if (scrollMemory) scrollMemory.current.top = element.scrollTop;
  }, [ladder, scrollMemory]);

  const wasReplayLocked = useRef(replayLocked);
  useLayoutEffect(() => {
    const ended = wasReplayLocked.current && !replayLocked;
    wasReplayLocked.current = replayLocked;
    const element = ladder.current;
    const memory = scrollMemory?.current;
    if (!ended || exploring || element === null || memory === undefined || memory.top === null) return;
    element.scrollTop = memory.top;
    placed.current = element.scrollTop;
    memory.restore = false;
  }, [replayLocked]);

  useLayoutEffect(() => {
    const element = ladder.current;
    const remembered = restoredScroll.current;
    if (element === null || remembered === null || exploring || !hasPricedRows) return;
    restoredScroll.current = null;
    element.scrollTop = remembered;
    placed.current = element.scrollTop;
    if (scrollMemory && !replayLocked) scrollMemory.current.restore = false;
  }, [ladder, exploring, hasPricedRows]);

  useLayoutEffect(() => {
    const element = ladder.current;
    if (exploring || !element || !hasPricedRows || placed.current !== null || element.scrollHeight <= element.clientHeight) return;
    centerCurrentRow(!hasCurrent);
  }, [exploring, hasCurrent, hasPricedRows, centerCurrentRow, ladder]);

  useLayoutEffect(() => {
    const turnedOff = wasExploring.current && !exploring;
    wasExploring.current = exploring;
    if (turnedOff) centerCurrentRow(true);
  }, [exploring, centerCurrentRow]);

  const onLadderScroll = () => {
    if (placed.current === null || ladder.current?.scrollTop !== placed.current) placed.current = -1;
    if (exploring) measureRange();
    else if (scrollMemory && ladder.current) scrollMemory.current.top = ladder.current.scrollTop;
  };

  const filledGhosts = useFilledGhosts(groups);
  const shownGroups = replayLocked ? EMPTY_GROUPS : groups;
  const repeated = exploring ? null : repeatedPrices(rows);
  const cell = (slot: "left" | "right") => (row: LadderRow): ReactNode => {
    const side = SIDE_OF_SLOT[slot];
    if (row.price === null) return <div className="od-cell" data-empty="" data-side={side} />;
    const key = groupKey(side, row.price);
    const live = chipVisible(side, row, repeated) ? shownGroups.get(key) : undefined;
    const ghost = !replayLocked && live === undefined && chipVisible(side, row, repeated) ? filledGhosts.get(key) : undefined;
    const group = live ?? ghost;
    const fill = group === undefined ? undefined : fillViewOf(group, ghost !== undefined);
    return <OrderCell rowKey={row.key} side={side} price={row.price} group={group} writable={writable} replayLocked={replayLocked} previewQuantity={previewQuantity} buyRatio={buyRatio} buying={buying} fill={fill} fillQuantity={fillQuantityAt(fills, side, row, repeated)} fillNote={fills?.note ?? null} api={api} />;
  };
  const slots = { left: cell("left"), right: cell("right") };

  const all = [...shownGroups.values()].filter((group) => !group.pending || group.pending === "sending");
  const disabledTitle = replayLocked ? REPLAY_LOCKED_TEXT : undefined;
  const blockedDrag = writable && replayLocked ? onReplayBlocked : undefined;
  const orderMenu = (state: MenuState): Pick<ComponentProps<typeof OrderList>, "head" | "items" | "footer"> => {
    const { group } = state;
    if (group) {
      const keys = [group];
      const orders = shownGroups.get(groupKey(group.side, group.price))?.orders ?? [];
      const quantity = orders.reduce((sum, order) => sum + order.openQuantity, 0);
      return {
        head: {
          title: <><span className="od-list-side" data-side={group.side}>{SIDE_LABEL[group.side]}</span> {formatPrice(group.price, false)}원</>,
          aside: `${orders.length}건 · ${quantity.toLocaleString("ko-KR")}주`,
        },
        items: orders.map((order): OrderListItem => ({ kind: "order", label: `${order.credit ? "신용 " : ""}${order.openQuantity.toLocaleString("ko-KR")}`, order, disabled: !canEdit, title: disabledTitle, onBlockedDrag: blockedDrag, onSelect: () => actions.cancelOne(order.orderNo) })),
        footer: { hint: amendable && canEdit ? "끌면 가격 정정" : undefined, label: "이 가격 모두 취소", disabled: !canEdit || orders.length === 0, title: disabledTitle, onSelect: () => actions.cancelGroups(keys) },
      };
    }
    const side = (s: OrderSide) => all.filter((g) => g.side === s);
    const entry = (prefix: string, targets: readonly PriceGroup[], tone?: OrderSide): OrderListItem => ({ kind: "action", label: tone === undefined ? `${prefix} 모두 취소` : <><span className="od-list-side" data-side={tone}>{prefix}</span> 모두 취소</>, meta: `${targets.reduce((sum, target) => sum + target.orders.length, 0)}건`, disabled: !canEdit || targets.length === 0, title: disabledTitle, onSelect: () => actions.cancelGroups(targets) });
    return { head: { title: "미체결 모두 취소" }, items: [entry("매수", side("buy"), "buy"), entry("매도", side("sell"), "sell"), entry("전체", all)] };
  };

  const shown = exploring
    ? buildLadderRows(
        explorerSource.prices.slice(range.start, range.end),
        explorerSource.quotes,
        false,
        maxBookQuantity(explorerSource.quotes),
      )
    : rows;
  const ladderView = <PriceLadder rows={shown} previousClose={previousClose} rateShown={rateShown} slots={slots} rowSlots={exploring ? undefined : rowSlots} mark={{ price: averagePrice, label: averageLabel }} dayPrices={dayPrices} limits={limits} limitRows={limitRows && !exploring} limitRowBounds={limitRowBounds} expectedPrice={expectedPrice} firstBidIndex={exploring ? Math.max(0, (centerIndex < 0 ? rowCount : centerIndex) - range.start) : undefined} onRowPointerEnter={hoveredPrice ? handleRowEnter : undefined} onRowPointerLeave={hoveredPrice ? handleRowLeave : undefined} />;

  const explorerControl: OrderExplorerControl = { explorerOn: exploring, explorerUnavailable, explorerTitle, onToggleExplorer };
  const expectedPanel = useExpectedPanel({
    windowId,
    scopeKey: sessionScope,
    viState,
    auctionState,
    containerRef: ladder,
    rows,
    rowHeightPx,
    headSelector: ".od-colhead",
    enabled: replayTime === null && !exploring,
    lastPrice,
    lastPriceAt,
    previousClose,
  });
  const headSlot = resolveHeadSlot({
    replayTime,
    viState,
    auctionState,
    endedHold: expectedPanel.latch.phase === "ended_hold" ? expectedPanel.latch.ended : null,
    endedChip: expectedPanel.latch.phase === "ended_chip" ? expectedPanel.latch.ended : null,
  });

  return (
    <div ref={ladder} className="od-ladder" data-testid="order-ladder" data-explorer={exploring ? "" : undefined} data-dragging={dragging ? "" : undefined} data-divider={divider ? "" : undefined}
      onScroll={onLadderScroll}
      onPointerLeave={() => {
        hover.set(null);
        hoveredPrice?.set(null);
      }}
      onDoubleClick={(e) => {
        if (!writable || !ladder.current) return;
        const resolved = resolveOrderCellAt(ladder.current, e.clientX, e.clientY, e.target);
        if (resolved === null) return;
        if (replayLocked) {
          onReplayBlocked?.();
          return;
        }
        actions.place(resolved.side, resolved.price);
      }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, group: null }); }}>
      <OrderLadderHead slot={headSlot} previousClose={previousClose} explorer={explorerControl} panelControl={expectedPanel.headerControl} endedControl={expectedPanel.endedControl} />
      {!exploring && (
        <ExpectedMiniPanelAnchor
          view={expectedPanel.view}
          previousClose={previousClose}
          inset="order"
          onClose={expectedPanel.onClosePanel}
        />
      )}
      {exploring
        ? <div className="od-explorer-rows" data-testid="order-explorer-rows" style={{ paddingTop: range.start * rowHeightPx, paddingBottom: (rowCount - range.end) * rowHeightPx }}>{ladderView}</div>
        : (
          <div className="xh-stage">
            {ladderView}
            <ExpectedDockedPanel
              view={expectedPanel.view}
              previousClose={previousClose}
              onClose={expectedPanel.onClosePanel}
            />
          </div>
        )}
      {menu && <OrderList label={menu.group ? "주문 목록" : "주문 취소"} root={ladder} point={{ x: menu.x, y: menu.y }} drag={drag} {...orderMenu(menu)} onClose={() => setMenu(null)} />}
    </div>
  );
}
