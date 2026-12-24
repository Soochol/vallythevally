import { createRef, lazy, type RefObject, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { PHONE_LANDSCAPE_QUERY, useMediaQuery } from "../../lib/media";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { EmptyState, Skeleton } from "../overlay/State";
import { type ContentPageId, isContentPage, type PageId, pageOfPath, pathOfPage } from "../page-rail/pages";
import { PageStage } from "../page-rail/PageStage";
import { PhoneSaveBand } from "../status/SaveStatus";
import { registerPhoneSurface } from "../surface/surfacePort";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { PhoneHeaderSlotsProvider } from "./headerPortal";
import { activePhoneMenuId, type PhoneMenuTarget, resolvePhoneHeaderTitle } from "./menuModel";
import { PhoneShellChromeProvider, type PhoneShellChromeValue } from "./phoneChromeContext";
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
  normalizeStockSection,
  parsePhoneRoute,
  PHONE_PRIMARY_SCREENS,
  type PhoneMarketTabId,
  type PhonePrimaryScreen,
  type PhoneScreenName,
} from "./routes";
import { PhoneLiveProvider, usePhoneVisibility } from "./usePhoneVisibility";

const PHONE_SELF_CHROME_PAGES: ReadonlySet<ContentPageId> = new Set([
  "journal",
  "backtest",
  "board",
  "market",
  "heatmap",
  "etf",
]);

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
  const opensChart = pageOfPath(location.pathname) === "workspace";
  const route = useMemo(
    () => parsePhoneRoute(location.search, { hasHomeScreen, opensChart }),
    [location.search, hasHomeScreen, opensChart],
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
    rank: createRef<HTMLDivElement | null>(),
    me: createRef<HTMLDivElement | null>(),
    chat: createRef<HTMLDivElement | null>(),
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

  const locationKey = `${location.pathname}${location.search}`;
  const prevLocationKeyRef = useRef(locationKey);

  useEffect(() => {
    setMenuOpen(false);
    if (prevLocationKeyRef.current !== locationKey) {
      prevLocationKeyRef.current = locationKey;
      setScreenerOpen(false);
    }
  }, [locationKey, setScreenerOpen]);

  const onWatch =
    onWorkspace && route.kind === "screen" && route.screen === "watch" && !screenerOpen;

  useEffect(() => {
    if (!onWatch && usePhoneShellStore.getState().watchTab === "edit") {
      usePhoneShellStore.getState().setWatchTab("list");
    }
  }, [onWatch]);

  const stockRoute = onWorkspace && route.kind === "stock" ? route : null;
  const routeStockContext = stockRoute !== null ? readHistoryStockContext(location.state) : null;

  useEffect(() => {
    usePhoneShellStore.getState().setStockContext(routeStockContext);
  }, [routeStockContext]);

  useEffect(() => {
    if (stockRoute !== null && stockRoute.symbol) {
      usePhoneShellStore.getState().setSymbol(stockRoute.symbol);
      useUiStore.getState().pushRecent(stockRoute.symbol);
    }
  }, [stockRoute]);

  useEffect(() => {
    if (stockRoute !== null && stockRoute.section) {
      usePhoneShellStore.getState().setStockSection(normalizeStockSection(stockRoute.section));
    }
  }, [stockRoute]);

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
      const nextSection = options?.section ?? usePhoneShellStore.getState().stockSection;
      clearOverlays();
      usePhoneShellStore.getState().setSymbol(symbol);
      usePhoneShellStore.getState().setStockContext(nextContext);
      if (options?.section !== undefined) {
        usePhoneShellStore.getState().setStockSection(normalizeStockSection(options.section));
      }
      useUiStore.getState().pushRecent(symbol);
      navigate(buildPhoneUrl({ kind: "stock", symbol, section: nextSection }), {
        state: { phoneStockContext: nextContext },
      });
    },
    [clearOverlays, navigate],
  );

  const selectStockSymbol = useCallback(
    (symbol: string) => {
      clearOverlays();
      const currentSection =
        onWorkspace && route.kind === "stock"
          ? (route.section ?? usePhoneShellStore.getState().stockSection)
          : usePhoneShellStore.getState().stockSection;
      const currentList = onWorkspace && route.kind === "stock" ? (route.list ?? null) : null;
      usePhoneShellStore.getState().setSymbol(symbol);
      usePhoneShellStore.getState().setStockContext(null);
      useUiStore.getState().pushRecent(symbol);
      navigate(
        buildPhoneUrl({
          kind: "stock",
          symbol,
          section: currentSection,
          list: currentList,
        }),
        { replace: true, state: { phoneStockContext: null } },
      );
    },
    [clearOverlays, onWorkspace, route, navigate],
  );

  const openFlow = useCallback(
    (section?: string) => {
      clearOverlays();
      navigate(buildPhoneUrl({ kind: "flow", section: section ?? null }));
    },
    [clearOverlays, navigate],
  );

  const openToday = useCallback(() => {
    clearOverlays();
    navigate(buildPhoneUrl({ kind: "screen", screen: "home", section: null }), { replace: true });
  }, [clearOverlays, navigate]);

  const openMarketTab = useCallback(
    (tab: PhoneMarketTabId) => {
      clearOverlays();
      usePhoneShellStore.getState().setMarketTab(tab);
      navigate({ pathname: pathOfPage("market"), search: `?view=${tab}` }, { replace: true });
    },
    [clearOverlays, navigate],
  );

  const setSection = useCallback(
    (section: string) => {
      if (!onWorkspace) return;
      if (route.kind === "stock") {
        usePhoneShellStore.getState().setStockSection(normalizeStockSection(section));
        navigate(
          buildPhoneUrl({
            kind: "stock",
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
  }, [setScreenerOpen]);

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
        case "stock":
          openStock(phoneSymbol);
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
    [openStock, phoneSymbol, openScreen, clearOverlays, navigate, openScreener, openFlow],
  );

  useEffect(
    () =>
      registerPhoneSurface({
        openStock: (target) => {
          openStock(target.code, {
            context: target.name ? { previewName: target.name } : undefined,
          });
        },
        openScreener,
      }),
    [openStock, openScreener],
  );

  const shownPage = isContentPage(page) ? page : null;
  const pageOwnsPhoneChrome = shownPage !== null && PHONE_SELF_CHROME_PAGES.has(shownPage);
  const stockActive = stockRoute !== null;
  const chatActive = onWorkspace && route.kind === "screen" && route.screen === "chat";
  const isStockLandscape = stockActive && isLandscapeViewport && !forcePortrait;
  const showSiteHeader =
    page !== "home" &&
    (screenerOpen || (!stockActive && !chatActive && !isStockLandscape && !pageOwnsPhoneChrome));
  const chromeValue = useMemo<PhoneShellChromeValue>(
    () => ({
      menuOpen,
      menuButtonRef,
      onOpenMenu: openMenu,
      onOpenSearch: openSearch,
      onOpenHome: () => openScreen("home"),
      onOpenToday: openToday,
    }),
    [menuOpen, openMenu, openSearch, openScreen, openToday],
  );
  const activeMenuId = useMemo(
    () => activePhoneMenuId({ page, route, screenerOpen }),
    [page, route, screenerOpen],
  );
  const headerTitle = useMemo(
    () => resolvePhoneHeaderTitle({ page, route, pathname: location.pathname, screenerOpen }),
    [page, route, location.pathname, screenerOpen],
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
    symbol: name === "stock" && stockRoute?.symbol ? stockRoute.symbol : phoneSymbol,
    section,
    stockContext: name === "stock" ? routeStockContext : null,
    menuOpen,
    menuButtonRef,
    forcePortrait: name === "stock" ? forcePortrait : undefined,
    onSetForcePortrait: name === "stock" ? setForcePortrait : undefined,
    onOpenStock: openStock,
    onSelectStockSymbol: selectStockSymbol,
    onOpenScreen: openScreen,
    onOpenFlow: openFlow,
    onOpenMarketTab: openMarketTab,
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
    <PhoneHeaderSlotsProvider>
      <div className="phone-shell" data-phone-visible={visible ? "true" : "false"}>
        {showSiteHeader && (
          <PhoneShellHeader
            menuOpen={menuOpen}
            menuButtonRef={menuButtonRef}
            showBrand={headerTitle.kind === "brand"}
            title={headerTitle.kind === "title" ? headerTitle.title : undefined}
            onOpenMenu={openMenu}
            onOpenHome={() => openScreen("home")}
            onOpenSearch={openSearch}
          />
        )}

        <div className="phone-shell-body" inert={menuOpen}>
          {PHONE_PRIMARY_SCREENS.filter((screen) => visitedScreens.includes(screen)).map((screen) =>
            renderPrimaryScreen(
              screen,
              onWorkspace && route.kind === "screen" && route.screen === screen && !screenerOpen,
            ),
          )}

          {stockActive && (
            <div
              key="stock"
              data-phone-pane="stock"
              data-phone-live={!screenerOpen && visible ? "true" : "false"}
              hidden={screenerOpen}
              inert={screenerOpen}
              className="phone-shell-pane"
            >
              <PhoneLiveProvider active={!screenerOpen} visible={visible} resumeCount={resumeCount}>
                <Suspense fallback={<Skeleton shape="chart" rows={1} />}>
                  {DiscoveredStock ? (
                    <DiscoveredStock
                      {...makeScreenProps("stock", !screenerOpen, stockScrollRef, stockRoute.section)}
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
              data-phone-live={!screenerOpen && visible ? "true" : "false"}
              hidden={screenerOpen}
              inert={screenerOpen}
              className="phone-shell-pane"
            >
              <PhoneLiveProvider active={!screenerOpen} visible={visible} resumeCount={resumeCount}>
                <Suspense fallback={<Skeleton shape="card" rows={4} />}>
                  {DiscoveredFlow ? (
                    <DiscoveredFlow
                      {...makeScreenProps("flow", !screenerOpen, flowScrollRef, route.section)}
                    />
                  ) : (
                    <MissingScreenFallback scrollRef={flowScrollRef} />
                  )}
                </Suspense>
              </PhoneLiveProvider>
            </div>
          )}

          {shownPage && (
            <div
              data-phone-pane={`page-${shownPage}`}
              data-phone-chrome={pageOwnsPhoneChrome ? "self" : undefined}
              hidden={screenerOpen}
              inert={screenerOpen}
              className="phone-shell-pane"
            >
              <PhoneShellChromeProvider value={chromeValue}>
                <PageStage page={shownPage} fallback={<Skeleton shape="card" rows={4} />} />
              </PhoneShellChromeProvider>
            </div>
          )}
        </div>

        <PhoneMenuSheet
          open={menuOpen}
          activeId={activeMenuId}
          onSelect={handleSelectMenuTarget}
          onClose={closeMenu}
        />

        {screenerOpen && (
          <Suspense fallback={null}>
            <LazyPhoneScreener open={screenerOpen} onOpenStock={openStock} />
          </Suspense>
        )}
        <PhoneSaveBand />
      </div>
    </PhoneHeaderSlotsProvider>
  );
}
