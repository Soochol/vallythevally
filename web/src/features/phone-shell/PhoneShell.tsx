import { Activity, createRef, Fragment, type ReactNode, type RefObject, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IsRestoringProvider, QueryObserver, useQueryClient } from "@tanstack/react-query";
import { type Location, Route, Routes, useLocation, useNavigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { PHONE_LANDSCAPE_QUERY, useMediaQuery } from "../../lib/media";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { EmptyState, Skeleton } from "../overlay/State";
import { type ContentPageId, isContentPage, type PageId } from "../page-rail/pages";
import { PageStage } from "../page-rail/PageStage";
import { preloadWhenIdle } from "../shell/idlePreload";
import { PhoneSaveBand } from "../status/SaveStatus";
import { resolvePage } from "../page-rail/currentPage";
import { registerPhoneSurface } from "../surface/surfacePort";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { dismissLayersFrom } from "../../ui/topLayer";
import { PhoneHeaderSlotsProvider } from "./headerPortal";
import { captureName, type NameFlight } from "./nameFlight";
import { NavigationGate } from "./NavigationGate";
import { PhonePager } from "./PhonePager";
import { PhoneShellHeader } from "./PhoneShellHeader";
import { PhoneStockSheet } from "./PhoneStockSheet";
import { usePhoneShellStore } from "./phoneState";
import { PhoneTabBar } from "./PhoneTabBar";
import { PhoneViewRow, type PhoneViewRowHandle } from "./PhoneViewRow";
import { type PhoneViews, PhoneViewsProvider, usePhoneViewRegistry } from "./phoneViews";
import {
  PHONE_FLOW_VIEWS,
  PHONE_TABS,
  phoneHeaderTitle,
  type PhoneFlowViewId,
  type PhoneLocation,
  type PhonePlaceId,
  type PhoneTabId,
  placeById,
  placesOfTab,
  resolvePhoneLocation,
} from "./places";
import {
  type PhoneScreenProps,
  phoneScreenRegistry,
  type PhoneScreenRegistry,
  type PhoneStockContext,
} from "./registry";
import {
  buildPhoneUrl,
  normalizeStockSection,
  type PhonePrimaryScreen,
  type PhoneScreenName,
} from "./routes";
import {
  backgroundHref,
  dragSheet,
  initialSheet,
  locationOfHref,
  pickBackground,
  readSheetHistory,
  routeSheet,
  settleSheet,
  shownBackground,
  type SheetEntry,
  type SheetState,
} from "./sheetModel";
import { PhoneLiveProvider, usePhoneVisibility } from "./usePhoneVisibility";

const PHONE_SELF_CHROME_PAGES: ReadonlySet<ContentPageId> = new Set([
  "journal",
  "backtest",
  "board",
  "market",
  "brief",
  "calendar",
  "heatmap",
  "etf",
]);

const MARKET_PLACE_IDS = placesOfTab("market", false).map((place) => place.id);
const RANK_PLACE_IDS = placesOfTab("rank", false).map((place) => place.id);

const KEPT_SCREENS = ["watch", "find", "me", "chat"] as const satisfies readonly PhonePrimaryScreen[];
type KeptScreen = (typeof KEPT_SCREENS)[number];

const SCREEN_OF_PLACE: Partial<Record<PhonePlaceId, KeptScreen>> = {
  watch: "watch",
  search: "find",
  screener: "find",
  menu: "me",
  settings: "me",
  chat: "chat",
};

interface PaneFrame {
  readonly ownsChrome?: boolean;
  readonly gatesWindows?: boolean;
  readonly hidden?: boolean;
}

interface TabMemory {
  readonly market: PhonePlaceId;
  readonly rank: PhonePlaceId | null;
  readonly find: PhonePlaceId;
}

function namingView(location: Location, placeId: PhonePlaceId): Location {
  if (location.pathname !== "/market") return location;
  const params = new URLSearchParams(location.search);
  if (placeById(placeId).href === `/market?view=${placeId}` && params.get("view") === null) {
    params.delete("section");
    params.set("view", placeId);
    return { ...location, search: `?${params.toString()}` };
  }
  return location;
}

function flowViewOf(value: string | null): PhoneFlowViewId {
  return PHONE_FLOW_VIEWS.find((view) => view.id === value)?.id ?? "index";
}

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

function useKeepDataWhileCovered(covered: boolean): void {
  const queryClient = useQueryClient();
  useLayoutEffect(() => {
    if (!covered) return;
    const releases = queryClient
      .getQueryCache()
      .findAll({ predicate: (query) => query.getObserversCount() > 0 })
      .map((query) => new QueryObserver(queryClient, { ...query.options, queryKey: query.queryKey, enabled: false }).subscribe(() => {}));
    return () => releases.forEach((release) => release());
  }, [covered, queryClient]);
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
  const marketTab = usePhoneShellStore((state) => state.marketTab);
  const flowTab = usePhoneShellStore((state) => state.flowTab);
  const rankTab = usePhoneShellStore((state) => state.rankTab);

  const hasHomeScreen = registry.has("home");
  useEffect(() => preloadWhenIdle([() => void registry.preload("stock")]), [registry]);
  const onWorkspace = page === "workspace";
  const landing = page === "home";
  const isLandscapeViewport = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  const addressed = useMemo<PhoneLocation>(
    () => resolvePhoneLocation(location.pathname, location.search, { marketTab, flowTab, rankTab, hasHomeScreen }),
    [location.pathname, location.search, marketTab, flowTab, rankTab, hasHomeScreen],
  );
  const stockRoute = !landing && addressed.kind === "stock" ? addressed.route : null;
  const covered = stockRoute !== null;
  const history = readSheetHistory(location.state);
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const signedIn = useAccountStore((state) => state.status?.state === "signed_in");
  const [seenPlace, setSeenPlace] = useState<Location | null>(null);
  const rememberedBackground = covered ? pickBackground(history.background, seenPlace, usePhoneShellStore.getState().lastPlaceHref) : location;
  if (seenPlace !== rememberedBackground) setSeenPlace(rememberedBackground);
  const viewLocation = covered
    ? shownBackground(rememberedBackground, { marketTab, flowTab, rankTab, hasHomeScreen }, publicMode, { operator, signedIn })
    : location;
  const viewPage = covered ? resolvePage(viewLocation.pathname, false) : page;
  const phoneLocation = useMemo<PhoneLocation>(
    () => resolvePhoneLocation(viewLocation.pathname, viewLocation.search, { marketTab, flowTab, rankTab, hasHomeScreen }),
    [viewLocation.pathname, viewLocation.search, marketTab, flowTab, rankTab, hasHomeScreen],
  );
  const place = !landing && phoneLocation.kind === "place" ? placeById(phoneLocation.place) : null;
  const section = phoneLocation.kind === "place" ? phoneLocation.section : null;
  const tab: PhoneTabId | null = place?.tab ?? null;
  const keptScreen = place ? (SCREEN_OF_PLACE[place.id] ?? null) : null;
  const contentPage = !landing && isContentPage(viewPage) && place !== null && (place.tab === "me" || place.id === "stock") ? viewPage : null;

  const [forcePortrait, setForcePortrait] = useState(false);
  const [memory, setMemory] = useState<TabMemory>({ market: "today", rank: null, find: "search" });
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<PhoneTabId>>(() => new Set());
  const [visitedScreens, setVisitedScreens] = useState<readonly KeptScreen[]>([]);
  const [sections, setSections] = useState<{ readonly me: string | null; readonly find: string | null; readonly flow: PhoneFlowViewId }>(
    { me: null, find: null, flow: "index" },
  );

  if (place !== null && place.unlisted !== true && (place.tab === "market" || place.tab === "rank" || place.tab === "find") && memory[place.tab] !== place.id) {
    setMemory({ ...memory, [place.tab]: place.id });
  }
  if (tab !== null && !visitedTabs.has(tab)) setVisitedTabs(new Set([...visitedTabs, tab]));
  if (keptScreen !== null && !visitedScreens.includes(keptScreen)) setVisitedScreens([...visitedScreens, keptScreen]);
  if (place?.id === "flow" && sections.flow !== flowViewOf(section)) setSections({ ...sections, flow: flowViewOf(section) });
  if (keptScreen === "me") {
    const next = place?.id === "settings" ? (section ?? "settings") : null;
    if (sections.me !== next) setSections({ ...sections, me: next });
  }
  if (keptScreen === "find") {
    const next = place?.id === "screener" ? "screener" : null;
    if (sections.find !== next) setSections({ ...sections, find: next });
  }

  const locationsRef = useRef(new Map<PhonePlaceId, Location>());
  useLayoutEffect(() => {
    if (place !== null) locationsRef.current.set(place.id, namingView(viewLocation, place.id));
  }, [place, viewLocation]);

  useEffect(() => {
    if (!covered && place !== null) usePhoneShellStore.getState().setLastPlaceHref(backgroundHref(viewLocation));
  }, [covered, place, viewLocation]);

  const screenScrollRefs = useRef(new Map<string, RefObject<HTMLDivElement | null>>());
  const scrollRefOf = useCallback((name: string) => {
    const existing = screenScrollRefs.current.get(name);
    if (existing) return existing;
    const created = createRef<HTMLDivElement | null>();
    screenScrollRefs.current.set(name, created);
    return created;
  }, []);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const viewRowRef = useRef<PhoneViewRowHandle | null>(null);

  useEffect(() => {
    if (!isLandscapeViewport) setForcePortrait(false);
  }, [isLandscapeViewport]);

  useEffect(() => {
    if (place === null || covered) return;
    const store = usePhoneShellStore.getState();
    if (place.tab === "rank") {
      store.setLastScreen("rank");
      store.setRankTab(place.id as typeof rankTab);
    } else if (place.id === "today") {
      store.setLastScreen("home");
    } else if (place.id === "flow" || place.id === "rotation" || place.id === "breadth") {
      store.setMarketTab(place.id);
      const view = flowViewOf(section);
      if (place.id === "flow" && view !== "index") store.setFlowTab(view);
    } else if (keptScreen !== null) {
      store.setLastScreen(keptScreen);
    }
  }, [place, section, keptScreen, covered]);

  const onWatch = place?.id === "watch";

  useEffect(() => {
    if (!onWatch && usePhoneShellStore.getState().watchTab === "edit") {
      usePhoneShellStore.getState().setWatchTab("list");
    }
  }, [onWatch]);

  const routeStockContext = stockRoute !== null ? readHistoryStockContext(location.state) : null;
  const entry: SheetEntry | null = stockRoute === null ? null : { location, route: stockRoute, context: routeStockContext };
  const [sheet, setSheet] = useState<SheetState>(() => initialSheet(entry));
  const routedSheet = routeSheet(sheet, entry);
  if (routedSheet !== sheet) setSheet(routedSheet);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (covered && stageRef.current) dismissLayersFrom(stageRef.current);
  }, [covered]);

  useKeepDataWhileCovered(covered);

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
  }, []);

  const go = useCallback(
    (href: string, options?: { readonly replace?: boolean }) => {
      clearOverlays();
      navigate(href, options);
    },
    [clearOverlays, navigate],
  );

  const hrefOfPlace = useCallback((id: PhonePlaceId) => {
    const remembered = locationsRef.current.get(id);
    return remembered ? `${remembered.pathname}${remembered.search}` : placeById(id).href;
  }, []);

  const openPlace = useCallback((id: PhonePlaceId) => go(placeById(id).href), [go]);

  const openScreen = useCallback(
    (screen: PhonePrimaryScreen) => go(buildPhoneUrl({ kind: "screen", screen, section: null })),
    [go],
  );

  const pressedRef = useRef<Element | null>(null);
  const flightRef = useRef<NameFlight | null>(null);
  useEffect(() => {
    let forget = 0;
    const remember = (event: MouseEvent) => {
      pressedRef.current = event.target instanceof Element ? event.target : null;
      window.clearTimeout(forget);
      forget = window.setTimeout(() => {
        pressedRef.current = null;
      }, 0);
    };
    window.addEventListener("click", remember, true);
    return () => {
      window.removeEventListener("click", remember, true);
      window.clearTimeout(forget);
    };
  }, []);

  const openingRef = useRef(false);
  const closingRef = useRef(false);
  useLayoutEffect(() => {
    openingRef.current = false;
    closingRef.current = false;
  }, [location]);

  const openStock = useCallback(
    (symbol: string, options?: { readonly section?: string; readonly context?: PhoneStockContext }) => {
      const flight = covered ? null : captureName(pressedRef.current);
      flightRef.current = flight;
      const nextContext = flight ? { ...options?.context, previewName: options?.context?.previewName ?? flight.text } : (options?.context ?? null);
      const nextSection = options?.section ?? usePhoneShellStore.getState().stockSection;
      clearOverlays();
      usePhoneShellStore.getState().setSymbol(symbol);
      usePhoneShellStore.getState().setStockContext(nextContext);
      if (options?.section !== undefined) {
        usePhoneShellStore.getState().setStockSection(normalizeStockSection(options.section));
      }
      useUiStore.getState().pushRecent(symbol);
      const replace = covered || openingRef.current;
      openingRef.current = true;
      navigate(buildPhoneUrl({ kind: "stock", symbol, section: nextSection }), {
        replace,
        state: {
          phoneStockContext: nextContext,
          phoneBackground: { pathname: viewLocation.pathname, search: viewLocation.search },
          phonePushed: covered ? history.pushed : true,
        },
      });
    },
    [clearOverlays, navigate, covered, viewLocation.pathname, viewLocation.search, history.pushed],
  );

  const closeStock = useCallback(() => {
    if (!covered || closingRef.current) return;
    closingRef.current = true;
    const historyState = window.history.state as { idx?: unknown } | null;
    if (history.pushed && typeof historyState?.idx === "number" && historyState.idx > 0) {
      navigate(-1);
      return;
    }
    navigate(backgroundHref(viewLocation), { replace: true });
  }, [covered, history.pushed, navigate, viewLocation]);

  const selectStockSymbol = useCallback(
    (symbol: string) => {
      const currentSection = stockRoute?.section ?? usePhoneShellStore.getState().stockSection;
      const currentList = stockRoute?.list ?? null;
      clearOverlays();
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
        { replace: true, state: { ...(location.state as object | null), phoneStockContext: null } },
      );
    },
    [clearOverlays, stockRoute, navigate, location.state],
  );

  const openFlow = useCallback(
    (view?: string) => go(PHONE_FLOW_VIEWS.find((item) => item.id === flowViewOf(view ?? null))!.href),
    [go],
  );

  const setSection = useCallback(
    (next: string) => {
      if (stockRoute !== null) {
        usePhoneShellStore.getState().setStockSection(normalizeStockSection(next));
        navigate(
          buildPhoneUrl({
            kind: "stock",
            symbol: stockRoute.symbol ?? phoneSymbol,
            section: next,
            list: stockRoute.list ?? null,
          }),
          { replace: true, state: location.state },
        );
      } else if (place?.id === "flow") {
        go(PHONE_FLOW_VIEWS.find((item) => item.id === flowViewOf(next))!.href, { replace: true });
      } else if (keptScreen !== null) {
        navigate(buildPhoneUrl({ kind: "screen", screen: keptScreen, section: next }), { replace: true });
      }
    },
    [stockRoute, place, keptScreen, phoneSymbol, go, navigate, location.state],
  );

  const goBack = useCallback(() => {
    const historyState = typeof window !== "undefined" ? (window.history.state as { idx?: unknown } | null) : null;
    if (typeof historyState?.idx === "number" && historyState.idx > 0) {
      navigate(-1);
      return;
    }
    openScreen(lastScreen);
  }, [navigate, openScreen, lastScreen]);

  const openScreener = useCallback(() => go(placeById("screener").href), [go]);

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

  const { registered, register } = usePhoneViewRegistry();

  const tableViews = useMemo<PhoneViews | null>(() => {
    if (place === null || place.unlisted === true || (place.tab !== "market" && place.tab !== "rank" && place.tab !== "find")) return null;
    return {
      label: `${PHONE_TABS.find((item) => item.id === place.tab)!.label} 보기`,
      items: placesOfTab(place.tab, false),
      activeId: place.id,
      onSelect: (id) => {
        if (id === place.id) return;
        go(hrefOfPlace(id as PhonePlaceId), { replace: true });
      },
    };
  }, [place, go, hrefOfPlace]);
  const views = registered ?? tableViews;

  const selectTab = (next: PhoneTabId) => {
    if (next === tab) {
      if (next === "me" && place?.id !== "menu") {
        openPlace("menu");
        return;
      }
      if (place?.unlisted === true) {
        go(hrefOfPlace(memory.find));
        return;
      }
      for (const element of bodyRef.current?.querySelectorAll<HTMLElement>("*") ?? []) {
        if (element.scrollTop > 0 && element.offsetParent !== null) element.scrollTo?.({ top: 0 });
      }
      return;
    }
    const target: Record<PhoneTabId, PhonePlaceId> = {
      market: memory.market,
      watch: "watch",
      find: memory.find,
      rank: memory.rank ?? rankTab,
      me: "menu",
    };
    go(next === "watch" ? placeById("watch").href : hrefOfPlace(target[next]));
  };

  const makeScreenProps = (
    name: PhoneScreenName,
    active: boolean,
    scrollRef: RefObject<HTMLDivElement | null>,
    screenSection: string | null,
  ): PhoneScreenProps => {
    const stock = name === "stock" && sheet.phase !== "closed" ? sheet.entry : null;
    const behind = name !== "stock" && covered;
    const unless = <Args extends unknown[]>(act: (...args: Args) => void) => (behind ? () => {} : act);
    return {
      active,
      liveActive: active && visible && (name === "stock" ? covered : !covered),
      scrollRef,
      symbol: stock?.route.symbol ?? phoneSymbol,
      section: screenSection,
      stockContext: stock?.context ?? null,
      forcePortrait: name === "stock" ? forcePortrait : undefined,
      onSetForcePortrait: name === "stock" ? setForcePortrait : undefined,
      onOpenStock: unless(openStock),
      onSelectStockSymbol: unless(selectStockSymbol),
      onOpenScreen: unless(openScreen),
      onOpenPlace: unless(openPlace),
      onOpenFlow: unless(openFlow),
      onSetSection: unless(setSection),
      onBack: unless(goBack),
      onOpenSearch: unless(openSearch),
    };
  };

  const renderScreen = (name: PhoneScreenName, active: boolean, scrollKey: string, screenSection: string | null) => {
    const Discovered = registry.get(name);
    const scrollRef = scrollRefOf(scrollKey);
    return (
      <Suspense fallback={<Skeleton shape={name === "stock" ? "chart" : "card"} rows={name === "stock" ? 1 : 4} />}>
        {Discovered ? (
          <Discovered {...makeScreenProps(name, active, scrollRef, screenSection)} />
        ) : (
          <MissingScreenFallback scrollRef={scrollRef} />
        )}
      </Suspense>
    );
  };

  const stageVisible = visible && !covered;

  const livePane = (pane: string | undefined, active: boolean, content: ReactNode, frame: PaneFrame = {}) => (
    <PhoneLiveProvider active={active} visible={stageVisible} resumeCount={resumeCount}>
      <div
        className="phone-shell-pane"
        data-phone-pane={pane}
        data-phone-live={active && stageVisible ? "true" : "false"}
        data-phone-chrome={frame.ownsChrome ? "self" : undefined}
        hidden={frame.hidden}
        inert={frame.hidden}
      >
        <WindowVisibleProvider value={frame.gatesWindows ? active && stageVisible : !covered}>{content}</WindowVisibleProvider>
      </div>
    </PhoneLiveProvider>
  );

  const routed = (content: ReactNode) => (
    <Routes location={viewLocation}>
      <Route path="/board/:postId" element={content} />
      <Route path="/requests/:requestId" element={content} />
      <Route path="*" element={content} />
    </Routes>
  );

  const renderPagerPage = (id: PhonePlaceId, current: boolean) => {
    const pagePlace = placeById(id);
    const active = current && tab === pagePlace.tab;
    const flowView = current && place?.id === "flow" ? flowViewOf(section) : sections.flow;
    const fallback = id === "flow" ? PHONE_FLOW_VIEWS.find((view) => view.id === flowView)!.href : pagePlace.href;
    const pageLocation =
      current && place?.id === id
        ? namingView(viewLocation, id)
        : (locationsRef.current.get(id) ?? locationOfHref(fallback, `phone-${id}`));
    const content =
      pagePlace.tab === "rank"
        ? renderScreen("rank", active, id, id)
        : id === "today"
          ? renderScreen("home", active, id, null)
          : id === "flow"
            ? renderScreen("flow", active, id, flowView)
            : <PageStage page={pagePlace.page!} fallback={<Skeleton shape="card" rows={4} />} />;
    const pane =
      pagePlace.tab === "rank" ? "rank" : id === "today" ? "home" : id === "flow" ? "flow" : `page-${pagePlace.page}`;
    return livePane(
      current ? pane : undefined,
      active,
      <Routes location={pageLocation}>
        <Route path="*" element={content} />
      </Routes>,
      { gatesWindows: true, ownsChrome: pagePlace.page !== undefined && id !== "flow" },
    );
  };

  const renderPager = (pagerTab: "market" | "rank", ids: readonly PhonePlaceId[], currentId: PhonePlaceId) =>
    visitedTabs.has(pagerTab) && (
      <Activity mode={tab === pagerTab ? "visible" : "hidden"}>
        <div className="phone-shell-pane" data-phone-tab-pane={pagerTab}>
          <PhonePager
            ids={ids}
            currentId={currentId}
            active={tab === pagerTab}
            onSwipe={(id) => go(hrefOfPlace(id), { replace: true })}
            onDrag={(fraction) => viewRowRef.current?.drag(fraction)}
            renderPage={renderPagerPage}
          />
        </div>
      </Activity>
    );

  const isStockLandscape = covered && isLandscapeViewport && !forcePortrait;
  const showSiteHeader = place !== null && place.id !== "chat";
  const showTabBar = tab !== null;

  return (
    <div className="phone-shell" data-phone-visible={visible ? "true" : "false"} data-sheet={sheet.phase === "closed" ? undefined : ""}>
      <div
        ref={stageRef}
        className="phone-stage"
        data-testid="phone-stage"
        data-covered={covered && sheet.phase === "open" ? "" : undefined}
        inert={covered}
      >
        <IsRestoringProvider value={covered}>
          <NavigationGate blocked={covered}>
            <PhoneHeaderSlotsProvider>
              <PhoneViewsProvider register={register}>
                {showSiteHeader && (
                  <PhoneShellHeader
                    showBrand={place.tab === "market"}
                    title={phoneHeaderTitle(place, viewLocation.pathname)}
                    hideSearch={place.id === "search" || (place.id === "board" && viewLocation.pathname.startsWith("/board/"))}
                    onOpenHome={() => openPlace("today")}
                    onOpenSearch={openSearch}
                  />
                )}
                {views && views.items.length > 0 && <PhoneViewRow {...views} handleRef={viewRowRef} />}

                <div ref={bodyRef} className="phone-shell-body">
                  {renderPager("market", MARKET_PLACE_IDS, memory.market)}
                  {renderPager("rank", RANK_PLACE_IDS, memory.rank ?? rankTab)}

                  {KEPT_SCREENS.filter((screen) => visitedScreens.includes(screen)).map((screen) => {
                    const active = keptScreen === screen;
                    const screenSection =
                      screen === "me" ? sections.me : screen === "find" ? sections.find : active ? section : null;
                    return (
                      <Fragment key={screen}>
                        {livePane(screen, active, routed(renderScreen(screen, active, screen, screenSection)), { gatesWindows: true, hidden: !active })}
                      </Fragment>
                    );
                  })}

                  {contentPage &&
                    livePane(
                      `page-${contentPage}`,
                      true,
                      routed(<PageStage page={contentPage} fallback={<Skeleton shape="card" rows={4} />} />),
                      { ownsChrome: PHONE_SELF_CHROME_PAGES.has(contentPage) },
                    )}
                </div>

                <PhoneSaveBand />
                {showTabBar && <PhoneTabBar activeId={tab} onSelect={selectTab} />}
              </PhoneViewsProvider>
            </PhoneHeaderSlotsProvider>
          </NavigationGate>
        </IsRestoringProvider>
      </div>

      {sheet.phase !== "closed" && (
        <PhoneStockSheet
          phase={sheet.phase}
          stageRef={stageRef}
          grab={!isStockLandscape}
          flightRef={flightRef}
          onSettled={() => setSheet(settleSheet)}
          onDrag={(dragging) => setSheet((current) => dragSheet(current, dragging))}
          onClose={closeStock}
        >
          <NavigationGate blocked={!covered}>
            <Routes location={sheet.entry.location}>
              <Route
                path="*"
                element={
                  <PhoneLiveProvider active visible={visible && covered} resumeCount={resumeCount}>
                    <div className="phone-shell-pane" data-phone-pane="stock" data-phone-live={covered && visible ? "true" : "false"}>
                      {renderScreen("stock", true, "stock", sheet.entry.route.section)}
                    </div>
                  </PhoneLiveProvider>
                }
              />
            </Routes>
          </NavigationGate>
          <PhoneSaveBand />
        </PhoneStockSheet>
      )}
    </div>
  );
}
