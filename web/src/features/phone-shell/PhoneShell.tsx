import { createRef, lazy, type RefObject, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { PHONE_LANDSCAPE_QUERY, useMediaQuery } from "../../lib/media";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { EmptyState, Skeleton } from "../overlay/State";
import { isContentPage, type PageId } from "../page-rail/pages";
import { PageStage } from "../page-rail/PageStage";
import { PhoneSaveBand } from "../status/SaveStatus";
import { registerPhoneSurface } from "../surface/surfacePort";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { activePhoneMenuId, type PhoneMenuTarget } from "./menuModel";
import { PhoneMenuSheet } from "./PhoneMenuSheet";
import { PhoneShellHeader } from "./PhoneShellHeader";
import { usePhoneShellStore } from "./phoneState";
import {
  type PhoneScreenProps,
  phoneScreenRegistry,
  type PhoneScreenRegistry,
  type PhoneStockContext,
} from "./registry";
import {
  buildPhoneUrl,
  parsePhoneRoute,
  PHONE_PRIMARY_SCREENS,
  type PhonePrimaryScreen,
  type PhoneScreenName,
} from "./routes";
import { PhoneLiveProvider, usePhoneVisibility } from "./usePhoneVisibility";

const LazyPhoneScreener = lazy(() =>
  import("../screener/PhoneScreener").then((module) => ({ default: module.PhoneScreener })),
);

function MissingScreenFallback({
  scrollRef,
}: {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="phone-shell-screen">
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

function readHistoryChartFromStock(state: unknown): boolean {
  if (typeof state !== "object" || state === null || !("phoneChartFromStock" in state)) return false;
  return (state as { readonly phoneChartFromStock?: unknown }).phoneChartFromStock === true;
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
  const phoneSymbol = usePhoneShellStore((state) => state.symbol);
  const lastScreen = usePhoneShellStore((state) => state.lastScreen);
  const screenerOpen = usePhoneShellStore((state) => state.screenerOpen);
  const setScreenerOpen = usePhoneShellStore((state) => state.setScreenerOpen);

  const hasHomeScreen = registry.has("home");
  const onWorkspace = page === "workspace";
  const isLandscapeViewport = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  const route = useMemo(
    () => parsePhoneRoute(location.search, { hasHomeScreen }),
    [location.search, hasHomeScreen],
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const [forcePortrait, setForcePortrait] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuTriggerRef = useRef<HTMLElement | null>(null);

  const [visitedScreens, setVisitedScreens] = useState<readonly PhonePrimaryScreen[]>(() =>
    onWorkspace && route.kind === "screen" ? [route.screen] : [],
  );

  const screenScrollRefs = useRef<Record<PhonePrimaryScreen, RefObject<HTMLDivElement | null>>>({
    home: createRef<HTMLDivElement | null>(),
    watch: createRef<HTMLDivElement | null>(),
    explore: createRef<HTMLDivElement | null>(),
    me: createRef<HTMLDivElement | null>(),
  });
  const stockScrollRef = useRef<HTMLDivElement | null>(null);
  const flowScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isLandscapeViewport) setForcePortrait(false);
  }, [isLandscapeViewport]);

  useEffect(() => {
    if (!onWorkspace || route.kind !== "screen") return;
    usePhoneShellStore.getState().setLastScreen(route.screen);
    setVisitedScreens((prev) => (prev.includes(route.screen) ? prev : [...prev, route.screen]));
  }, [onWorkspace, route]);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname, location.search]);

  const stockOrChartRoute =
    onWorkspace && (route.kind === "stock" || route.kind === "chart") ? route : null;
  const routeStockContext = stockOrChartRoute !== null ? readHistoryStockContext(location.state) : null;

  useEffect(() => {
    usePhoneShellStore.getState().setStockContext(routeStockContext);
  }, [routeStockContext]);

  useEffect(() => {
    if (stockOrChartRoute !== null && stockOrChartRoute.symbol) {
      usePhoneShellStore.getState().setSymbol(stockOrChartRoute.symbol);
      useUiStore.getState().pushRecent(stockOrChartRoute.symbol);
    }
  }, [stockOrChartRoute]);

  useEffect(() => {
    if (!onWorkspace || route.kind !== "screen" || route.screen !== "explore") {
      setScreenerOpen(false);
    }
  }, [onWorkspace, route, setScreenerOpen]);

  const openSearch = useCallback(() => {
    useSelectionStore.getState().openSearch(onWorkspace ? "open" : "page");
  }, [onWorkspace]);

  const clearOverlays = useCallback(() => {
    useSelectionStore.getState().closeDialog();
    setScreenerOpen(false);
    setMenuOpen(false);
  }, [setScreenerOpen]);

  const openScreen = useCallback(
    (screen: PhonePrimaryScreen) => {
      clearOverlays();
      navigate(buildPhoneUrl({ kind: "screen", screen, section: null }));
    },
    [clearOverlays, navigate],
  );

  const openStock = useCallback(
    (symbol: string, options?: { readonly section?: string; readonly context?: PhoneStockContext }) => {
      const nextContext = options?.context ?? null;
      clearOverlays();
      usePhoneShellStore.getState().setSymbol(symbol);
      usePhoneShellStore.getState().setStockContext(nextContext);
      useUiStore.getState().pushRecent(symbol);
      navigate(buildPhoneUrl({ kind: "stock", symbol, section: options?.section ?? null }), {
        state: { phoneStockContext: nextContext },
      });
    },
    [clearOverlays, navigate],
  );

  const openChart = useCallback(
    (symbol: string) => {
      clearOverlays();
      usePhoneShellStore.getState().setSymbol(symbol);
      useUiStore.getState().pushRecent(symbol);
      const fromStock = onWorkspace && route.kind === "stock";
      const section = fromStock ? route.section : null;
      const list = fromStock ? (route.list ?? null) : null;
      const prevState =
        typeof location.state === "object" && location.state !== null
          ? (location.state as Record<string, unknown>)
          : {};
      navigate(buildPhoneUrl({ kind: "chart", symbol, section, list }), {
        state: { ...prevState, phoneChartFromStock: fromStock },
      });
    },
    [clearOverlays, navigate, onWorkspace, route, location.state],
  );

  const closeChart = useCallback(() => {
    const sym = (stockOrChartRoute !== null && stockOrChartRoute.symbol) || phoneSymbol;
    if (readHistoryChartFromStock(location.state)) {
      navigate(-1);
      return;
    }
    const section = onWorkspace && route.kind === "chart" ? route.section : null;
    const list = onWorkspace && route.kind === "chart" ? (route.list ?? null) : null;
    navigate(buildPhoneUrl({ kind: "stock", symbol: sym, section, list }), {
      state: location.state,
    });
  }, [navigate, stockOrChartRoute, phoneSymbol, location.state, onWorkspace, route]);

  const openFlow = useCallback(
    (section?: string) => {
      clearOverlays();
      navigate(buildPhoneUrl({ kind: "flow", section: section ?? null }));
    },
    [clearOverlays, navigate],
  );

  const setSection = useCallback(
    (section: string) => {
      if (!onWorkspace) return;
      if (route.kind === "stock" || route.kind === "chart") {
        navigate(
          buildPhoneUrl({
            kind: route.kind,
            symbol: route.symbol ?? phoneSymbol,
            section,
            list: route.list ?? null,
          }),
          { replace: true, state: location.state },
        );
      } else if (route.kind === "flow") {
        navigate(buildPhoneUrl({ kind: "flow", section }), { replace: true });
      } else {
        navigate(buildPhoneUrl({ kind: "screen", screen: route.screen, section }), { replace: true });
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
    openScreen(lastScreen);
  }, [navigate, openScreen, lastScreen]);

  const openScreener = useCallback(() => {
    useSelectionStore.getState().closeDialog();
    setMenuOpen(false);
    setScreenerOpen(true);
    if (!onWorkspace || route.kind !== "screen" || route.screen !== "explore") {
      navigate(buildPhoneUrl({ kind: "screen", screen: "explore", section: null }));
    }
  }, [onWorkspace, route, navigate, setScreenerOpen]);

  const openMenu = useCallback(() => {
    const active = document.activeElement;
    menuTriggerRef.current =
      active instanceof HTMLElement && active !== document.body
        ? active
        : menuButtonRef.current;
    setMenuOpen(true);
  }, []);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    const trigger = menuTriggerRef.current;
    menuTriggerRef.current = null;
    setMenuOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        (trigger?.isConnected ? trigger : menuButtonRef.current)?.focus();
      });
    }
  }, []);

  const handleSelectMenuTarget = useCallback(
    (target: PhoneMenuTarget) => {
      switch (target.kind) {
        case "chart":
          openChart(phoneSymbol);
          return;
        case "screen":
          openScreen(target.screen);
          return;
        case "page":
          clearOverlays();
          navigate(target.path);
          return;
        case "screener":
          openScreener();
          return;
        case "flow":
          openFlow();
          return;
      }
    },
    [openChart, phoneSymbol, openScreen, clearOverlays, navigate, openScreener, openFlow],
  );

  useEffect(
    () =>
      registerPhoneSurface({
        openStock: (target) => {
          if (onWorkspace && route.kind === "chart") {
            const nextContext = target.name ? { previewName: target.name } : null;
            clearOverlays();
            usePhoneShellStore.getState().setSymbol(target.code);
            usePhoneShellStore.getState().setStockContext(nextContext);
            useUiStore.getState().pushRecent(target.code);
            navigate(
              buildPhoneUrl({
                kind: "chart",
                symbol: target.code,
                section: route.section,
                list: null,
              }),
              {
                state: {
                  phoneStockContext: nextContext,
                  phoneChartFromStock: false,
                },
              },
            );
            return;
          }
          openStock(target.code, {
            context: target.name ? { previewName: target.name } : undefined,
          });
        },
        openScreener,
      }),
    [openStock, openScreener, onWorkspace, route, navigate, clearOverlays],
  );

  const stockOrChartActive = stockOrChartRoute !== null;
  const isFullChart = onWorkspace && route.kind === "chart";
  const isStockLandscape = stockOrChartActive && isLandscapeViewport && !forcePortrait;
  const showSiteHeader = page !== "home" && !isFullChart && !isStockLandscape;
  const shownPage = isContentPage(page) ? page : null;
  const activeMenuId = useMemo(
    () => activePhoneMenuId({ page, route, screenerOpen }),
    [page, route, screenerOpen],
  );

  const makeScreenProps = (
    name: PhoneScreenName,
    active: boolean,
    scrollRef: RefObject<HTMLDivElement | null>,
    section: string | null,
  ): PhoneScreenProps => ({
    active,
    liveActive: active && visible,
    scrollRef,
    symbol: name === "stock" && stockOrChartRoute?.symbol ? stockOrChartRoute.symbol : phoneSymbol,
    section,
    stockContext: name === "stock" ? routeStockContext : null,
    mode: name === "stock" ? (isFullChart ? "chart" : "page") : undefined,
    forcePortrait: name === "stock" ? forcePortrait : undefined,
    onSetForcePortrait: name === "stock" ? setForcePortrait : undefined,
    onOpenStock: openStock,
    onOpenChart: openChart,
    onCloseChart: closeChart,
    onOpenScreen: openScreen,
    onOpenFlow: openFlow,
    onOpenMenu: openMenu,
    onSetSection: setSection,
    onBack: goBack,
    onOpenSearch: openSearch,
  });

  const renderPrimaryScreen = (screen: PhonePrimaryScreen, active: boolean) => {
    const liveActive = active && visible;
    const Discovered = registry.get(screen);
    const scrollRef = screenScrollRefs.current[screen];
    const section = route.kind === "screen" && route.screen === screen ? route.section : null;

    const content = Discovered ? (
      <Suspense fallback={<Skeleton shape="card" rows={4} />}>
        <Discovered {...makeScreenProps(screen, active, scrollRef, section)} />
      </Suspense>
    ) : (
      <MissingScreenFallback scrollRef={scrollRef} />
    );

    return (
      <div
        key={screen}
        data-phone-pane={screen}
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

  const flowActive = onWorkspace && route.kind === "flow";
  const DiscoveredStock = registry.get("stock");
  const DiscoveredFlow = registry.get("flow");

  return (
    <div className="phone-shell" data-phone-visible={visible ? "true" : "false"}>
      {showSiteHeader && (
        <PhoneShellHeader
          menuOpen={menuOpen}
          menuButtonRef={menuButtonRef}
          onOpenMenu={openMenu}
          onOpenHome={() => openScreen("home")}
          onOpenSearch={openSearch}
          onOpenMe={() => openScreen("me")}
        />
      )}

      <div className="phone-shell-body" inert={menuOpen}>
        {PHONE_PRIMARY_SCREENS.filter((screen) => visitedScreens.includes(screen)).map((screen) =>
          renderPrimaryScreen(
            screen,
            onWorkspace && route.kind === "screen" && route.screen === screen && !screenerOpen,
          ),
        )}

        {stockOrChartActive && (
          <div
            key="stock"
            data-phone-pane={isFullChart ? "chart" : "stock"}
            data-phone-live={visible ? "true" : "false"}
            className="phone-shell-pane"
          >
            <PhoneLiveProvider active visible={visible} resumeCount={resumeCount}>
              <Suspense fallback={<Skeleton shape="chart" rows={1} />}>
                {DiscoveredStock ? (
                  <DiscoveredStock
                    {...makeScreenProps("stock", true, stockScrollRef, stockOrChartRoute.section)}
                  />
                ) : (
                  <MissingScreenFallback scrollRef={stockScrollRef} />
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
                  <MissingScreenFallback scrollRef={flowScrollRef} />
                )}
              </Suspense>
            </PhoneLiveProvider>
          </div>
        )}

        {shownPage && (
          <div data-phone-pane={`page-${shownPage}`} className="phone-shell-pane">
            <PageStage page={shownPage} fallback={<Skeleton shape="card" rows={4} />} />
          </div>
        )}
      </div>

      <PhoneMenuSheet
        open={menuOpen}
        activeId={activeMenuId}
        onSelect={handleSelectMenuTarget}
        onOpenHome={() => openScreen("home")}
        onOpenMe={() => openScreen("me")}
        onClose={closeMenu}
      />

      {screenerOpen && (
        <Suspense fallback={null}>
          <LazyPhoneScreener open={screenerOpen} onOpenStock={openStock} />
        </Suspense>
      )}
      <PhoneSaveBand />
    </div>
  );
}
