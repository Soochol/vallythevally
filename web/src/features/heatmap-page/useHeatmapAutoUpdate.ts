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
  parseStoredAutoUpdateRecord,
  previewInitialAutoUpdate,
  revertAutoUpdatePatch,
  sanitizeCatalogReasons,
  type AutoUpdateRecord,
  type AutoUpdateRedoSource,
  type AutoUpdateSummary,
  type HeatmapAutoUpdatePref,
} from "../../lib/heatmapAutoUpdate";
import { formatCatalogUpdatedDate, parseCatalogSeenVersion } from "../../lib/heatmapCatalog";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import type { RunThemeChange } from "./useHeatmapInlineEdit";

export { parseStoredAutoUpdateRecord, type AutoUpdateRecord, type AutoUpdateRedoSource };

const RECORD_STORAGE_KEY = "vally.heatmapAutoUpdateRecord.v1";
const POLL_INTERVAL_MS = 5 * 60_000;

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

type PanelMode =
  | { readonly kind: "closed" }
  | {
      readonly kind: "first";
      readonly preview: AutoUpdateSummary;
      readonly catalog: HeatmapCatalog;
      readonly reasons: readonly CatalogSymbolReason[];
    }
  | { readonly kind: "status" };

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

function storageKeyFor(accountId: string): string | null {
  return accountId ? `${RECORD_STORAGE_KEY}:${accountId}` : null;
}

function loadStoredRecord(accountId: string): AutoUpdateRecord | null {
  const key = storageKeyFor(accountId);
  if (key === null) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return parseStoredAutoUpdateRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

function saveStoredRecord(accountId: string, record: AutoUpdateRecord | null): void {
  const key = storageKeyFor(accountId);
  if (key === null) return;
  try {
    if (record === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(record));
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

function isInlineEditActive(scope: HTMLElement | null, isSaving: boolean): boolean {
  if (isSaving) return true;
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
  readonly windowVisible: boolean;
  readonly publicMode: boolean;
  readonly desktop: boolean;
  readonly settled: boolean;
  readonly mineThemes: readonly HeatmapTheme[];
  readonly catalog: HeatmapCatalog | undefined;
  readonly isSaving: boolean;
  readonly runThemeChange: RunThemeChange;
  readonly scopeRef: RefObject<HTMLDivElement | null>;
}

export function useHeatmapAutoUpdate({
  windowVisible,
  publicMode,
  desktop,
  settled,
  mineThemes,
  catalog,
  isSaving,
  runThemeChange,
  scopeRef,
}: UseHeatmapAutoUpdateParams): AutoUpdateController {
  const queryClient = useQueryClient();
  const accountId = useAccountStore((state) => (state.status?.state === "signed_in" ? state.status.accountId : ""));
  const rawPref = useUiStore((state) => state.extra.heatmapCatalogAutoUpdate);
  const pref = useMemo(() => parseHeatmapAutoUpdatePref(rawPref), [rawPref]);
  const [storedRecord, setStoredRecord] = useState<AutoUpdateRecord | null>(() => loadStoredRecord(accountId));
  const [panelMode, setPanelMode] = useState<PanelMode>({ kind: "closed" });
  const [mobileToastVersion, setMobileToastVersion] = useState<number | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [lastCheckedAtMs, setLastCheckedAtMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const checkingRef = useRef(false);
  const pendingRecheckRef = useRef(false);
  const deferredCheckRef = useRef(false);
  const mountedRef = useRef(true);
  const accountIdRef = useRef(accountId);
  const desktopRef = useRef(desktop);
  const mineRef = useRef(mineThemes);
  const catalogRef = useRef(catalog);
  const isSavingRef = useRef(isSaving);
  const checkAbortRef = useRef<AbortController | null>(null);
  const toggleEpochRef = useRef(0);
  const checkForUpdatesRef = useRef<(() => Promise<void>) | null>(null);

  const cancelInFlightCheck = useCallback(() => {
    toggleEpochRef.current += 1;
    pendingRecheckRef.current = false;
    checkAbortRef.current?.abort();
    checkAbortRef.current = null;
  }, []);

  useEffect(() => {
    const prev = accountIdRef.current;
    accountIdRef.current = accountId;
    setStoredRecord(loadStoredRecord(accountId));
    if (prev !== "" && prev !== accountId) {
      cancelInFlightCheck();
      setPanelMode({ kind: "closed" });
      setMobileToastVersion(null);
      setCheckFailed(false);
    }
  }, [accountId, cancelInFlightCheck]);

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
    isSavingRef.current = isSaving;
  }, [isSaving]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingRecheckRef.current = false;
      checkAbortRef.current?.abort();
      checkAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    const storageKey = storageKeyFor(accountId);
    if (storageKey === null) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== storageKey) return;
      setStoredRecord(loadStoredRecord(accountId));
      void queryClient.invalidateQueries({ queryKey: ["heatmap-board"] });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [accountId, queryClient]);

  const persistRecord = useCallback((next: AutoUpdateRecord | null, targetAccountId = accountIdRef.current) => {
    if (accountIdRef.current !== targetAccountId) return;
    setStoredRecord(next);
    saveStoredRecord(targetAccountId, next);
  }, []);

  const isCheckActive = useCallback(
    (epoch: number, expectedAccountId: string) =>
      mountedRef.current
      && toggleEpochRef.current === epoch
      && accountIdRef.current === expectedAccountId
      && parseHeatmapAutoUpdatePref(useUiStore.getState().extra.heatmapCatalogAutoUpdate).enabled,
    [],
  );

  const syncAlreadyAppliedRecord = useCallback(
    (
      existing: AutoUpdateRecord,
      version: number,
      currentPref: HeatmapAutoUpdatePref,
      fromRetry: boolean,
      expectedAccountId: string,
    ) => {
      if (accountIdRef.current !== expectedAccountId) return;
      setStoredRecord(existing);
      setCheckFailed(false);
      saveAutoUpdatePref(
        {
          enabled: true,
          appliedVersion: version,
          lastPoppedVersion: Math.max(currentPref.lastPoppedVersion, version),
        },
        version,
      );
      void queryClient.invalidateQueries({ queryKey: ["heatmap-board"] });
      if (fromRetry) setPanelMode({ kind: "status" });
    },
    [queryClient],
  );

  const activeRecord = useMemo(
    () => (storedRecord !== null && pref.appliedVersion > 0 && storedRecord.summary.version === pref.appliedVersion ? storedRecord : null),
    [storedRecord, pref.appliedVersion],
  );

  const panel: AutoUpdatePanel = useMemo(() => {
    if (panelMode.kind === "closed") return { kind: "closed" };
    if (panelMode.kind === "first") return panelMode;
    if (checkFailed) return { kind: "fail", lastCheckedAtMs };
    if (activeRecord !== null && (activeRecord.undone || hasVisibleDelta(activeRecord.summary))) {
      return { kind: "done", record: activeRecord };
    }
    return { kind: "none", updatedAtMs: activeRecord?.summary.updatedAtMs || catalog?.updatedAtMs || 0 };
  }, [activeRecord, catalog?.updatedAtMs, checkFailed, lastCheckedAtMs, panelMode]);

  const mobileToast = useMemo(
    () => (mobileToastVersion !== null && activeRecord !== null && activeRecord.summary.version === mobileToastVersion ? activeRecord : null),
    [activeRecord, mobileToastVersion],
  );

  const checkForUpdates = useCallback(async (options?: { fromRetry?: boolean }) => {
    if (!publicMode || !settled) return;
    const currentPref = parseHeatmapAutoUpdatePref(useUiStore.getState().extra.heatmapCatalogAutoUpdate);
    if (!currentPref.enabled) return;
    if (checkingRef.current) {
      pendingRecheckRef.current = true;
      return;
    }
    if (isInlineEditActive(scopeRef.current, isSavingRef.current)) {
      deferredCheckRef.current = true;
      return;
    }

    const currentAccountId = accountIdRef.current;
    const epoch = toggleEpochRef.current;
    const controller = new AbortController();
    checkAbortRef.current = controller;
    checkingRef.current = true;
    if (options?.fromRetry) setBusy(true);
    try {
      let latestCatalog: HeatmapCatalog;
      try {
        latestCatalog = await fetchHeatmapCatalog(controller.signal);
      } catch {
        if (isCheckActive(epoch, currentAccountId) && !controller.signal.aborted) setCheckFailed(true);
        return;
      }
      if (!isCheckActive(epoch, currentAccountId)) return;
      queryClient.setQueryData(HEATMAP_CATALOG_KEY, latestCatalog);
      setLastCheckedAtMs(Date.now());

      if (latestCatalog.version <= 0 || latestCatalog.version <= currentPref.appliedVersion) {
        setCheckFailed(false);
        if (options?.fromRetry) setPanelMode({ kind: "status" });
        return;
      }

      const storedBeforeChanges = loadStoredRecord(currentAccountId);
      if (storedBeforeChanges !== null && storedBeforeChanges.summary.version >= latestCatalog.version) {
        syncAlreadyAppliedRecord(
          storedBeforeChanges,
          latestCatalog.version,
          currentPref,
          Boolean(options?.fromRetry),
          currentAccountId,
        );
        return;
      }

      let changes: HeatmapCatalogChanges;
      try {
        changes = await fetchHeatmapCatalogChanges(currentPref.appliedVersion, controller.signal);
      } catch {
        if (isCheckActive(epoch, currentAccountId) && !controller.signal.aborted) setCheckFailed(true);
        return;
      }
      if (!isCheckActive(epoch, currentAccountId)) return;

      const storedBeforeApply = loadStoredRecord(currentAccountId);
      if (storedBeforeApply !== null && storedBeforeApply.summary.version >= changes.version) {
        syncAlreadyAppliedRecord(
          storedBeforeApply,
          changes.version,
          currentPref,
          Boolean(options?.fromRetry),
          currentAccountId,
        );
        return;
      }

      const idFor = makeStableIdFactory();
      const saveOutcome = await runThemeChange((latest) => {
        if (!isCheckActive(epoch, currentAccountId)) return { themes: latest, result: null };
        const applied = applyCatalogChanges(latest, changes, idFor);
        return { themes: applied.themes, result: applied };
      });
      if (!isCheckActive(epoch, currentAccountId)) return;
      if (!saveOutcome.ok) {
        setCheckFailed(true);
        return;
      }
      if (saveOutcome.result === null) return;

      setCheckFailed(false);
      const nextRecord: AutoUpdateRecord = {
        summary: saveOutcome.result.summary,
        patch: saveOutcome.result.patch,
        undone: false,
        redoSource: { kind: "changes", changes: { ...changes, reasons: sanitizeCatalogReasons(changes.reasons) } },
      };

      if (!saveOutcome.saved) {
        const existing = loadStoredRecord(currentAccountId);
        if (existing !== null && existing.summary.version >= changes.version && existing.summary.documentChanged) {
          syncAlreadyAppliedRecord(
            existing,
            changes.version,
            currentPref,
            Boolean(options?.fromRetry),
            currentAccountId,
          );
          return;
        }
      }

      persistRecord(nextRecord, currentAccountId);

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
        if (desktopRef.current) setPanelMode({ kind: "status" });
        else setMobileToastVersion(nextRecord.summary.version);
      } else if (options?.fromRetry) {
        setPanelMode({ kind: "status" });
      }
    } finally {
      if (checkAbortRef.current === controller) checkAbortRef.current = null;
      checkingRef.current = false;
      if (mountedRef.current && options?.fromRetry) setBusy(false);
      if (pendingRecheckRef.current) {
        pendingRecheckRef.current = false;
        if (
          mountedRef.current
          && parseHeatmapAutoUpdatePref(useUiStore.getState().extra.heatmapCatalogAutoUpdate).enabled
        ) {
          queueMicrotask(() => void checkForUpdatesRef.current?.());
        }
      }
    }
  }, [isCheckActive, persistRecord, publicMode, queryClient, runThemeChange, scopeRef, settled, syncAlreadyAppliedRecord]);

  useEffect(() => {
    checkForUpdatesRef.current = () => checkForUpdates();
  }, [checkForUpdates]);

  useEffect(() => {
    if (!publicMode || !settled || !pref.enabled) {
      cancelInFlightCheck();
      deferredCheckRef.current = false;
      return;
    }
    if (!windowVisible) return;
    void checkForUpdates();
    const timer = window.setInterval(() => {
      void checkForUpdates();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [accountId, cancelInFlightCheck, checkForUpdates, pref.enabled, publicMode, settled, windowVisible]);

  useEffect(() => {
    if (!publicMode || !settled || !pref.enabled) return;
    if (!isSaving && deferredCheckRef.current && !isInlineEditActive(scopeRef.current, false)) {
      deferredCheckRef.current = false;
      void checkForUpdates();
    }
  }, [checkForUpdates, isSaving, pref.enabled, publicMode, scopeRef, settled]);

  useEffect(() => {
    if (!publicMode || !settled || !pref.enabled) return;
    const scope = scopeRef.current;
    if (!scope) return;
    const onFocusOut = () => {
      if (!deferredCheckRef.current) return;
      queueMicrotask(() => {
        if (!mountedRef.current || !deferredCheckRef.current) return;
        if (isInlineEditActive(scopeRef.current, isSavingRef.current)) return;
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
      cancelInFlightCheck();
      deferredCheckRef.current = false;
      saveAutoUpdatePref({ ...currentPref, enabled: false });
      setPanelMode({ kind: "closed" });
      setMobileToastVersion(null);
      setCheckFailed(false);
      return;
    }
    if (currentPref.appliedVersion > 0) {
      saveAutoUpdatePref({ ...currentPref, enabled: true });
      return;
    }
    if (panelMode.kind === "first") {
      setPanelMode({ kind: "closed" });
      return;
    }
    const currentAccountId = accountIdRef.current;
    setBusy(true);
    void (async () => {
      try {
        const latestCatalog = catalogRef.current ?? (await fetchHeatmapCatalog());
        if (!mountedRef.current || accountIdRef.current !== currentAccountId) return;
        queryClient.setQueryData(HEATMAP_CATALOG_KEY, latestCatalog);
        let reasons: readonly CatalogSymbolReason[] = [];
        try {
          const changes = await fetchHeatmapCatalogChanges(0);
          reasons = changes.reasons;
        } catch {
          reasons = [];
        }
        if (!mountedRef.current || accountIdRef.current !== currentAccountId) return;
        const preview = previewInitialAutoUpdate(mineRef.current, latestCatalog, reasons);
        setPanelMode({ kind: "first", preview, catalog: latestCatalog, reasons });
      } catch {
        if (mountedRef.current && accountIdRef.current === currentAccountId) {
          useSelectionStore.getState().showToast("추천 테마를 불러오지 못했습니다", { tone: "error" });
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [busy, cancelInFlightCheck, panelMode.kind, publicMode, queryClient]);

  const onTakeAndEnable = useCallback(() => {
    if (panelMode.kind !== "first" || busy) return;
    const { catalog: targetCatalog, reasons } = panelMode;
    const currentAccountId = accountIdRef.current;
    setBusy(true);
    void (async () => {
      try {
        const idFor = makeStableIdFactory();
        const saveOutcome = await runThemeChange((latest) => {
          if (!mountedRef.current || accountIdRef.current !== currentAccountId) {
            return { themes: latest, result: null };
          }
          const applied = applyInitialAutoUpdate(latest, targetCatalog, reasons, idFor);
          return { themes: applied.themes, result: applied };
        });
        if (!mountedRef.current || accountIdRef.current !== currentAccountId) return;
        if (!saveOutcome.ok) {
          useSelectionStore.getState().showToast("테마를 저장하지 못했습니다", { tone: "error" });
          return;
        }
        if (saveOutcome.result === null) return;
        const nextRecord: AutoUpdateRecord = {
          summary: saveOutcome.result.summary,
          patch: saveOutcome.result.patch,
          undone: false,
          redoSource: { kind: "initial", catalog: targetCatalog, reasons: sanitizeCatalogReasons(reasons) },
        };
        persistRecord(nextRecord, currentAccountId);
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
          setPanelMode({ kind: "status" });
        } else {
          setPanelMode({ kind: "closed" });
          if (hasVisibleDelta(nextRecord.summary)) setMobileToastVersion(nextRecord.summary.version);
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [busy, panelMode, persistRecord, runThemeChange]);

  const onEnableLater = useCallback(() => {
    if (panelMode.kind !== "first" || busy) return;
    const targetVersion = panelMode.catalog.version;
    saveAutoUpdatePref(
      {
        enabled: true,
        appliedVersion: targetVersion,
        lastPoppedVersion: targetVersion,
      },
      targetVersion,
    );
    setCheckFailed(false);
    setPanelMode({ kind: "closed" });
  }, [busy, panelMode]);

  const onUndo = useCallback(() => {
    if (panel.kind !== "done" || panel.record.undone || busy) return;
    const currentRecord = panel.record;
    const currentAccountId = accountIdRef.current;
    cancelInFlightCheck();
    setBusy(true);
    void (async () => {
      try {
        const outcome = await runThemeChange((latest) => {
          if (!mountedRef.current || accountIdRef.current !== currentAccountId) {
            return { themes: latest, result: false };
          }
          return {
            themes: revertAutoUpdatePatch(latest, currentRecord.patch),
            result: true,
          };
        });
        if (!mountedRef.current || accountIdRef.current !== currentAccountId) return;
        if (!outcome.ok) {
          useSelectionStore.getState().showToast("업데이트를 되돌리지 못했습니다", { tone: "error" });
          return;
        }
        if (!outcome.result) return;
        if (
          parseHeatmapAutoUpdatePref(useUiStore.getState().extra.heatmapCatalogAutoUpdate).appliedVersion
          !== currentRecord.summary.version
        ) {
          return;
        }
        persistRecord({ ...currentRecord, undone: true }, currentAccountId);
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [busy, cancelInFlightCheck, panel, persistRecord, runThemeChange]);

  const onRedo = useCallback(() => {
    if (panel.kind !== "done" || !panel.record.undone || busy) return;
    const currentRecord = panel.record;
    const source = currentRecord.redoSource;
    if (!source) return;
    const currentAccountId = accountIdRef.current;
    cancelInFlightCheck();
    setBusy(true);
    void (async () => {
      try {
        const idFor = makeStableIdFactory();
        const saveOutcome = await runThemeChange((latest) => {
          if (!mountedRef.current || accountIdRef.current !== currentAccountId) {
            return { themes: latest, result: null };
          }
          const applied = source.kind === "initial"
            ? applyInitialAutoUpdate(latest, source.catalog, source.reasons, idFor)
            : applyCatalogChanges(latest, source.changes, idFor);
          return { themes: applied.themes, result: applied };
        });
        if (!mountedRef.current || accountIdRef.current !== currentAccountId) return;
        if (!saveOutcome.ok) {
          useSelectionStore.getState().showToast("다시 가져오지 못했습니다", { tone: "error" });
          return;
        }
        if (saveOutcome.result === null) return;
        if (
          parseHeatmapAutoUpdatePref(useUiStore.getState().extra.heatmapCatalogAutoUpdate).appliedVersion
          !== currentRecord.summary.version
        ) {
          return;
        }
        persistRecord(
          {
            summary: saveOutcome.result.summary,
            patch: saveOutcome.result.patch,
            undone: false,
            redoSource: source,
          },
          currentAccountId,
        );
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    })();
  }, [busy, cancelInFlightCheck, panel, persistRecord, runThemeChange]);

  const onRetry = useCallback(() => {
    void checkForUpdates({ fromRetry: true });
  }, [checkForUpdates]);

  const onOpenStatus = useCallback(() => {
    setPanelMode((current) => (current.kind === "status" ? { kind: "closed" } : { kind: "status" }));
  }, []);

  const onClosePanel = useCallback(() => {
    setPanelMode({ kind: "closed" });
  }, []);

  const onOpenMobileToast = useCallback(() => {
    if (mobileToastVersion === null) return;
    setMobileToastVersion(null);
    setPanelMode({ kind: "status" });
  }, [mobileToastVersion]);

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
