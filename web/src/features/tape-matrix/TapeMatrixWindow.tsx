import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { type Density, densitySpec } from "../../persist/density";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useLayoutStore } from "../../stores/layout";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { useDensity } from "../../stores/ui";
import { readDensityCssPx } from "../../styles/cssDensity";
import { PlusIcon, StarIcon } from "../../ui/icons";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { EmptyState } from "../overlay/State";
import { dropPendingOpen } from "../screener/resultActions";
import { TapeCard } from "./TapeCard";
import { TapeGroupMenu, type TapeGroupEntry, appendFromGroup, fillFromGroup } from "./TapeGroupMenu";
import { tapeGridLayout, type TapeGridMetrics } from "./tapeGridLayout";
import { checkTapeMatrixAdd, type GridCols, MAX_TAPE_MATRIX_SYMBOLS, resolveLegacyConfig, symbolsPatch, tapeMatrixAddNotice, type TapeDepth } from "./legacyConfig";
import { TapeMatrixToolbar, TapeSearchPopover } from "./TapeMatrixToolbar";
import "./tapeMatrix.css";
import { linkUserText } from "../status/linkText";

interface ReplaceState {
  readonly code: SymbolCode;
  readonly name: string;
  readonly anchor: HTMLElement;
}

function readTapeGridMetrics(density: Density): TapeGridMetrics {
  const spec = densitySpec(density);
  const chipH = readDensityCssPx("--win-chip-h", spec.winChipPx);
  const colheadH = readDensityCssPx("--win-colhead-h", spec.winColheadPx);
  const gap = readDensityCssPx("--win-gap", spec.winGapPx);
  return {
    gridPad: gap + 2,
    gridGap: gap + 2,
    cardHeadHeight: colheadH + 4,
    cardFootHeight: colheadH - 2,
    rowRegular: chipH + 2,
    rowCompact: chipH,
  };
}

export function TapeMatrixWindow({ id }: { id: WindowId }) {
  const density = useDensity();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const rawWindow = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win && win.kind === "tape_matrix" ? win : undefined;
  });
  const windowLink = rawWindow?.link ?? null;
  const selectedCode = useLayoutStore((s) => (windowLink !== null ? (s.groupSymbols[windowLink] ?? null) : null));
  const [cols, setCols] = useState<GridCols>("auto");
  const [depth, setDepth] = useState<TapeDepth>("fit");
  const config = useMemo(() => resolveLegacyConfig(rawWindow, cols, depth), [rawWindow, cols, depth]);
  const symbolsRef = useRef(config.symbols);
  symbolsRef.current = config.symbols;
  const bodyRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const groupButtonRef = useRef<HTMLButtonElement>(null);
  const replaceAnchorRef = useRef<HTMLElement | null>(null);
  const [bodySize, setBodySize] = useState({ width: 720, height: 434 });
  const gridMetrics = useMemo(() => readTapeGridMetrics(density), [density]);
  const [addOpen, setAddOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [replaceState, setReplaceState] = useState<ReplaceState | null>(null);
  const [draggingCode, setDraggingCode] = useState<SymbolCode | null>(null);
  const [dragOverCode, setDragOverCode] = useState<SymbolCode | null>(null);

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
        metrics: gridMetrics,
      }),
    [bodySize.width, bodySize.height, config.symbols.length, config.cols, config.depth, config.show.totals, editMode, gridMetrics],
  );

  const setSymbols = useCallback(
    (symbols: readonly SymbolCode[]) => {
      useLayoutStore.getState().setWindowTapeMatrix(id, symbolsPatch(symbols));
    },
    [id],
  );

  const makeSymbolsUndo = useCallback(
    (previousSymbols: readonly SymbolCode[]): ToastUndo => {
      const targetRevision = useLayoutStore.getState().revision;
      const targetLayoutId = useLayoutStore.getState().layout.id;
      let used = false;
      const available = () => {
        const state = useLayoutStore.getState();
        return !used && state.layout.id === targetLayoutId && state.revision === targetRevision;
      };
      return {
        available,
        run: () => {
          if (!available()) return;
          used = true;
          useLayoutStore.getState().setWindowTapeMatrix(id, symbolsPatch(previousSymbols));
        },
        subscribe: (listener) => useLayoutStore.subscribe(listener),
      };
    },
    [id],
  );

  const pickSymbol = useCallback(
    (code: SymbolCode, displayName?: string): boolean => {
      const check = checkTapeMatrixAdd(symbolsRef.current, code);
      if (check === "invalid") return false;
      if (check !== "added") {
        useSelectionStore.getState().showToast(tapeMatrixAddNotice(check, code, displayName));
        return false;
      }
      setSymbols([...symbolsRef.current, code]);
      return true;
    },
    [setSymbols],
  );

  const pickReplacement = useCallback(
    (code: SymbolCode, displayName?: string): boolean => {
      const target = replaceState;
      if (!target) return false;
      if (symbolsRef.current.includes(code)) {
        useSelectionStore.getState().showToast(tapeMatrixAddNotice("duplicate", code, displayName));
        return false;
      }
      const previous = symbolsRef.current;
      const index = previous.indexOf(target.code);
      if (index < 0) return false;
      const next = [...previous];
      next[index] = code;
      setSymbols(next);
      useSelectionStore
        .getState()
        .showToast(`${target.name} → ${displayName ?? code}`, makeSymbolsUndo(previous));
      return true;
    },
    [makeSymbolsUndo, replaceState, setSymbols],
  );

  const clearAllSymbols = useCallback(() => {
    const previous = symbolsRef.current;
    if (previous.length === 0) return;
    setEditMode(false);
    setReplaceState(null);
    setSymbols([]);
    useSelectionStore.getState().showToast(`${previous.length}종목을 모두 비웠습니다`, makeSymbolsUndo(previous));
  }, [makeSymbolsUndo, setSymbols]);

  const fillGroup = useCallback(
    (entry: TapeGroupEntry) => {
      const previous = symbolsRef.current;
      const result = fillFromGroup(entry.symbols);
      if (result.symbols.length === 0) return;
      setSymbols(result.symbols);
      const message =
        result.truncated > 0
          ? `${entry.name} ${result.total}종목 중 앞 ${MAX_TAPE_MATRIX_SYMBOLS}종목으로 바꿨습니다 (${result.truncated}종목 생략)`
          : `${entry.name} ${result.symbols.length}종목으로 바꿨습니다`;
      useSelectionStore.getState().showToast(message, makeSymbolsUndo(previous));
    },
    [makeSymbolsUndo, setSymbols],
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
              ? tapeMatrixAddNotice("limit", previous[0]!)
              : "더할 종목이 없습니다",
          );
        return;
      }
      setSymbols(result.next);
      const message =
        result.skipped > 0
          ? `${entry.name}에서 ${result.added}종목을 더했습니다 (${result.skipped}종목은 자리가 없음)`
          : `${entry.name}에서 ${result.added}종목을 더했습니다`;
      useSelectionStore.getState().showToast(message, makeSymbolsUndo(previous));
    },
    [makeSymbolsUndo, setSymbols],
  );

  const moveSymbol = useCallback(
    (from: number, to: number) => {
      const prev = symbolsRef.current;
      if (from < 0 || from >= prev.length || to < 0 || to >= prev.length || from === to) return;
      const next = [...prev];
      const [picked] = next.splice(from, 1);
      if (picked === undefined) return;
      next.splice(to, 0, picked);
      setSymbols(next);
    },
    [setSymbols],
  );

  const removeSymbol = useCallback(
    (code: SymbolCode, name: string) => {
      const previous = symbolsRef.current;
      if (!previous.includes(code)) return;
      if (replaceState?.code === code) setReplaceState(null);
      setSymbols(previous.filter((item) => item !== code));
      useSelectionStore.getState().showToast(`${name}을(를) 뺐습니다`, makeSymbolsUndo(previous));
    },
    [makeSymbolsUndo, replaceState, setSymbols],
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
        onChangeDepth={setDepth}
        onChangeCols={setCols}
        onToggleShow={(key, checked) =>
          useLayoutStore.getState().setWindowTapeMatrix(id, { show: { ...config.show, [key]: checked } })
        }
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
      <div
        ref={bodyRef}
        className="tm-body"
        style={{
          "--tm-grid-pad": `${gridMetrics.gridPad}px`,
          "--tm-grid-gap": `${gridMetrics.gridGap}px`,
          "--tm-head-h": `${gridMetrics.cardHeadHeight}px`,
          "--tm-foot-h": `${gridMetrics.cardFootHeight}px`,
        } as CSSProperties}
      >
        {!connected ? (
          <FeedConnectGate message={linkUserText(link)} />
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
