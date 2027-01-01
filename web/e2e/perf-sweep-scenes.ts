import type { BrowserContext } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { WindowKind } from "../src/layout/kinds";
import { serveBriefs } from "./fixtures/brief-data";
import { serveCalendar } from "./fixtures/calendar-data";
import { serveBacktest } from "./fixtures/backtest-data";
import { serveMarketRankings } from "./fixtures/market-data";
import { setupPublicOpsSession } from "./fixtures/operator/opsData";
import { serveRankings } from "./fixtures/ranking-data";
import { serveStockPage, STORY } from "./fixtures/stock-page-data";
import type { Scenario } from "./harness";
import { BASE, HELD, openOrder, ordersOn, pinQuote, seedDirectRig, snapshot, tradingApi } from "./order-window";
import type { Opening } from "./perf-arms";
import screens from "./perf-screens.json" with { type: "json" };
import { CODE, placeWindow, serveBoard, serveChat, serveCollector, serveHeatmap, serveFlows, serveInvestorDays, serveManyMatches, serveNews, serveProgram, serveRecentStocks, serveRequests, serveScreener, serveStocks, serveThemes, serveTrades, serveWatchlist, serveWhales } from "./perf-sweep-data";
import { serveMarketData } from "./ui-audit-data";
import { CHART_WINDOW, orderPrepare } from "./window-style-scenes";
import { serveBrokers, serveIndexBars, servePremarket, serveTapeBooks, TAPE_CODES } from "./window-style-data";

type Screens = typeof screens.screens;
export type ScreenId = keyof Screens;

export interface SweepScene extends Opening {
  readonly prepare: (scenario: Scenario, context: BrowserContext) => Promise<void> | void;
  readonly rig?: "order";
  readonly clockStart?: string;
  readonly scroll?: string;
}

type SceneOf<Id extends ScreenId> = Screens[Id] extends { readonly noScroll: string } ? SweepScene & { readonly scroll?: never } : SweepScene & { readonly scroll: string };

const windowScene = <Rest extends Partial<SweepScene>>(window: LayoutWindow, serve: SweepScene["prepare"], ready: string, rest?: Rest) => ({
  url: `/chart?symbol=${CODE}`,
  ready,
  prepare: async (scenario: Scenario, context: BrowserContext) => {
    placeWindow(scenario, window);
    await serve(scenario, context);
  },
  ...(rest as Rest),
});

const plain = (kind: WindowKind): LayoutWindow => ({ id: "swept", link: "a", kind }) as LayoutWindow;
const pinned = (kind: WindowKind): LayoutWindow => ({ ...plain(kind), symbol: CODE }) as LayoutWindow;

const serveBook = (scenario: Scenario): void => {
  serveMarketData(scenario);
  pinQuote(scenario, CODE, BASE);
};

export const SCENES: { readonly [Id in ScreenId]: SceneOf<Id> } = {
  "window-chart": windowScene({ ...CHART_WINDOW, id: "swept" }, serveMarketData, '[data-bar-count]:not([data-bar-count="0"])'),
  "window-watchlist": windowScene(plain("watchlist"), serveWatchlist, "li[data-code='200000']", { text: "%", scroll: ".overflow-y-auto:has(li[data-code])" }),
  "window-screener": windowScene(plain("screener"), serveScreener, "tr[data-code='200000']", { scroll: ".overflow-y-auto:has(tr[data-code])" }),
  "window-trades": windowScene(pinned("trades"), serveTrades, "[data-testid=trade-row]", { scroll: "[data-testid=trade-tape]" }),
  "window-book": windowScene(pinned("book"), serveBook, "[data-testid=book-window] .mw-lr", { text: "70,000", scroll: "[data-testid=ladder-trades]" }),
  "window-program": windowScene(pinned("program"), serveProgram, "[data-testid=program-row]", { scroll: ".pg-body" }),
  "window-brokers": windowScene(pinned("brokers"), serveBrokers, "[data-testid=broker-card]"),
  "window-order": windowScene({ ...pinned("order"), venue: "krx" } as LayoutWindow, async (scenario, context) => { const page = await context.newPage(); await orderPrepare(page, scenario); await page.close(); serveTrades(scenario); }, "[data-order-cell]", { text: "30", rig: "order", scroll: "[data-testid=ladder-trades]" }),
  "window-normal-order": windowScene(plain("normal_order"), async (scenario, context) => {
    ordersOn(scenario);
    tradingApi(scenario, Array.from({ length: 40 }, (_, index) => openOrder(String(index + 1).padStart(7, "0"), "buy", BASE - 100, 5))).holdings = [HELD];
    const page = await context.newPage();
    await seedDirectRig(page, scenario);
    await page.close();
    pinQuote(scenario, CODE, BASE);
    scenario.reply(`/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
    serveTrades(scenario);
  }, "[data-testid=normal-order-window][data-writable] [data-testid=normal-order-open-count]", { text: "40", rig: "order" }),
  "window-ranking": windowScene({ ...plain("ranking"), ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } } as LayoutWindow, (scenario) => { serveRankings(scenario); }, "[data-testid=ranking-row]", { text: "%", scroll: "[data-testid=ranking-scroll]" }),
  "window-premarket": windowScene(pinned("premarket"), servePremarket, "[data-testid=premarket-date-list] > *", { clockStart: "20261127093000" }),
  "window-themes": windowScene(plain("themes"), serveThemes, "[data-testid=theme-row-300]", { scroll: ".thm-body" }),
  "window-tape-matrix": windowScene({ ...plain("tape_matrix"), grid: { cols: 3, rows: 3, cells: [...TAPE_CODES.map((symbol) => ({ symbol })), null, null, null] } } as LayoutWindow, serveTapeBooks, "[data-tape-cell][data-state=filled]", { text: "70,000", scroll: "[data-testid=tape-matrix-body]" }),
  "window-whale": windowScene(plain("whale"), (scenario) => { serveStocks(scenario); serveWhales(scenario); }, "[data-testid=whale-table] tbody tr", { scroll: ".wh-body" }),
  "window-similar": windowScene({ ...plain("similar"), lastRef: { code: CODE, start: "2026-11-02", end: "2026-11-06" } } as LayoutWindow, serveManyMatches, "[data-testid=similar-match-row]", { scroll: "[data-testid=similar-match-list]" }),
  "window-index-intraday": windowScene(plain("index_intraday"), serveIndexBars, "[data-index-intraday-window] [data-series-line]"),
  "window-investors": windowScene(plain("investors"), serveInvestorDays, "[data-testid=investors-row]", { scroll: "[data-testid=investors-scroller]" }),
  "window-news": windowScene(plain("news"), serveNews, ".news-row", { scroll: "[data-testid=news-scroll]" }),
  "page-home": { url: "/", prepare: serveMarketRankings, ready: "[data-testid=logged-in-home] .rv-plot", scroll: ".page-stage" },
  "page-workspace": { url: `/chart?symbol=${CODE}`, prepare: (scenario) => { serveWatchlist(scenario); serveMarketData(scenario); }, ready: '[data-bar-count]:not([data-bar-count="0"])', scroll: ".overflow-y-auto:has(li[data-code])" },
  "page-market": { url: "/market", prepare: serveMarketRankings, ready: "[data-testid=logged-in-home] .rv-plot", scroll: ".page-stage" },
  "page-brief": { url: "/brief", prepare: serveBriefs, ready: "[data-testid=brief-page] h2", scroll: ".page-stage" },
  "page-calendar": { url: "/calendar", prepare: serveCalendar, ready: ".cal-drops .cal-dot" },
  "page-heatmap": { url: "/heatmap", prepare: serveHeatmap, ready: ".hm-theme-cell" },
  "page-heatmap-list": { url: "/heatmap", prepare: serveHeatmap, ready: ".hm-theme-detail", scroll: ".hm-theme-table" },
  "page-etf": { url: "/etf", prepare: () => undefined, ready: ".eb-block-fill", scroll: ".page-stage" },
  "page-stock": { url: "/stock/005930", prepare: (scenario) => { serveStockPage(scenario, STORY); }, ready: "[data-testid=stock-price-plot]", scroll: ".page-stage" },
  "page-board": { url: "/board", prepare: serveBoard, ready: ".bl-row", scroll: ".page-stage" },
  "page-board-post": { url: "/board/post-2", prepare: serveBoard, ready: "[data-testid=board-read-pane]", text: "외국인 순매수가", scroll: "[data-testid=board-list]" },
  "page-requests": { url: "/requests", prepare: serveRequests, ready: ".rq-list", text: "합성 요청 3의", scroll: ".rq-list" },
  "page-request": { url: "/requests/request-1", prepare: serveRequests, ready: ".rq-pane", text: "합성 요청 1의 2번째", scroll: ".rq-list" },
  "page-journal": { url: "/journal", prepare: () => undefined, clicks: ["[data-testid=journal-enable-demo]"], ready: ".jrn-row", scroll: ".jrn-rows" },
  "page-journal-rules": { url: "/journal", prepare: () => undefined, clicks: ["[data-testid=journal-enable-demo]", "[data-testid=journal-go-review]"], ready: "[data-testid=journal-rule-proposals][aria-busy=false]", scroll: ".page-stage" },
  "page-journal-analytics": { url: "/journal", prepare: () => undefined, clicks: ["[data-testid=journal-enable-demo]", "[data-testid=journal-go-analytics]"], ready: ".jrn-income-table", scroll: ".jrn-income-rows" },
  "page-backtest": { url: "/backtest", prepare: (scenario) => { serveBacktest(scenario); }, ready: ".bt-results .page-section-title", scroll: ".bt-report" },
  "page-ops": { url: "/ops", prepare: (scenario) => setupPublicOpsSession(scenario, { roles: ["operator"] }), ready: ".ops-row", scroll: ".page-stage" },
  "page-login": { url: "/login", prepare: (scenario) => { scenario.publicMode.enable(null); scenario.reply("/v1/login-link", { body: { id: "synthetic-offer", verified: "email", email: "synthetic@example.test", candidates: ["google"] } }); }, ready: "main", text: "synthetic@example.test" },
  "page-collector": { url: "/collector", prepare: serveCollector, ready: "[aria-labelledby=collector-keys]", scroll: "main" },
  "phone-home": { url: "/?screen=home", prepare: serveMarketRankings, ready: "[data-phone-pane=home] [data-testid=home-river-headline]", scroll: ".ph-home-scroll" },
  "phone-watch": { url: "/?screen=watch", prepare: serveWatchlist, ready: ".phone-watch-row", text: "%", scroll: ".phone-watch-scroll" },
  "phone-find": { url: "/?screen=find", prepare: serveRecentStocks, ready: "[data-phone-pane=find] [data-recent-symbol]", text: "%" },
  "phone-rank": { url: "/?screen=rank&section=tradeAmount", prepare: (scenario) => { serveRankings(scenario); }, ready: ".phone-rank-row-no", scroll: ".phone-rank-scroll" },
  "phone-me": { url: "/?screen=me", prepare: () => undefined, ready: "[data-phone-pane=me] [data-me-place]" },
  "phone-chat": { url: "/?screen=chat", prepare: serveChat, ready: "[data-testid=phone-chat-screen]", text: "합성 채팅 100번째", scroll: ".ch-list" },
  "phone-stock": { url: `/?screen=stock&code=${CODE}`, prepare: serveMarketData, ready: '[data-bar-count]:not([data-bar-count="0"])' },
  "phone-flow": { url: "/?screen=flow&section=whale", prepare: serveFlows, ready: ".phone-flow-whale-row", scroll: ".phone-flow-vlist" },
};
