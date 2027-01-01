import { WindowHeadOr } from "../workspace/windowHeadSlot";
import { type CSSProperties, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DOCK_TABS_HEIGHT, type WindowId } from "../../layout/kinds";
import { hiddenSymbolCount, resizeGrid, resolveTapeMatrixConfig, revealHidden, type TapeGrid, type TapeMatrixShow } from "../../layout/windows/tapeMatrixConfig";
import { type Density, densitySpec } from "../../persist/density";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useDensity } from "../../stores/ui";
import { readDensityCssPx } from "../../styles/cssDensity";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { browserScrollbarWidth } from "../../lib/scrollbarWidth";
import { dropPendingOpen } from "../screener/resultActions";
import { growWindowTo } from "../workspace/canvasCommands";
import { clearAllTapeCells, clearTapeCell, readTapeGrid, useTapeGrid, writeTapeGrid } from "./tapeGridActions";
import { MIN_CELL_WIDTH, type TapeBodySize, type TapeGridMetrics, tapeCellMinHeight, tapeGridMinSize, tapeRowHeight, tapeScrollAxes } from "./tapeGridLayout";
import { TapeCell } from "./TapeCell";
import { TapeEmptyCell } from "./TapeEmptyCell";
import { TapeMatrixToolbar } from "./TapeMatrixToolbar";
import { TapeVenueMenu } from "./TapeVenueMenu";
import "./tapeMatrix.css";
import { linkUserText } from "../status/linkText";

function readTapeGridMetrics(density: Density): TapeGridMetrics {
  const spec = densitySpec(density);
  const colheadH = readDensityCssPx("--win-colhead-h", spec.winColheadPx);
  const gap = readDensityCssPx("--win-gap", spec.winGapPx);
  return {
    gridPadX: readDensityCssPx("--win-pad-x", spec.winPadXPx),
    gridPadY: gap + 2,
    gridGap: gap + 2,
    cardHeadHeight: colheadH + 4,
    cardFootHeight: colheadH - 2,
  };
}

const FRAME = "[data-canvas-window], [data-dock-float], [data-dock-group]";

function frameChrome(body: HTMLElement): TapeBodySize | null {
  const frame = body.closest<HTMLElement>(FRAME);
  return frame && { width: Math.max(0, frame.offsetWidth - body.offsetWidth), height: Math.max(DOCK_TABS_HEIGHT, frame.offsetHeight - body.offsetHeight) };
}

function largestBodySize(body: HTMLElement | null): TapeBodySize {
  const area = useLayoutStore.getState().workspaceArea;
  const chrome = body && frameChrome(body);
  return area && chrome ? { width: area.w - chrome.width, height: area.h - chrome.height } : { width: 0, height: 0 };
}

export function TapeMatrixWindow({ id }: { id: WindowId }) {
  const density = useDensity();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const queryClient = useQueryClient();
  const rawWindow = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win && win.kind === "tape_matrix" ? win : undefined;
  });
  const windowLink = rawWindow?.link ?? null;
  const selectedCode = useLayoutStore((s) => (windowLink !== null ? (s.groupSymbols[windowLink] ?? null) : null));
  const grid = useTapeGrid(id);
  const { show: show } = useMemo(() => resolveTapeMatrixConfig(rawWindow), [rawWindow]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const venueAnchorRef = useRef<HTMLElement | null>(null);
  const [venueMenuIndex, setVenueMenuIndex] = useState<number | null>(null);
  const [bodySize, setBodySize] = useState({ width: 720, height: 434 });
  const metrics = useMemo(() => readTapeGridMetrics(density), [density]);
  const rowHeight = tapeRowHeight(bodySize, grid, show.totals, metrics);
  const cellCount = grid.cols * grid.rows;
  const filledCells = grid.cells.filter((cell) => cell !== null).length;

  useEffect(() => dropPendingOpen, []);

  useEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const sync = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width > 0 || height > 0) {
        setBodySize((prev) => ({
          width: width > 0 ? width : prev.width,
          height: height > 0 ? height : prev.height,
        }));
      }
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const growToFit = (shape: TapeGrid, totals: boolean) => {
    const body = bodyRef.current;
    const chrome = body && frameChrome(body);
    if (!body || !chrome) return;
    const now = tapeScrollAxes({ width: body.offsetWidth, height: body.offsetHeight }, shape, totals, metrics);
    if (!now.horizontal && !now.vertical) return;
    const need = tapeGridMinSize(shape, totals, metrics);
    const capped = tapeScrollAxes(largestBodySize(body), shape, totals, metrics);
    growWindowTo(id, {
      w: need.width + chrome.width + (capped.vertical ? browserScrollbarWidth() : 0),
      h: need.height + chrome.height + (capped.horizontal ? browserScrollbarWidth() : 0),
    });
  };

  const applyShape = (next: TapeGrid) => {
    writeTapeGrid(id, next);
    growToFit(next, show.totals);
  };

  const focusCell = useCallback((index: number) => {
    bodyRef.current?.querySelector<HTMLElement>(`[data-tape-cell="${index}"]`)?.focus();
  }, []);

  const openVenueMenu = useCallback((index: number, anchor: HTMLElement) => {
    venueAnchorRef.current = anchor;
    setVenueMenuIndex(index);
  }, []);

  const closeVenueMenu = useCallback(() => {
    const index = venueMenuIndex;
    setVenueMenuIndex(null);
    if (index !== null) queueMicrotask(() => focusCell(index));
  }, [focusCell, venueMenuIndex]);

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const element = (event.target as HTMLElement).closest<HTMLElement>("[data-tape-cell]");
    if (!element || event.target !== element || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = Number(element.dataset.tapeCell);
    const neighbour: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      ArrowDown: index + grid.cols,
      ArrowUp: index - grid.cols,
    };
    const target = neighbour[event.key];
    if (target !== undefined) {
      event.preventDefault();
      if (target >= 0 && target < cellCount) focusCell(target);
    } else if (event.key === "Enter") {
      event.preventDefault();
      useSelectionStore.getState().openTapeCellSearch({ windowId: id, index });
    } else if ((event.key === "Delete" || event.key === "Backspace") && grid.cells[index]) {
      event.preventDefault();
      clearTapeCell(queryClient, id, index);
      queueMicrotask(() => focusCell(index));
    }
  };

  const venueCell = venueMenuIndex === null ? null : (grid.cells[venueMenuIndex] ?? null);

  return (
    <div className="tm-window" data-testid="tape-matrix-window" data-link={windowLink ?? undefined}>
      <WindowHeadOr windowId={id} slot="inline"><TapeMatrixToolbar
        grid={grid}
        show={show}
        hiddenSymbols={hiddenSymbolCount(grid)}
        filledCells={filledCells}
        body={bodySize}
        metrics={metrics}
        largestBody={() => largestBodySize(bodyRef.current)}
        onResize={(cols, rows) => applyShape(resizeGrid(readTapeGrid(id), cols, rows))}
        onRevealHidden={() => applyShape(revealHidden(readTapeGrid(id)))}
        onToggleShow={(key: keyof TapeMatrixShow, checked) => {
          useLayoutStore.getState().setWindowTapeMatrix(id, { show: { ...show, [key]: checked } });
          if (key === "totals" && checked) growToFit(grid, true);
        }}
        onClearAll={() => clearAllTapeCells(id)}
      /></WindowHeadOr>
      <div ref={bodyRef} className="tm-body" data-testid="tape-matrix-body" style={{ "--tm-grid-pad-x": `${metrics.gridPadX}px`, "--tm-grid-pad-y": `${metrics.gridPadY}px`, "--tm-grid-gap": `${metrics.gridGap}px`, "--tm-head-h": `${metrics.cardHeadHeight}px`, "--tm-foot-h": `${metrics.cardFootHeight}px` } as CSSProperties}>
        {!connected ? (
          <FeedConnectGate message={linkUserText(link)} />
        ) : (
          <div
            className="tm-grid"
            data-testid="tape-matrix-grid"
            data-cols={grid.cols}
            data-rows={grid.rows}
            data-row-height={rowHeight}
            style={{
              gridTemplateColumns: `repeat(${grid.cols}, minmax(${MIN_CELL_WIDTH}px, 1fr))`,
              gridTemplateRows: `repeat(${grid.rows}, minmax(auto, 1fr))`,
              "--tm-cell-min": `${tapeCellMinHeight(rowHeight, show.totals, metrics)}px`,
            } as CSSProperties}
            onKeyDown={onGridKeyDown}
          >
            {Array.from({ length: grid.cols - 1 }, (_, index) => <i key={`column-${index}`} className="tm-line" data-line="column" style={{ gridColumn: `${index + 1} / ${index + 2}` }} aria-hidden="true" />)}
            {Array.from({ length: grid.rows - 1 }, (_, index) => <i key={`row-${index}`} className="tm-line" data-line="row" style={{ gridRow: `${index + 1} / ${index + 2}` }} aria-hidden="true" />)}
            {Array.from({ length: cellCount }, (_, index) => {
              const cell = grid.cells[index] ?? null;
              return cell === null ? (
                <TapeEmptyCell key={index} windowId={id} index={index} />
              ) : (
                <TapeCell
                  key={index}
                  windowId={id}
                  index={index}
                  symbol={cell.symbol}
                  venue={cell.venue}
                  scrollRoot={bodyRef}
                  rowHeight={rowHeight}
                  show={show}
                  selected={selectedCode === cell.symbol}
                  venueMenuOpen={venueMenuIndex === index}
                  onVenueMenu={openVenueMenu}
                />
              );
            })}
          </div>
        )}
      </div>
      {venueMenuIndex !== null && venueCell !== null && (
        <TapeVenueMenu windowId={id} index={venueMenuIndex} cell={venueCell} anchor={venueAnchorRef} onClose={closeVenueMenu} />
      )}
    </div>
  );
}
