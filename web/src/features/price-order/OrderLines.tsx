import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { type AlertLevelsHandle, alertLevelsExtension, type AlertLevelsPlace } from "../../chart/alertLevels";
import type { ChartController } from "../../chart/ChartController";
import { formatPrice } from "../../lib/format";
import { clampPrice, type PriceBounds, type TickRule } from "../../lib/tick";
import { createValueStore, useStoreValue, type ValueStore } from "../../lib/valueStore";
import { useDrawingSession } from "../../stores/drawingSession";
import { CloseIcon } from "../../ui/icons";
import { claimEscape } from "../../ui/topLayer";
import { isStopOrder } from "../order/orderRules";
import { clampOrderDrag, labelShifts } from "../order/priceReach";
import type { ChartOrderLine } from "./chartOrder";

const DRAG_THRESHOLD_PX = 3;
const NO_PLACE: AlertLevelsPlace = { tops: new Map(), paneHeight: 0 };

type DragTarget = { readonly kind: "preview" } | { readonly kind: "order"; readonly order: TradingOpenOrder };

interface Drag {
  readonly target: DragTarget;
  readonly from: number;
  readonly price: number;
  readonly grab: number;
  readonly startY: number;
  readonly moved: boolean;
}

interface Props {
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
  readonly onMove: (grabbed: TradingOpenOrder, to: number) => void;
  readonly onCancel: (orderNo: string) => void;
  readonly onDragOrder: () => void;
  readonly onStopHeld: (held: boolean) => void;
}

export function OrderLines({ ctl, root, symbol, kind, axisWidth, previewTop, preview, lines, last, rule, bounds, writable, onPreview, onMove, onCancel, onDragOrder, onStopHeld }: Props) {
  const drawing = useDrawingSession((s) => s.tool !== null || s.mode !== null);
  const [places] = useState(() => createValueStore(NO_PLACE));
  const place = useStoreValue(places, (value) => value);
  const handle = useRef<AlertLevelsHandle | null>(null);
  const labels = useRef(new Map<string, HTMLDivElement>());
  const [drag, setDrag] = useState<Drag | null>(null);
  const draggedOrder = drag?.target.kind === "order" ? drag.target.order.orderNo : null;
  const vanished = draggedOrder !== null && !lines.some((line) => line.order.orderNo === draggedOrder);
  if (vanished) setDrag(null);
  const stopHeld = drag?.target.kind === "order" && isStopOrder(drag.target.order);
  useEffect(() => {
    if (!stopHeld) return;
    onStopHeld(true);
    return () => onStopHeld(false);
  }, [stopHeld, onStopHeld]);
  const priceOf = (line: ChartOrderLine): number => (drag !== null && draggedOrder === line.order.orderNo ? drag.price : line.price);
  const prices = [...lines.map(priceOf), ...(preview === null ? [] : [preview]), ...(drag === null ? [] : [drag.from])].join();

  useEffect(() => {
    const controller = ctl.current;
    if (!controller) return;
    const detach = controller.attach(alertLevelsExtension(places.set, (ready) => { handle.current = ready; }));
    return () => {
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
    const shown = lines.flatMap((line) => {
      const label = labels.current.get(line.order.orderNo);
      const top = topOf(priceOf(line));
      return label === undefined || top === null ? [] : [{ label, y: top, width: label.offsetWidth }];
    });
    labelShifts(shown).forEach((shift, index) => { shown[index]!.label.style.right = `${shift}px`; });
    previewTop.set(preview === null ? null : topOf(preview));
  });
  useEffect(() => () => previewTop.set(null), [previewTop]);

  const start = (target: DragTarget, price: number, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const chartTop = root.current?.getBoundingClientRect().top ?? 0;
    const lineY = chartTop + (topOf(price) ?? event.clientY - chartTop);
    setDrag({ target, from: price, price, grab: event.clientY - lineY, startY: event.clientY, moved: false });
  };
  const priceUnder = (current: Drag, clientY: number): number | null => {
    const raw = handle.current?.priceAt(clientY - current.grab, kind) ?? null;
    if (raw === null) return null;
    if (current.target.kind === "preview") return clampPrice(raw, bounds);
    const { order } = current.target;
    if (last === null) return null;
    return clampPrice(clampOrderDrag(isStopOrder(order) ? "stop_limit" : "limit", order.side, raw, last, rule), bounds);
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag === null || (!drag.moved && Math.abs(event.clientY - drag.startY) <= DRAG_THRESHOLD_PX)) return;
    const price = priceUnder(drag, event.clientY);
    if (price === null) return;
    if (!drag.moved && drag.target.kind === "order") onDragOrder();
    setDrag({ ...drag, price, moved: true });
    if (drag.target.kind === "preview") onPreview(price);
  };
  const end = () => {
    if (drag === null) return;
    if (drag.target.kind === "order" && drag.moved && drag.price !== drag.from) onMove(drag.target.order, drag.price);
    setDrag(null);
  };
  const pointer = { onPointerMove: move, onPointerUp: end, onPointerCancel: () => revert.current() };

  const shownTop = preview === null ? null : topOf(preview);
  const ghostTop = drag === null || drag.target.kind !== "order" ? null : topOf(drag.from);

  return (
    <div ref={root} className="cpo-lines phone:hidden" data-chart-control data-inert={drawing ? "" : undefined} style={{ height: place.paneHeight }}>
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
        const { orderNo, side } = line.order;
        const held = draggedOrder === orderNo;
        const movable = writable && line.pending === undefined;
        return (
          <div
            key={orderNo}
            className="cpo-line"
            data-testid="chart-order-line"
            data-order={orderNo}
            data-side={side}
            data-price={price}
            data-pending={line.pending}
            data-movable={movable ? "" : undefined}
            data-dragging={held ? "" : undefined}
            style={{ top, right: axisWidth }}
            onPointerDown={movable ? (event) => start({ kind: "order", order: line.order }, line.price, event) : undefined}
            {...pointer}
          >
            <i className="cpo-rule" />
            <div ref={(node) => { if (node === null) labels.current.delete(orderNo); else labels.current.set(orderNo, node); }} className="cpo-label">
              <span>{line.label}</span>
              {held && drag !== null && <b className="num">{formatPrice(drag.from, false)} → {formatPrice(drag.price, false)}</b>}
              <button type="button" aria-label={`${line.label} 취소`} disabled={!movable} onPointerDown={(event) => event.stopPropagation()} onClick={() => onCancel(orderNo)}><CloseIcon size={10} /></button>
            </div>
            {held && <span className="cpo-tag num" style={{ width: axisWidth }}>{formatPrice(price, false)}</span>}
          </div>
        );
      })}
    </div>
  );
}
