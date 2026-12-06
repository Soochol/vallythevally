import { useQueryClient } from "@tanstack/react-query";
import { useEffect, type RefObject } from "react";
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
  useEffect(() => controller.current?.attach((host) => new DrawingSurface(host, cellId, drawingSync(client, layoutReceipt))), [controller, cellId, client]);
  useEffect(() => {
    const surface = surfaceFor(cellId);
    if (surface) surface.reset();
    else if (cellDrawing(useDrawingSession.getState(), cellId).editor !== null) keepDrawingEditor(cellId, false);
    useDrawingSession.getState().select(cellId, []);
    if (!symbol) return;
    return drawingSync(client, layoutReceipt).acquire(symbol);
  }, [symbol, period, cellId, client]);
}
