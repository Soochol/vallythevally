import { type PointerEvent, type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { PhoneHeaderSlotsProvider } from "./headerPortal";
import { flyName, type NameFlight } from "./nameFlight";
import type { SheetPhase } from "./sheetModel";
import { moveSheet, placeSheet, restSheet, SHEET_CLOSE, SHEET_OPEN, SHEET_SNAP, type SheetParts, shownOffset } from "./sheetMotion";

const AXIS_LOCK_PX = 8;
const CLOSE_DISTANCE_PX = 130;
const CLOSE_VELOCITY_PX_PER_MS = 0.6;
const VELOCITY_WINDOW_MS = 100;
const GRIP = "[data-sheet-grip]";
const NOT_A_GRIP = "input, [role='toolbar'], [role='slider']";

interface Sample {
  readonly y: number;
  readonly time: number;
}

interface Drag {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  axis: "undecided" | "down";
  base: number;
  samples: Sample[];
}

export interface PhoneStockSheetProps {
  readonly phase: Exclude<SheetPhase, "closed">;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly grab: boolean;
  readonly flightRef: RefObject<NameFlight | null>;
  readonly onSettled: () => void;
  readonly onDrag: (dragging: boolean) => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function PhoneStockSheet({ phase, stageRef, grab, flightRef, onSettled, onDrag, onClose, children }: PhoneStockSheetProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const dimRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef<number | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;

  const parts = (): SheetParts | null =>
    sheetRef.current && stageRef.current && dimRef.current
      ? { sheet: sheetRef.current, stage: stageRef.current, dim: dimRef.current }
      : null;

  useLayoutEffect(() => {
    const current = parts();
    if (current === null) return;
    if (phase === "dragging") {
      placeSheet(current, offsetRef.current ?? 0);
      return;
    }
    const height = current.sheet.offsetHeight;
    const target = phase === "closing" ? height : 0;
    const from = offsetRef.current ?? (phase === "opening" ? height : 0);
    const settle = () => {
      offsetRef.current = target;
      settledRef.current();
    };
    if (phase === "open" && from === 0) {
      restSheet(current);
      return;
    }
    const timing = phase === "closing" ? SHEET_CLOSE : phase === "opening" ? SHEET_OPEN : SHEET_SNAP;
    let finished = false;
    const stop = moveSheet(current, from, target, timing, () => {
      finished = true;
      settle();
    });
    return () => {
      if (!finished) offsetRef.current = shownOffset(current.sheet);
      stop();
    };
  }, [phase]);

  useLayoutEffect(() => {
    const flight = flightRef.current;
    const sheet = sheetRef.current;
    if (phase !== "opening" || flight === null || sheet === null) return;
    flightRef.current = null;
    return flyName(flight, sheet);
  }, [phase, flightRef]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const dim = dimRef.current;
    const sheet = sheetRef.current;
    return () => {
      if (stage && dim && sheet) restSheet({ stage, dim, sheet });
    };
  }, [stageRef]);

  const release = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (drag === null || drag.id !== event.pointerId) return;
    dragRef.current = null;
    if (drag.axis !== "down") return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const earliest = drag.samples.find((sample) => sample.time >= event.timeStamp - VELOCITY_WINDOW_MS) ?? drag.samples.at(-1)!;
    const elapsed = event.timeStamp - earliest.time;
    const velocity = elapsed > 0 ? (event.clientY - earliest.y) / elapsed : 0;
    const closes = !cancelled && dy > 0 && dy >= Math.abs(dx) && (dy >= CLOSE_DISTANCE_PX || velocity >= CLOSE_VELOCITY_PX_PER_MS);
    if (closes) onClose();
    else onDrag(false);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!event.isPrimary || event.button > 0 || phase === "dragging" || phase === "closing" || !(target instanceof Element)) return;
    if (!sheetRef.current?.contains(target) || target.closest(GRIP) === null || target.closest(NOT_A_GRIP) !== null) return;
    dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, axis: "undecided", base: 0, samples: [] };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const sheet = sheetRef.current;
    if (drag === null || sheet === null || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (drag.axis === "undecided") {
      if (Math.hypot(dx, dy) < AXIS_LOCK_PX) return;
      if (dy <= Math.abs(dx)) {
        dragRef.current = null;
        return;
      }
      drag.axis = "down";
      drag.base = shownOffset(sheet);
      offsetRef.current = drag.base;
      sheet.setPointerCapture?.(event.pointerId);
      onDrag(true);
    }
    drag.samples = [...drag.samples.slice(-12), { y: event.clientY, time: event.timeStamp }];
    offsetRef.current = Math.max(0, drag.base + dy);
    const current = parts();
    if (current !== null && phase === "dragging") placeSheet(current, offsetRef.current);
  };

  return (
    <>
      <div ref={dimRef} className="phone-stock-dim" data-testid="phone-stock-dim" aria-hidden="true" />
      <div
        ref={sheetRef}
        className="phone-stock-sheet"
        data-testid="phone-stock-sheet"
        data-phase={phase}
        inert={phase === "closing"}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => release(event, false)}
        onPointerCancel={(event) => release(event, true)}
      >
        {grab && (
          <div className="phone-sheet-grab" data-sheet-grip="">
            <button type="button" className="phone-sheet-grab-btn" aria-label="종목 닫기" onClick={onClose}>
              <span className="phone-sheet-grab-pill" aria-hidden="true" />
            </button>
          </div>
        )}
        <PhoneHeaderSlotsProvider>{children}</PhoneHeaderSlotsProvider>
      </div>
    </>
  );
}
