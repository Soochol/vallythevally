import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import type releasePlaces from "../src/features/whats-new/releasePlaces.json";
import type { WindowKind } from "../src/layout/kinds";
import { closeChartSettings, openChartSettings } from "./chart-settings-menu";
import { serveBacktest } from "./fixtures/backtest-data";
import { serveBriefs } from "./fixtures/brief-data";
import { calendarEvent, serveCalendarEvents } from "./fixtures/calendar-data";
import { CommunityFixture, makeSamplePost } from "./fixtures/community";
import { HEATMAP_NAMES, type HeatmapTable, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { RequestsFixture } from "./fixtures/requests";
import { activateWindowById, canvasWindow, cell, expect, test, type Scenario } from "./harness";
import { CODE, HELD, openNormalOrderRig, openOrderWindow, ordersOn, test as orderTest, tradingApi } from "./order-window";
import sceneNames from "./release-scenes.json" with { type: "json" };
import { openSettingsTab } from "./system-menu";
import { openTradingWorkspace, useLook } from "./ui-audit-data";
import { CHART_WINDOW, clockMs, DEFAULT_CLOCK, EXTRA_SCENES, placeOnCanvas, SCENES, STAGE_VIEWPORT } from "./window-style-scenes";

const PICTURE_RATIO = 240 / 496;
const DAY_SECONDS = 86_400;
const KST_SECONDS = 9 * 3_600;

const FITTED_KINDS: ReadonlySet<WindowKind> = new Set(["chart", "index_intraday", "premarket", "similar"]);

interface Corner { readonly x: number; readonly y: number; readonly width: number }
type Take = (page: Page, scenario: Scenario) => Promise<Corner>;
const TEST_NAMES: readonly (readonly [string, string])[] = [["합성", "가나"], ["가상", "가나"], ["기준선 시험", "신고가"]];

type SceneId = keyof typeof sceneNames;

const main = (page: Page) => page.getByRole("main").first();

async function cornerOf(target: Locator): Promise<Corner> {
  const box = (await target.boundingBox())!;
  return { x: box.x, y: box.y, width: box.width };
}

const pageScene = (url: string, ready: (page: Page) => Locator, corner: Corner, prepare: (scenario: Scenario) => void = () => undefined): Take => async (page, scenario) => {
  prepare(scenario);
  await page.goto(url);
  await expect(ready(page)).toBeVisible();
  return corner;
};

const windowScene = (kind: WindowKind, width: number, more: (scenario: Scenario) => void = () => undefined): Take => async (page, scenario) => {
  const scene = [...SCENES, ...EXTRA_SCENES].find((each) => each.kind === kind)!;
  await page.clock.setFixedTime(clockMs(scene.clockStart ?? DEFAULT_CLOCK));
  await scene.prepare(page, scenario);
  more(scenario);
  placeOnCanvas(scenario, kind === "chart" ? [CHART_WINDOW] : [CHART_WINDOW, scene.window], scene.window.id, { w: width, h: FITTED_KINDS.has(kind) ? Math.ceil(width * PICTURE_RATIO) : scene.size.h });
  await page.goto("/chart");
  await scene.ready(page, scenario);
  await activateWindowById(page, scene.window.id);
  return cornerOf(canvasWindow(page, scene.window.id));
};

const kst = (day: string, time: string) => ({ kind: "at" as const, at: Date.parse(`${day}T${time}:00+09:00`) / 1_000 });

const CALENDAR = [
  calendarEvent("가나다 청약", "2026-11-03", { kind: "through", lastDay: "2026-11-04" }, { kind: "offering", source: "DART" }),
  calendarEvent("미국 고용보고서", "2026-11-06", kst("2026-11-06", "22:30"), { region: "us", importance: "high", source: "미국 노동통계국" }),
  calendarEvent("10월 소비자물가", "2026-11-09", kst("2026-11-09", "22:30"), { region: "us", importance: "high", source: "미국 노동통계국" }),
  calendarEvent("라마바 청약", "2026-11-10", { kind: "through", lastDay: "2026-11-11" }, { kind: "offering", source: "DART" }),
  calendarEvent("10월 실업률", "2026-11-11", kst("2026-11-11", "08:00")),
  calendarEvent("옵션 만기", "2026-11-12", kst("2026-11-12", "15:20"), { kind: "closure", source: "한국거래소" }),
  calendarEvent("미국 소매판매", "2026-11-13", kst("2026-11-13", "22:30"), { region: "us" }),
  calendarEvent("한국은행 기준금리", "2026-11-17", kst("2026-11-17", "10:00"), { kind: "rate", importance: "high" }),
  calendarEvent("FOMC 의사록", "2026-11-19", kst("2026-11-19", "04:00"), { region: "us", kind: "rate", source: "미국 연준" }),
];

const HEATMAP: HeatmapTable = {
  "005930": { rate: 3.2, traded: 900_000 }, "000660": { rate: 5.1, traded: 800_000 }, "010140": { rate: 2.4, traded: 260_000 }, "009540": { rate: 1.2, traded: 240_000 },
  "042660": { rate: 4.6, traded: 310_000 }, "028260": { rate: -1.4, traded: 190_000 }, "086520": { rate: -2.8, traded: 280_000 }, "051910": { rate: -1.1, traded: 210_000 },
  "005380": { rate: 1.6, traded: 330_000 }, "000270": { rate: 0.8, traded: 220_000 }, "035420": { rate: -0.6, traded: 260_000 }, "035720": { rate: 0.5, traded: 150_000 },
};
const HEATMAP_GROUPS = {
  revision: 100,
  themes: [
    { id: "chips", name: "반도체", symbols: ["005930", "000660"] },
    { id: "ships", name: "조선", symbols: ["010140", "009540", "042660"] },
    { id: "cars", name: "자동차", symbols: ["005380", "000270"] },
    { id: "net", name: "인터넷", symbols: ["035420", "035720"] },
    { id: "cells", name: "2차전지", symbols: ["086520", "051910"] },
    { id: "holding", name: "지주", symbols: ["028260"] },
  ],
};
const MORE_NAMES = { "051910": "LG화학", "005380": "현대차", "000270": "기아", "035420": "NAVER", "035720": "카카오" };

const POSTS = ["반도체 수급이 다시 들어오는 날 보는 지표", "장 시작 30분에 거래대금으로 종목 고르기", "조건검색에 넣어 둔 신고가 조건을 나눕니다", "조선주 실적 발표 일정 정리", "평단 관리가 어려울 때 쓰는 방법", "이번 주 청약 일정 모음", "외국인 순매수 5일째인 종목들", "일봉과 분봉을 함께 보는 화면 배치"]
  .map((title, index) => makeSamplePost({ id: `p-${index}`, title, authorName: ["분석가", "파도타기", "수급연구소"][index % 3]!, voteCount: 24 - index * 3, commentCount: 9 - index, createdAtMs: Date.parse("2026-11-09T09:50:00+09:00") - index * 1_500_000 }));

const ASKED = "관심종목 목록을 여러 개로 나누고 싶습니다";
const REQUESTS = [ASKED, "조건검색 결과를 거래대금 순으로 보고 싶습니다", "차트 배경을 더 어둡게 하고 싶습니다"].map((body, index) => ({
  id: `r-${index}`, ownerAccount: "acct-user-1", authorName: "개미투자자", kind: "feature" as const, status: index === 0 ? ("waiting" as const) : ("answered" as const),
  messages: [{ id: `m-${index}`, authorRole: "user" as const, authorName: "개미투자자", body, createdAtMs: Date.parse("2026-11-09T09:30:00+09:00") - index * 7_200_000 }],
}));

const INDEX_BASE: Readonly<Record<string, number>> = { "IDX:001": 2_650, "IDX:101": 730 };

function fillIndexDay(scenario: Scenario): void {
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m" && (url.searchParams.get("symbol") ?? "") in INDEX_BASE, (request) => {
    const symbol = new URL(request.url()).searchParams.get("symbol")!;
    const open = Date.parse("2026-11-09T09:00:00+09:00") / 1_000;
    const bars = Array.from({ length: 180 }, (_, minute) => {
      const wave = symbol === "IDX:001" ? minute * 0.0045 + Math.sin(minute / 13) * 0.16 : minute * -0.002 + Math.sin(minute / 17 + 1) * 0.22;
      const c = Number((INDEX_BASE[symbol]! * (1 + wave / 100)).toFixed(2));
      return { t: open + minute * 60, o: c, h: c, l: c, c, v: 1_000 };
    });
    return { body: { symbol, venue: null, period: "1m", bars, current: null, nextBefore: null, seq: null } };
  });
}

const showPlainNames = (page: Page) => page.evaluate((names) => {
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    const plain = names.reduce((words, [from, to]) => words.replaceAll(from, to), text.data);
    if (plain !== text.data) text.data = plain;
  }
}, TEST_NAMES);

function risingBars(todayStart: number): Bar[] {
  const close = (day: number) => Math.round((66_800 + day * 55 + Math.sin(day / 5) * 1_500 + Math.sin(day * 1.7) * 380) / 100) * 100;
  return Array.from({ length: 60 }, (_, day) => {
    const c = day === 59 ? 70_000 : close(day);
    const o = close(day - 1);
    return { t: todayStart - (59 - day) * DAY_SECONDS, o, h: Math.max(o, c) + 200, l: Math.min(o, c) - 300, c, v: 1_000 + ((day * 7) % 11) * 300 };
  });
}

const ownTrading: Take = async (page, scenario) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, []);
  api.holdings = [{ ...HELD, quantity: 30, sellableQuantity: 30, averagePrice: 68_900 }];
  const fill = { code: CODE, name: "삼성전자", venue: "krx" } as const;
  api.executions = [
    { ...fill, orderNo: "0004001", side: "buy", quantity: 40, price: 68_900, time: "090500" },
    { ...fill, orderNo: "0004002", side: "sell", quantity: 10, price: 70_000, time: "091500" },
  ];
  const now = scenario.now / 1_000 + KST_SECONDS;
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") === "D",
    { body: { symbol: CODE, venue: "combined", period: "D", bars: risingBars(now - (now % DAY_SECONDS) - KST_SECONDS), current: null, nextBefore: null, seq: null } });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) =>
    windows.map((window) => (window.kind === "chart" ? { ...window, chartSettings: SAVED_CHART_BASE_SETTINGS } : window)));
  const settings = await openChartSettings(page);
  for (const name of ["내 평단 선", "내 매매"]) await settings.getByRole("switch", { name, exact: true }).click();
  await closeChartSettings(page);
  await expect(page.getByTestId("own-average-line")).toBeVisible();
  await expect(page.locator("[data-fill-marks]")).toHaveCount(1);
  const box = (await cell(page).boundingBox())!;
  return { x: box.x + box.width - 690, y: box.y + 20, width: 690 };
};

const PLACES: Record<keyof typeof releasePlaces, Take> = {
  "page:workspace": async (page, scenario) => {
    await openTradingWorkspace(page, scenario);
    return { x: 0, y: 0, width: 1440 };
  },
  "page:market": pageScene("/", (page) => page.locator('[data-section="river"] .rv-plot'), { x: 0, y: 60, width: 1380 }),
  "page:brief": pageScene("/brief?slot=16", (page) => page.getByRole("img", { name: "코스피, 코스닥의 장중 등락률" }), { x: 112, y: 210, width: 600 }, serveBriefs),
  "page:calendar": pageScene("/calendar", (page) => main(page).getByRole("heading", { level: 2 }), { x: 0, y: 44, width: 1010 }, (scenario) => { serveCalendarEvents(scenario, CALENDAR); }),
  "page:heatmap": pageScene("/heatmap", (page) => main(page).getByText("조선", { exact: true }).first(), { x: 0, y: 44, width: 1380 }, (scenario) => { Object.assign(HEATMAP_NAMES, MORE_NAMES); seedHeatmapThemes(scenario, HEATMAP, HEATMAP_GROUPS); }),
  "page:etf": pageScene("/etf", (page) => page.getByText("KODEX 반도체").first(), { x: 0, y: 44, width: 1380 }),
  "page:board": pageScene("/board", (page) => page.getByText(POSTS[0]!.title).first(), { x: 0, y: 44, width: 1380 }, (scenario) => { new CommunityFixture(scenario, { posts: POSTS }); }),
  "page:requests": pageScene("/requests", (page) => page.getByText(ASKED).first(), { x: 0, y: 44, width: 1000 }, (scenario) => { new RequestsFixture(scenario, { requests: REQUESTS }); }),
  "page:journal": async (page) => {
    await page.goto("/journal");
    await page.getByTestId("journal-enable-demo").click();
    await expect(page.getByTestId("journal-enable-demo")).toBeHidden();
    return { x: 0, y: 44, width: 1380 };
  },
  "page:backtest": pageScene("/backtest", (page) => page.locator(".bt-headline-title"), { x: 0, y: 44, width: 1380 }, (scenario) => { serveBacktest(scenario); }),
  "window:chart": windowScene("chart", 744),
  "window:watchlist": windowScene("watchlist", 496),
  "window:screener": windowScene("screener", 496),
  "window:trades": windowScene("trades", 496),
  "window:book": windowScene("book", 496),
  "window:program": windowScene("program", 496),
  "window:brokers": windowScene("brokers", 742),
  "window:order": windowScene("order", 496),
  "window:normal_order": async (page, scenario) => {
    await openNormalOrderRig(page, scenario);
    return cornerOf(canvasWindow(page, "normal-order"));
  },
  "window:ranking": windowScene("ranking", 496),
  "window:premarket": windowScene("premarket", 684),
  "window:themes": windowScene("themes", 496),
  "window:tape_matrix": windowScene("tape_matrix", 684),
  "window:whale": windowScene("whale", 496),
  "window:similar": windowScene("similar", 496),
  "window:index_intraday": windowScene("index_intraday", 620, fillIndexDay),
  "window:investors": windowScene("investors", 549),
  "window:news": windowScene("news", 496),
  "settings:general": async (page) => {
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openSettingsTab(page, /^화면/);
    return cornerOf(page.getByRole("dialog", { name: "시스템 설정", exact: true }));
  },
};

const SHOTS: Record<SceneId, Take> = { ...PLACES, "window:chart+own-trading": ownTrading };
const WITH_ACCOUNT: ReadonlySet<string> = new Set<SceneId>(["window:order", "window:normal_order", "window:chart+own-trading"]);

for (const [id, name] of Object.entries(sceneNames)) {
  const run = WITH_ACCOUNT.has(id) ? orderTest : test;
  run.describe(id, () => {
    run.use({ viewport: id.startsWith("window:") ? STAGE_VIEWPORT : { width: 1440, height: 900 }, deviceScaleFactor: 2, clockStart: id === "window:premarket" ? "20261127093000" : DEFAULT_CLOCK });
    run(`업데이트 글에 넣을 그림: ${name}`, async ({ page, scenario }, info) => {
      await useLook(page);
      const corner = await SHOTS[id as SceneId](page, scenario);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await showPlainNames(page);
      await page.mouse.move(1, 1);
      const clip = { ...corner, height: corner.width * PICTURE_RATIO };
      await page.screenshot({ path: info.outputPath(`release-scene-${id.replace(":", "-")}.jpg`), type: "jpeg", quality: 88, clip, animations: "disabled", caret: "hide" });
    });
  });
}
