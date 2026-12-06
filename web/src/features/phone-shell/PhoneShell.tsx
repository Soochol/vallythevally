import { createRef, lazy, type RefObject, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { CellStatus } from "../../chart/ChartController";
import type { ChartWindowState } from "../../stores/layout";
import { type PhoneShellTab, useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { Skeleton } from "../overlay/State";
import { isContentPage, type PageId, pathOfPage } from "../page-rail/pages";
import { PhoneSaveBand } from "../status/SaveStatus";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { ExploreFallback, MeFallback, MissingScreenFallback } from "./FallbackScreens";
import { LegacyPhoneStock } from "./LegacyPhoneStock";
import { PhoneBottomNav } from "./PhoneBottomNav";
import { usePhoneShellStore } from "./phoneState";
import {
  type PhoneScreenProps,
  phoneScreenRegistry,
  type PhoneScreenRegistry,
  type PhoneStockContext,
} from "./registry";
import { buildPhoneUrl, parsePhoneRoute, PHONE_TAB_META, PHONE_TABS, type PhoneScreenName, tabForContentPage } from "./routes";
import { PhoneLiveProvider, usePhoneVisibility } from "./usePhoneVisibility";

const LazyPageStage = lazy(() =>
  import("../page-rail/PageStage").then((module) => ({ default: module.PageStage })),
);
const LazyPhoneWatch = lazy(() =>
  import("../watch/Watchlist").then((module) => ({ default: module.PhoneWatch })),
);
const LazyPhoneScreener = lazy(() =>
  import("../screener/ScreenerPanel").then((module) => ({ default: module.PhoneScreener })),
);

export interface PhoneShellProps {
  readonly page: PageId;
  readonly cell: ChartWindowState;
  readonly info: SymbolInfo | undefined;
  readonly status: CellStatus;
  readonly onStatus: (next: CellStatus) => void;
  readonly registry?: PhoneScreenRegistry;
}

export function PhoneShell({
  page,
  cell,
  info,
  status,
  onStatus,
  registry = phoneScreenRegistry,
}: PhoneShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { visible, resumeCount } = usePhoneVisibility();
  const unreadAlerts = usePhoneShellStore((state) => state.unreadAlerts);
  const phoneSymbol = usePhoneShellStore((state) => state.symbol);
  const stockContext = usePhoneShellStore((state) => state.stockContext);
  const lastTab = usePhoneShellStore((state) => state.lastTab);
  const legacyPhoneTab = useSelectionStore((state) => state.phoneTab);

  const hasHomeScreen = registry.has("home");
  const hasWatchScreen = registry.has("watch");
  const hasStockScreen = registry.has("stock");
  const onWorkspace = page === "workspace";
  const route = useMemo(
    () => parsePhoneRoute(location.search, { hasHomeScreen }),
    [location.search, hasHomeScreen],
  );

  const [visitedTabs, setVisitedTabs] = useState<readonly PhoneShellTab[]>(() =>
    onWorkspace && route.kind === "tab" ? [route.tab] : [],
  );

  const tabScrollRefs = useRef<Record<PhoneShellTab, RefObject<HTMLDivElement | null>>>({
    home: createRef<HTMLDivElement | null>(),
    watch: createRef<HTMLDivElement | null>(),
    explore: createRef<HTMLDivElement | null>(),
    alerts: createRef<HTMLDivElement | null>(),
    me: createRef<HTMLDivElement | null>(),
  });
  const stockScrollRef = useRef<HTMLDivElement | null>(null);
  const flowScrollRef = useRef<HTMLDivElement | null>(null);
  const prevLegacyTabRef = useRef(legacyPhoneTab);

  useEffect(() => {
    if (!onWorkspace || route.kind !== "tab") return;
    usePhoneShellStore.getState().setLastTab(route.tab);
    setVisitedTabs((prev) => (prev.includes(route.tab) ? prev : [...prev, route.tab]));
  }, [onWorkspace, route]);

  useEffect(() => {
    if (onWorkspace && route.kind === "stock" && route.symbol) {
      usePhoneShellStore.getState().setSymbol(route.symbol);
      useUiStore.getState().pushRecent(route.symbol);
    }
  }, [onWorkspace, route]);

  useEffect(() => {
    if (!onWorkspace) return;
    const selection = useSelectionStore.getState();
    if (route.kind === "tab" && route.tab === "watch" && !hasWatchScreen) {
      if (selection.phoneTab !== "watch") selection.setPhoneTab("watch");
      return;
    }
    if (route.kind === "tab" && route.tab === "explore" && selection.phoneTab === "screener") {
      return;
    }
    if (route.kind === "stock") {
      if (selection.phoneTab !== "chart") selection.setPhoneTab("chart");
      return;
    }
    if (route.kind === "tab" && selection.phoneTab !== route.tab) {
      selection.setPhoneTab(route.tab);
    }
  }, [onWorkspace, route, hasWatchScreen]);

  useEffect(() => {
    const previous = prevLegacyTabRef.current;
    prevLegacyTabRef.current = legacyPhoneTab;
    if (!onWorkspace || previous === legacyPhoneTab) return;
    if (legacyPhoneTab === "chart" && (previous === "watch" || previous === "screener") && route.kind !== "stock") {
      navigate(buildPhoneUrl({ kind: "stock", symbol: cell.symbol, section: null }));
    }
  }, [onWorkspace, legacyPhoneTab, route.kind, cell.symbol, navigate]);

  const openSearch = useCallback(() => {
    useSelectionStore.getState().openSearch(onWorkspace ? "open" : "page");
  }, [onWorkspace]);

  const openTab = useCallback(
    (tab: PhoneShellTab) => {
      const selection = useSelectionStore.getState();
      selection.closeDialog();
      selection.setPhoneTab(tab);
      navigate(buildPhoneUrl({ kind: "tab", tab, section: null }));
    },
    [navigate],
  );

  const retapTab = useCallback(
    (tab: PhoneShellTab) => {
      if (!onWorkspace) {
        openTab(tab);
        return;
      }
      if (tab === "explore") {
        if (useSelectionStore.getState().phoneTab === "screener") {
          useSelectionStore.getState().setPhoneTab("explore");
          return;
        }
        openSearch();
        return;
      }
      tabScrollRefs.current[tab].current?.scrollTo({ top: 0, behavior: "smooth" });
    },
    [onWorkspace, openSearch, openTab],
  );

  const openStock = useCallback(
    (symbol: string, options?: { readonly section?: string; readonly context?: PhoneStockContext }) => {
      useSelectionStore.getState().closeDialog();
      usePhoneShellStore.getState().setSymbol(symbol);
      usePhoneShellStore.getState().setStockContext(options?.context ?? null);
      useUiStore.getState().pushRecent(symbol);
      navigate(buildPhoneUrl({ kind: "stock", symbol, section: options?.section ?? null }));
    },
    [navigate],
  );

  const openFlow = useCallback(
    (section?: string) => {
      useSelectionStore.getState().closeDialog();
      navigate(buildPhoneUrl({ kind: "flow", section: section ?? null }));
    },
    [navigate],
  );

  const setSection = useCallback(
    (section: string) => {
      if (!onWorkspace) return;
      if (route.kind === "stock") {
        navigate(buildPhoneUrl({ kind: "stock", symbol: route.symbol ?? phoneSymbol, section }), { replace: true });
      } else if (route.kind === "flow") {
        navigate(buildPhoneUrl({ kind: "flow", section }), { replace: true });
      } else {
        navigate(buildPhoneUrl({ kind: "tab", tab: route.tab, section }), { replace: true });
      }
    },
    [onWorkspace, route, phoneSymbol, navigate],
  );

  const goBack = useCallback(() => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      navigate(-1);
      return;
    }
    openTab(lastTab);
  }, [navigate, openTab, lastTab]);

  const openPage = useCallback(
    (target: Exclude<PageId, "home" | "workspace">) => {
      const selection = useSelectionStore.getState();
      selection.closeDialog();
      selection.setPhoneTab(tabForContentPage(target));
      navigate(pathOfPage(target));
    },
    [navigate],
  );

  const openScreener = useCallback(() => {
    const selection = useSelectionStore.getState();
    selection.closeDialog();
    selection.setPhoneTab("screener");
    if (!onWorkspace) navigate(buildPhoneUrl({ kind: "tab", tab: "explore", section: null }));
  }, [onWorkspace, navigate]);

  const activeNavTab: PhoneShellTab | null = !onWorkspace
    ? page === "home"
      ? null
      : tabForContentPage(page)
    : route.kind === "tab"
      ? route.tab
      : route.kind === "flow"
        ? "explore"
        : null;

  const showBottomNav = page !== "home" && !(onWorkspace && route.kind === "stock" && hasStockScreen);
  const shownPage = isContentPage(page) ? page : null;

  const makeScreenProps = (
    name: PhoneScreenName,
    active: boolean,
    scrollRef: RefObject<HTMLDivElement | null>,
    section: string | null,
  ): PhoneScreenProps => ({
    active,
    liveActive: active && visible,
    scrollRef,
    symbol: name === "stock" ? (route.kind === "stock" && route.symbol ? route.symbol : phoneSymbol) : phoneSymbol,
    section,
    stockContext: name === "stock" ? stockContext : null,
    onOpenStock: openStock,
    onOpenTab: openTab,
    onOpenFlow: openFlow,
    onSetSection: setSection,
    onBack: goBack,
    onOpenSearch: openSearch,
  });

  const renderTabContent = (tab: PhoneShellTab, active: boolean) => {
    const liveActive = active && visible;
    const Discovered = registry.get(tab);
    const scrollRef = tabScrollRefs.current[tab];
    const section = route.kind === "tab" && route.tab === tab ? route.section : null;

    let content = null;
    if (Discovered) {
      content = (
        <Suspense fallback={<Skeleton shape="card" rows={4} />}>
          <Discovered {...makeScreenProps(tab, active, scrollRef, section)} />
        </Suspense>
      );
    } else if (tab === "explore") {
      content = (
        <ExploreFallback
          scrollRef={scrollRef}
          onOpenSearch={openSearch}
          onOpenScreener={openScreener}
          onOpenFlow={() => openFlow()}
          onOpenPage={openPage}
        />
      );
    } else if (tab === "me") {
      content = (
        <MeFallback
          scrollRef={scrollRef}
          onOpenSearch={openSearch}
          onOpenPage={openPage}
        />
      );
    } else {
      content = (
        <MissingScreenFallback
          title={PHONE_TAB_META[tab].title}
          scrollRef={scrollRef}
          onOpenSearch={openSearch}
        />
      );
    }

    return (
      <div
        key={tab}
        data-phone-pane={tab}
        data-phone-live={liveActive ? "true" : "false"}
        hidden={!active}
        inert={!active}
        className="phone-shell-pane"
      >
        <PhoneLiveProvider active={active} visible={visible} resumeCount={resumeCount}>
          <WindowVisibleProvider value={liveActive}>{content}</WindowVisibleProvider>
        </PhoneLiveProvider>
      </div>
    );
  };

  const stockActive = onWorkspace && route.kind === "stock";
  const flowActive = onWorkspace && route.kind === "flow";
  const DiscoveredStock = registry.get("stock");
  const DiscoveredFlow = registry.get("flow");

  return (
    <div className="phone-shell" data-phone-visible={visible ? "true" : "false"}>
      <div className="phone-shell-body">
        {PHONE_TABS.filter((tab) => visitedTabs.includes(tab)).map((tab) =>
          renderTabContent(tab, onWorkspace && route.kind === "tab" && route.tab === tab),
        )}

        {stockActive && (
          <div
            data-phone-pane="stock"
            data-phone-live={visible ? "true" : "false"}
            className="phone-shell-pane"
          >
            <PhoneLiveProvider active visible={visible} resumeCount={resumeCount}>
              <Suspense fallback={<Skeleton shape="chart" rows={1} />}>
                {DiscoveredStock ? (
                  <DiscoveredStock {...makeScreenProps("stock", true, stockScrollRef, route.section)} />
                ) : (
                  <LegacyPhoneStock
                    active={visible}
                    cell={cell}
                    info={info}
                    status={status}
                    onStatus={onStatus}
                    onBack={goBack}
                    onOpenSearch={openSearch}
                  />
                )}
              </Suspense>
            </PhoneLiveProvider>
          </div>
        )}

        {flowActive && (
          <div
            data-phone-pane="flow"
            data-phone-live={visible ? "true" : "false"}
            className="phone-shell-pane"
          >
            <PhoneLiveProvider active visible={visible} resumeCount={resumeCount}>
              <Suspense fallback={<Skeleton shape="card" rows={4} />}>
                {DiscoveredFlow ? (
                  <DiscoveredFlow {...makeScreenProps("flow", true, flowScrollRef, route.section)} />
                ) : (
                  <MissingScreenFallback
                    title="수급"
                    scrollRef={flowScrollRef}
                    onOpenSearch={openSearch}
                    onBack={goBack}
                  />
                )}
              </Suspense>
            </PhoneLiveProvider>
          </div>
        )}

        {shownPage && (
          <div data-phone-pane={`page-${shownPage}`} className="phone-shell-pane">
            <Suspense fallback={<Skeleton shape="card" rows={4} />}>
              <LazyPageStage page={shownPage} />
            </Suspense>
          </div>
        )}
      </div>

      {showBottomNav && (
        <PhoneBottomNav
          activeTab={activeNavTab}
          unreadAlerts={unreadAlerts}
          onSelect={openTab}
          onRetap={retapTab}
        />
      )}

      {!hasWatchScreen && legacyPhoneTab === "watch" && (
        <Suspense fallback={null}>
          <LazyPhoneWatch />
        </Suspense>
      )}
      {legacyPhoneTab === "screener" && (
        <Suspense fallback={null}>
          <LazyPhoneScreener />
        </Suspense>
      )}
      <PhoneSaveBand />
    </div>
  );
}
