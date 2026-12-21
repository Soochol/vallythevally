import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HeatmapTheme } from "../../api/generated/HeatmapTheme";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { CatalogSymbolReason } from "../../api/generated/contract/CatalogSymbolReason";
import type { HeatmapCatalog } from "../../api/generated/contract/HeatmapCatalog";
import type { HeatmapCatalogChanges } from "../../api/generated/contract/HeatmapCatalogChanges";
import {
  fetchHeatmapCatalog,
  fetchHeatmapCatalogChanges,
  HEATMAP_CATALOG_KEY,
} from "../../api/heatmapCatalog";
import {
  applyCatalogChanges,
  applyInitialAutoUpdate,
  collectSummarySymbolCodes,
  parseHeatmapAutoUpdatePref,
  previewInitialAutoUpdate,
  revertAutoUpdatePatch,
  type AutoUpdateSummary,
  type AutoUpdateUndoPatch,
  type HeatmapAutoUpdatePref,
} from "../../lib/heatmapAutoUpdate";
import { formatCatalogUpdatedDate, parseCatalogSeenVersion } from "../../lib/heatmapCatalog";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import type { InlineEditActions } from "./useHeatmapInlineEdit";

const RECORD_STORAGE_KEY = "vally.heatmapAutoUpdateRecord.v1";
const POLL_INTERVAL_MS = 5 * 60_000;

export type AutoUpdateRedoSource =
  | { readonly kind: "initial"; readonly catalog: HeatmapCatalog; readonly reasons: readonly CatalogSymbolReason[] }
  | { readonly kind: "changes"; readonly changes: HeatmapCatalogChanges };

export interface AutoUpdateRecord {
  readonly summary: AutoUpdateSummary;
  readonly patch: AutoUpdateUndoPatch;
  readonly undone: boolean;
  readonly redoSource?: AutoUpdateRedoSource;
}

export type AutoUpdatePanel =
  | { readonly kind: "closed" }
  | {
      readonly kind: "first";
      readonly preview: AutoUpdateSummary;
      readonly catalog: HeatmapCatalog;
      readonly reasons: readonly CatalogSymbolReason[];
    }
  | { readonly kind: "done"; readonly record: AutoUpdateRecord }
  | { readonly kind: "none"; readonly updatedAtMs: number }
  | { readonly kind: "fail"; readonly lastCheckedAtMs: number | null };

export interface AutoUpdateController {
  readonly visible: boolean;
  readonly enabled: boolean;
  readonly checkFailed: boolean;
  readonly busy: boolean;
  readonly statusLabel: string;
  readonly panel: AutoUpdatePanel;
  readonly mobileToast: AutoUpdateRecord | null;
  readonly unresolvedCodes: readonly SymbolCode[];
  onToggle(): void;
  onOpenStatus(): void;
  onClosePanel(): void;
  onTakeAndEnable(): void;
  onEnableLater(): void;
  onUndo(): void;
  onRedo(): void;
  onRetry(): void;
  onOpenMobileToast(): void;
}

function loadStoredRecord(): AutoUpdateRecord | null {
  try {
    const raw = localStorage.getItem(RECORD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AutoUpdateRecord> | null;
    if (
      !parsed
      || typeof parsed !== "object"
      || typeof parsed.undone !== "boolean"
      || !parsed.summary
      || typeof parsed.summary.version !== "number"
      || !parsed.patch
    ) {
      return null;
    }
    return parsed as AutoUpdateRecord;
  } catch {
    return null;
  }
}

function saveStoredRecord(record: AutoUpdateRecord | null): void {
  try {
    if (record === null) localStorage.removeItem(RECORD_STORAGE_KEY);
    else localStorage.setItem(RECORD_STORAGE_KEY, JSON.stringify(record));
  } catch {
    return;
  }
}

function saveAutoUpdatePref(next: HeatmapAutoUpdatePref, seenVersion = 0): void {
  useUiStore.setState((state) => {
    const current = parseHeatmapAutoUpdatePref(state.extra.heatmapCatalogAutoUpdate);
    const currentSeen = parseCatalogSeenVersion(state.extra.heatmapCatalogSeen);
    const nextSeen = Math.max(currentSeen, seenVersion, next.appliedVersion);
    if (
      current.enabled === next.enabled
      && current.appliedVersion === next.appliedVersion
      && current.lastPoppedVersion === next.lastPoppedVersion
      && currentSeen === nextSeen
    ) {
      return state;
    }
    return {
      extra: {
        ...state.extra,
        heatmapCatalogAutoUpdate: next,
        ...(nextSeen > 0 ? { heatmapCatalogSeen: nextSeen } : {}),
      },
      revision: state.revision + 1,
    };
  });
}

function hasVisibleDelta(summary: AutoUpdateSummary): boolean {
  return (
    summary.freshThemeCount > 0
    || summary.addedSymbolCount > 0
    || summary.removedSymbolCount > 0
    || summary.removedThemeCount > 0
    || summary.skipped.length > 0
  );
}

function isInlineEditActive(scope: HTMLElement | null, isEditingBusy: boolean): boolean {
  if (isEditingBusy) return true;
  if (!scope) return false;
  const active = document.activeElement;
  if (!(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) return false;
  if (!scope.contains(active)) return false;
  return active.closest(".hm-list-search") === null;
}

function makeStableIdFactory(): (catalogId: string) => string {
  const created = new Map<string, string>();
  return (catalogId: string) => {
    const existing = created.get(catalogId);
    if (existing) return existing;
    const id = crypto.randomUUID();
    created.set(catalogId, id);
    return id;
  };
}

function statusLabelOf(checkFailed: boolean, record: AutoUpdateRecord | null): string {
  if (checkFailed) return "확인 못 함";
  if (!record) return "최신";
  const date = formatCatalogUpdatedDate(record.summary.updatedAtMs);
  if (record.undone) return date ? `${date} · 되돌림` : "되돌림";
  if (record.summary.addedSymbolCount > 0) {
    return date ? `${date} · ${record.summary.addedSymbolCount}종목` : `${record.summary.addedSymbolCount}종목`;
  }
  if (hasVisibleDelta(record.summary)) {
    return date ? `${date} · 변경` : "변경";
  }
  return "최신";
}

interface UseHeatmapAutoUpdateParams {
  readonly publicMode: boolean;
  readonly desktop: boolean;
  readonly settled: boolean;
  readonly mineThemes: readonly HeatmapTheme[];
  readonly catalog: HeatmapCatalog | undefined;
  readonly actions: InlineEditActions;
  readonly scopeRef: RefObject<HTMLDivElement | null>;
}

export function useHeatmapAutoUpdate({
  publicMode,
  desktop,
  settled,
  mineThemes,
  catalog,
  actions,
  scopeRef,
}: UseHeatmapAutoUpdateParams): AutoUpdateController {
  const queryClient = useQueryClient();
  const rawPref = useUiStore((state) => state.extra.heatmapCatalogAutoUpdate);
  const pref = useMemo(() => parseHeatmapAutoUpdatePref(rawPref), [rawPref]);
  const [storedRecord, setStoredRecord] = useState<AutoUpdateRecord | null>(() => loadStoredRecord());
  const [panel, setPanel] = useState<AutoUpdatePanel>({ kind: "closed" });
  const [mobileToast, setMobileToast] = useState<AutoUpdateRecord | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [lastCheckedAtMs, setLastCheckedAtMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const checkingRef = useRef(false);
  const deferredCheckRef = useRef(false);
  const mountedRef = useRef(true);
  const desktopRef = useRef(desktop);
  const mineRef = useRef(mineThemes);
  const catalogRef = useRef(catalog);
  const actionsRef = useRef(actions);

  useEffect(() => {
    desktopRef.current = desktop;
  }, [desktop]);

  useEffect(() => {
    mineRef.current = mineThemes;
  }, [mineThemes]);

  useEffect(() => {
    catalogRef.current = catalog;
  }, [catalog]);

  useEffect(() => {
    actionsRef.current = actions;
  }, [actions]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const persistRecord = useCallback((next: AutoUpdateRecord | null) => {
    setStoredRecord(next);
    saveStoredRecord(next);
  }, []);

  const activeRecord = useMemo(
    () => (storedRecord !== null && pref.appliedVersion > 0 && storedRecord.summary.version === pref.appliedVersion ? storedRecord : null),
    [storedRecord, pref.appliedVersion],
  );

  const checkForUpdates = useCallback(async (options?: { fromRetry?: boolean }) => {
    if (!publicMode || !settled) return;
    if (checkingRef.current) return;
    const currentPref = parseHeatmapAutoUpdatePref(useUiStore.getState().extra.heatmapCatalogAutoUpdate);
    if (!currentPref.enabled) return;
    if (isInlineEditActive(scopeRef.current, actionsRef.current.isEditingBusy)) {
      deferredCheckRef.current = true;
      return;
    }

    checkingRef.current = true;
    if (options?.fromRetry) setBusy(true);
    try {
      let latestCatalog: HeatmapCatalog;
      try {
        latestCatalog = await fetchHeatmapCatalog();
      } catch {
        if (mountedRef.current) setCheckFailed(true);
        return;
      }
      if (!mountedRef.current) return;
      queryClient.setQueryData(HEATMAP_CATALOG_KEY, latestCatalog);
      setLastCheckedAtMs(Date.now());

      if (latestCatalog.version <= 0 || latestCatalog.version <= currentPref.appliedVersion) {
        setCheckFailed(false);
        if (options?.fromRetry) {
          setPanel({ kind: "none", updatedAtMs: latestCatalog.updatedAtMs });
        }
        return;
      }

      let changes: HeatmapCatalogChanges;
      try {
        changes = await fetchHeatmapCatalogChanges(currentPref.appliedVersion);
      } catch {
        if (mountedRef.current) setCheckFailed(true);
        return;
      }
      if (!mountedRef.current) return;

      const idFor = makeStableIdFactory();
      const saveOutcome = await actionsRef.current.applyCatalogAutoUpdate((latest) => {
        const applied = applyCatalogChanges(latest, changes, idFor);
        return { themes: applied.themes, result: applied };
      });
      if (!mountedRef.current) return;
      if (!saveOutcome.ok) {
        setCheckFailed(true);
        return;
      }

      setCheckFailed(false);
      const nextRecord: AutoUpdateRecord = {
        summary: saveOutcome.result.summary,
        patch: saveOutcome.result.patch,
        undone: false,
        redoSource: { kind: "changes", changes },
      };
      persistRecord(nextRecord);

      const visibleDelta = hasVisibleDelta(nextRecord.summary);
      const shouldAutoOpen = changes.version > currentPref.lastPoppedVersion && visibleDelta;
      saveAutoUpdatePref(
        {
          enabled: true,
          appliedVersion: changes.version,
          lastPoppedVersion: Math.max(currentPref.lastPoppedVersion, changes.version),
        },
        changes.version,
      );

      if (shouldAutoOpen) {
        if (desktopRef.current) {
          setPanel({ kind: "done", record: nextRecord });
        } else {
          setMobileToast(nextRecord);
        }
      } else if (options?.fromRetry) {
        setPanel(visibleDelta ? { kind: "done", record: nextRecord } : { kind: "none", updatedAtMs: changes.updatedAtMs });
      }
    } finally {
      checkingRef.current = false;
      if (mountedRef.current && options?.fromRetry) setBusy(false);
    }
  }, [persistRecord, publicMode, queryClient, scopeRef, settled]);

  useEffect(() => {
    if (!publicMode || !settled || !pref.enabled) return;
    void checkForUpdates();
    const timer = window.setInterval(() => {
      void checkForUpdates();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [checkForUpdates, pref.enabled, publicMode, settled]);

  useEffect(() => {
    if (!publicMode || !settled || !pref.enabled) return;
    if (!actions.isEditingBusy && deferredCheckRef.current && !isInlineEditActive(scopeRef.current, false)) {
      deferredCheckRef.current = false;
      void checkForUpdates();
    }
  }, [actions.isEditingBusy, checkForUpdates, pref.enabled, publicMode, scopeRef, settled]);

  useEffect(() => {
    if (!publicMode || !settled || !pref.enabled) return;
    const scope = scopeRef.current;
    if (!scope) return;
    const onFocusOut = () => {
      if (!deferredCheckRef.current) return;
      queueMicrotask(() => {
        if (!mountedRef.current || !deferredCheckRef.current) return;
        if (isInlineEditActive(scopeRef.current, actionsRef.current.isEditingBusy)) return;
        deferredCheckRef.current = false;
        void checkForUpdates();
      });
    };
    scope.addEventListener("focusout", onFocusOut);
    return () => scope.removeEventListener("focusout", onFocusOut);
  }, [checkForUpdates, pref.enabled, publicMode, scopeRef, settled]);

  const onToggle = useCallback(() => {
    if (!publicMode || busy) return;
    const currentPref = parseHeatmapAutoUpdatePref(useUiStore.getState().extra.heatmapCatalogAutoUpdate);
    if (currentPref.enabled) {
      saveAutoUpdatePref({ ...currentPref, enabled: false });
      setPanel({ kind: "closed" });
      setMobileToast(null);
      setCheckFailed(false);
      return;
    }
    if (currentPref.appliedVersion > 0) {
      saveAutoUpdatePref({ ...currentPref, enabled: true });
      return;
    }
    if (panel.kind === "first") {
      setPanel({ kind: "closed" });
      return;
    }
    setBusy(true);
    void (async () => {
      try {
        const latestCatalog = catalogRef.current ?? (await fetchHeatmapCatalog());
        if (!mountedRef.current) return;
        queryClient.setQueryData(HEATMAP_CATALOG_KEY, latestCatalog);
        let reasons: readonly CatalogSymbolReason[] = [];
        try {
          const changes = await fetchHeatmapCatalogChanges(0);
          reasons = changes.reasons;
        } catch {
          reasons = [];
        }
        if (!mountedRef.current) return;
        const preview = previewInitialAutoUpdate(mineRef.current, latestCatalog, reasons);
        setPanel({ kind: "first", preview, catalog: latestCatalog, reasons });
      } catch {
        if (mountedRef.current) {
          useSelectionStore.getState().showToast("추천 테마를 불러오지 못했습니다", { tone: "error" });
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [busy, panel.kind, publicMode, queryClient]);

  const onTakeAndEnable = useCallback(() => {
    if (panel.kind !== "first" || busy) return;
    const { catalog: targetCatalog, reasons } = panel;
    setBusy(true);
    void (async () => {
      try {
        const idFor = makeStableIdFactory();
        const saveOutcome = await actionsRef.current.applyCatalogAutoUpdate((latest) => {
          const applied = applyInitialAutoUpdate(latest, targetCatalog, reasons, idFor);
          return { themes: applied.themes, result: applied };
        });
        if (!mountedRef.current) return;
        if (!saveOutcome.ok) {
          useSelectionStore.getState().showToast("테마를 저장하지 못했습니다", { tone: "error" });
          return;
        }
        const nextRecord: AutoUpdateRecord = {
          summary: saveOutcome.result.summary,
          patch: saveOutcome.result.patch,
          undone: false,
          redoSource: { kind: "initial", catalog: targetCatalog, reasons },
        };
        persistRecord(nextRecord);
        saveAutoUpdatePref(
          {
            enabled: true,
            appliedVersion: targetCatalog.version,
            lastPoppedVersion: targetCatalog.version,
          },
          targetCatalog.version,
        );
        setCheckFailed(false);
        if (desktopRef.current) {
          setPanel({ kind: "done", record: nextRecord });
        } else {
          setPanel({ kind: "closed" });
          if (hasVisibleDelta(nextRecord.summary)) setMobileToast(nextRecord);
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [busy, panel, persistRecord]);

  const onEnableLater = useCallback(() => {
    if (panel.kind !== "first" || busy) return;
    const targetVersion = panel.catalog.version;
    saveAutoUpdatePref(
      {
        enabled: true,
        appliedVersion: targetVersion,
        lastPoppedVersion: targetVersion,
      },
      targetVersion,
    );
    setCheckFailed(false);
    setPanel({ kind: "closed" });
  }, [busy, panel]);

  const onUndo = useCallback(() => {
    if (panel.kind !== "done" || panel.record.undone || busy) return;
    const currentRecord = panel.record;
    setBusy(true);
    void (async () => {
      try {
        const outcome = await actionsRef.current.revertCatalogAutoUpdate((latest) =>
          revertAutoUpdatePatch(latest, currentRecord.patch),
        );
        if (!mountedRef.current) return;
        if (!outcome.ok) {
          useSelectionStore.getState().showToast("업데이트를 되돌리지 못했습니다", { tone: "error" });
          return;
        }
        const undoneRecord: AutoUpdateRecord = { ...currentRecord, undone: true };
        persistRecord(undoneRecord);
        setPanel({ kind: "done", record: undoneRecord });
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [busy, panel, persistRecord]);

  const onRedo = useCallback(() => {
    if (panel.kind !== "done" || !panel.record.undone || busy) return;
    const currentRecord = panel.record;
    const source = currentRecord.redoSource;
    if (!source) return;
    setBusy(true);
    void (async () => {
      try {
        const idFor = makeStableIdFactory();
        const saveOutcome = await actionsRef.current.applyCatalogAutoUpdate((latest) => {
          const applied = source.kind === "initial"
            ? applyInitialAutoUpdate(latest, source.catalog, source.reasons, idFor)
            : applyCatalogChanges(latest, source.changes, idFor);
          return { themes: applied.themes, result: applied };
        });
        if (!mountedRef.current) return;
        if (!saveOutcome.ok) {
          useSelectionStore.getState().showToast("다시 가져오지 못했습니다", { tone: "error" });
          return;
        }
        const redoneRecord: AutoUpdateRecord = {
          summary: saveOutcome.result.summary,
          patch: saveOutcome.result.patch,
          undone: false,
          redoSource: source,
        };
        persistRecord(redoneRecord);
        setPanel({ kind: "done", record: redoneRecord });
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [busy, panel, persistRecord]);

  const onRetry = useCallback(() => {
    void checkForUpdates({ fromRetry: true });
  }, [checkForUpdates]);

  const onOpenStatus = useCallback(() => {
    if (panel.kind !== "closed" && panel.kind !== "first") {
      setPanel({ kind: "closed" });
      return;
    }
    if (checkFailed) {
      setPanel({ kind: "fail", lastCheckedAtMs });
      return;
    }
    if (activeRecord !== null) {
      setPanel({ kind: "done", record: activeRecord });
      return;
    }
    setPanel({ kind: "none", updatedAtMs: catalogRef.current?.updatedAtMs ?? 0 });
  }, [activeRecord, checkFailed, lastCheckedAtMs, panel.kind]);

  const onClosePanel = useCallback(() => {
    setPanel({ kind: "closed" });
  }, []);

  const onOpenMobileToast = useCallback(() => {
    if (!mobileToast) return;
    const record = mobileToast;
    setMobileToast(null);
    setPanel({ kind: "done", record });
  }, [mobileToast]);

  const unresolvedCodes = useMemo(() => {
    if (panel.kind === "first") return collectSummarySymbolCodes(panel.preview);
    if (panel.kind === "done") return collectSummarySymbolCodes(panel.record.summary);
    return [];
  }, [panel]);

  const visible = publicMode && (catalog !== undefined || pref.enabled || checkFailed);
  const statusLabel = statusLabelOf(checkFailed, activeRecord);

  return {
    visible,
    enabled: pref.enabled,
    checkFailed,
    busy,
    statusLabel,
    panel,
    mobileToast,
    unresolvedCodes,
    onToggle,
    onOpenStatus,
    onClosePanel,
    onTakeAndEnable,
    onEnableLater,
    onUndo,
    onRedo,
    onRetry,
    onOpenMobileToast,
  };
}
