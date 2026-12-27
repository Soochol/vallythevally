import type { ClientMessage } from "../src/api/generated/ClientMessage";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { NewsItem } from "../src/api/generated/NewsItem";
import type { Quote } from "../src/api/generated/Quote";
import type { ScreenerRow } from "../src/api/generated/ScreenerRow";
import type { ServerMessage } from "../src/api/generated/ServerMessage";
import { kindSpec } from "../src/layout/kinds";
import { whaleSummaryOf } from "../src/test/whaleSummary";
import { CommunityFixture, makeSamplePost } from "./fixtures/community";
import { HEATMAP_THEMES, type HeatmapTable, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { SAMPLE_COLLECTOR_COVERAGE, SAMPLE_COLLECTOR_DISK, SAMPLE_COLLECTOR_STATUS_PAGE } from "./fixtures/operator/opsData";
import { RequestsFixture } from "./fixtures/requests";
import { allResult, readyStatus, screenerScenario } from "./fixtures/screener";
import { DEFAULT_LAYOUT_ID, type Scenario } from "./harness";
import { MATCHES, serveSimilar } from "./window-style-data";
import { CHART_WINDOW } from "./window-style-scenes";

export const CODE = "005930";
const LIST_LENGTH = 200;
const STOCKS = Array.from({ length: LIST_LENGTH }, (_, index) => ({ code: String(200_000 + index * 10), name: `합성종목 ${index + 1}` }));
const codeAt = (index: number): string => STOCKS[index % LIST_LENGTH]!.code;
const listOf = <T>(length: number, make: (index: number) => T): T[] => Array.from({ length }, (_, index) => make(index));
const secondsBefore = (scenario: Scenario, seconds: number): number => Math.floor(scenario.now / 1000) - seconds;
const clockOf = (seconds: number): string => new Date((seconds + 9 * 3600) * 1000).toISOString().slice(11, 19);

const CANVAS = { w: 1_390, h: 820 } as const;
const fitted = ({ w, h }: { readonly w: number; readonly h: number }) => ({ w: w / CANVAS.w, h: h / CANVAS.h });

export function placeWindow(scenario: Scenario, window: LayoutWindow): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { defaultSize, minSize } = kindSpec(window.kind);
  const chart = { ...CHART_WINDOW, id: "beside" };
  const beside = fitted(kindSpec("chart").minSize);
  const windows = window.kind === "chart" ? [window] : [chart, window];
  const rects = {
    [window.id]: { x: 0, y: 0, ...fitted({ w: defaultSize.w, h: Math.max(defaultSize.h, minSize.h) }) },
    ...(window.kind === "chart" ? {} : { [chart.id]: { x: 1 - beside.w, y: 0, ...beside } }),
  };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas: { rects, order: windows.map(({ id }) => id) } }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

export function serveStocks(scenario: Scenario): void {
  const byCode = new Map(STOCKS.map((stock) => [stock.code, stock]));
  scenario.on(
    (url) => byCode.has(/^\/api\/symbols\/([^/]+)$/.exec(url.pathname)?.[1] ?? ""),
    (request) => ({ body: { ...byCode.get(new URL(request.url()).pathname.split("/").pop()!)!, kind: "common", market: "kospi", nxtEnabled: true } }),
  );
  scenario.on("/api/quotes", (request) => {
    const asked = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
    return { body: asked.map((symbol, index): Quote => {
      const price = 20_000 + index * 100;
      const changeRate = ((index % 7) - 3) * 0.8;
      return { symbol, price, change: Math.round((price * changeRate) / 100), changeRate, open: price, high: price + 300, low: price - 300, volume: 120_000 + index, tradedMillionWon: 3_000 + index * 100, t: secondsBefore(scenario, 0), source: "polled", venue: "combined" };
    }) };
  });
}

export function serveWatchlist(scenario: Scenario): void {
  serveStocks(scenario);
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ revision: current.revision + 1, lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: STOCKS.slice(0, 100).map(({ code }) => code), groups: [] } : list)) });
}

export function serveRecentStocks(scenario: Scenario): void {
  serveStocks(scenario);
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), recentSymbols: STOCKS.slice(0, 20).map(({ code }) => code) });
}

export function serveCollector(scenario: Scenario): void {
  scenario.reply("/api/collector/access", { body: { access: "allowed" } });
  scenario.reply("/api/collector/status", { body: SAMPLE_COLLECTOR_STATUS_PAGE });
  scenario.reply("/api/collector/coverage", { body: SAMPLE_COLLECTOR_COVERAGE });
  scenario.reply("/api/collector/disk", { body: SAMPLE_COLLECTOR_DISK });
}

export function serveScreener(scenario: Scenario): void {
  serveStocks(scenario);
  const rows = STOCKS.map(({ code, name }, index): ScreenerRow => ({ symbol: code, name, close: 20_000 + index * 100, changeRate: (index % 9) - 4, matchedDate: "2026-11-06", latestBarDate: "2026-11-06", provisional: false }));
  scenario.documents.saveScreens({ screens: [{ id: "swept", name: "합성 조건식", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }] }], revision: 1 });
  screenerScenario(scenario, { status: readyStatus(), result: { ...allResult(), rows } });
}

export function serveTrades(scenario: Scenario): void {
  scenario.reply(`/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", skippedRows: 0, trades: listOf(LIST_LENGTH, (index) => ({ time: clockOf(secondsBefore(scenario, index)), price: 70_000 + ((index * 37) % 5) * 100, quantity: (index % 3 === 0 ? -1 : 1) * (10 + ((index * 53) % 900)), exchange: index % 4 === 0 ? "nxt" : "krx" })) },
  });
}

export function serveProgram(scenario: Scenario): void {
  scenario.reply(`/api/symbols/${CODE}/program-trades`, {
    body: { symbol: CODE, skippedRows: 0, points: listOf(LIST_LENGTH, (index) => ({ time: clockOf(secondsBefore(scenario, (LIST_LENGTH - index) * 15)), price: 70_000 + (index % 5) * 100, buyQuantity: 100 * (index + 1), sellQuantity: 60 * (index + 1), netQuantity: 40 * (index + 1) * (index % 2 === 0 ? 1 : -1), buyAmount: 0, sellAmount: 0, netAmount: 0 })) },
  });
}

export function serveThemes(scenario: Scenario): void {
  scenario.reply("/api/kiwoom-themes", {
    body: { periodDays: 1, fetchedAt: secondsBefore(scenario, 0), pages: 1, complete: true, skipped: 0, themes: listOf(100, (index) => ({ code: String(300 + index), name: `합성 테마 ${index + 1}`, stockCount: 12, changeRate: 5 - index * 0.1, periodReturn: 5 - index * 0.1, rising: 8, falling: 4, leaders: ["SK하이닉스", "삼성전자"] })) },
  });
}

const tradingDays = (count: number): string[] => {
  const days: string[] = [];
  for (let at = Date.parse("2026-11-09T00:00:00Z"); days.length < count; at -= 86_400_000) {
    const day = new Date(at);
    if (day.getUTCDay() % 6 !== 0) days.push(day.toISOString().slice(0, 10));
  }
  return days;
};

export function serveInvestorDays(scenario: Scenario): void {
  const days = tradingDays(60).map((day, index) => {
    const side = index % 3 === 0 ? -1 : 1;
    return {
      day, closeWon: 70_000 - index * 100, changeRateBp: side * (60 + index), volume: 1_200_000 + index * 40_000, turnoverMillionWon: 84_000 + index * 900,
      individual: -side * (320 + index), foreign: side * (250 + index), institution: side * 70, financialInvestment: side * 40, insurance: 0, investmentTrust: side * 20, otherFinancial: 0, bank: 0, pensionFund: side * 10, privateFund: 0, government: 0, otherCorporation: 0, domesticForeign: 0,
    };
  }).reverse();
  scenario.reply(`/api/symbols/${CODE}/investor-days`, { body: { unit: "amount", symbol: CODE, from: days[0]!.day, to: days.at(-1)!.day, coverage: { kind: "whole_range" }, days, source: "kiwoom", skippedDays: [], undatedRows: [] } });
}

export function serveNews(scenario: Scenario): void {
  const items = listOf(100, (index): NewsItem => {
    const seq = String(1_000 - index).padStart(4, "0");
    return { id: `20261109:${seq}:01:10`, date: "2026-11-09", time: clockOf(secondsBefore(scenario, index * 60)), seq, pressCode: "01", categoryCode: "10", pressName: "합성언론", title: `합성 기사 ${index + 1} 삼성전자 반도체 투자 확대 발표`, symbols: [CODE], symbolName: "삼성전자" };
  });
  scenario.reply("/api/news", { body: { items, nextCursor: null } });
}

export function serveWhales(scenario: Scenario): void {
  const at = (index: number) => secondsBefore(scenario, index * 5);
  const wonOf = (index: number) => (index % 3 === 0 ? -1 : 1) * (150_000_000 + index * 1_000_000);
  const snapshot: ServerMessage = {
    type: "whale_snapshot",
    watchedCount: LIST_LENGTH,
    events: listOf(LIST_LENGTH, (index) => ({ id: LIST_LENGTH - index, at: at(index), symbol: codeAt(index), side: wonOf(index) > 0 ? "buy" : "sell", price: 50_000, quantity: Math.abs(wonOf(index)) / 50_000, amountWon: Math.abs(wonOf(index)) })),
    summaries: STOCKS.map(({ code }, index) => whaleSummaryOf(code, [{ at: at(index), signedWon: wonOf(index) }])),
  };
  const connect = scenario.live.connect.bind(scenario.live);
  scenario.live.connect = (socket) => {
    const listen = socket.onMessage.bind(socket);
    socket.onMessage = (handler) => listen((message) => {
      handler(message);
      const asked: ClientMessage = JSON.parse(String(message));
      if (asked.type === "subscribe_whales") socket.send(JSON.stringify(snapshot));
    });
    connect(socket);
  };
}

export function serveHeatmap(scenario: Scenario): void {
  const table: HeatmapTable = Object.fromEntries(STOCKS.map(({ code }, index) => [code, { rate: (index % 13) - 6, traded: 1_000 + index * 500 }]));
  const themes = listOf(40, (index) => ({ id: `theme-${index}`, name: `합성 테마 ${index + 1}`, symbols: STOCKS.slice(index * 5, (index + 1) * 5).map(({ code }) => code) }));
  serveStocks(scenario);
  seedHeatmapThemes(scenario, table, { ...HEATMAP_THEMES, themes });
}

export function serveBoard(scenario: Scenario): void {
  const posts = listOf(60, (index) => makeSamplePost({ id: `post-${index + 1}`, title: `수급 점검 기록 ${index + 1}`, body: "외국인 순매수가 사흘째 이어졌습니다. ".repeat(20), symbols: [CODE], createdAtMs: scenario.now - (index + 1) * 3_600_000 }));
  new CommunityFixture(scenario, { posts, now: () => scenario.now });
}

export function serveChat(scenario: Scenario): void {
  const chatMessages = listOf(100, (index) => ({ id: index + 1, body: `합성 채팅 ${index + 1}번째 말입니다`, accountId: `acct-${index % 5}`, authorName: `투자자${index % 5}`, authorIsOperator: false, isMine: false, hidden: false, createdAtMs: scenario.now - (100 - index) * 60_000 }));
  new CommunityFixture(scenario, { chatMessages, now: () => scenario.now });
}

export function serveRequests(scenario: Scenario): void {
  new RequestsFixture(scenario, {
    requests: listOf(40, (index) => ({
      id: `request-${index + 1}`, ownerAccount: "acct-user-1", authorName: "개미투자자", kind: "feature" as const, status: "waiting" as const,
      messages: listOf(index === 0 ? 20 : 1, (turn) => ({ id: `message-${index}-${turn}`, authorRole: "user" as const, authorName: "개미투자자", body: `합성 요청 ${index + 1}의 ${turn + 1}번째 글`, createdAtMs: scenario.now - (index * 60 + 60 - turn) * 60_000 })),
    })),
  });
}

export function serveManyMatches(scenario: Scenario): void {
  serveSimilar(scenario, STOCKS.slice(0, 50).map((stock, index) => ({ ...MATCHES[index % MATCHES.length]!, ...stock, score: 95 - index * 0.5 })));
}

export function serveFlows(scenario: Scenario): void {
  serveWatchlist(scenario);
  serveWhales(scenario);
  scenario.reply("/api/watch/micro", { body: { state: "ready", rows: STOCKS.slice(0, 12).map(({ code }, index) => ({ symbol: code, whaleNetMillionWon: 3_000 - index * 500, programNetMillionWon: 2_500 - index * 400 })) } });
}
