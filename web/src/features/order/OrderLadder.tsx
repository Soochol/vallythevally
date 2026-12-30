import { type CSSProperties, memo, type PointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatPrice } from "../../lib/format";
import { createValueStore, useStoreValue, type ValueStore } from "../../lib/valueStore";
import type { CallAuctionViewState } from "../../stores/callAuctionSession";
import type { ViViewState } from "../../stores/viSession";
import { ColHead } from "../ui/ColHead";
import { chipVisible, type LadderRow, repeatedPrices } from "../market-window/ladder";
import type { LadderBounds } from "../market-window/ladderMarket";
import { type DayPrices, type LadderRowSlots, PriceLadder, type PriceMenuOpener } from "../market-window/PriceLadder";
import { useLadderCenterScroll } from "../market-window/useLadderCenterScroll";
import { formatShares } from "../market-window/format";
import { ExpectedDockedPanel, ExpectedMiniPanelAnchor } from "../expected-history/ExpectedPanelView";
import { type ExpectedEndedControl, type ExpectedHeaderPanelControl, useExpectedPanel } from "../expected-history/useExpectedPanel";
import type { EndedSessionSnapshot } from "../expected-history/useExpectedSessionLatch";
import { ExpectedEndedChip, ExpectedEndedHeaderBar, ExpectedHeaderBar } from "./ExpectedHeaderBar";
import { type CheckPricedOrder, type PreviewTone, previewTone as previewToneOf } from "./orderCheck";
import { type BuyingPower, type BuyRatioPercent, groupKey, orderQuantityForPrice, type PriceGroup, type PriceKey, stopGroupOf } from "./orderRules";
import { SIDE_LABEL } from "../../lib/orderSide";
import { PENDING_CHIP_TEXT, PENDING_TEXT, REPLAY_LOCKED_TEXT, REPLAY_ORDER_TITLE } from "./statusText";
import { LADDER_ROW_HEIGHT_PX } from "./priceRange";
import { ChipMenu } from "./ChipMenu";
import type { Rect } from "../../ui/position";
import { stopWord } from "./priceReach";
import { useFilledGhosts } from "./useFilledGhosts";
import { departureOf, dropQuantityAt, dropText, isBlockedForStop, isStopDeparting } from "./dragView";
import { cellFromElement, resolveOrderCellAt } from "./nearestCell";
import type { OrderDrag } from "./useOrderDrag";
import { FillMark } from "../replay-fills/FillMark";
import { fillAt, type FillCell, type LadderFills } from "../replay-fills/rowFills";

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

interface Props {
  readonly windowId?: string;
  readonly sessionScope?: string;
  readonly lastPrice?: number | null;
  readonly lastPriceAt?: UnixSeconds | null;
  readonly rows: readonly LadderRow[];
  readonly previousClose: number | null;
  readonly groups: ReadonlyMap<string, PriceGroup>;
  readonly stops?: ReadonlyMap<string, PriceGroup>;
  readonly replayGroups?: ReadonlyMap<string, PriceGroup> | null;
  readonly replayGhosts?: ReadonlyMap<string, PriceGroup> | null;
  readonly writable: boolean;
  readonly replayLocked?: boolean;
  readonly onReplayBlocked?: () => void;
  readonly replaying?: boolean;
  readonly previewQuantity: number;
  readonly buyRatio?: BuyRatioPercent | null;
  readonly buying: BuyingPower | null;
  readonly checkPriced: CheckPricedOrder | null;
  readonly hover: ValueStore<HoverCell | null>;
  readonly hoveredPrice?: ValueStore<number | null>;
  readonly actions: LadderActions;
  readonly averagePrice: number | null;
  readonly averageLabel?: string;
  readonly fills?: LadderFills | null;
  readonly dayPrices?: DayPrices | null;
  readonly limits?: LadderBounds | null;
  readonly divider: boolean;
  readonly rateShown: boolean;
  readonly rowHeightPx?: number;
  readonly ladder: RefObject<HTMLDivElement | null>;
  readonly drag: OrderDrag;
  readonly rowSlots?: LadderRowSlots;
  readonly expectedPrice?: number | null;
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
  readonly onPriceClick?: (price: number) => void;
  readonly onPriceMenu?: PriceMenuOpener;
  readonly alertPrices?: ReadonlySet<number>;
  readonly onStopNear?: (near: boolean) => void;
}

type MenuState = { readonly anchor: Rect; readonly group: PriceKey };

type MarkedOrders = ReadonlySet<string> | null;

const SIDE_OF_SLOT: Readonly<Record<"left" | "right", OrderSide>> = { left: "sell", right: "buy" };

interface CellApi {
  readonly hover: ValueStore<HoverCell | null>;
  readonly hoveredPrice?: ValueStore<number | null>;
  readonly drag: OrderDrag;
  readonly actions: LadderActions;
  readonly openMenu: (menu: MenuState) => void;
  readonly onReplayBlocked?: () => void;
  readonly onStopNear?: (near: boolean) => void;
  readonly marked: ValueStore<MarkedOrders>;
  readonly lastPreview: RefObject<PreviewSpot | null>;
  readonly rowOfPrice: RefObject<ReadonlyMap<number, number>>;
  readonly pointer: RefObject<PointerSpot | null>;
}

interface PointerSpot {
  readonly x: number;
  readonly y: number;
  readonly movedByUser: boolean;
}

interface CellProps {
  readonly rowKey: string;
  readonly side: OrderSide;
  readonly price: number;
  readonly group: PriceGroup | undefined;
  readonly stop: PriceGroup | undefined;
  readonly writable: boolean;
  readonly replayLocked: boolean;
  readonly previewQuantity: number;
  readonly buyRatio: BuyRatioPercent | null;
  readonly buying: BuyingPower | null;
  readonly checkPriced: CheckPricedOrder | null;
  readonly fill: FillView | undefined;
  readonly fillCell: FillCell | null;
  readonly fillNote: string | null;
  readonly api: CellApi;
}

const SETTLE_MS = 600;

interface PreviewSpot {
  readonly side: OrderSide;
  readonly row: number;
  readonly leftAt: number;
}

const SLIDE_WITHIN_MS = 120;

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
  | { readonly kind: "none" }
  | { readonly kind: "expected"; readonly viState: ViViewState; readonly auctionState: CallAuctionViewState }
  | { readonly kind: "ended"; readonly ended: EndedSessionSnapshot }
  | { readonly kind: "chip"; readonly endedChip: EndedSessionSnapshot };

function resolveHeadSlot({
  replaying,
  viState,
  auctionState,
  endedHold,
  endedChip,
}: {
  readonly replaying: boolean;
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
  readonly endedHold: EndedSessionSnapshot | null;
  readonly endedChip: EndedSessionSnapshot | null;
}): LadderHeadSlot {
  if (replaying) return { kind: "none" };
  if (viState.kind === "active" || auctionState.kind === "active") return { kind: "expected", viState, auctionState };
  if (endedHold !== null) return { kind: "ended", ended: endedHold };
  if (endedChip !== null) return { kind: "chip", endedChip };
  return { kind: "none" };
}

function OrderLadderHead({
  slot,
  previousClose,
  panelControl,
  endedControl,
}: {
  readonly slot: LadderHeadSlot;
  readonly previousClose: number | null;
  readonly panelControl?: ExpectedHeaderPanelControl;
  readonly endedControl: ExpectedEndedControl;
}) {
  switch (slot.kind) {
    case "none":
      return null;
    case "expected":
      return (
        <ExpectedHeaderBar
          viState={slot.viState}
          auctionState={slot.auctionState}
          previousClose={previousClose}
          panelControl={panelControl}
          variant="order"
        />
      );
    case "ended":
      return (
        <ExpectedEndedHeaderBar
          ended={slot.ended}
          control={endedControl}
          variant="order"
        />
      );
    case "chip":
      return (
        <ColHead className="od-colhead" data-testid="order-colhead">
          <ExpectedEndedChip ended={slot.endedChip} expanded={endedControl.expanded} onToggle={endedControl.onToggle} />
        </ColHead>
      );
    default: {
      const _exhaustive: never = slot;
      return _exhaustive;
    }
  }
}

const EMPTY_GROUPS: ReadonlyMap<string, PriceGroup> = new Map();

const CHIP_TITLE = "끌어서 정정 · 밖에 놓으면 취소 · 우클릭 목록";
const STOP_CHIP_TITLE = "발동 대기 · 끌어서 정정 · 밖에 놓으면 취소 · 눌러서 취소 메뉴";

const openChipMenu = (chip: HTMLElement, group: PriceGroup, openMenu: (state: MenuState) => void): void => openMenu({ anchor: chip.getBoundingClientRect(), group });

const markedQuantityOf = (group: PriceGroup | undefined, marked: MarkedOrders): number =>
  group === undefined || marked === null ? 0 : group.orders.reduce((sum, order) => (marked.has(order.orderNo) ? sum + order.openQuantity : sum), 0);

const cancelPreviewOf = (group: PriceGroup | undefined, leaving: number): "part" | "whole" | undefined =>
  group === undefined || leaving === 0 ? undefined : leaving < group.quantity ? "part" : "whole";

function OrderPreview({ side, price, quantity, tone, api }: { readonly side: OrderSide; readonly price: number; readonly quantity: number; readonly tone: PreviewTone | null; readonly api: CellApi }) {
  const node = useRef<HTMLSpanElement>(null);
  const { lastPreview, rowOfPrice, pointer } = api;
  useLayoutEffect(() => {
    const shown = node.current;
    const row = rowOfPrice.current.get(price);
    if (shown === null || row === undefined) return;
    const from = lastPreview.current;
    if (from !== null && pointer.current?.movedByUser !== false && from.side === side && performance.now() - from.leftAt < SLIDE_WITHIN_MS) shown.style.setProperty("--slide-rows", String(from.row - row));
    return () => { lastPreview.current = { side, row, leftAt: performance.now() }; };
  }, [side, price, lastPreview, rowOfPrice, pointer]);
  const shares = quantity.toLocaleString("ko-KR");
  return (
    <span ref={node} className="od-preview" data-private="omit" data-testid="order-preview" data-long={shares.length > 4 ? "" : undefined} data-over={tone === "over" ? "" : undefined} data-margin={tone === "margin" ? "" : undefined}>
      <i>{SIDE_LABEL[side]}</i> <b>{shares}</b>
    </span>
  );
}

function cellPreviewTone(checkPriced: CheckPricedOrder | null, side: OrderSide, price: number, quantity: number): PreviewTone | null {
  if (checkPriced === null) return null;
  const check = checkPriced({ side, orderType: "limit", price, quantity });
  return side === "buy" || check.block?.kind === "nxt_not_traded" ? previewToneOf(check) : null;
}

function StopChip({ side, price, stop, canEdit, api }: { readonly side: OrderSide; readonly price: number; readonly stop: PriceGroup; readonly canEdit: boolean; readonly api: CellApi }) {
  const departing = useStoreValue(api.drag.views, (view) => isStopDeparting(view, side, price));
  const leaving = useStoreValue(api.marked, (marked) => markedQuantityOf(stop, marked));
  const canceling = cancelPreviewOf(stop, leaving);
  const { onStopNear } = api;
  useEffect(() => () => onStopNear?.(false), [onStopNear]);
  return (
    <button type="button" className="od-chip" data-private="omit" data-testid="order-stop-chip" data-stop="" data-cancel={canceling} data-side={side} data-price={price} data-departing={departing ? "" : undefined} data-failed={stop.failed ? "" : undefined} data-pending={stop.pending}
      title={STOP_CHIP_TITLE}
      aria-label={`${SIDE_LABEL[side]} ${stopWord(side)} ${formatPrice(price, false)}원 ${formatShares(stop.quantity)} 주문${stop.pending ? ` ${PENDING_TEXT[stop.pending]}` : ""}`}
      aria-haspopup="menu"
      onClick={(e) => {
        e.stopPropagation();
        if (stop.pending) return;
        openChipMenu(e.currentTarget, stop, api.openMenu);
      }}
      onPointerEnter={() => onStopNear?.(true)}
      onPointerLeave={() => onStopNear?.(false)}
      onPointerDown={(e) => {
        if (!stop.pending && canEdit) api.drag.begin({ source: { kind: "chip", group: stop }, origin: null }, e);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!stop.pending) openChipMenu(e.currentTarget, stop, api.openMenu); }}>
      {(canceling === "part" ? stop.quantity - leaving : stop.quantity).toLocaleString("ko-KR")}{stop.pending && <span className="od-chip-state"> {PENDING_CHIP_TEXT[stop.pending]}</span>}
    </button>
  );
}

const OrderCell = memo(function OrderCell({ rowKey, side, price, group, stop, writable, replayLocked, previewQuantity, buyRatio, buying, checkPriced, fill, fillCell, fillNote, api }: CellProps) {
  const settled = useSettled(group?.pending, group !== undefined);
  const canEdit = writable && !replayLocked;
  const hovered = useStoreValue(api.hover, (cell) => cell !== null && cell.side === side && cell.rowKey === rowKey);
  const dropping = useStoreValue(api.drag.views, (view) => dropQuantityAt(view, side, price, rowKey));
  const dropLabel = dropping === null ? null : dropText(api.drag.views.get()!.source, (stopGroupOf(api.drag.views.get()!.source) === null ? group : stop)?.quantity ?? null, dropping);
  const stopBlocked = useStoreValue(api.drag.views, (view) => isBlockedForStop(view, side, price));
  const leaving = useStoreValue(api.marked, (marked) => markedQuantityOf(group, marked));
  const canceling = cancelPreviewOf(group, leaving);
  const departure = useStoreValue(api.drag.views, (view) => (group === undefined ? null : departureOf(view?.source, side, price, group.quantity)));
  const cellQuantity = orderQuantityForPrice(side, price, previewQuantity, buying, buyRatio);
  const buyRatioZero = side === "buy" && buyRatio !== null && buying !== null && cellQuantity === 0;
  const showsPreview = hovered && canEdit && group === undefined && stop === undefined && (cellQuantity > 0 || buyRatioZero);
  const previewTone = !showsPreview ? null : buyRatioZero ? "over" : cellPreviewTone(checkPriced, side, price, cellQuantity);
  return (
    <div
      className="od-cell"
      data-order-cell=""
      data-side={side}
      data-price={price}
      data-row-key={rowKey}
      data-disabled={canEdit ? undefined : ""}
      data-hovered={hovered ? "" : undefined}
      data-target={dropping === null ? undefined : ""}
      data-stop-blocked={stopBlocked ? "" : undefined}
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
        if (!related || !(related instanceof Node) || !event.currentTarget.closest(".mw-lr")?.contains(related)) {
          api.hoveredPrice.set(null);
        }
      }}
    >
      {group
        ? <button type="button" className="od-chip" data-private="omit" data-testid="order-chip" data-side={side} data-price={price} data-compact={group.quantity >= 100_000 ? "" : undefined} data-disabled={canEdit ? undefined : ""} data-departing={departure === null ? undefined : ""} data-cancel={canceling} data-failed={group.failed ? "" : undefined} data-pending={group.pending} data-settled={settled ? "" : undefined} data-fill={fill?.kind} style={fill ? { "--fill-ratio": fill.ratio } as CSSProperties : undefined}
            title={replayLocked ? REPLAY_ORDER_TITLE : CHIP_TITLE}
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
              if (e.detail !== 0 || group.pending || replayLocked) return;
              e.stopPropagation();
              openChipMenu(e.currentTarget, group, api.openMenu);
            }}
            onKeyDown={(e) => {
              if (group.pending || replayLocked) return;
              if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
              e.preventDefault();
              e.stopPropagation();
              openChipMenu(e.currentTarget, group, api.openMenu);
            }}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!group.pending && !replayLocked) openChipMenu(e.currentTarget, group, api.openMenu); }}>
            {(canceling === "part" ? group.quantity - leaving : group.quantity).toLocaleString("ko-KR")}{typeof departure === "number" && ` → ${departure.toLocaleString("ko-KR")}`}{group.pending && <span className="od-chip-state"> {PENDING_CHIP_TEXT[group.pending]}</span>}{settled && <span className="od-chip-check" aria-hidden="true">✓</span>}
          </button>
        : showsPreview
          ? <OrderPreview side={side} price={price} quantity={cellQuantity} tone={previewTone} api={api} />
          : stop === undefined && fillCell !== null && <FillMark side={side} price={price} quantity={fillCell.quantity} opacity={fillCell.opacity} note={fillNote} />}
      {stop !== undefined && <StopChip side={side} price={price} stop={stop} canEdit={canEdit} api={api} />}
      {dropLabel !== null && <span className="od-drop" data-testid="order-drop" aria-hidden="true">{dropLabel}</span>}
    </div>
  );
});

export function OrderLadder({ windowId = "order", sessionScope = "order", lastPrice = null, lastPriceAt = null, rows, previousClose, groups, stops = EMPTY_GROUPS, replayGroups = null, replayGhosts = null, writable, replayLocked = false, onReplayBlocked, replaying = false, previewQuantity, buyRatio = null, buying, checkPriced, hover, hoveredPrice, actions, averagePrice, averageLabel = "평단가", fills = null, dayPrices = null, limits = null, divider, rateShown, rowHeightPx = LADDER_ROW_HEIGHT_PX, ladder, drag, rowSlots, expectedPrice, viState, auctionState, onPriceClick, onPriceMenu, alertPrices, onStopNear }: Props) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const dragging = useStoreValue(drag.views, (view) => view !== null);
  const canEdit = writable && !replayLocked;
  const [marked] = useState(() => createValueStore<MarkedOrders>(null));
  const lastPreview = useRef<PreviewSpot | null>(null);
  const rowOfPrice = useRef<ReadonlyMap<number, number>>(new Map());
  rowOfPrice.current = useMemo(() => new Map(rows.flatMap(({ price }, index) => (price === null ? [] : [[price, index] as const]))), [rows]);
  const pointer = useRef<PointerSpot | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const api = useMemo<CellApi>(() => ({ hover, hoveredPrice, drag, actions, openMenu: setMenu, onReplayBlocked, onStopNear, marked, lastPreview, rowOfPrice, pointer }), [hover, hoveredPrice, drag, actions, onReplayBlocked, onStopNear, marked]);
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

  useLayoutEffect(() => { drag.remeasure(); }, [drag, rowHeightPx]);

  const filledGhosts = useFilledGhosts(groups);
  const shownGroups = replayLocked ? EMPTY_GROUPS : groups;
  const cellGroups = replayLocked ? (replayGroups ?? EMPTY_GROUPS) : groups;
  const shownStops = replayLocked ? EMPTY_GROUPS : stops;
  const repeated = repeatedPrices(rows);
  const cell = (slot: "left" | "right") => (row: LadderRow): ReactNode => {
    const side = SIDE_OF_SLOT[slot];
    if (row.price === null) return <div className="od-cell" data-empty="" data-side={side} />;
    const key = groupKey(side, row.price);
    const live = chipVisible(side, row, repeated) ? cellGroups.get(key) : undefined;
    const ghost = live === undefined && chipVisible(side, row, repeated) ? (replayLocked ? replayGhosts?.get(key) : filledGhosts.get(key)) : undefined;
    const group = live ?? ghost;
    const fill = group === undefined ? undefined : fillViewOf(group, ghost !== undefined);
    const stop = chipVisible(side, row, repeated) ? shownStops.get(key) : undefined;
    return <OrderCell rowKey={row.key} side={side} price={row.price} group={group} stop={stop} writable={writable} replayLocked={replayLocked} previewQuantity={previewQuantity} buyRatio={buyRatio} buying={buying} checkPriced={checkPriced} fill={fill} fillCell={fillAt(fills, side, row, repeated)} fillNote={fills?.note ?? null} api={api} />;
  };
  const slots = { left: cell("left"), right: cell("right") };

  const chipMenu = ({ anchor, group }: MenuState): ReactNode => {
    const key = groupKey(group.side, group.price);
    const found = [shownGroups.get(key), shownStops.get(key)].filter((held) => held !== undefined);
    return (
      <ChipMenu side={group.side} orders={found.flatMap((held) => held.orders)} anchor={anchor} disabled={!canEdit} disabledTitle={replayLocked ? REPLAY_LOCKED_TEXT : undefined} drag={drag} root={ladder}
        onBlockedDrag={writable && replayLocked ? onReplayBlocked : undefined} onMark={marked.set} onCancelOne={actions.cancelOne} onCancelAll={() => actions.cancelGroups(found)} onClose={closeMenu} />
    );
  };

  const expectedPanel = useExpectedPanel({
    windowId,
    scopeKey: sessionScope,
    viState,
    auctionState,
    containerRef: ladder,
    rows,
    rowHeightPx,
    headSelector: ".od-colhead",
    enabled: !replaying,
    lastPrice,
    lastPriceAt,
    previousClose,
  });
  const headSlot = resolveHeadSlot({
    replaying,
    viState,
    auctionState,
    endedHold: expectedPanel.latch.phase === "ended_hold" ? expectedPanel.latch.ended : null,
    endedChip: expectedPanel.latch.phase === "ended_chip" ? expectedPanel.latch.ended : null,
  });

  useLadderCenterScroll(ladder, rows, {
    headSelector: ".od-colhead",
    hasHead: headSlot.kind !== "none",
    rowHeightPx,
  });

  const trackPointer = ({ clientX: x, clientY: y }: PointerEvent) => {
    if (pointer.current?.x !== x || pointer.current.y !== y) pointer.current = { x, y, movedByUser: true };
  };
  const hoverUnderPointer = useCallback(() => {
    const at = pointer.current;
    const root = ladder.current;
    if (at === null || root === null || drag.views.get() !== null) return;
    const found = document.elementFromPoint(at.x, at.y);
    const under = found !== null && root.contains(found) ? found : null;
    const next = cellFromElement(under);
    const shown = hover.get();
    if (next?.side !== shown?.side || next?.rowKey !== shown?.rowKey) {
      pointer.current = { ...at, movedByUser: false };
      hover.set(next);
    }
    const rowPrice = under?.closest(".mw-lr")?.querySelector<HTMLElement>("[data-order-cell]")?.dataset.price;
    hoveredPrice?.set(rowPrice === undefined ? null : Number(rowPrice));
  }, [ladder, drag, hover, hoveredPrice]);
  useLayoutEffect(hoverUnderPointer, [rows, headSlot.kind, rowHeightPx, hoverUnderPointer]);

  return (
    <div ref={ladder} className="od-ladder" data-testid="order-ladder" data-dragging={dragging ? "" : undefined} data-divider={divider ? "" : undefined}
      onPointerOverCapture={trackPointer}
      onPointerMoveCapture={trackPointer}
      onScroll={hoverUnderPointer}
      onPointerLeave={() => {
        pointer.current = null;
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
      onContextMenu={(e) => e.preventDefault()}>
      <OrderLadderHead slot={headSlot} previousClose={previousClose} panelControl={expectedPanel.headerControl} endedControl={expectedPanel.endedControl} />
      <ExpectedMiniPanelAnchor
        view={expectedPanel.view}
        previousClose={previousClose}
        inset="order"
        onClose={expectedPanel.onClosePanel}
      />
      <div className="xh-stage">
        <PriceLadder rows={rows} previousClose={previousClose} rateShown={rateShown} slots={slots} rowSlots={rowSlots} mark={{ price: averagePrice, label: averageLabel }} dayPrices={dayPrices} limits={limits} expectedPrice={expectedPrice} onRowPointerEnter={hoveredPrice ? handleRowEnter : undefined} onRowPointerLeave={hoveredPrice ? handleRowLeave : undefined} onPriceClick={onPriceClick} onPriceMenu={onPriceMenu} alertPrices={alertPrices} />
        <ExpectedDockedPanel
          view={expectedPanel.view}
          previousClose={previousClose}
        />
      </div>
      {menu && chipMenu(menu)}
    </div>
  );
}
