import { createRef, lazy, type RefObject, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { type PhoneShellTab, useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { EmptyState, Skeleton } from "../overlay/State";
import { isContentPage, type PageId } from "../page-rail/pages";
import { PhoneSaveBand } from "../status/SaveStatus";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { registerPhoneSurface } from "../surface/surfacePort";
import { PhoneBottomNav } from "./PhoneBottomNav";
import { PhoneShellHeader } from "./PhoneShellHeader";
import { usePhoneShellStore } from "./phoneState";
import {
  type PhoneScreenProps,
  phoneScreenRegistry,
  type PhoneScreenRegistry,
  type PhoneStockContext,
  startDiscoveredObservers,
} from "./registry";
import { buildPhoneUrl, parsePhoneRoute, PHONE_TAB_META, PHONE_TABS, type PhoneScreenName, tabForContentPage } from "./routes";
import { PhoneLiveProvider, usePhoneVisibility } from "./usePhoneVisibility";

const LazyPageStage = lazy(() =>
  import("../page-rail/PageStage").then((module) => ({ default: module.PageStage })),
);
const LazyPhoneScreener = lazy(() =>
  import("../screener/ScreenerPanel").then((module) => ({ default: module.PhoneScreener })),
);

function MissingScreenFallback({
  title,
  scrollRef,
  onOpenSearch,
  onBack,
}: {
  readonly title: string;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly onOpenSearch: () => void;
  readonly onBack?: () => void;
}) {
  return (
    <div className="phone-shell-screen">
      <PhoneShellHeader title={title} onOpenSearch={onOpenSearch} onBack={onBack} />
      <div ref={scrollRef} className="phone-shell-scroll">
        <EmptyState kind="none" title="준비 중입니다" />
      </div>
    </div>
  );
}

function readHistoryStockContext(state: unknown): PhoneStockContext | null {
  if (typeof state !== "object" || state === null || !("phoneStockContext" in state)) return null;
  const candidate = (state as { readonly phoneStockContext?: unknown }).phoneStockContext;
  if (typeof candidate !== "object" || candidate === null) return null;
  return candidate as PhoneStockContext;
}

export interface PhoneShellProps {
  readonly page: PageId;
  readonly registry?: PhoneScreenRegistry;
}

export function PhoneShell({
  page,
  registry = phoneScreenRegistry,
}: PhoneShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { visible, resumeCount } = usePhoneVisibility();
  const unreadAlerts = usePhoneShellStore((state) => state.unreadAlerts);
  const phoneSymbol = usePhoneShellStore((state) => state.symbol);
  const lastTab = usePhoneShellStore((state) => state.lastTab);
  const screenerOpen = usePhoneShellStore((state) => state.screenerOpen);
  const setScreenerOpen = usePhoneShellStore((state) => state.setScreenerOpen);

  const hasHomeScreen = registry.has("home");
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

  useEffect(() => startDiscoveredObservers(), []);

  useEffect(() => {
    if (!onWorkspace || route.kind !== "tab") return;
    usePhoneShellStore.getState().setLastTab(route.tab);
    setVisitedTabs((prev) => (prev.includes(route.tab) ? prev : [...prev, route.tab]));
  }, [onWorkspace, route]);

  const routeStockContext = onWorkspace && route.kind === "stock" ? readHistoryStockContext(location.state) : null;

  useEffect(() => {
    usePhoneShellStore.getState().setStockContext(routeStockContext);
  }, [routeStockContext]);

  useEffect(() => {
    if (onWorkspace && route.kind === "stock" && route.symbol) {
      usePhoneShellStore.getState().setSymbol(route.symbol);
      useUiStore.getState().pushRecent(route.symbol);
    }
  }, [onWorkspace, route]);

  useEffect(() => {
    if (!onWorkspace || route.kind !== "tab" || route.tab !== "explore") {
      setScreenerOpen(false);
    }
  }, [onWorkspace, route, setScreenerOpen]);

  const openSearch = useCallback(() => {
    useSelectionStore.getState().openSearch(onWorkspace ? "open" : "page");
  }, [onWorkspace]);

  const openTab = useCallback(
    (tab: PhoneShellTab) => {
      const selection = useSelectionStore.getState();
      selection.closeDialog();
      setScreenerOpen(false);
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
        if (screenerOpen) {
          setScreenerOpen(false);
          return;
        }
        openSearch();
        return;
      }
      tabScrollRefs.current[tab].current?.scrollTo({ top: 0, behavior: "smooth" });
    },
    [onWorkspace, screenerOpen, openSearch, openTab],
  );

  const openStock = useCallback(
    (symbol: string, options?: { readonly section?: string; readonly context?: PhoneStockContext }) => {
      const nextContext = options?.context ?? null;
      useSelectionStore.getState().closeDialog();
      setScreenerOpen(false);
      usePhoneShellStore.getState().setSymbol(symbol);
      usePhoneShellStore.getState().setStockContext(nextContext);
      useUiStore.getState().pushRecent(symbol);
      navigate(buildPhoneUrl({ kind: "stock", symbol, section: options?.section ?? null }), {
        state: { phoneStockContext: nextContext },
      });
    },
    [navigate],
  );

  const openFlow = useCallback(
    (section?: string) => {
      useSelectionStore.getState().closeDialog();
      setScreenerOpen(false);
      navigate(buildPhoneUrl({ kind: "flow", section: section ?? null }));
    },
    [navigate],
  );

  const setSection = useCallback(
    (section: string) => {
      if (!onWorkspace) return;
      if (route.kind === "stock") {
        navigate(
          buildPhoneUrl({ kind: "stock", symbol: route.symbol ?? phoneSymbol, section, list: route.list ?? null }),
          { replace: true, state: location.state },
        );
      } else if (route.kind === "flow") {
        navigate(buildPhoneUrl({ kind: "flow", section }), { replace: true });
      } else {
        navigate(buildPhoneUrl({ kind: "tab", tab: route.tab, section }), { replace: true });
      }
    },
    [onWorkspace, route, phoneSymbol, navigate, location.state],
  );

  const goBack = useCallback(() => {
    const historyState = typeof window !== "undefined" ? (window.history.state as { idx?: unknown } | null) : null;
    if (typeof historyState?.idx === "number" && historyState.idx > 0) {
      navigate(-1);
      return;
    }
    openTab(lastTab);
  }, [navigate, openTab, lastTab]);

  const openScreener = useCallback(() => {
    const selection = useSelectionStore.getState();
    selection.closeDialog();
    setScreenerOpen(true);
    if (!onWorkspace || route.kind !== "tab" || route.tab !== "explore") {
      navigate(buildPhoneUrl({ kind: "tab", tab: "explore", section: null }));
    }
  }, [onWorkspace, route, navigate]);

  useEffect(
    () =>
      registerPhoneSurface({
        openStock: (target) =>
          openStock(target.code, {
            context: target.name ? { previewName: target.name } : undefined,
          }),
        openScreener,
        closeScreener: () => setScreenerOpen(false),
      }),
    [openStock, openScreener],
  );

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
    stockContext: name === "stock" ? routeStockContext : null,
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

    const content = Discovered ? (
      <Suspense fallback={<Skeleton shape="card" rows={4} />}>
        <Discovered {...makeScreenProps(tab, active, scrollRef, section)} />
      </Suspense>
    ) : (
      <MissingScreenFallback
        title={PHONE_TAB_META[tab].title}
        scrollRef={scrollRef}
        onOpenSearch={openSearch}
      />
    );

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
          renderTabContent(tab, onWorkspace && route.kind === "tab" && route.tab === tab && !screenerOpen),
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
                  <MissingScreenFallback
                    title="종목"
                    scrollRef={stockScrollRef}
                    onOpenSearch={openSearch}
                    onBack={goBack}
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

      {screenerOpen && (
        <Suspense fallback={null}>
          <LazyPhoneScreener open={screenerOpen} onOpenStock={openStock} />
        </Suspense>
      )}
      <PhoneSaveBand />
    </div>
  );
}
