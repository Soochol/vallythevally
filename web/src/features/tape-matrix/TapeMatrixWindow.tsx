import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { isStockCode } from "../../lib/symbol";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useLayoutStore } from "../../stores/layout";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { PlusIcon, StarIcon } from "../icons";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { EmptyState } from "../overlay/State";
import { dropPendingOpen } from "../screener/resultActions";
import { TapeCard, priceToneClass, tapeRejectedMessage } from "./TapeCard";
import { TapeGroupMenu, type TapeGroupEntry, appendFromGroup, fillFromGroup } from "./TapeGroupMenu";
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
import { TapeMatrixToolbar, TapeSearchPopover } from "./TapeMatrixToolbar";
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

interface ReplaceState {
  readonly code: SymbolCode;
  readonly name: string;
  readonly anchor: HTMLElement;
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
  const groupButtonRef = useRef<HTMLButtonElement>(null);
  const replaceAnchorRef = useRef<HTMLElement | null>(null);
  const [bodySize, setBodySize] = useState({ width: 720, height: 434 });
  const [addOpen, setAddOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [replaceState, setReplaceState] = useState<ReplaceState | null>(null);
  const [draggingCode, setDraggingCode] = useState<SymbolCode | null>(null);
  const [dragOverCode, setDragOverCode] = useState<SymbolCode | null>(null);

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
        allowGhost: !editMode,
      }),
    [bodySize.width, bodySize.height, config.symbols.length, config.cols, config.depth, config.show.totals, editMode],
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

  const pickReplacement = useCallback(
    (code: SymbolCode, displayName?: string): boolean => {
      const target = replaceState;
      if (!target) return false;
      if (symbolsRef.current.includes(code)) {
        const label = displayName ? `${displayName}(${code})` : code;
        useSelectionStore.getState().showToast(`${label}는 이미 호가 미니 그리드에 있습니다`);
        return false;
      }
      const previous = symbolsRef.current;
      updateSymbols((prev) => {
        const index = prev.indexOf(target.code);
        if (index < 0) return prev;
        const next = [...prev];
        next[index] = code;
        return next;
      });
      useSelectionStore
        .getState()
        .showToast(`${target.name} → ${displayName ?? code}`, makeSymbolsUndo(previous));
      return true;
    },
    [makeSymbolsUndo, replaceState, updateSymbols],
  );

  const clearAllSymbols = useCallback(() => {
    const previous = symbolsRef.current;
    if (previous.length === 0) return;
    setEditMode(false);
    setReplaceState(null);
    updateSymbols(() => []);
    useSelectionStore.getState().showToast(`${previous.length}종목을 모두 비웠습니다`, makeSymbolsUndo(previous));
  }, [makeSymbolsUndo, updateSymbols]);

  const fillGroup = useCallback(
    (entry: TapeGroupEntry) => {
      const previous = symbolsRef.current;
      const result = fillFromGroup(entry.symbols);
      if (result.symbols.length === 0) return;
      updateSymbols(() => result.symbols);
      const message =
        result.truncated > 0
          ? `${entry.name} ${result.total}종목 중 앞 ${MAX_TAPE_MATRIX_SYMBOLS}종목으로 바꿨습니다 (${result.truncated}종목 생략)`
          : `${entry.name} ${result.symbols.length}종목으로 바꿨습니다`;
      useSelectionStore.getState().showToast(message, makeSymbolsUndo(previous));
    },
    [makeSymbolsUndo, updateSymbols],
  );

  const appendGroup = useCallback(
    (entry: TapeGroupEntry) => {
      const previous = symbolsRef.current;
      const result = appendFromGroup(previous, entry.symbols);
      if (result.added === 0) {
        useSelectionStore
          .getState()
          .showToast(
            previous.length >= MAX_TAPE_MATRIX_SYMBOLS
              ? `최대 ${MAX_TAPE_MATRIX_SYMBOLS}종목까지 감시할 수 있습니다`
              : "더할 종목이 없습니다",
          );
        return;
      }
      updateSymbols(() => result.next);
      const message =
        result.skipped > 0
          ? `${entry.name}에서 ${result.added}종목을 더했습니다 (${result.skipped}종목은 자리가 없음)`
          : `${entry.name}에서 ${result.added}종목을 더했습니다`;
      useSelectionStore.getState().showToast(message, makeSymbolsUndo(previous));
    },
    [makeSymbolsUndo, updateSymbols],
  );

  const moveSymbol = useCallback(
    (from: number, to: number) => {
      updateSymbols((prev) => {
        if (from < 0 || from >= prev.length || to < 0 || to >= prev.length || from === to) return prev;
        const next = [...prev];
        const [picked] = next.splice(from, 1);
        if (picked === undefined) return prev;
        next.splice(to, 0, picked);
        return next;
      });
    },
    [updateSymbols],
  );

  const removeSymbol = useCallback(
    (code: SymbolCode, name: string) => {
      const previous = symbolsRef.current;
      if (!previous.includes(code)) return;
      if (replaceState?.code === code) setReplaceState(null);
      updateSymbols((prev) => prev.filter((item) => item !== code));
      useSelectionStore.getState().showToast(`${name}을(를) 뺐습니다`, makeSymbolsUndo(previous));
    },
    [makeSymbolsUndo, replaceState, updateSymbols],
  );

  const requestReplace = useCallback((code: SymbolCode, name: string, anchor: HTMLElement) => {
    replaceAnchorRef.current = anchor;
    setReplaceState({ code, name, anchor });
  }, []);

  const handleCardDragStart = useCallback((code: SymbolCode) => {
    setDraggingCode(code);
  }, []);

  const handleCardDragOver = useCallback(
    (code: SymbolCode) => {
      if (draggingCode === null || draggingCode === code) {
        setDragOverCode(null);
        return;
      }
      setDragOverCode(code);
    },
    [draggingCode],
  );

  const handleCardDrop = useCallback(
    (targetCode: SymbolCode) => {
      if (draggingCode !== null && draggingCode !== targetCode) {
        const list = symbolsRef.current;
        const from = list.indexOf(draggingCode);
        const to = list.indexOf(targetCode);
        if (from >= 0 && to >= 0) moveSymbol(from, to);
      }
      setDraggingCode(null);
      setDragOverCode(null);
    },
    [draggingCode, moveSymbol],
  );

  const handleCardDragEnd = useCallback(() => {
    setDraggingCode(null);
    setDragOverCode(null);
  }, []);

  const toggleEditMode = useCallback(() => {
    setEditMode((was) => !was);
    setAddOpen(false);
    setGroupOpen(false);
    setReplaceState(null);
    setDraggingCode(null);
    setDragOverCode(null);
  }, []);

  const groupMenu = (
    <TapeGroupMenu
      open={groupOpen}
      buttonRef={groupButtonRef}
      onToggle={() => {
        setAddOpen(false);
        setGroupOpen((was) => !was);
      }}
      onClose={() => setGroupOpen(false)}
      onFill={fillGroup}
      onAppend={appendGroup}
    />
  );

  return (
    <div
      className="tm-window"
      data-testid="tape-matrix-window"
      data-link={windowLink ?? undefined}
      data-edit={editMode ? "" : undefined}
    >
      <TapeMatrixToolbar
        config={config}
        fitCols={gridLayout.fitCols}
        editMode={editMode}
        addOpen={addOpen}
        addButtonRef={addButtonRef}
        onToggleAdd={() => {
          setGroupOpen(false);
          setAddOpen((was) => !was);
        }}
        onCloseAdd={() => setAddOpen(false)}
        onPickSymbol={pickSymbol}
        onChangeDepth={(depth) => setConfig((prev) => ({ ...prev, depth }))}
        onChangeCols={(cols) => setConfig((prev) => ({ ...prev, cols }))}
        onToggleShow={(key, checked) => setConfig((prev) => ({ ...prev, show: { ...prev.show, [key]: checked } }))}
        onToggleEdit={toggleEditMode}
        onClearAll={clearAllSymbols}
        groupSlot={groupMenu}
      />
      {replaceState !== null && (
        <TapeSearchPopover
          anchor={replaceAnchorRef}
          symbols={config.symbols}
          replaceTarget={{ code: replaceState.code, name: replaceState.name }}
          onPick={pickReplacement}
          onClose={() => setReplaceState(null)}
        />
      )}
      <div ref={bodyRef} className="tm-body">
        {!connected ? (
          <FeedConnectGate message={link?.message} />
        ) : config.symbols.length === 0 ? (
          <EmptyState title="감시할 종목이 없습니다">
            <p className="tm-empty-desc">종목을 더하거나 관심종목 그룹으로 한 번에 채우세요.</p>
            <div className="tm-empty-actions">
              <button
                type="button"
                className="tm-tb-btn tm-tb-btn-primary"
                onClick={() => setAddOpen(true)}
              >
                <PlusIcon size={12} />
                <span>종목 추가</span>
              </button>
              <button
                type="button"
                className="tm-tb-btn"
                onClick={() => setGroupOpen(true)}
              >
                <StarIcon size={12} />
                <span>관심그룹으로 채우기</span>
              </button>
            </div>
          </EmptyState>
        ) : (
          <div
            className="tm-grid"
            data-cols={config.cols}
            data-effective-cols={String(gridLayout.cols)}
            data-depth={String(gridLayout.depth)}
            data-testid="tape-matrix-grid"
            style={{ gridTemplateColumns: `repeat(${gridLayout.cols}, minmax(0, 1fr))` }}
          >
            {config.symbols.map((code, index) => (
              <TapeCard
                key={code}
                code={code}
                index={index}
                total={config.symbols.length}
                windowId={id}
                scrollRoot={bodyRef}
                depth={gridLayout.depth}
                rowHeight={gridLayout.rowHeight}
                show={config.show}
                selected={selectedCode === code}
                editMode={editMode}
                dragging={draggingCode === code}
                dragOver={dragOverCode === code}
                onMove={moveSymbol}
                onReplaceRequest={requestReplace}
                onRemove={removeSymbol}
                onCardDragStart={handleCardDragStart}
                onCardDragOver={handleCardDragOver}
                onCardDrop={handleCardDrop}
                onCardDragEnd={handleCardDragEnd}
              />
            ))}
            {gridLayout.ghost && (
              <div
                className="tm-ghost"
                data-testid="tape-ghost-card"
                style={{ minHeight: `${Math.min(gridLayout.cardHeight, 140)}px` }}
              >
                <span>
                  빈 칸 · {MAX_TAPE_MATRIX_SYMBOLS - config.symbols.length}종목 더 넣을 수 있음
                </span>
                <div className="tm-ghost-actions">
                  <button
                    type="button"
                    className="tm-tb-btn"
                    onClick={() => setAddOpen(true)}
                  >
                    <PlusIcon size={12} />
                    <span>종목</span>
                  </button>
                  <button
                    type="button"
                    className="tm-tb-btn"
                    onClick={() => setGroupOpen(true)}
                  >
                    <StarIcon size={12} />
                    <span>관심그룹</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
