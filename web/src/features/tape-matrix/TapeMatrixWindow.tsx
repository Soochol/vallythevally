import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { isStockCode } from "../../lib/symbol";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useLayoutStore } from "../../stores/layout";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { EmptyState } from "../overlay/State";
import { dropPendingOpen } from "../screener/resultActions";
import { TapeCard, priceToneClass, tapeRejectedMessage } from "./TapeCard";
import { maxFitColumns, tapeGridLayout } from "./tapeGridLayout";
import {
  type GridCols,
  MAX_TAPE_MATRIX_SYMBOLS,
  type TapeDepth,
  type TapeMatrixConfig,
  type TapeMatrixShow,
  loadTapeMatrixConfig,
  saveTapeMatrixConfig,
} from "./tapeMatrixConfig";
import { TapeMatrixToolbar } from "./TapeMatrixToolbar";
import "./tapeMatrix.css";

export {
  MAX_TAPE_MATRIX_SYMBOLS,
  loadTapeMatrixConfig,
  maxFitColumns,
  priceToneClass,
  saveTapeMatrixConfig,
  tapeRejectedMessage,
};
export type { GridCols, TapeDepth, TapeMatrixConfig, TapeMatrixShow };

export type TapeMatrixAddResult = "added" | "duplicate" | "invalid" | "limit";

const tapeMatrixAdders = new Map<WindowId, (code: SymbolCode) => TapeMatrixAddResult>();

export function addSymbolToTapeMatrix(id: WindowId, code: SymbolCode): TapeMatrixAddResult {
  const normalized = code.trim().toUpperCase();
  if (!isStockCode(normalized)) return "invalid";
  const adder = tapeMatrixAdders.get(id);
  if (adder) return adder(normalized);
  const config = loadTapeMatrixConfig(id);
  if (config.symbols.includes(normalized)) return "duplicate";
  if (config.symbols.length >= MAX_TAPE_MATRIX_SYMBOLS) return "limit";
  saveTapeMatrixConfig(id, { ...config, symbols: [...config.symbols, normalized] });
  return "added";
}

export function TapeMatrixWindow({ id }: { id: WindowId }) {
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const windowLink = useLayoutStore((s) => s.layout.windows.find((w) => w.id === id)?.link ?? null);
  const selectedCode = useLayoutStore((s) => (windowLink !== null ? (s.groupSymbols[windowLink] ?? null) : null));
  const [config, setConfig] = useState<TapeMatrixConfig>(() => loadTapeMatrixConfig(id));
  const symbolsRef = useRef(config.symbols);
  symbolsRef.current = config.symbols;
  const revisionRef = useRef(0);
  const undoListenersRef = useRef(new Set<() => void>());
  const bodyRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [bodySize, setBodySize] = useState({ width: 720, height: 434 });
  const [addOpen, setAddOpen] = useState(false);

  const notifyRevision = useCallback(() => {
    revisionRef.current += 1;
    for (const listener of undoListenersRef.current) listener();
  }, []);

  const updateSymbols = useCallback(
    (updater: (prev: readonly SymbolCode[]) => readonly SymbolCode[]) => {
      setConfig((prev) => {
        const next = updater(prev.symbols);
        if (next === prev.symbols) return prev;
        return { ...prev, symbols: next };
      });
      notifyRevision();
    },
    [notifyRevision],
  );

  const makeSymbolsUndo = useCallback(
    (previousSymbols: readonly SymbolCode[]): ToastUndo => {
      const targetRevision = revisionRef.current;
      let used = false;
      const available = () => !used && revisionRef.current === targetRevision;
      return {
        available,
        run: () => {
          if (!available()) return;
          used = true;
          updateSymbols(() => previousSymbols);
        },
        subscribe: (listener) => {
          undoListenersRef.current.add(listener);
          return () => {
            undoListenersRef.current.delete(listener);
          };
        },
      };
    },
    [updateSymbols],
  );

  useEffect(() => {
    saveTapeMatrixConfig(id, config);
  }, [id, config]);

  useEffect(() => {
    tapeMatrixAdders.set(id, (code) => {
      if (symbolsRef.current.includes(code)) return "duplicate";
      if (symbolsRef.current.length >= MAX_TAPE_MATRIX_SYMBOLS) return "limit";
      updateSymbols((prev) => (prev.includes(code) || prev.length >= MAX_TAPE_MATRIX_SYMBOLS ? prev : [...prev, code]));
      return "added";
    });
    return () => {
      tapeMatrixAdders.delete(id);
    };
  }, [id, updateSymbols]);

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

  const gridLayout = useMemo(
    () =>
      tapeGridLayout({
        bodyWidth: bodySize.width,
        bodyHeight: bodySize.height,
        count: config.symbols.length,
        cols: config.cols,
        depth: config.depth,
        showTotals: config.show.totals,
      }),
    [bodySize.width, bodySize.height, config.symbols.length, config.cols, config.depth, config.show.totals],
  );

  const pickSymbol = useCallback(
    (code: SymbolCode, displayName?: string): boolean => {
      if (symbolsRef.current.includes(code)) {
        const label = displayName ? `${displayName}(${code})` : code;
        useSelectionStore.getState().showToast(`${label}는 이미 호가 미니 그리드에 있습니다`);
        return false;
      }
      if (symbolsRef.current.length >= MAX_TAPE_MATRIX_SYMBOLS) {
        useSelectionStore.getState().showToast(`최대 ${MAX_TAPE_MATRIX_SYMBOLS}종목까지 감시할 수 있습니다`);
        return false;
      }
      updateSymbols((prev) => (prev.includes(code) || prev.length >= MAX_TAPE_MATRIX_SYMBOLS ? prev : [...prev, code]));
      return true;
    },
    [updateSymbols],
  );

  const clearAllSymbols = useCallback(() => {
    const previous = symbolsRef.current;
    if (previous.length === 0) return;
    updateSymbols(() => []);
    useSelectionStore.getState().showToast(`${previous.length}종목을 모두 비웠습니다`, makeSymbolsUndo(previous));
  }, [makeSymbolsUndo, updateSymbols]);

  return (
    <div className="tm-window" data-testid="tape-matrix-window" data-link={windowLink ?? undefined}>
      <TapeMatrixToolbar
        config={config}
        fitCols={gridLayout.fitCols}
        addOpen={addOpen}
        addButtonRef={addButtonRef}
        onToggleAdd={() => setAddOpen((was) => !was)}
        onCloseAdd={() => setAddOpen(false)}
        onPickSymbol={pickSymbol}
        onChangeDepth={(depth) => setConfig((prev) => ({ ...prev, depth }))}
        onChangeCols={(cols) => setConfig((prev) => ({ ...prev, cols }))}
        onToggleShow={(key, checked) => setConfig((prev) => ({ ...prev, show: { ...prev.show, [key]: checked } }))}
        onClearAll={clearAllSymbols}
      />
      <div ref={bodyRef} className="tm-body">
        {!connected ? (
          <FeedConnectGate message={link?.message} />
        ) : config.symbols.length === 0 ? (
          <EmptyState
            title="감시할 종목이 없습니다"
            action="종목 추가"
            onAction={() => setAddOpen(true)}
          />
        ) : (
          <div
            className="tm-grid"
            data-cols={config.cols}
            data-effective-cols={String(gridLayout.cols)}
            data-depth={String(gridLayout.depth)}
            data-testid="tape-matrix-grid"
            style={{ gridTemplateColumns: `repeat(${gridLayout.cols}, minmax(0, 1fr))` }}
          >
            {config.symbols.map((code) => (
              <TapeCard
                key={code}
                code={code}
                windowId={id}
                scrollRoot={bodyRef}
                depth={gridLayout.depth}
                rowHeight={gridLayout.rowHeight}
                show={config.show}
                selected={selectedCode === code}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
