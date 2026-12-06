import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, type RefObject } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ChartController } from "../ChartController";
import { chartWindow, useLayoutStore } from "../../stores/layout";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { drawingSync } from "./sync";
import { layoutReceipt } from "../../persist/layoutReceipt";
import { DrawingSurface, surfaceFor } from "./DrawingSurface";
import { keepDrawingEditor } from "../../features/drawings/liveEditor";
import type { WindowId } from "../../layout/kinds";

export interface DrawingSurfaceSource {
  readonly symbol: SymbolCode;
  readonly period: Period;
  readonly editable?: boolean;
}

export function useDrawingSurface(
  controller: RefObject<ChartController | null>,
  cellId: WindowId,
  override?: DrawingSurfaceSource,
) {
  const client = useQueryClient();
  const layoutCell = useLayoutStore((s) => (override ? null : chartWindow(s.layout, cellId)));
  const symbol = override?.symbol ?? layoutCell?.symbol ?? "";
  const period = override?.period ?? layoutCell?.period ?? "D";
  const hasCustomEditable = override?.editable !== undefined;
  const editableRef = useRef(override?.editable ?? false);
  editableRef.current = override?.editable ?? false;

  useEffect(
    () =>
      controller.current?.attach((host) =>
        new DrawingSurface(
          host,
          cellId,
          drawingSync(client, layoutReceipt),
          hasCustomEditable
            ? { isEditable: () => editableRef.current, isActive: () => true }
            : undefined,
        ),
      ),
    [controller, cellId, client, hasCustomEditable],
  );

  useEffect(() => {
    if (!hasCustomEditable) return;
    surfaceFor(cellId)?.syncEditable();
  }, [cellId, hasCustomEditable, override?.editable]);
  useEffect(() => {
    const surface = surfaceFor(cellId);
    if (surface) surface.reset();
    else if (cellDrawing(useDrawingSession.getState(), cellId).editor !== null) keepDrawingEditor(cellId, false);
    useDrawingSession.getState().select(cellId, []);
    if (!symbol) return;
    return drawingSync(client, layoutReceipt).acquire(symbol);
  }, [symbol, period, cellId, client]);
}
