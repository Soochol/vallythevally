import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { HeatmapCatalog } from "../../api/generated/contract/HeatmapCatalog";
import { heatmapBoardQuery, heatmapBoardRefreshMs } from "../../session/heatmapBoard";
import { leadingSectorsQuery } from "../../session/leadingSectors";
import { heatmapCatalogQuery } from "../../api/heatmapCatalog";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfos } from "../../api/queries";
import { formatKstClockSeconds } from "../../lib/time";
import { describeMarketDay } from "../../lib/marketSession";
import { isCatalogAvailable, parseCatalogSeenVersion } from "../../lib/heatmapCatalog";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { isTypingTarget } from "../../lib/typingTarget";
import { usePublicMode } from "../../api/serverMode";
import { useCatalogEditor } from "../../session/session";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore, useVenue } from "../../stores/ui";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { ErrorState } from "../overlay/State";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { STALE_AFTER_SECONDS } from "../pages/Freshness";
import { PageFrame } from "../pages/PageFrame";
import { useWindowVisible } from "../workspace/windowVisibility";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import type { PhoneHeatmapTabId } from "../phone-shell/routes";
import { Notice } from "../ui/Notice";
import { boardRows, tradedState } from "./arrange";
import { CatalogImportDialog } from "./CatalogImportDialog";
import { CatalogPublishDialog } from "./CatalogPublishDialog";
import { FirstUseEmpty } from "./HeatmapEmpty";
import { HeatmapGroup } from "./HeatmapGroup";
import { HeatmapOverview } from "./HeatmapOverview";
import { HeatmapToolbar } from "./HeatmapToolbar";
import { HeatmapZoom } from "./HeatmapZoom";
import { LeadingSectors } from "./LeadingSectors";
import { LeadingSectorsOverview } from "./LeadingSectorsBoard";
import { shownDay } from "./leadingSectors";
import { PhoneHeatmapView } from "./PhoneHeatmapView";
import { filterThemeRows, normalizeSearchQuery } from "./search";
import {
  applySettingsToPrefs,
  applyViewSortPatch,
  loadHeatmapPrefs,
  parseDesktopSettings,
  parseSettings,
  saveHeatmapPrefs,
  switchViewPrefs,
  withSettings,
  withViewSort,
  type HeatmapSettingsPatch,
  type HeatmapView,
  type StoredHeatmapPrefs,
  type ViewSortPrefs,
} from "./settings";
import { themesFromBoard } from "./themeInlineEdit";
import { type ThemeChoice } from "./themeQuickEdit";
import { useThemeSelection } from "./themeSelection";
import { ThemeStage } from "./ThemeStage";
import { useHeatmapAutoUpdate } from "./useHeatmapAutoUpdate";
import { useEscapeKey } from "./useEscapeKey";
import { type SaveIndicatorState, useHeatmapInlineEdit } from "./useHeatmapInlineEdit";
import { PriceTableTimeContext } from "./useLiveQuote";
import "./heatmapPage.css";
import { toward } from "../../lib/josa";

export interface HeatmapSection {
  key: string;
  title: string;
  symbols: readonly SymbolCode[];
  theme: HeatmapBoardTheme;
}

export function heatmapSections(themes: readonly HeatmapBoardTheme[]): HeatmapSection[] {
  return themes.map((theme) => ({ key: theme.id, title: theme.name, symbols: [...theme.members.map((m) => m.symbol), ...theme.missing], theme }));
}

const FRESHNESS_POLL_MS = 1000;

function freshestTime(asOf: number | null, codes: readonly SymbolCode[]): number | null {
  const times = [...(asOf === null ? [] : [asOf]), ...codes.flatMap((code) => quoteBook.get(code).quote?.t ?? [])];
  return times.length === 0 ? null : Math.max(...times);
}

function useFreshestTime(asOf: number | null, codes: readonly SymbolCode[]): number | null {
  const [latest, setLatest] = useState<number | null>(() => freshestTime(asOf, codes));
  useEffect(() => {
    const read = () => setLatest(freshestTime(asOf, codes));
    read();
    const timer = window.setInterval(read, FRESHNESS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [asOf, codes]);
  return latest;
}

function HeatmapSkeleton() {
  return (
    <div className="hm-list-groups hm-skeleton" role="status" aria-label="보드를 불러오는 중">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="hm-list-group hm-skeleton-group" aria-hidden="true">
          <span className="hm-skeleton-head" />
          <div className="hm-skeleton-rows">
            {[0, 1, 2, 3].map((row) => (
              <span key={row} className="hm-skeleton-row" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function SaveBadge({ state }: { state: SaveIndicatorState }) {
  if (state === "idle") return null;
  const label = state === "saving" ? "자동 저장 중…" : state === "saved" ? "자동 저장됨" : "저장 실패";
  return (
    <span className="hm-save-status" data-state={state} role="status">
      <i className="hm-save-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function HeatmapPage() {
  const [params, setParams] = useSearchParams();
  const setParamsRef = useRef(setParams);
  useEffect(() => {
    setParamsRef.current = setParams;
  }, [setParams]);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const storedPhoneTab = usePhoneShellStore((state) => state.heatmapTab);
  const setHeatmapTab = usePhoneShellStore((state) => state.setHeatmapTab);
  const [prefs, setPrefs] = useState<StoredHeatmapPrefs>(() => loadHeatmapPrefs());
  const prefsRef = useRef(prefs);
  const effectivePrefs = useMemo<StoredHeatmapPrefs>(
    () => (desktop ? prefs : { ...prefs, view: storedPhoneTab }),
    [desktop, prefs, storedPhoneTab],
  );
  const settings = useMemo(() => (desktop ? parseDesktopSettings : parseSettings)(params, effectivePrefs), [desktop, params, effectivePrefs]);

  const commitPrefs = useCallback((nextPrefs: StoredHeatmapPrefs) => {
    prefsRef.current = nextPrefs;
    setPrefs(nextPrefs);
    saveHeatmapPrefs(nextPrefs);
  }, []);

  const setZoom = useCallback((zoom: string | null, push: boolean) => {
    setParamsRef.current((current) => {
      const out = new URLSearchParams(current);
      if (zoom === null || zoom.trim() === "") out.delete("zoom");
      else out.set("zoom", zoom);
      return out;
    }, { replace: !push });
  }, []);

  const patchSettings = useCallback((patch: HeatmapSettingsPatch) => {
    if (patch.view !== undefined) {
      if (patch.view === settings.view) {
        if (settings.zoom !== null || settings.view === "leading") {
          setParamsRef.current((current) => {
            const out = new URLSearchParams(current);
            out.delete("zoom");
            out.delete("sector");
            return out;
          }, { replace: true });
        }
        return;
      }
      const switched = switchViewPrefs(prefsRef.current, settings, patch.view);
      commitPrefs(switched.prefs);
      setParamsRef.current((current) => withSettings(current, switched.settings), { replace: true });
      return;
    }
    const next = { ...settings, ...patch };
    commitPrefs(applySettingsToPrefs(prefsRef.current, next));
    setParamsRef.current((current) => {
      const hadView = current.has("view");
      const out = withSettings(current, next);
      if (!desktop && hadView) out.set("view", next.view);
      return out;
    }, { replace: true });
  }, [settings, commitPrefs, desktop]);

  const selectPhoneView = useCallback((nextView: PhoneHeatmapTabId) => {
    setHeatmapTab(nextView);
    if (nextView === settings.view) {
      if (settings.zoom !== null) setZoom(null, false);
      setParamsRef.current((current) => {
        if (current.get("view") === nextView) return current;
        const out = new URLSearchParams(current);
        out.set("view", nextView);
        return out;
      }, { replace: true });
      return;
    }
    const switched = switchViewPrefs(prefsRef.current, settings, nextView);
    commitPrefs(switched.prefs);
    setParamsRef.current((current) => {
      const out = withSettings(current, switched.settings);
      out.set("view", nextView);
      return out;
    }, { replace: true });
  }, [settings, commitPrefs, setHeatmapTab, setZoom]);

  const changeViewSort = useCallback((view: HeatmapView, patch: Partial<ViewSortPrefs>) => {
    const nextPrefs = applyViewSortPatch(prefsRef.current, view, patch);
    commitPrefs(nextPrefs);
    setParamsRef.current((current) => {
      if ((desktop ? parseDesktopSettings : parseSettings)(current, nextPrefs).view !== view) return current;
      return withViewSort(current, view, patch);
    }, { replace: true });
  }, [commitPrefs, desktop]);
  const venue = useVenue();
  const publicMode = usePublicMode();
  const catalogEditor = useCatalogEditor();
  const catalogSeen = useUiStore((state) => parseCatalogSeenVersion(state.extra.heatmapCatalogSeen));
  const [query, setQuery] = useState("");
  const [catalogImportOpen, setCatalogImportOpen] = useState(false);
  const [catalogPublishOpen, setCatalogPublishOpen] = useState(false);
  const scopeRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const board = useQuery(heatmapBoardQuery(venue, settings.order, publicMode));
  const catalogQuery = useQuery(heatmapCatalogQuery(publicMode));
  const rawCatalog = publicMode ? catalogQuery.data : undefined;
  const catalog = isCatalogAvailable(rawCatalog) ? rawCatalog : undefined;
  const catalogUpdated = catalog !== undefined && catalog.version > catalogSeen;
  const rawBoard = board.data;

  const baseNames = useMemo(() => {
    const names = new Map<SymbolCode, string>();
    for (const theme of rawBoard?.themes ?? []) {
      for (const member of theme.members) names.set(member.symbol, member.name);
    }
    return names;
  }, [rawBoard]);

  const { displayBoard, extraNames, actions, isSaving, runThemeChange } = useHeatmapInlineEdit(rawBoard, settings, changeViewSort, baseNames);
  const mineThemes = useMemo(() => (displayBoard ? themesFromBoard(displayBoard) : []), [displayBoard]);
  const sections = useMemo(() => heatmapSections(displayBoard?.themes ?? []), [displayBoard]);
  const choices = useMemo((): ThemeChoice[] => sections.map((section) => ({ id: section.key, name: section.title, symbols: section.symbols })), [sections]);
  const settled = displayBoard !== undefined;
  const windowVisible = useWindowVisible();
  const autoUpdate = useHeatmapAutoUpdate({
    windowVisible,
    publicMode,
    desktop,
    settled,
    mineThemes,
    catalog,
    isSaving,
    runThemeChange,
    scopeRef,
  });
  const zoomedSection = settings.zoom === null ? null : sections.find((section) => section.key === settings.zoom) ?? null;
  const leadingShown = settings.view === "leading" && settings.zoom === null;
  const stageShown = desktop && settings.view === "board" && settings.map === "all" && settings.zoom === null;
  const leading = useQuery({ ...leadingSectorsQuery(venue, publicMode), enabled: leadingShown || stageShown });
  const leadingDay = useMemo(() => (leading.data ? shownDay(leading.data) : null), [leading.data]);
  const leadingStaged = leadingShown && (leadingDay?.groups.length ?? 0) > 0;
  const sectors = useMemo(() => new Map((leading.data?.isShownDay ? leading.data.latest?.sectors ?? [] : []).map((sector) => [sector.name, sector])), [leading.data]);
  const themeIds = useMemo(() => new Map(sections.map((section) => [section.title, section.key])), [sections]);
  const codes = useMemo(() => [...new Set(sections.flatMap((section) => section.symbols))], [sections]);
  const leasedCodes = useMemo(
    () => zoomedSection?.symbols ?? (publicMode ? [] : codes),
    [zoomedSection, publicMode, codes],
  );
  const missingCodes = useMemo(() => {
    const known = new Set<SymbolCode>(extraNames.keys());
    for (const section of sections) for (const member of section.theme.members) known.add(member.symbol);
    const unresolved = new Set<SymbolCode>();
    for (const section of sections) {
      for (const code of section.theme.missing) if (!known.has(code)) unresolved.add(code);
    }
    for (const code of autoUpdate.unresolvedCodes) {
      if (!known.has(code)) unresolved.add(code);
    }
    return [...unresolved];
  }, [sections, extraNames, autoUpdate.unresolvedCodes]);
  useEffect(() => (windowVisible && leasedCodes.length > 0 ? quoteBook.lease(leasedCodes, { tier: "heatmap" }) : undefined), [leasedCodes, windowVisible]);
  const infos = useSymbolInfos(missingCodes);
  const nameOf = useMemo(() => {
    const names = new Map(infos.map((info) => [info.code, info.name] as const));
    for (const [code, name] of extraNames) names.set(code, name);
    for (const section of sections) for (const member of section.theme.members) names.set(member.symbol, member.name);
    return names;
  }, [infos, extraNames, sections]);

  useEffect(() => {
    if (!settled || settings.zoom === null || zoomedSection !== null) return;
    setZoom(null, false);
  }, [settled, settings.zoom, zoomedSection, setZoom]);

  const selectTheme = useThemeSelection((state) => state.select);
  useEffect(() => {
    if (settings.zoom !== null) selectTheme(settings.zoom);
  }, [settings.zoom, selectTheme]);

  const openZoom = useCallback((themeId: string) => {
    if (settings.zoom === themeId) return;
    setZoom(themeId, settings.zoom === null);
  }, [settings.zoom, setZoom]);

  const exitZoom = useCallback(() => {
    if (settings.zoom === null) return;
    setZoom(null, true);
  }, [settings.zoom, setZoom]);

  const selectZoomTheme = useCallback((themeId: string) => {
    if (settings.zoom === themeId) return;
    setZoom(themeId, false);
  }, [settings.zoom, setZoom]);

  useEscapeKey(zoomedSection !== null, exitZoom);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.defaultPrevented) return;
      if (ownsChartKeyboard(event) || useSelectionStore.getState().dialog !== null || isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]') !== null) return;
      const input = searchInputRef.current;
      if (!input || !input.isConnected || input.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      input.focus();
      if (input.value.length > 0) input.select();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const prevZoomRef = useRef<string | null>(settings.zoom);
  useEffect(() => {
    const previous = prevZoomRef.current;
    prevZoomRef.current = settings.zoom;
    if (previous === null || settings.zoom !== null) return;
    const container = bodyRef.current;
    if (!container) return;
    const focusTrigger = () => {
      const target = container.querySelector<HTMLElement>(`[data-zoom-trigger="${previous}"]`);
      if (!target) return false;
      target.focus();
      return document.activeElement === target;
    };
    if (focusTrigger()) return;
    const observer = new MutationObserver(() => {
      if (focusTrigger()) observer.disconnect();
    });
    observer.observe(container, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [settings.zoom]);

  const traded = useMemo(() => tradedState(sections.flatMap((section) => boardRows(section.theme, nameOf))), [sections, nameOf]);
  const needle = normalizeSearchQuery(query);
  const searchMatchCount = useMemo(() => {
    if (!needle) return null;
    const scope = zoomedSection ? [zoomedSection] : sections;
    let total = 0;
    for (const section of scope) {
      total += filterThemeRows(section.title, boardRows(section.theme, nameOf), needle).length;
    }
    return total;
  }, [sections, zoomedSection, nameOf, needle]);

  const latest = useFreshestTime(displayBoard?.asOf ?? null, codes);
  const failed = board.isError;
  const priceTableTime = publicMode ? displayBoard?.asOf ?? null : null;
  const lastText = latest === null ? "—" : formatKstClockSeconds(latest);
  const refreshSeconds = heatmapBoardRefreshMs(publicMode) / 1000;
  const freshness = failed ? `받지 못함 · 마지막 ${lastText}` : latest === null ? "시세를 기다리는 중" : `시세 ${lastText} 기준 · 자리는 ${refreshSeconds}초마다 바꿈`;
  const retry = () => void board.refetch();
  const cause = board.error instanceof ApiRequestError ? board.error.message : "서버에 닿지 못했습니다";
  const noThemes = settled && sections.length === 0;

  const markCatalogSeen = useCallback((version: number) => {
    if (version <= 0) return;
    useUiStore.setState((state) => {
      if (parseCatalogSeenVersion(state.extra.heatmapCatalogSeen) >= version) return state;
      return {
        extra: { ...state.extra, heatmapCatalogSeen: version },
        revision: state.revision + 1,
      };
    });
  }, []);

  const importAllCatalog = useCallback(() => {
    if (!catalog) return;
    markCatalogSeen(catalog.version);
    actions.importFromCatalog(catalog.themes, new Set(catalog.themes.map((theme) => theme.id)), "add-new");
  }, [actions, catalog, markCatalogSeen]);

  const openCatalogImport = useCallback(() => {
    if (catalog) markCatalogSeen(catalog.version);
    setCatalogImportOpen(true);
  }, [catalog, markCatalogSeen]);

  const handleCatalogPublished = useCallback((saved: HeatmapCatalog, note: string) => {
    markCatalogSeen(saved.version);
    const suffix = note ? ` · ${note}` : "";
    useSelectionStore.getState().showToast(`추천 테마를 ${toward(`v${saved.version}`)} 게시했습니다${suffix}.`, { tone: "success" });
  }, [markCatalogSeen]);

  const leadingBody = leadingShown ? (
    <LeadingSectors board={desktop} answer={leading.data} day={leadingDay} failed={leading.isError} themeIds={themeIds} onRetry={() => void leading.refetch()} onZoom={openZoom} />
  ) : undefined;
  const leadingTime = leadingDay?.isToday ? leadingDay.asOf : null;

  const body = leadingBody ?? (!settled ? (
    failed ? (
      <ErrorState message="히트맵 보드를 받지 못했습니다" retry={retry}>
        <p className="hm-error-cause">{cause}</p>
        <p className="hm-error-cause">장중에는 {refreshSeconds}초마다 자동으로 다시 받습니다</p>
      </ErrorState>
    ) : (
      <HeatmapSkeleton />
    )
  ) : noThemes ? (
    <FirstUseEmpty
      onCreate={actions.create}
      onImport={actions.importFromWatchlist}
      catalog={catalog}
      onImportAllCatalog={catalog ? importAllCatalog : undefined}
      onOpenCatalogImport={catalog ? openCatalogImport : undefined}
    />
  ) : zoomedSection !== null ? (
    <HeatmapZoom
      section={zoomedSection}
      sections={sections}
      settings={settings}
      names={nameOf}
      themes={choices}
      query={query}
      edit={actions}
      onExit={exitZoom}
      onSelectTheme={selectZoomTheme}
    />
  ) : settings.map === "all" ? (
    <ThemeStage sections={sections} settings={settings} names={nameOf} themes={choices} query={query} edit={actions} sectors={sectors} onZoom={openZoom} onChange={patchSettings} />
  ) : (
    <div className="hm-groups">
      {sections.map((section) => (
        <HeatmapGroup key={section.key} section={section} settings={settings} names={nameOf} themes={choices} query={query} onReorder={actions.reorderTheme} onZoom={openZoom} />
      ))}
    </div>
  ));

  const desktopFreshness = useCallback(
    (nowSec: number, serverClosed: boolean | undefined) => {
      const { openNow } = describeMarketDay(nowSec, serverClosed);
      const stale = openNow && latest !== null && nowSec - latest > STALE_AFTER_SECONDS;
      return {
        clock: { receivedAt: latest, failed },
        content: (
          <>
            {!stale && <span>{freshness}</span>}
            {displayBoard && <DataAgeNote recordedAt={displayBoard.asOf} cadence="heatmapBoard" />}
            <SaveBadge state={actions.saveState} />
          </>
        ),
      };
    },
    [latest, failed, freshness, displayBoard, actions.saveState],
  );

  const leadingFreshness = leadingTime === null ? undefined : { clock: { receivedAt: leadingTime, failed: leading.isError }, content: <span>시세 {formatKstClockSeconds(leadingTime)} 기준</span> };

  const dialogs = (
    <>
      {catalogImportOpen && catalog && (
        <CatalogImportDialog
          catalog={catalog}
          mine={mineThemes}
          names={nameOf}
          onImport={(pickedIds, mode) => actions.importFromCatalog(catalog.themes, pickedIds, mode)}
          onClose={() => setCatalogImportOpen(false)}
        />
      )}
      {catalogPublishOpen && catalogEditor && rawCatalog && (
        <CatalogPublishDialog
          catalog={rawCatalog}
          mine={mineThemes}
          names={nameOf}
          onPublished={handleCatalogPublished}
          onClose={() => setCatalogPublishOpen(false)}
        />
      )}
    </>
  );

  if (!desktop) {
    return (
      <PriceTableTimeContext value={priceTableTime}>
        <PhoneHeatmapView
          scopeRef={scopeRef}
          activeView={settings.view}
          leading={leadingBody}
          onSelectView={selectPhoneView}
          settings={settings}
          onChangeSettings={patchSettings}
          settled={settled}
          failed={failed}
          cause={cause}
          publicMode={publicMode}
          onRetry={retry}
          sections={sections}
          zoomedSection={zoomedSection}
          choices={choices}
          names={nameOf}
          tradedState={settled ? traded : "known"}
          query={query}
          searchMatchCount={searchMatchCount}
          onQueryChange={setQuery}
          latest={leadingShown ? leadingTime : latest}
          edit={actions}
          onZoom={openZoom}
          onExitZoom={exitZoom}
          onSelectZoomTheme={selectZoomTheme}
          catalog={catalog}
          catalogUpdated={catalogUpdated}
          onImportAllCatalog={catalog ? importAllCatalog : undefined}
          onOpenCatalogImport={catalog ? openCatalogImport : undefined}
          catalogEditor={catalogEditor}
          publishCatalogVersion={catalogEditor && rawCatalog ? rawCatalog.version : undefined}
          onOpenCatalogPublish={catalogEditor && rawCatalog ? () => setCatalogPublishOpen(true) : undefined}
          autoUpdate={autoUpdate}
          onImportWatchlist={actions.importFromWatchlist}
        />
        {dialogs}
      </PriceTableTimeContext>
    );
  }

  const overview = leadingShown
    ? leadingDay && <LeadingSectorsOverview day={leadingDay} />
    : settled && !noThemes && <HeatmapOverview themes={displayBoard.themes} stale={failed} showsHeadline={zoomedSection === null} showsPointedTile={!stageShown} />;

  return (
    <PageFrame
      title={leadingShown ? "주도섹터" : "히트맵"}
      titleAside={overview}
      fullWidth
      drop
      freshness={leadingShown ? leadingFreshness : noThemes ? undefined : desktopFreshness}
    >
      <PriceTableTimeContext value={priceTableTime}>
        <div ref={scopeRef} className="hm-pinned-scope" data-heat-look={settings.look} data-zoomed={zoomedSection !== null ? "" : undefined} data-paned={leadingStaged || (settled && !noThemes && stageShown) ? "" : undefined}>
          <div className="hm-sticky-head">
            <HeatmapToolbar
              settings={settings}
              onChange={patchSettings}
              zoomed={zoomedSection !== null}
              tabsOnly={leadingShown}
              idle={leadingShown || noThemes}
              tradedState={settled ? traded : "known"}
              themeCount={sections.length}
              query={leadingShown ? "" : query}
              searchMatchCount={leadingShown ? null : searchMatchCount}
              searchInputRef={searchInputRef}
              onQueryChange={setQuery}
              onCreateTheme={actions.create}
              onImportWatchlist={actions.importFromWatchlist}
              catalog={catalog}
              catalogUpdated={catalogUpdated}
              onOpenCatalogImport={catalog ? openCatalogImport : undefined}
              catalogEditor={catalogEditor}
              publishCatalogVersion={catalogEditor && rawCatalog ? rawCatalog.version : undefined}
              onOpenCatalogPublish={catalogEditor && rawCatalog ? () => setCatalogPublishOpen(true) : undefined}
              autoUpdate={autoUpdate}
              names={nameOf}
            />
          </div>
          {!leadingShown && settled && failed && <Notice tone="warning" action={{ label: "다시 시도", onClick: retry }}>{cause} · 마지막으로 받은 보드를 흐리게 보이고 있습니다. 장중에는 자동으로 다시 받습니다.</Notice>}
          <div ref={bodyRef} className="hm-body" data-stale={!leadingShown && settled && failed ? "" : undefined}>{body}</div>
        </div>
      </PriceTableTimeContext>
      {dialogs}
    </PageFrame>
  );
}
