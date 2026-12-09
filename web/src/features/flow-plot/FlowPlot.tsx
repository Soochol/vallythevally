import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { appliedThemeKey, subscribeTheme } from "../../persist/theme";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useWindowVisible } from "../workspace/windowVisibility";
import { drawFlowPlot } from "./draw";
import { flowGeometry } from "./geometry";
import { readFlowPalette } from "./palette";
import { indexAtPointer, readoutAt, stepIndex } from "./readout";
import { formatMinute, visibleCount } from "./timeAxis";
import type { FlowFrame, FlowPlotSpec } from "./types";
import "./flowPlot.css";

export type FlowPlotStatus =
  | { readonly kind: "ready" }
  | { readonly kind: "loading" }
  | { readonly kind: "empty"; readonly title: string; readonly note?: string }
  | { readonly kind: "failed"; readonly message: string; readonly retry: () => void };

export interface FlowPlotProps {
  readonly frame: FlowFrame;
  readonly spec: FlowPlotSpec;
  readonly height: number;
  readonly ariaLabel: string;
  readonly status?: FlowPlotStatus;
  readonly throughMinute?: number | null;
  readonly note?: string;
}

const READY: FlowPlotStatus = { kind: "ready" };
const MIN_POINTS_FOR_LINE = 2;

export function FlowPlot({ frame, spec, height, ariaLabel, status = READY, throughMinute = null, note }: FlowPlotProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState<number | null>(null);
  const visible = useWindowVisible();
  const theme = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => "dark");
  const count = useMemo(() => visibleCount(frame, throughMinute), [frame, throughMinute]);
  const geometry = useMemo(() => flowGeometry(Math.max(1, width), height), [width, height]);
  const shownCursor = cursor !== null && cursor < count ? cursor : null;
  const readout = readoutAt(frame, count, shownCursor);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    setWidth(Math.round(canvas.getBoundingClientRect().width));
    const observer = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      setWidth((previous) => (previous === next ? previous : next));
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [status.kind]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !visible || width <= 0 || status.kind === "loading") return;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const context = canvas.getContext("2d");
      if (!context) return;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      drawFlowPlot(context, { frame, count, spec, geometry, palette: readFlowPalette(canvas), cursorIndex: shownCursor });
    });
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [frame, count, spec, geometry, width, height, shownCursor, visible, theme, status.kind]);

  if (status.kind === "loading") return <div className="flow-plot" style={{ height }}><Skeleton shape="chart" minHeight={height} /></div>;
  if (status.kind === "failed") return <div className="flow-plot" style={{ height }}><ErrorState message={status.message} retry={status.retry} /></div>;
  if (status.kind === "empty") return <div className="flow-plot" style={{ height }}><EmptyState title={status.title}>{status.note}</EmptyState></div>;

  const moveTo = (next: number | null) => setCursor(next);
  return (
    <div className="flow-plot" data-compact={geometry.compact || undefined}>
      <div className="flow-plot-readout" aria-live="off">
        {readout ? (
          <>
            <span className="flow-plot-name">{formatMinute(readout.minute)}</span>
            {readout.main !== null && <span className="flow-plot-item"><span className="flow-plot-name">{spec.mainLabel}</span><span className="flow-plot-value">{spec.formatValue(readout.main)}</span></span>}
            {readout.aux !== null && <span className="flow-plot-item"><span className="flow-plot-name">{spec.auxLabel}</span><span className="flow-plot-value">{spec.formatAux(readout.aux)}</span></span>}
            {(readout.up > 0 || readout.down > 0) && <span className="flow-plot-item"><span className="flow-plot-name">{spec.barsLabel}</span><span className="flow-plot-value">{spec.formatBar(readout.up)} / {spec.formatBar(readout.down)}</span></span>}
          </>
        ) : (
          <span className="flow-plot-name">{ariaLabel}</span>
        )}
        {note && <span className="flow-plot-note">{note}</span>}
      </div>
      <canvas
        ref={canvasRef}
        className="flow-plot-canvas"
        style={{ height }}
        tabIndex={0}
        role="img"
        aria-label={readout ? `${ariaLabel} ${formatMinute(readout.minute)} ${readout.main === null ? "" : spec.formatValue(readout.main)}` : ariaLabel}
        data-points={count}
        data-single-point={count < MIN_POINTS_FOR_LINE || undefined}
        onPointerMove={(event) => moveTo(indexAtPointer(frame, count, geometry, event.clientX - event.currentTarget.getBoundingClientRect().left))}
        onPointerLeave={() => moveTo(null)}
        onBlur={() => moveTo(null)}
        onKeyDown={(event) => {
          if (event.key === "Escape") return moveTo(null);
          const next = stepIndex(shownCursor, count, event.key);
          if (next === shownCursor) return;
          event.preventDefault();
          moveTo(next);
        }}
      />
    </div>
  );
}
