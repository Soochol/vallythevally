import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HeatmapBoard } from "../../api/generated/HeatmapBoard";
import type { HeatmapTheme } from "../../api/generated/HeatmapTheme";
import type { HeatmapThemeOrder } from "../../api/generated/HeatmapThemeOrder";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { CatalogTheme } from "../../api/generated/contract/CatalogTheme";
import { changeThemesNow } from "../../api/heatmapThemes";
import { ApiRequestError } from "../../api/http";
import {
  type CatalogImportMode,
  type CatalogImportReport,
  importCatalogNotices,
  importCatalogThemes,
} from "../../lib/heatmapCatalog";
import {
  addSymbolToTheme,
  createTheme,
  deleteTheme,
  importNotices,
  importWatchlistGroups,
  MAX_THEME_SYMBOLS,
  moveItem,
  moveSymbol,
  removeSymbolFromTheme,
  renameTheme,
  transferSymbol,
} from "../../lib/heatmapThemes";
import { isTypingTarget } from "../../lib/typingTarget";
import { quoteBook } from "../../stores/realtime";
import { runLatestToastUndo, type ToastUndo, useSelectionStore } from "../../stores/selection";
import type { HeatmapSettings, HeatmapView, ViewSortPrefs } from "./settings";
import { createSerialQueue, projectBoardThemes, snapshotVisualThemes, themesFromBoard, type LiveMemberQuote } from "./themeInlineEdit";

export type SaveIndicatorState = "idle" | "saving" | "saved" | "error";

interface ViewSortChange {
  view: HeatmapView;
  next: Partial<ViewSortPrefs>;
  prev: Partial<ViewSortPrefs>;
}

interface UndoEntry {
  id: number;
  prevThemes: HeatmapTheme[];
  restoreSort?: { view: HeatmapView; prev: Partial<ViewSortPrefs> };
  undoTransform: (themes: HeatmapTheme[]) => HeatmapTheme[];
  used: boolean;
}

export interface InlineEditActions {
  saveState: SaveIndicatorState;
  isEditingBusy: boolean;
  justCreatedId: string | null;
  clearJustCreated(): void;
  create(name: string): { ok: true; id: string } | { ok: false; problem: string };
  rename(id: string, name: string): { ok: true } | { ok: false; problem: string };
  removeTheme(id: string): void;
  reorderTheme(fromId: string, targetId: string, after: boolean): void;
  reorderSymbol(themeId: string, code: SymbolCode, targetCode: SymbolCode, after: boolean): void;
  transferStock(fromId: string, toId: string, code: SymbolCode, options?: { copy?: boolean; targetCode?: SymbolCode; after?: boolean }): void;
  addSymbol(themeId: string, code: SymbolCode, symbolName: string): void;
  removeSymbol(themeId: string, code: SymbolCode, symbolName: string): void;
  importFromWatchlist(groups: readonly WatchGroup[]): string[];
  importFromCatalog(catalogThemes: readonly CatalogTheme[], pickedIds: ReadonlySet<string>, mode: CatalogImportMode): CatalogImportReport;
  applyCatalogAutoUpdate<R>(transform: (latest: HeatmapTheme[]) => { themes: HeatmapTheme[]; result: R }): Promise<{ ok: true; saved: boolean; result: R } | { ok: false; error: unknown }>;
  revertCatalogAutoUpdate(transform: (latest: HeatmapTheme[]) => HeatmapTheme[]): Promise<{ ok: true; saved: boolean } | { ok: false; error: unknown }>;
}

const MAX_UNDO_HISTORY = 30;
const SAVED_IDLE_DELAY_MS = 1800;

const failureText = (error: unknown) =>
  `테마를 저장하지 못했습니다: ${error instanceof ApiRequestError ? error.message : "알 수 없는 오류가 났습니다"}`;

function toast(text: string, undo?: ToastUndo, tone?: "info" | "warning" | "error") {
  useSelectionStore.getState().showToast(text, tone ? { tone, undo } : undo);
}

function makeToastUndo(entry: UndoEntry, runUndo: (entry: UndoEntry) => void): ToastUndo {
  return {
    available: () => !entry.used,
    run: () => runUndo(entry),
  };
}

export function useHeatmapInlineEdit(
  boardData: HeatmapBoard | undefined,
  settings: HeatmapSettings,
  onChangeViewSort: (view: HeatmapView, patch: Partial<ViewSortPrefs>) => void,
  names: ReadonlyMap<SymbolCode, string>,
) {
  const client = useQueryClient();
  const [optimisticThemes, setOptimisticThemes] = useState<HeatmapTheme[] | null>(null);
  const [requestedOrder, setRequestedOrder] = useState<HeatmapThemeOrder | null>(null);
  const [savedThemesAwaitingBoard, setSavedThemesAwaitingBoard] = useState<HeatmapTheme[] | null>(null);
  const [extraNames, setExtraNames] = useState<ReadonlyMap<SymbolCode, string>>(() => new Map());
  const [saveState, setSaveState] = useState<SaveIndicatorState>("idle");
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);

  const enqueueRef = useRef<ReturnType<typeof createSerialQueue> | null>(null);
  if (enqueueRef.current === null) enqueueRef.current = createSerialQueue();
  const pendingRef = useRef(0);
  const optimisticRef = useRef<HeatmapTheme[] | null>(null);
  const undoStackRef = useRef<UndoEntry[]>([]);
  const undoSeqRef = useRef(0);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
  }, []);

  const liveQuoteOf = useCallback((code: SymbolCode): LiveMemberQuote | null => {
    const quote = quoteBook.get(code).quote;
    return quote ? { price: quote.price, changeRate: quote.changeRate, tradedMillionWon: quote.tradedMillionWon } : null;
  }, []);

  useEffect(() => {
    setRequestedOrder((requested) => (requested === null || requested === settings.order ? requested : settings.order));
  }, [settings.order]);

  useEffect(() => {
    if (savedThemesAwaitingBoard === null || boardData?.order !== requestedOrder) return;
    setSavedThemesAwaitingBoard(null);
    setRequestedOrder(null);
  }, [boardData, requestedOrder, savedThemesAwaitingBoard]);

  const shownThemes = optimisticThemes ?? savedThemesAwaitingBoard;
  const shownOrder = requestedOrder ?? settings.order;

  const displayBoard = useMemo(() => {
    if (!boardData) return undefined;
    if (shownThemes === null) return boardData;
    return projectBoardThemes(boardData, shownThemes, shownOrder, liveQuoteOf, extraNames);
  }, [boardData, shownThemes, shownOrder, liveQuoteOf, extraNames]);

  const currentThemes = useCallback((): HeatmapTheme[] => {
    if (optimisticRef.current !== null) return optimisticRef.current;
    if (savedThemesAwaitingBoard !== null) return savedThemesAwaitingBoard;
    return boardData ? themesFromBoard(boardData) : [];
  }, [boardData, savedThemesAwaitingBoard]);

  const finishJob = useCallback((failed: boolean) => {
    pendingRef.current = Math.max(0, pendingRef.current - 1);
    if (pendingRef.current > 0) return;
    const savedThemes = optimisticRef.current;
    optimisticRef.current = null;
    setOptimisticThemes(null);
    setSavedThemesAwaitingBoard(failed ? null : savedThemes);
    if (failed || savedThemes === null) setRequestedOrder(null);
    if (failed) {
      setSaveState("error");
      return;
    }
    setSaveState("saved");
    if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => {
      savedTimerRef.current = null;
      setSaveState((state) => (state === "saved" ? "idle" : state));
    }, SAVED_IDLE_DELAY_MS);
  }, []);

  const runUndoEntry = useCallback((entry: UndoEntry) => {
    if (entry.used) return;
    entry.used = true;
    undoStackRef.current = undoStackRef.current.filter((item) => item.id !== entry.id);
    optimisticRef.current = entry.prevThemes;
    setOptimisticThemes(entry.prevThemes);
    if (entry.restoreSort) {
      if (entry.restoreSort.view === settings.view && entry.restoreSort.prev.order !== undefined) {
        setRequestedOrder(entry.restoreSort.prev.order);
      }
      onChangeViewSort(entry.restoreSort.view, entry.restoreSort.prev);
    }
    pendingRef.current += 1;
    setSaveState("saving");
    void enqueueRef.current!(async () => {
      try {
        await changeThemesNow(client, (latest) => ({ themes: entry.undoTransform(latest), result: undefined }));
        finishJob(false);
        toast("이전 상태로 되돌렸습니다");
      } catch (error) {
        finishJob(true);
        toast(failureText(error), undefined, "error");
      }
    });
  }, [client, finishJob, onChangeViewSort, settings.view]);

  const runUndoRef = useRef(runUndoEntry);
  useEffect(() => {
    runUndoRef.current = runUndoEntry;
  }, [runUndoEntry]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.code !== "KeyZ" && event.key.toLowerCase() !== "z") return;
      if (isTypingTarget(event.target)) return;
      const top = undoStackRef.current.at(-1);
      if (!runLatestToastUndo()) {
        if (!top) return;
        runUndoEntry(top);
      }
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [runUndoEntry]);

  const commit = useCallback((spec: {
    nextThemes: HeatmapTheme[];
    transform: (latest: HeatmapTheme[]) => HeatmapTheme[];
    undoTransform: (latest: HeatmapTheme[]) => HeatmapTheme[];
    message?: string;
    sortChange?: ViewSortChange;
  }) => {
    const prevThemes = currentThemes();
    const entry: UndoEntry = {
      id: ++undoSeqRef.current,
      prevThemes,
      restoreSort: spec.sortChange ? { view: spec.sortChange.view, prev: spec.sortChange.prev } : undefined,
      undoTransform: spec.undoTransform,
      used: false,
    };
    undoStackRef.current = [...undoStackRef.current.slice(-(MAX_UNDO_HISTORY - 1)), entry];
    optimisticRef.current = spec.nextThemes;
    setOptimisticThemes(spec.nextThemes);
    setRequestedOrder(spec.sortChange?.next.order ?? settings.order);
    if (spec.sortChange) onChangeViewSort(spec.sortChange.view, spec.sortChange.next);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
    pendingRef.current += 1;
    setSaveState("saving");
    const undo = makeToastUndo(entry, (item) => runUndoRef.current(item));
    if (spec.message) toast(spec.message, undo);

    void enqueueRef.current!(async () => {
      try {
        await changeThemesNow(client, (latest) => ({ themes: spec.transform(latest), result: undefined }));
        finishJob(false);
      } catch (error) {
        entry.used = true;
        undoStackRef.current = undoStackRef.current.filter((item) => item.id !== entry.id);
        if (spec.sortChange) onChangeViewSort(spec.sortChange.view, spec.sortChange.prev);
        finishJob(true);
        toast(failureText(error), undefined, "error");
      }
    });
  }, [client, currentThemes, finishJob, onChangeViewSort, settings.order]);

  const create = useCallback((rawName: string): { ok: true; id: string } | { ok: false; problem: string } => {
    const name = rawName.trim();
    const id = crypto.randomUUID();
    const result = createTheme(currentThemes(), id, name);
    if (!result.ok) return { ok: false, problem: result.problem };
    setJustCreatedId(id);
    commit({
      nextThemes: result.themes,
      transform: (latest) => {
        const applied = createTheme(latest, id, name);
        return applied.ok ? applied.themes : latest;
      },
      undoTransform: (latest) => deleteTheme(latest, id),
      message: `‘${name}’ 테마를 추가했습니다`,
    });
    return { ok: true, id };
  }, [commit, currentThemes]);

  const rename = useCallback((id: string, rawName: string): { ok: true } | { ok: false; problem: string } => {
    const name = rawName.trim();
    const themes = currentThemes();
    const target = themes.find((theme) => theme.id === id);
    if (!target || target.name === name) return { ok: true };
    const result = renameTheme(themes, id, name);
    if (!result.ok) {
      toast(result.problem, undefined, "warning");
      return { ok: false, problem: result.problem };
    }
    const oldName = target.name;
    commit({
      nextThemes: result.themes,
      transform: (latest) => {
        const applied = renameTheme(latest, id, name);
        return applied.ok ? applied.themes : latest;
      },
      undoTransform: (latest) => {
        const reverted = renameTheme(latest, id, oldName);
        return reverted.ok ? reverted.themes : latest;
      },
      message: `테마 이름을 바꿨습니다: ${oldName} → ${name}`,
    });
    return { ok: true };
  }, [commit, currentThemes]);

  const removeTheme = useCallback((id: string) => {
    const themes = currentThemes();
    const index = themes.findIndex((theme) => theme.id === id);
    if (index < 0) return;
    const removed = themes[index]!;
    let storedIndex = index;
    commit({
      nextThemes: deleteTheme(themes, id),
      transform: (latest) => {
        const found = latest.findIndex((theme) => theme.id === id);
        if (found >= 0) storedIndex = found;
        return deleteTheme(latest, id);
      },
      undoTransform: (latest) => {
        if (latest.some((theme) => theme.id === removed.id)) return latest;
        const insertAt = Math.min(storedIndex, latest.length);
        return [...latest.slice(0, insertAt), removed, ...latest.slice(insertAt)];
      },
      message: `‘${removed.name}’ 테마를 지웠습니다`,
    });
  }, [commit, currentThemes]);

  const reorderTheme = useCallback((fromId: string, targetId: string, after: boolean) => {
    if (fromId === targetId) return;
    const visual = displayBoard ? themesFromBoard(displayBoard) : currentThemes();
    const switchingOrder = settings.order !== "custom";
    const base = switchingOrder ? visual : currentThemes();
    const fromIndex = base.findIndex((theme) => theme.id === fromId);
    const targetIndex = base.findIndex((theme) => theme.id === targetId);
    if (fromIndex < 0 || targetIndex < 0) return;
    const slot = targetIndex + (after ? 1 : 0);
    const toIndex = slot > fromIndex ? slot - 1 : slot;
    if (fromIndex === toIndex) return;
    const nextThemes = moveItem(base, fromIndex, toIndex);
    const orderedIds = nextThemes.map((theme) => theme.id);
    commit({
      nextThemes,
      transform: (latest) => {
        if (!switchingOrder) {
          const curFrom = latest.findIndex((theme) => theme.id === fromId);
          const curTarget = latest.findIndex((theme) => theme.id === targetId);
          if (curFrom < 0 || curTarget < 0) return latest;
          const curSlot = curTarget + (after ? 1 : 0);
          return moveItem(latest, curFrom, curSlot > curFrom ? curSlot - 1 : curSlot);
        }
        const byId = new Map(latest.map((theme) => [theme.id, theme] as const));
        const head = orderedIds.flatMap((id) => {
          const found = byId.get(id);
          if (found) byId.delete(id);
          return found ? [found] : [];
        });
        return [...head, ...byId.values()];
      },
      undoTransform: () => base,
      sortChange: switchingOrder ? { view: settings.view, next: { order: "custom" }, prev: { order: settings.order } } : undefined,
      message: switchingOrder ? "테마 순서를 '내 순서'로 전환하고 위치를 옮겼습니다" : "테마 위치를 옮겼습니다",
    });
  }, [commit, currentThemes, displayBoard, settings.order, settings.view]);

  const reorderSymbol = useCallback((themeId: string, code: SymbolCode, targetCode: SymbolCode, after: boolean) => {
    if (code === targetCode) return;
    const switchingSort = settings.sort !== "custom";
    const base = switchingSort && displayBoard
      ? snapshotVisualThemes(displayBoard.themes, settings.sort, names)
      : currentThemes();
    const targetTheme = base.find((theme) => theme.id === themeId);
    if (!targetTheme) return;
    const fromIndex = targetTheme.symbols.indexOf(code);
    const targetIndex = targetTheme.symbols.indexOf(targetCode);
    if (fromIndex < 0 || targetIndex < 0) return;
    const slot = targetIndex + (after ? 1 : 0);
    const toIndex = slot > fromIndex ? slot - 1 : slot;
    if (fromIndex === toIndex) return;
    const nextThemes = moveSymbol(base, themeId, fromIndex, toIndex);
    const orderedSymbolsByTheme = new Map(nextThemes.map((theme) => [theme.id, theme.symbols] as const));
    const stockName = names.get(code) ?? extraNames.get(code) ?? code;
    commit({
      nextThemes,
      transform: (latest) => {
        if (!switchingSort) {
          const latestTheme = latest.find((theme) => theme.id === themeId);
          if (!latestTheme) return latest;
          const curFrom = latestTheme.symbols.indexOf(code);
          const curTarget = latestTheme.symbols.indexOf(targetCode);
          if (curFrom < 0 || curTarget < 0) return latest;
          const curSlot = curTarget + (after ? 1 : 0);
          return moveSymbol(latest, themeId, curFrom, curSlot > curFrom ? curSlot - 1 : curSlot);
        }
        return latest.map((theme) => {
          const desired = orderedSymbolsByTheme.get(theme.id);
          if (!desired) return theme;
          const held = new Set(theme.symbols);
          const head = desired.filter((symbol) => held.delete(symbol));
          return { ...theme, symbols: [...head, ...held] };
        });
      },
      undoTransform: () => base,
      sortChange: switchingSort ? { view: settings.view, next: { sort: "custom" }, prev: { sort: settings.sort } } : undefined,
      message: switchingSort ? "종목 정렬을 '내 순서'로 전환하고 순서를 바꿨습니다" : `${stockName} 순서를 바꿨습니다`,
    });
  }, [commit, currentThemes, displayBoard, extraNames, names, settings.sort, settings.view]);

  const transferStock = useCallback((
    fromId: string,
    toId: string,
    code: SymbolCode,
    options?: { copy?: boolean; targetCode?: SymbolCode; after?: boolean },
  ) => {
    if (fromId === toId) return;
    const themes = currentThemes();
    const target = themes.find((theme) => theme.id === toId);
    const source = themes.find((theme) => theme.id === fromId);
    if (!source || !target) return;
    const sourceIndex = source.symbols.indexOf(code);
    const targetIndex = options?.targetCode && settings.sort === "custom"
      ? (() => {
        const idx = target.symbols.indexOf(options.targetCode);
        return idx >= 0 ? idx + (options.after ? 1 : 0) : undefined;
      })()
      : undefined;
    const copy = Boolean(options?.copy);
    const result = transferSymbol(themes, fromId, toId, code, { copy, toIndex: targetIndex });
    if (result.outcome === "duplicate") {
      toast(`‘${target.name}’ 테마에 이미 있는 종목입니다`, undefined, "warning");
      return;
    }
    if (result.outcome === "full") {
      toast(`‘${target.name}’ 테마는 종목이 ${MAX_THEME_SYMBOLS}개라 더 넣을 수 없습니다`, undefined, "warning");
      return;
    }
    if (result.outcome !== "added") return;
    const stockName = names.get(code) ?? extraNames.get(code) ?? code;
    commit({
      nextThemes: result.themes,
      transform: (latest) => {
        const latestTarget = latest.find((theme) => theme.id === toId);
        const latestToIndex = options?.targetCode && settings.sort === "custom" && latestTarget
          ? (() => {
            const idx = latestTarget.symbols.indexOf(options.targetCode);
            return idx >= 0 ? idx + (options.after ? 1 : 0) : undefined;
          })()
          : undefined;
        const applied = transferSymbol(latest, fromId, toId, code, { copy, toIndex: latestToIndex });
        return applied.outcome === "added" ? applied.themes : latest;
      },
      undoTransform: (latest) => {
        const withoutTarget = removeSymbolFromTheme(latest, toId, code);
        if (copy) return withoutTarget;
        return withoutTarget.map((theme) => {
          if (theme.id !== fromId || theme.symbols.includes(code)) return theme;
          const insertAt = sourceIndex >= 0 ? Math.min(sourceIndex, theme.symbols.length) : theme.symbols.length;
          return { ...theme, symbols: [...theme.symbols.slice(0, insertAt), code, ...theme.symbols.slice(insertAt)] };
        });
      },
      message: copy ? `${stockName} → ‘${target.name}’에 복제했습니다` : `${stockName} → ‘${target.name}’으로 옮겼습니다`,
    });
  }, [commit, currentThemes, extraNames, names, settings.sort]);

  const addSymbol = useCallback((themeId: string, code: SymbolCode, symbolName: string) => {
    const themes = currentThemes();
    const target = themes.find((theme) => theme.id === themeId);
    if (!target) return;
    const result = addSymbolToTheme(themes, themeId, code);
    if (result.outcome === "duplicate") {
      toast(`‘${target.name}’ 테마에 이미 있습니다: ${symbolName}`, undefined, "warning");
      return;
    }
    if (result.outcome === "full") {
      toast(`‘${target.name}’ 테마는 종목이 ${MAX_THEME_SYMBOLS}개라 더 넣을 수 없습니다`, undefined, "warning");
      return;
    }
    if (result.outcome === "index") {
      toast("지수는 테마에 담을 수 없습니다", undefined, "warning");
      return;
    }
    if (result.outcome !== "added") return;
    setExtraNames((current) => {
      if (current.get(code) === symbolName) return current;
      return new Map(current).set(code, symbolName);
    });
    commit({
      nextThemes: result.themes,
      transform: (latest) => {
        const applied = addSymbolToTheme(latest, themeId, code);
        return applied.outcome === "added" ? applied.themes : latest;
      },
      undoTransform: (latest) => removeSymbolFromTheme(latest, themeId, code),
      message: `‘${target.name}’ 테마에 추가했습니다: ${symbolName}`,
    });
  }, [commit, currentThemes]);

  const removeSymbol = useCallback((themeId: string, code: SymbolCode, symbolName: string) => {
    const themes = currentThemes();
    const target = themes.find((theme) => theme.id === themeId);
    if (!target) return;
    const removedIndex = target.symbols.indexOf(code);
    if (removedIndex < 0) return;
    commit({
      nextThemes: removeSymbolFromTheme(themes, themeId, code),
      transform: (latest) => removeSymbolFromTheme(latest, themeId, code),
      undoTransform: (latest) =>
        latest.map((theme) => {
          if (theme.id !== themeId || theme.symbols.includes(code) || theme.symbols.length >= MAX_THEME_SYMBOLS) return theme;
          const insertAt = Math.min(removedIndex, theme.symbols.length);
          return { ...theme, symbols: [...theme.symbols.slice(0, insertAt), code, ...theme.symbols.slice(insertAt)] };
        }),
      message: `‘${target.name}’ 테마에서 뺐습니다: ${symbolName}`,
    });
  }, [commit, currentThemes]);

  const importFromWatchlist = useCallback((groups: readonly WatchGroup[]): string[] => {
    const base = currentThemes();
    const generatedIds: string[] = [];
    const { themes, report } = importWatchlistGroups(base, groups, () => {
      const id = crypto.randomUUID();
      generatedIds.push(id);
      return id;
    });
    const notices = importNotices(report);
    if (report.imported.length === 0) {
      toast(notices[0] ?? "가져올 테마가 없습니다", undefined, "warning");
      return notices;
    }
    const addedSet = new Set(generatedIds);
    commit({
      nextThemes: themes,
      transform: (latest) => {
        let cursor = 0;
        return importWatchlistGroups(latest, groups, () => generatedIds[cursor++] ?? crypto.randomUUID()).themes;
      },
      undoTransform: (latest) => latest.filter((theme) => !addedSet.has(theme.id)),
      message: notices[0],
    });
    return notices;
  }, [commit, currentThemes]);

  const importFromCatalog = useCallback((
    catalogThemes: readonly CatalogTheme[],
    pickedIds: ReadonlySet<string>,
    mode: CatalogImportMode,
  ): CatalogImportReport => {
    const base = currentThemes();
    const idByCatalogId = new Map<string, string>();
    const idFor = (catalogId: string) => {
      const existing = idByCatalogId.get(catalogId);
      if (existing) return existing;
      const created = crypto.randomUUID();
      idByCatalogId.set(catalogId, created);
      return created;
    };
    const { themes, report, addedIds, updatedIds } = importCatalogThemes(base, catalogThemes, pickedIds, mode, idFor);
    const notices = importCatalogNotices(report);
    const changedCount = report.added.length + report.updated.length;
    if (changedCount === 0) {
      toast(notices.join(" · "), undefined, "warning");
      return report;
    }
    let addedSet = new Set(addedIds);
    let storedBeforeImport: HeatmapTheme[] = base;
    const prevSymbolsById = new Map<string, SymbolCode[]>();
    for (const id of updatedIds) {
      const existing = base.find((theme) => theme.id === id);
      if (existing) prevSymbolsById.set(id, [...existing.symbols]);
    }
    commit({
      nextThemes: themes,
      transform: (latest) => {
        storedBeforeImport = latest;
        const applied = importCatalogThemes(latest, catalogThemes, pickedIds, mode, idFor);
        addedSet = new Set(applied.addedIds);
        prevSymbolsById.clear();
        for (const id of applied.updatedIds) {
          const existing = latest.find((theme) => theme.id === id);
          if (existing) prevSymbolsById.set(id, [...existing.symbols]);
        }
        return applied.themes;
      },
      undoTransform: (latest) => {
        if (mode === "replace") return storedBeforeImport;
        return latest
          .filter((theme) => !addedSet.has(theme.id))
          .map((theme) => {
            const previous = prevSymbolsById.get(theme.id);
            return previous ? { ...theme, symbols: previous } : theme;
          });
      },
      message: notices.join(" · "),
    });
    return report;
  }, [commit, currentThemes]);

  const clearJustCreated = useCallback(() => setJustCreatedId(null), []);

  const applyCatalogAutoUpdate = useCallback(<R,>(
    transform: (latest: HeatmapTheme[]) => { themes: HeatmapTheme[]; result: R },
  ): Promise<{ ok: true; saved: boolean; result: R } | { ok: false; error: unknown }> => {
    return enqueueRef.current!(async () => {
      pendingRef.current += 1;
      setSaveState("saving");
      let nextThemes: HeatmapTheme[] | null = null;
      try {
        const outcome = await changeThemesNow(client, (latest) => {
          const applied = transform(latest);
          nextThemes = applied.themes;
          return applied;
        });
        if (outcome.saved && nextThemes !== null) {
          optimisticRef.current = nextThemes;
          setRequestedOrder(settings.order);
          finishJob(false);
        } else {
          pendingRef.current = Math.max(0, pendingRef.current - 1);
          if (pendingRef.current === 0) setSaveState("idle");
        }
        return { ok: true as const, saved: outcome.saved, result: outcome.result };
      } catch (error) {
        finishJob(true);
        return { ok: false as const, error };
      }
    });
  }, [client, finishJob, settings.order]);

  const revertCatalogAutoUpdate = useCallback(async (
    transform: (latest: HeatmapTheme[]) => HeatmapTheme[],
  ): Promise<{ ok: true; saved: boolean } | { ok: false; error: unknown }> => {
    const outcome = await applyCatalogAutoUpdate((latest) => ({
      themes: transform(latest),
      result: undefined,
    }));
    return outcome.ok ? { ok: true, saved: outcome.saved } : outcome;
  }, [applyCatalogAutoUpdate]);

  const isEditingBusy = saveState === "saving";

  const actions: InlineEditActions = useMemo(() => ({
    saveState,
    isEditingBusy,
    justCreatedId,
    clearJustCreated,
    create,
    rename,
    removeTheme,
    reorderTheme,
    reorderSymbol,
    transferStock,
    addSymbol,
    removeSymbol,
    importFromWatchlist,
    importFromCatalog,
    applyCatalogAutoUpdate,
    revertCatalogAutoUpdate,
  }), [
    saveState,
    isEditingBusy,
    justCreatedId,
    clearJustCreated,
    create,
    rename,
    removeTheme,
    reorderTheme,
    reorderSymbol,
    transferStock,
    addSymbol,
    removeSymbol,
    importFromWatchlist,
    importFromCatalog,
    applyCatalogAutoUpdate,
    revertCatalogAutoUpdate,
  ]);

  return { displayBoard, extraNames, actions };
}
