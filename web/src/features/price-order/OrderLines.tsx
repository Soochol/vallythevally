import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import { type AlertLevelsHandle, alertLevelsExtension, type AlertLevelsPlace } from "../../chart/alertLevels";
import { axisTextStart } from "../../chart/axisFormat";
import type { ChartController } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { formatPrice } from "../../lib/format";
import { clampPrice, type PriceBounds, type TickRule } from "../../lib/tick";
import { createValueStore, useStoreValue, type ValueStore } from "../../lib/valueStore";
import { useDrawingSession } from "../../stores/drawingSession";
import { useAxisNotes } from "../../stores/axisNotes";
import { isUnseen, isWaiting, usePriceAlertsStore } from "../../stores/priceAlerts";
import { CloseIcon } from "../../ui/icons";
import { claimEscape } from "../../ui/topLayer";
import type { PriceGroup } from "../order/orderRules";
import { SIDE_LABEL } from "../../lib/orderSide";
import { clampOrderDrag } from "../order/priceReach";
import { AXIS_TAG_PX, type AxisTag, axisTags } from "./axisTags";
import type { ChartOrderLine } from "./chartOrder";

const DRAG_THRESHOLD_PX = 3;
const ALERT_TAG_PX = 24;
const ROW_PX = 24;
const PANEL_PAD_PX = 4;
const LAST_TAG_PX = 20;
const LINE_GRAB_PX = 12;
const AXIS_FONT_PX = 12;
const AXIS_TEXT_X = axisTextStart(AXIS_FONT_PX);
const LEAD_PX = AXIS_TEXT_X - 3;
const NO_PLACE: AlertLevelsPlace = { tops: new Map(), paneHeight: 0 };

const leadPath = (from: number, to: number): string => `M0 ${from + 0.5}C${LEAD_PX / 2} ${from + 0.5} ${LEAD_PX / 2} ${to + 0.5} ${LEAD_PX} ${to + 0.5}`;

type DragTarget = { readonly kind: "preview" } | { readonly kind: "group"; readonly id: string; readonly group: PriceGroup };

interface Drag {
  readonly target: DragTarget;
  readonly from: number;
  readonly price: number;
  readonly grab: number;
  readonly startY: number;
  readonly moved: boolean;
  readonly fromList: boolean;
}

interface OpenTag {
  readonly key: string;
  readonly tags: readonly AxisTag[];
}

interface Props {
  readonly cellId: WindowId;
  readonly ctl: RefObject<ChartController | null>;
  readonly root: RefObject<HTMLDivElement | null>;
  readonly symbol: SymbolCode;
  readonly kind: SymbolKind | null;
  readonly axisWidth: number;
  readonly previewTop: ValueStore<number | null>;
  readonly preview: number | null;
  readonly lines: readonly ChartOrderLine[];
  readonly last: number | null;
  readonly rule: TickRule;
  readonly bounds: PriceBounds;
  readonly writable: boolean;
  readonly onPreview: (price: number) => void;
  readonly onMove: (grabbed: PriceGroup, to: number) => void;
  readonly onCancel: (group: PriceGroup) => void;
  readonly onDragOrder: () => void;
  readonly onStopHeld: (held: boolean) => void;
}

export function OrderLines({ cellId, ctl, root, symbol, kind, axisWidth, previewTop, preview, lines, last, rule, bounds, writable, onPreview, onMove, onCancel, onDragOrder, onStopHeld }: Props) {
  const drawing = useDrawingSession((s) => s.tool !== null || s.mode !== null);
  const [places] = useState(() => createValueStore(NO_PLACE));
  const place = useStoreValue(places, (value) => value);
  const handle = useRef<AlertLevelsHandle | null>(null);
  const [open, setOpen] = useState<OpenTag | null>(null);
  const [pointedLine, setPointedLine] = useState<string | null>(null);
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const { average, countdown } = useAxisNotes(cellId);
  const alertPrices = alerts.filter((alert) => alert.code === symbol && (isWaiting(alert) || isUnseen(alert))).map((alert) => alert.price);
  const [drag, setDrag] = useState<Drag | null>(null);
  const draggedLine = drag?.target.kind === "group" ? drag.target.id : null;
  const vanished = draggedLine !== null && !lines.some((line) => line.id === draggedLine);
  if (vanished) setDrag(null);
  const stopHeld = drag?.target.kind === "group" && drag.target.group.stop === true;
  useEffect(() => {
    if (!stopHeld) return;
    onStopHeld(true);
    return () => onStopHeld(false);
  }, [stopHeld, onStopHeld]);
  const priceOf = (line: ChartOrderLine): number => (drag !== null && draggedLine === line.id ? drag.price : line.group.price);
  const prices = [...lines.map(priceOf), ...(preview === null ? [] : [preview]), ...(drag === null ? [] : [drag.from]), ...(last === null ? [] : [last]), ...alertPrices].join();

  useEffect(() => {
    const controller = ctl.current;
    if (!controller) return;
    const detach = controller.attach(alertLevelsExtension(places.set, (ready) => { handle.current = ready; }));
    return () => {
      handle.current?.coverAxis([]);
      handle.current = null;
      detach();
    };
  }, [ctl, places, symbol]);

  useEffect(() => {
    handle.current?.show(prices === "" ? [] : prices.split(",").map(Number));
  }, [prices, symbol]);

  const revert = useRef(() => {});
  revert.current = () => {
    if (drag?.target.kind === "preview") onPreview(drag.from);
    setDrag(null);
  };
  const dragging = drag !== null;
  useEffect(() => (dragging ? claimEscape(() => revert.current()) : undefined), [dragging]);

  const topOf = (price: number): number | null => {
    const top = place.tops.get(price) ?? handle.current?.topOf(price) ?? null;
    return top === null || top < 0 || top > place.paneHeight ? null : top;
  };

  useLayoutEffect(() => {
    previewTop.set(preview === null ? null : topOf(preview));
  });
  useEffect(() => () => previewTop.set(null), [previewTop]);

  const closeList = () => {
    setOpen(null);
    setPointedLine(null);
  };

  const start = (target: DragTarget, price: number, event: ReactPointerEvent<HTMLElement>, fromList = false) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const chartTop = root.current?.getBoundingClientRect().top ?? 0;
    const lineY = chartTop + (topOf(price) ?? event.clientY - chartTop);
    setDrag({ target, from: price, price, grab: event.clientY - lineY, startY: event.clientY, moved: false, fromList });
  };
  const priceUnder = (current: Drag, clientY: number): number | null => {
    const raw = handle.current?.priceAt(clientY - current.grab, kind) ?? null;
    if (raw === null) return null;
    if (current.target.kind === "preview") return clampPrice(raw, bounds);
    const { side, stop } = current.target.group;
    if (last === null) return null;
    return clampPrice(clampOrderDrag(stop ? "stop_limit" : "limit", side, raw, last, rule), bounds);
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag === null || (!drag.moved && Math.abs(event.clientY - drag.startY) <= DRAG_THRESHOLD_PX)) return;
    const price = priceUnder(drag, event.clientY);
    if (price === null) return;
    if (!drag.moved && drag.target.kind === "group") onDragOrder();
    setDrag({ ...drag, price, moved: true });
    if (drag.target.kind === "preview") onPreview(price);
  };
  const end = () => {
    if (drag === null) return;
    if (drag.target.kind === "group" && drag.moved && drag.price !== drag.from) onMove(drag.target.group, drag.price);
    if (drag.moved) closeList();
    setDrag(null);
  };
  const pointer = { onPointerMove: move, onPointerUp: end, onPointerCancel: () => revert.current() };

  const shownTop = preview === null ? null : topOf(preview);
  const ghostTop = drag === null || drag.target.kind !== "group" ? null : topOf(drag.from);

  const obstacleAt = (price: number, height: number) => {
    const y = topOf(price);
    return y === null ? [] : [{ y, height }];
  };
  const listed = new Map(lines.map((line) => [line.id, line]));
  const tops = lines.flatMap((line) => obstacleAt(line.group.price, AXIS_TAG_PX).map(({ y }) => ({ id: line.id, side: line.group.side, y })));
  const current = axisTags(tops, {
    height: place.paneHeight,
    last: last === null ? null : obstacleAt(last, LAST_TAG_PX)[0] ?? null,
    others: [...alertPrices.flatMap((price) => obstacleAt(price, ALERT_TAG_PX)), ...(average ? [average] : []), ...(countdown ? [countdown] : [])],
  });
  const tags = (open?.tags ?? current).flatMap((tag) => {
    const members = tag.ids.flatMap((id) => listed.get(id) ?? []);
    if (members.length === 0) return [];
    const heldTop = drag !== null && members.length === 1 && members[0]!.id === draggedLine ? topOf(drag.price) : null;
    return [{ side: tag.side, y: heldTop ?? tag.y, key: tag.ids[0]!, members }];
  });
  const joined = new Set(tags.flatMap(({ members }) => (members.length > 1 ? members.map(({ id }) => id) : [])));
  const crowded = new Set(tops.filter(({ id, y }) => tops.some((other) => other.id !== id && Math.abs(other.y - y) < LINE_GRAB_PX)).map(({ id }) => id));
  const covered = tags.map(({ y }) => y).join();
  useEffect(() => {
    handle.current?.coverAxis(covered === "" ? [] : covered.split(",").map(Number));
  }, [covered, symbol]);

  return (
    <div ref={root} className="cpo-lines phone:hidden" data-private="omit" data-chart-control data-inert={drawing ? "" : undefined} style={{ height: place.paneHeight }}>
      {ghostTop !== null && <i className="cpo-ghost" style={{ top: ghostTop, right: axisWidth }} />}
      {preview !== null && shownTop !== null && (
        <div className="cpo-line" data-testid="chart-order-preview" data-price={preview} data-dragging={drag?.target.kind === "preview" ? "" : undefined} style={{ top: shownTop, right: axisWidth }} onPointerDown={(event) => start({ kind: "preview" }, preview, event)} {...pointer}>
          <i className="cpo-rule" />
          {drag?.target.kind === "preview" && <span className="cpo-tag num" style={{ width: axisWidth }}>{formatPrice(preview, false)}</span>}
        </div>
      )}
      {lines.map((line) => {
        const price = priceOf(line);
        const top = topOf(price);
        if (top === null) return null;
        const { id, group, label } = line;
        const held = draggedLine === id;
        const movable = writable && group.pending === undefined && (held || !crowded.has(id));
        return (
          <div
            key={id}
            className="cpo-line"
            data-testid="chart-order-line"
            data-order={id}
            data-side={group.side}
            data-price={price}
            data-pending={group.pending}
            data-movable={movable ? "" : undefined}
            data-dragging={held ? "" : undefined}
            data-pointed={pointedLine === id ? "" : undefined}
            style={{ top, right: axisWidth }}
            onPointerDown={movable ? (event) => start({ kind: "group", id, group }, group.price, event) : undefined}
            {...pointer}
          >
            <i className="cpo-reach" />
            {held && drag !== null && !drag.fromList && (
              <div className="cpo-label">
                <span>{label}</span>
                <b className="num">{formatPrice(drag.from, false)} → {formatPrice(drag.price, false)}</b>
              </div>
            )}
            {held && joined.has(id) && <span className="cpo-tag num" style={{ width: axisWidth }}>{formatPrice(price, false)}</span>}
          </div>
        );
      })}
      <svg className="cpo-leads" style={{ width: axisWidth, height: place.paneHeight }} aria-hidden>
        {tags.flatMap(({ y, members }) =>
          members.map((line) => {
            const from = topOf(priceOf(line));
            return from === null ? null : <path key={line.id} data-side={line.group.side} data-pending={line.group.pending} d={leadPath(from, y)} />;
          }),
        )}
      </svg>
      {tags.map(({ key, side, y, members }) => {
        const count = members.reduce((sum, { group }) => sum + group.orders.length, 0);
        const single = members.length === 1 ? members[0]! : null;
        const opened = open?.key === key;
        const held = single !== null && draggedLine === single.id;
        const movable = single !== null && writable && single.group.pending === undefined;
        const listHeight = Math.min(place.paneHeight, members.length * ROW_PX + PANEL_PAD_PX * 2);
        const listTop = Math.max(0, Math.min(place.paneHeight - listHeight, y - listHeight / 2));
        const show = () => {
          if (opened || drag !== null) return;
          setOpen({ key, tags: current });
          setPointedLine(single?.id ?? null);
        };
        const cancel = ({ group, label }: ChartOrderLine) => (
          <button type="button" className="cpo-cancel" aria-label={`${label} 취소`} disabled={!writable || group.pending !== undefined} onPointerDown={(event) => event.stopPropagation()} onClick={() => onCancel(group)}><CloseIcon size={10} /></button>
        );
        return (
          <div
            key={key}
            className="cpo-axis"
            data-side={side}
            data-pending={members.every(({ group }) => group.pending !== undefined) ? "" : undefined}
            data-open={opened || held ? "" : undefined}
            style={{ top: y - AXIS_TAG_PX / 2, width: axisWidth, height: AXIS_TAG_PX }}
            onPointerEnter={show}
            onPointerLeave={() => { if (drag === null) closeList(); }}
            onFocus={show}
            onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) closeList(); }}
          >
            <button
              type="button"
              className="cpo-axis-tag num"
              data-testid="chart-order-tag"
              data-movable={movable ? "" : undefined}
              aria-expanded={opened}
              aria-label={single === null ? `${SIDE_LABEL[side]} 주문 ${count}건` : `${formatPrice(single.group.price, false)}원 ${single.label}`}
              style={{ paddingLeft: AXIS_TEXT_X }}
              onPointerDown={movable ? (event) => start({ kind: "group", id: single.id, group: single.group }, single.group.price, event, true) : undefined}
              {...pointer}
            >
              {single === null ? `${count}건` : formatPrice(priceOf(single), false)}
            </button>
            {opened && single !== null && (
              <div className="cpo-strip" data-testid="chart-order-row" data-price={single.group.price}>
                <span>{single.label}</span>
                {cancel(single)}
              </div>
            )}
            {opened && single === null && (
              <div className="cpo-list" style={{ top: listTop - (y - AXIS_TAG_PX / 2), maxHeight: place.paneHeight }}>
                {members.map((line) => {
                  const { id, group, label } = line;
                  const rowHeld = draggedLine === id;
                  const rowMovable = writable && group.pending === undefined;
                  return (
                    <div
                      key={id}
                      className="cpo-row"
                      data-testid="chart-order-row"
                      data-price={group.price}
                      data-pending={group.pending}
                      data-movable={rowMovable ? "" : undefined}
                      data-dragging={rowHeld ? "" : undefined}
                      onPointerEnter={() => setPointedLine(id)}
                      onPointerDown={rowMovable ? (event) => start({ kind: "group", id, group }, group.price, event, true) : undefined}
                      {...pointer}
                    >
                      <b className="num">{rowHeld && drag !== null && drag.price !== drag.from ? `${formatPrice(drag.from, false)} → ${formatPrice(drag.price, false)}` : formatPrice(group.price, false)}</b>
                      <span>{label}</span>
                      {cancel(line)}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
