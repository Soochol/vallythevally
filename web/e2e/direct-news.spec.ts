import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { NewsArticle } from "../src/api/generated/NewsArticle";
import type { NewsItem } from "../src/api/generated/NewsItem";
import type { NewsPage } from "../src/api/generated/NewsPage";
import { CHART_SETTINGS, CODE, OTHER, registeredSymbols, seedVaultKeys, showDirectMeta, test } from "./fixtures/direct-app";
import type { ApiAnswer, ApiRequest, SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import type { FixtureReply } from "./fixtures/scenario";
import { canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, fixedWait, pollSaved, SEARCH_BUTTON_TITLE, type Scenario } from "./harness";
import { addWindow } from "./workspace-overview";

test.use({ clockStart: "20261109100500" });

const SHOTS_DIR = process.env.VALLY_NEWS_SHOTS_DIR ?? "";

function dailyBarsPage(symbol: string, entries: readonly { readonly dt: string; readonly close: number }[]): BarsPage {
  const sorted = [...entries].sort((a, b) => a.dt.localeCompare(b.dt));
  const bars = sorted.map(({ dt, close }) => ({
    t: Math.floor(Date.parse(`${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}T09:00:00+09:00`) / 1000),
    o: close,
    h: close + 100,
    l: Math.max(100, close - 100),
    c: close,
    v: 10_000,
  }));
  return { symbol, venue: "combined", period: "D", bars, current: null, nextBefore: null, seq: null };
}

function dailyBarsBody(entries: readonly { readonly dt: string; readonly close: number }[]): string {
  return JSON.stringify({
    return_code: 0,
    return_msg: "",
    stk_dt_pole_chart_qry: entries.map(({ dt, close }) => ({
      dt,
      open_pric: `+${close}`,
      high_pric: `+${close + 100}`,
      low_pric: `+${Math.max(100, close - 100)}`,
      cur_prc: `+${close}`,
      trde_qty: "10000",
    })),
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function kiwoomNewsRequests(kiwoom: SyntheticKiwoom): ApiRequest[] {
  return kiwoom.apiRequests.filter((r) => r.apiId === "ka07020" || r.apiId === "ka07021");
}

function setupDockLayout(scenario: Scenario, withNews: boolean, newsRatio = 0.65): void {
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
    ...(withNews ? [{ id: "news-1", link: "a" as const, kind: "news" as const }] : []),
  ];
  const placement = withNews
    ? {
        v: 1,
        dock: {
          root: {
            kind: "split",
            dir: "row",
            ratio: newsRatio,
            first: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" },
            second: { kind: "group", id: "g-news", tabs: ["news-1"], active: "news-1" },
          },
          floats: [],
        },
        canvas: null,
      }
    : {};
  scenario.documents.saveLayout({ ...saved, windows, placement, revision: saved.revision + 1 });
}

function setupCanvasLayout(scenario: Scenario, newsWidthPx: number): void {
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, placementMode: "canvas", revision: ui.revision + 1 });
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
    { id: "news-1", link: "a", kind: "news" },
  ];
  scenario.documents.saveLayout({
    ...saved,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "cell-0": { x: 0.02, y: 0.02, w: 0.5, h: 0.85 },
          "news-1": { x: 0.55, y: 0.02, w: newsWidthPx / 1440, h: 0.85 },
        },
        order: ["cell-0", "news-1"],
      },
    },
    revision: saved.revision + 1,
  });
}

async function bootDirectReady(
  page: Page,
  kiwoom: SyntheticKiwoom,
  owners: { of(path: "claim" | "beat" | "release"): unknown[] },
  scenarioNow: number,
  options: { readonly installClock?: boolean } = {},
): Promise<void> {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  if (options.installClock) {
    await page.clock.install({ time: new Date(scenarioNow) });
  } else {
    await page.clock.setFixedTime(new Date(scenarioNow));
  }
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => owners.of("claim").length).toBeGreaterThanOrEqual(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
}

const topbar = (page: Page): Locator => page.getByRole("toolbar", { name: "차트 도구 막대" });
const newsWindow = (page: Page): Locator => page.locator(".news-window").first();
const newsScope = (page: Page): Locator => page.getByRole("radiogroup", { name: "뉴스 범위" }).first();

async function addNewsWindow(page: Page): Promise<void> {
  await addWindow(page, /^뉴스/);
}

async function pickCalendarDate(page: Page, isoDate: string): Promise<void> {
  await newsWindow(page).getByTestId("news-date-btn").click();
  const dialog = page.getByRole("dialog", { name: "뉴스 날짜 선택" });
  await expect(dialog).toBeVisible();
  await dialog.locator(`button.chart-jump-cal-day[data-date="${isoDate}"]`).click();
  await expect(dialog).toBeHidden();
}

async function switchSymbol(page: Page, code: string): Promise<void> {
  await topbar(page).getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색", exact: true });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(code);
  const option = dialog.getByRole("option").filter({ hasText: code }).first();
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog).toBeHidden();
}

async function saveShot(target: Locator, filename: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await target.screenshot({ path: path.join(SHOTS_DIR, filename) });
}

const HOSTILE_NEWS_HTML = [
  "<script>alert(1)</script>",
  '<img src="https://evil.example/x.png" onerror="alert(2)">',
  '<a href="https://ad.example">광고</a>',
  "<style>.x{color:red}</style>",
  '<ahref="https://bad.example">깨진태그</a>',
  "<p>정상 합성 문단입니다",
  "<table><tr><td>셀A<td>셀B</table>",
].join("");

function frontDoorItem(overrides: Partial<NewsItem> & Pick<NewsItem, "id" | "seq" | "title">): NewsItem {
  return {
    date: "2026-11-09",
    time: "09:30:00",
    pressCode: "01",
    categoryCode: "10",
    pressName: "합성언론",
    symbols: [CODE],
    symbolName: "가람전자",
    ...overrides,
  };
}

async function assertSanitizedBody(body: Locator): Promise<void> {
  await expect(body).toContainText("정상 합성 문단입니다");
  await expect(body.locator("table")).toBeVisible();
  await expect(body.locator("td")).toHaveText(["셀A", "셀B"]);
  expect(await body.locator("script, img, a, style").count()).toBe(0);
  const forbiddenAttrs = await body.evaluate((root) => {
    const found: string[] = [];
    for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
      for (const attr of ["onerror", "href", "src", "style"]) {
        if (el.hasAttribute(attr)) found.push(`${el.tagName}:${attr}`);
      }
    }
    return found;
  });
  expect(forbiddenAttrs).toEqual([]);
  await expect(body).not.toContainText("alert(1)");
  await expect(body).not.toContainText(".x{color:red}");
}

test("키 없는 공개 모드 사용자는 프론트도어로 오늘·전체·종목 전환·페이지네이션·정제 본문을 읽고 직결 뉴스 호출은 0건이다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await showDirectMeta(context, gateway);
  setupDockLayout(scenario, false);

  const listQueries: string[] = [];
  const articleQueries: string[] = [];

  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const url = new URL(request.url());
    listQueries.push(`${url.pathname}${url.search}`);
    const symbol = url.searchParams.get("symbol");
    const cursor = url.searchParams.get("cursor");
    if (symbol === null) {
      const pageBody: NewsPage = {
        items: [
          frontDoorItem({
            id: "20261109:0201:01:10",
            seq: "0201",
            time: "09:50:00",
            title: "프론트도어 전체 오늘 기사",
            symbols: [OTHER],
            symbolName: "SK하이닉스",
          }),
        ],
        nextCursor: null,
      };
      return { body: pageBody };
    }
    if (symbol === OTHER) {
      if (cursor === "fd-other-p2") {
        const page2: NewsPage = {
          items: [
            frontDoorItem({
              id: "20261109:0301:01:10",
              seq: "0301",
              time: "09:40:00",
              title: "프론트도어 하이닉스 첫 페이지 기사",
              symbols: [OTHER],
              symbolName: "SK하이닉스",
            }),
            frontDoorItem({
              id: "20261109:0300:01:10",
              seq: "0300",
              time: "09:10:00",
              title: "프론트도어 하이닉스 이전 페이지 기사",
              symbols: [OTHER],
              symbolName: "SK하이닉스",
            }),
          ],
          nextCursor: null,
        };
        return { body: page2 };
      }
      const page1: NewsPage = {
        items: [
          frontDoorItem({
            id: "20261109:0301:01:10",
            seq: "0301",
            time: "09:40:00",
            title: "프론트도어 하이닉스 첫 페이지 기사",
            symbols: [OTHER],
            symbolName: "SK하이닉스",
          }),
        ],
        nextCursor: "fd-other-p2",
      };
      return { body: page1 };
    }
    const pageBody: NewsPage = {
      items: [
        frontDoorItem({
          id: "20261109:0101:01:10",
          seq: "0101",
          time: "09:30:00",
          title: "프론트도어 삼성전자 오늘 기사",
          symbols: [CODE],
          symbolName: "삼성전자",
        }),
      ],
      nextCursor: null,
    };
    return { body: pageBody };
  });

  scenario.on((url) => url.pathname === "/api/news/article", (request) => {
    const url = new URL(request.url());
    articleQueries.push(`${url.pathname}${url.search}`);
    const article: NewsArticle = {
      id: "20261109:0301:01:10",
      pressName: "합성프론트통신",
      title: "프론트도어 하이닉스 첫 페이지 기사",
      bodyHtml: HOSTILE_NEWS_HTML,
    };
    return { body: article };
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(scenario.now));
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addNewsWindow(page);
  const win = newsWindow(page);
  await expect(win).toContainText("프론트도어 삼성전자 오늘 기사");

  await newsScope(page).getByRole("radio", { name: "전체" }).click();
  await expect(win).toContainText("프론트도어 전체 오늘 기사");

  await newsScope(page).getByRole("radio", { name: "종목" }).click();
  await expect(win).toContainText("프론트도어 삼성전자 오늘 기사");

  await switchSymbol(page, OTHER);
  await expect(win).toContainText("프론트도어 하이닉스 첫 페이지 기사");
  await expect(win).not.toContainText("프론트도어 삼성전자 오늘 기사");
  await newsScope(page).getByRole("radio", { name: "관련" }).click();

  const loadMore = win.getByTestId("news-load-more");
  await expect(loadMore).toBeVisible();
  await loadMore.click();
  await expect(win).toContainText("프론트도어 하이닉스 이전 페이지 기사");
  await expect(win.getByRole("button", { name: /프론트도어 하이닉스 첫 페이지 기사/ })).toHaveCount(1);
  await expect(loadMore).toHaveCount(0);

  await win.getByRole("button", { name: /프론트도어 하이닉스 첫 페이지 기사/ }).click();
  const body = win.locator(".news-body");
  await assertSanitizedBody(body);
  await expect(win.locator(".news-item[data-open] .news-meta")).toContainText("합성프론트통신");

  await saveShot(win, "news-public-front-door.png");

  expect(listQueries).toContain("/api/news?date=2026-11-09&symbol=005930");
  expect(listQueries).toContain("/api/news?date=2026-11-09");
  expect(listQueries).toContain("/api/news?date=2026-11-09&symbol=000660");
  expect(listQueries).toContain("/api/news?date=2026-11-09&symbol=000660&cursor=fd-other-p2");
  expect(articleQueries).toEqual(["/api/news/article?date=2026-11-09&seq=0301&pressCode=01&categoryCode=10"]);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("키움 외 증권사 키만 있는 공개 모드 사용자는 프론트도어로 뉴스 목록과 본문을 읽는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await showDirectMeta(context, gateway);
  setupDockLayout(scenario, true);

  const listQueries: string[] = [];
  const articleQueries: string[] = [];

  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const url = new URL(request.url());
    listQueries.push(`${url.pathname}${url.search}`);
    const pageBody: NewsPage = {
      items: [
        frontDoorItem({
          id: "20261109:0401:02:20",
          seq: "0401",
          pressCode: "02",
          categoryCode: "20",
          title: "비키움 사용자 프론트도어 뉴스",
        }),
      ],
      nextCursor: null,
    };
    return { body: pageBody };
  });

  scenario.on((url) => url.pathname === "/api/news/article", (request) => {
    const url = new URL(request.url());
    articleQueries.push(`${url.pathname}${url.search}`);
    const article: NewsArticle = {
      id: "20261109:0401:02:20",
      pressName: "합성비키움통신",
      title: "비키움 사용자 프론트도어 뉴스",
      bodyHtml: HOSTILE_NEWS_HTML,
    };
    return { body: article };
  });

  await seedVaultKeys(page, [
    {
      broker: "kis",
      label: "한투계좌",
      appKey: "SYNTH-KIS-APPKEY-news",
      appSecret: "SYNTH-KIS-SECRET-news",
      accountNo: "50112233-01",
    },
  ]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(scenario.now));
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const win = newsWindow(page);
  await expect(win).toContainText("비키움 사용자 프론트도어 뉴스");

  const desktopOrderNotice = page.getByRole("alertdialog", { name: "주문은 데스크톱 앱에서" });
  await expect(desktopOrderNotice).toBeVisible();
  await desktopOrderNotice.getByRole("button", { name: "확인" }).click();
  await expect(desktopOrderNotice).toBeHidden();

  await win.getByRole("button", { name: /비키움 사용자 프론트도어 뉴스/ }).click();
  await assertSanitizedBody(win.locator(".news-body"));

  expect(listQueries).toEqual(["/api/news?date=2026-11-09&symbol=005930"]);
  expect(articleQueries).toEqual(["/api/news/article?date=2026-11-09&seq=0401&pressCode=02&categoryCode=20"]);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("키움 키 사용자도 뉴스를 프론트도어로 받고 직결 ka07020·ka07021 호출은 0건이다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  const listQueries: string[] = [];
  const articleQueries: string[] = [];

  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    return undefined;
  };
  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const url = new URL(request.url());
    listQueries.push(`${url.pathname}${url.search}`);
    const symbol = url.searchParams.get("symbol");
    const cursor = url.searchParams.get("cursor");
    if (symbol === OTHER) {
      if (cursor === "kw-other-p2") {
        const page2: NewsPage = {
          items: [
            frontDoorItem({
              id: "20261109:0502:01:10",
              seq: "0502",
              time: "09:40:00",
              title: "키움키 프론트도어 하이닉스 1쪽",
              symbols: [OTHER],
              symbolName: "SK하이닉스",
            }),
            frontDoorItem({
              id: "20261109:0501:01:10",
              seq: "0501",
              time: "09:10:00",
              title: "키움키 프론트도어 하이닉스 2쪽",
              symbols: [OTHER],
              symbolName: "SK하이닉스",
            }),
          ],
          nextCursor: null,
        };
        return { body: page2 };
      }
      const page1: NewsPage = {
        items: [
          frontDoorItem({
            id: "20261109:0502:01:10",
            seq: "0502",
            time: "09:40:00",
            title: "키움키 프론트도어 하이닉스 1쪽",
            symbols: [OTHER],
            symbolName: "SK하이닉스",
          }),
        ],
        nextCursor: "kw-other-p2",
      };
      return { body: page1 };
    }
    const pageBody: NewsPage = {
      items: [
        frontDoorItem({
          id: "20261109:0500:01:10",
          seq: "0500",
          time: "09:30:00",
          title: "키움키 프론트도어 삼성전자 오늘 기사",
          symbols: [CODE],
          symbolName: "삼성전자",
        }),
      ],
      nextCursor: null,
    };
    return { body: pageBody };
  });
  scenario.on((url) => url.pathname === "/api/news/article", (request) => {
    const url = new URL(request.url());
    articleQueries.push(`${url.pathname}${url.search}`);
    const article: NewsArticle = {
      id: "20261109:0502:01:10",
      pressName: "합성공용통신",
      title: "키움키 프론트도어 하이닉스 1쪽",
      bodyHtml: HOSTILE_NEWS_HTML,
    };
    return { body: article };
  });
  setupDockLayout(scenario, true);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const win = newsWindow(page);
  await expect(win).toContainText("키움키 프론트도어 삼성전자 오늘 기사");

  await switchSymbol(page, OTHER);
  await expect(win).toContainText("키움키 프론트도어 하이닉스 1쪽");
  await newsScope(page).getByRole("radio", { name: "관련" }).click();

  const loadMore = win.getByTestId("news-load-more");
  await expect(loadMore).toBeVisible();
  await loadMore.click();
  await expect(win).toContainText("키움키 프론트도어 하이닉스 2쪽");
  await expect(loadMore).toHaveCount(0);

  await win.getByRole("button", { name: /키움키 프론트도어 하이닉스 1쪽/ }).click();
  await assertSanitizedBody(win.locator(".news-body"));
  await expect(win.locator(".news-item[data-open] .news-meta")).toContainText("합성공용통신");

  expect(listQueries).toContain("/api/news?date=2026-11-09&symbol=005930");
  expect(listQueries).toContain("/api/news?date=2026-11-09&symbol=000660");
  expect(listQueries).toContain("/api/news?date=2026-11-09&symbol=000660&cursor=kw-other-p2");
  expect(articleQueries).toEqual(["/api/news/article?date=2026-11-09&seq=0502&pressCode=01&categoryCode=10"]);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("프론트도어 뉴스 오류 시 다시 시도를 보이고 클릭하면 직결 호출 없이 목록을 불러온다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  let attempts = 0;
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    return undefined;
  };
  scenario.on((url) => url.pathname === "/api/news", () => {
    attempts += 1;
    if (attempts === 1) return { status: 502, body: {} };
    const pageBody: NewsPage = {
      items: [frontDoorItem({ id: "20261109:0001:01:10", seq: "0001", title: "합성 재시도 성공 기사" })],
      nextCursor: null,
    };
    return { body: pageBody };
  });
  setupDockLayout(scenario, true);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const win = newsWindow(page);
  await expect(win).toContainText("뉴스를 불러오지 못했습니다");
  const retry = win.getByRole("button", { name: "다시 시도" });
  await expect(retry).toBeVisible();
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);

  await retry.click();
  await expect(win).toContainText("합성 재시도 성공 기사");
  expect(attempts).toBe(2);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("창 더하기로 연 뉴스 창은 범위만 레이아웃에 저장하고 새로고침 시 날짜는 오늘로 돌아간다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    return undefined;
  };
  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const url = new URL(request.url());
    const date = url.searchParams.get("date") ?? "2026-11-09";
    const symbol = url.searchParams.get("symbol");
    const pageBody: NewsPage = {
      items: [
        frontDoorItem({
          id: `${date.replaceAll("-", "")}:0001:01:10`,
          date,
          time: "09:10:00",
          seq: "0001",
          symbols: [symbol ?? CODE],
          title: `합성 기사 ${symbol ?? "ALL"} ${date}`,
        }),
      ],
      nextCursor: null,
    };
    return { body: pageBody };
  });
  setupDockLayout(scenario, false);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  await addNewsWindow(page);
  const win = newsWindow(page);
  await expect(win).toContainText(`합성 기사 ${CODE} 2026-11-09`);

  await newsScope(page).getByRole("radio", { name: "전체" }).click();
  await expect(win).toContainText("합성 기사 ALL 2026-11-09");

  await pickCalendarDate(page, "2026-11-06");
  await expect(win.getByTestId("news-date-btn")).toHaveText("11/06");
  await expect(win).toContainText("합성 기사 ALL 2026-11-06");

  const readSavedNews = () => {
    const doc = scenario.publicMode.documents.body("layouts", DEFAULT_LAYOUT_ID) as { windows?: LayoutWindow[] } | undefined;
    return doc?.windows?.find((w) => w.kind === "news");
  };
  await page.keyboard.press("Control+s");
  await pollSaved(() => {
    const saved = readSavedNews();
    return saved && saved.kind === "news" ? saved.scope : undefined;
  }).toBe("all");
  const savedNews = readSavedNews() as Record<string, unknown>;
  expect(savedNews.date).toBeUndefined();
  expect(savedNews.selectedDate).toBeUndefined();

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const reloadedWin = newsWindow(page);
  await expect(newsScope(page).getByRole("radio", { name: "전체" })).toHaveAttribute("aria-checked", "true");
  await expect(reloadedWin.getByTestId("news-date-btn")).toHaveText("오늘");
  await expect(reloadedWin.getByTestId("news-date-chip")).toHaveCount(0);
  await expect(reloadedWin).toContainText("합성 기사 ALL 2026-11-09");
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("날짜별 등락률·휴장, 1회 본문 조회와 HTML 정제, 전체 범위 날짜 전용 헤더를 검증한다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  let articleCalls = 0;
  const dailyEntries = [
    { dt: "20261109", close: 10_080 },
    { dt: "20261106", close: 10_080 },
    { dt: "20261105", close: 10_500 },
    { dt: "20261104", close: 10_000 },
  ];

  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody(dailyEntries) };
    }
    return undefined;
  };
  scenario.on(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") === "D",
    () => ({ body: dailyBarsPage(CODE, dailyEntries) }),
  );
  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const symbol = new URL(request.url()).searchParams.get("symbol");
    if (symbol === null) {
      const pageBody: NewsPage = {
        items: [
          frontDoorItem({ id: "20261109:0101:01:10", date: "2026-11-09", time: "09:20:00", seq: "0101", title: "합성 전체 기사 오늘", symbolName: "나래반도체" }),
          frontDoorItem({ id: "20261107:0102:01:10", date: "2026-11-07", time: "11:00:00", seq: "0102", title: "합성 전체 기사 주말", symbolName: null }),
        ],
        nextCursor: null,
      };
      return { body: pageBody };
    }
    const pageBody: NewsPage = {
      items: [
        frontDoorItem({ id: "20261105:0004:01:10", date: "2026-11-05", time: "08:50:00", seq: "0004", title: "합성 기사 목요일" }),
        frontDoorItem({ id: "20261109:0001:01:10", date: "2026-11-09", time: "09:30:00", seq: "0001", title: "합성 기사 본문 확인" }),
        frontDoorItem({ id: "20261106:0003:01:10", date: "2026-11-06", time: "14:10:00", seq: "0003", title: "합성 기사 금요일" }),
        frontDoorItem({ id: "20261107:0002:01:10", date: "2026-11-07", time: "10:00:00", seq: "0002", title: "합성 기사 토요일" }),
      ],
      nextCursor: null,
    };
    return { body: pageBody };
  });
  scenario.on((url) => url.pathname === "/api/news/article", () => {
    articleCalls += 1;
    const article: NewsArticle = {
      id: "20261109:0001:01:10",
      pressName: "합성통신",
      title: "합성 기사 본문 확인",
      bodyHtml: HOSTILE_NEWS_HTML,
    };
    return { body: article };
  });
  setupDockLayout(scenario, true, 0.6);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const win = newsWindow(page);
  await expect(win).toContainText("합성 기사 본문 확인");
  await assertToolbarSingleLineNoOverflow(win);

  const dates = await win.locator(".news-day").evaluateAll((els) => els.map((el) => el.getAttribute("data-date")));
  expect(dates).toEqual(["2026-11-09", "2026-11-07", "2026-11-06", "2026-11-05"]);

  await expect(win.locator('.news-day[data-date="2026-11-09"] .news-return')).toHaveText("0.00%");
  await expect(win.locator('.news-day[data-date="2026-11-06"] .news-return')).toHaveText("−4.00%");
  await expect(win.locator('.news-day[data-date="2026-11-05"] .news-return')).toHaveText("+5.00%");
  await expect(win.locator('.news-day[data-date="2026-11-07"] .win-tag')).toHaveText("휴장");

  const headline = win.getByRole("button", { name: /합성 기사 본문 확인/ });
  await headline.click();
  const body = win.locator(".news-body");
  await expect(win.locator(".news-item[data-open] .news-meta")).toContainText("합성통신");
  await assertSanitizedBody(body);
  expect(articleCalls).toBe(1);

  await saveShot(win, "news-normal.png");

  await headline.click();
  await expect(body).toHaveCount(0);
  await headline.click();
  await expect(body).toContainText("정상 합성 문단입니다");
  expect(articleCalls).toBe(1);

  await newsScope(page).getByRole("radio", { name: "전체" }).click();
  await expect(win).toContainText("합성 전체 기사 오늘");
  await expect(win.locator(".news-return")).toHaveCount(0);
  await expect(win.locator('.news-day .win-tag', { hasText: "휴장" })).toHaveCount(0);
  const allHeaders = await win.locator(".news-day-bar").allInnerTexts();
  expect(allHeaders.every((text) => !text.includes("%") && !text.includes("휴장"))).toBe(true);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

async function assertToolbarSingleLineNoOverflow(win: Locator): Promise<void> {
  const metrics = await win.evaluate((root) => {
    const toolbar = root.querySelector('[data-testid="news-toolbar"]') as HTMLElement;
    const dateBtn = root.querySelector('[data-testid="news-date-btn"]') as HTMLElement;
    const search = root.querySelector(".news-search") as HTMLElement;
    const head = root.closest("[data-canvas-window], [data-dock-group]")!.querySelector(".window-head, .tabbed-head-line") as HTMLElement;
    const scope = head.querySelector(".news-scope") as HTMLElement;
    const todayX = root.querySelector('[data-testid="news-date-today"]') as HTMLElement | null;
    const toolbarRect = toolbar.getBoundingClientRect();
    const dateRect = dateBtn.getBoundingClientRect();
    const searchRect = search.getBoundingClientRect();
    const scopeRect = scope.getBoundingClientRect();
    const headRect = head.getBoundingClientRect();
    const todayRect = todayX ? todayX.getBoundingClientRect() : null;
    return {
      winOverflow: root.scrollWidth - root.clientWidth,
      toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth,
      toolbarRight: toolbarRect.right,
      headRight: headRect.right,
      dateTop: dateRect.top,
      searchLeft: searchRect.left,
      searchTop: searchRect.top,
      searchRight: searchRect.right,
      scopeRight: scopeRect.right,
      todayTop: todayRect ? todayRect.top : null,
      dateAnchorRight: (todayRect ? todayRect.right : dateRect.right),
    };
  });
  expect(metrics.winOverflow).toBeLessThanOrEqual(0);
  expect(metrics.toolbarOverflow).toBeLessThanOrEqual(0);
  expect(metrics.dateAnchorRight).toBeLessThanOrEqual(metrics.searchLeft + 1);
  expect(Math.abs(metrics.dateTop - metrics.searchTop)).toBeLessThan(6);
  if (metrics.todayTop !== null) {
    expect(Math.abs(metrics.dateTop - metrics.todayTop)).toBeLessThan(6);
  }
  expect(metrics.searchRight).toBeLessThanOrEqual(metrics.toolbarRight + 1);
  expect(metrics.scopeRight).toBeLessThanOrEqual(metrics.headRight + 1);
}

test("도구 막대 순서·한 줄 정렬·오늘/과거 칩과 280px 폭 넘침 없음을 검증한다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    return undefined;
  };
  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const date = new URL(request.url()).searchParams.get("date") ?? "2026-11-09";
    const pageBody: NewsPage = {
      items: [frontDoorItem({ id: `${date.replaceAll("-", "")}:0001:01:10`, date, seq: "0001", title: "합성 좁은 폭 검증 헤드라인 테스트" })],
      nextCursor: null,
    };
    return { body: pageBody };
  });
  setupCanvasLayout(scenario, 280);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const frame = canvasWindow(page, "news-1");
  const win = frame.locator(".news-window");
  await expect(win).toContainText("합성 좁은 폭 검증 헤드라인 테스트");
  const frameBox = await frame.boundingBox();
  expect(frameBox).not.toBeNull();
  expect(Math.round(frameBox!.width)).toBe(280);

  await expect(win.getByTestId("news-date-btn")).toHaveText("오늘");
  await assertToolbarSingleLineNoOverflow(win);
  await saveShot(win, "news-280px.png");

  await pickCalendarDate(page, "2026-11-06");
  await expect(win.getByTestId("news-date-chip")).toBeVisible();
  await expect(win.getByTestId("news-date-btn")).toHaveText("11/06");
  await expect(win.getByTestId("news-date-today")).toBeVisible();
  await expect(win.locator('.news-day[data-date="2026-11-06"]')).toBeVisible();
  await expect(win.locator('.news-day[data-date="2026-11-06"] .win-tag')).toHaveCount(0);
  await assertToolbarSingleLineNoOverflow(win);
  await saveShot(win, "news-280px-past.png");

  await win.getByTestId("news-date-today").click();
  await expect(win.getByTestId("news-date-btn")).toHaveText("오늘");
  await expect(win.getByTestId("news-date-chip")).toHaveCount(0);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("달력 주말 선택·미래 비활성·빈 날짜 고정, 이전 뉴스 더 보기 중복 제거, 제목 검색을 검증한다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  const listQueries: string[] = [];
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261106", close: 70_000 }, { dt: "20261105", close: 69_000 }]) };
    }
    return undefined;
  };
  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const url = new URL(request.url());
    listQueries.push(`${url.pathname}${url.search}`);
    const date = url.searchParams.get("date");
    const cursor = url.searchParams.get("cursor");
    if (date === "2026-11-09") {
      const pageBody: NewsPage = {
        items: [frontDoorItem({ id: "20261109:0001:01:10", date: "2026-11-09", time: "09:00:00", seq: "0001", title: "합성 오늘 초기 기사" })],
        nextCursor: null,
      };
      return { body: pageBody };
    }
    if (cursor === "p2") {
      const page2: NewsPage = {
        items: [
          frontDoorItem({ id: "20261106:0010:01:10", date: "2026-11-06", time: "15:00:00", seq: "0010", title: "합성 금요일 공통 기사" }),
          frontDoorItem({ id: "20261105:0009:01:10", date: "2026-11-05", time: "11:00:00", seq: "0009", title: "합성 목요일 추가 기사" }),
        ],
        nextCursor: null,
      };
      return { body: page2 };
    }
    const page1: NewsPage = {
      items: [frontDoorItem({ id: "20261106:0010:01:10", date: "2026-11-06", time: "15:00:00", seq: "0010", title: "합성 금요일 공통 기사" })],
      nextCursor: "p2",
    };
    return { body: page1 };
  });
  setupDockLayout(scenario, true);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const win = newsWindow(page);
  await expect(win).toContainText("합성 오늘 초기 기사");

  await win.getByTestId("news-date-btn").click();
  const dialog = page.getByRole("dialog", { name: "뉴스 날짜 선택" });
  const sunday = dialog.locator('button.chart-jump-cal-day[data-date="2026-11-08"]');
  const tuesday = dialog.locator('button.chart-jump-cal-day[data-date="2026-11-10"]');
  await expect(sunday).toBeEnabled();
  await expect(tuesday).toBeDisabled();
  await sunday.click();
  await expect(dialog).toBeHidden();

  const sections = win.locator(".news-day");
  await expect(sections.nth(0)).toHaveAttribute("data-date", "2026-11-08");
  await expect(sections.nth(0)).toContainText("이날 뉴스가 없습니다");
  await expect(sections.nth(1)).toHaveAttribute("data-date", "2026-11-06");
  await expect(win).toContainText("합성 금요일 공통 기사");

  const loadMore = win.getByTestId("news-load-more");
  await expect(loadMore).toBeVisible();
  await loadMore.click();

  await expect(win).toContainText("합성 목요일 추가 기사");
  await expect(win.getByRole("button", { name: /합성 금요일 공통 기사/ })).toHaveCount(1);
  await expect(loadMore).toHaveCount(0);
  expect(listQueries).toContain(`/api/news?date=2026-11-08&symbol=${CODE}&cursor=p2`);

  const listCountBeforeSearch = listQueries.length;
  await win.getByTestId("news-search").fill("목요일");
  await expect(win).toContainText("합성 목요일 추가 기사");
  await expect(win).not.toContainText("합성 금요일 공통 기사");
  expect(listQueries).toHaveLength(listCountBeforeSearch);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("연동 종목 전환 시 늦게 도착한 이전 종목 응답이 덮어쓰지 않고 선택한 과거 날짜를 유지한다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  const heldOldReceived = deferred<void>();
  const releaseOld = deferred<FixtureReply>();
  let heldOnce = false;

  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    return undefined;
  };
  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const url = new URL(request.url());
    const date = url.searchParams.get("date");
    const symbol = url.searchParams.get("symbol");
    if (symbol === CODE && date === "2026-11-06" && !heldOnce) {
      heldOnce = true;
      heldOldReceived.resolve();
      return releaseOld.promise;
    }
    if (symbol === OTHER) {
      const pageBody: NewsPage = {
        items: [frontDoorItem({ id: "20261106:0020:01:10", date: "2026-11-06", time: "13:00:00", seq: "0020", symbols: [OTHER], title: "합성 새종목 기사" })],
        nextCursor: null,
      };
      return { body: pageBody };
    }
    const pageBody: NewsPage = {
      items: [frontDoorItem({ id: "20261109:0001:01:10", date: "2026-11-09", time: "09:00:00", seq: "0001", title: "합성 초기 종목 기사" })],
      nextCursor: null,
    };
    return { body: pageBody };
  });
  setupDockLayout(scenario, true);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const win = newsWindow(page);
  await expect(win).toContainText("합성 초기 종목 기사");

  await pickCalendarDate(page, "2026-11-06");
  await heldOldReceived.promise;

  await switchSymbol(page, OTHER);
  await expect(win).toContainText("합성 새종목 기사");
  await expect(win.getByTestId("news-date-btn")).toHaveText("11/06");

  const stalePage: NewsPage = {
    items: [frontDoorItem({ id: "20261106:0099:01:10", date: "2026-11-06", time: "14:00:00", seq: "0099", symbols: [CODE], title: "합성 늦은 이전종목 기사" })],
    nextCursor: null,
  };
  releaseOld.resolve({ body: stalePage });
  await fixedWait(page, 200, "지연된 이전 종목 /api/news 응답이 화면을 덮어쓰지 않음을 확인");
  await expect(win).toContainText("합성 새종목 기사");
  await expect(win).not.toContainText("합성 늦은 이전종목 기사");
  await expect(win.getByTestId("news-date-btn")).toHaveText("11/06");
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("같은 그룹 차트 봉 클릭은 뉴스 날짜를 옮기고 드래그와 그리기 도구 클릭은 옮기지 않는다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    return undefined;
  };
  scenario.on((url) => url.pathname === "/api/news", (request) => {
    const date = new URL(request.url()).searchParams.get("date") ?? "2026-11-09";
    const pageBody: NewsPage = {
      items: [frontDoorItem({ id: `${date.replaceAll("-", "")}:0001:01:10`, date, time: "10:00:00", seq: "0001", title: `합성 차트연동 기사 ${date}` })],
      nextCursor: null,
    };
    return { body: pageBody };
  });
  setupDockLayout(scenario, true, 0.7);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const chart = cell(page).locator("[data-bar-count]");
  await expect.poll(async () => Number((await chart.getAttribute("data-bar-count")) ?? "0")).toBeGreaterThan(20);
  const win = newsWindow(page);
  await expect(win.getByTestId("news-date-btn")).toHaveText("오늘");

  const box = await chart.boundingBox();
  expect(box).not.toBeNull();
  const clickX = box!.x + box!.width - 220;
  const clickY = box!.y + box!.height * 0.5;
  await page.mouse.click(clickX, clickY);

  await expect(win.getByTestId("news-date-chip")).toBeVisible();
  const movedLabel = (await win.getByTestId("news-date-btn").innerText()).trim();
  expect(movedLabel).not.toBe("오늘");
  expect(movedLabel).toMatch(/^\d{2}\/\d{2}$/);

  await page.mouse.move(clickX, clickY);
  await page.mouse.down();
  await page.mouse.move(clickX + 40, clickY, { steps: 5 });
  await page.mouse.up();
  await fixedWait(page, 150, "차트 드래그 뒤 뉴스 날짜가 바뀌지 않음을 확인");
  await expect(win.getByTestId("news-date-btn")).toHaveText(movedLabel);

  const trendBtn = page.getByRole("navigation", { name: "드로잉 도구" }).getByRole("button", { name: "추세선 고정 도구", exact: true });
  await trendBtn.click();
  await expect(trendBtn).toHaveAttribute("aria-pressed", "true");
  await page.mouse.click(box!.x + box!.width - 320, clickY);
  await fixedWait(page, 150, "그리기 도구 활성 중 차트 클릭으로 뉴스 날짜가 바뀌지 않음을 확인");
  await expect(win.getByTestId("news-date-btn")).toHaveText(movedLabel);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

test("오늘 날짜가 보일 때 30초마다 새 뉴스를 폴링해 위에 붙인다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  let calls = 0;
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    return undefined;
  };
  scenario.on((url) => url.pathname === "/api/news", () => {
    calls += 1;
    if (calls === 1) {
      const page1: NewsPage = {
        items: [frontDoorItem({ id: "20261109:0001:01:10", date: "2026-11-09", time: "09:00:00", seq: "0001", title: "합성 폴링 기존 기사" })],
        nextCursor: null,
      };
      return { body: page1 };
    }
    const page2: NewsPage = {
      items: [
        frontDoorItem({ id: "20261109:0002:01:10", date: "2026-11-09", time: "10:05:00", seq: "0002", title: "합성 폴링 신규 기사" }),
        frontDoorItem({ id: "20261109:0001:01:10", date: "2026-11-09", time: "09:00:00", seq: "0001", title: "합성 폴링 기존 기사" }),
      ],
      nextCursor: null,
    };
    return { body: page2 };
  });
  setupDockLayout(scenario, true);

  await bootDirectReady(page, kiwoom, owners, scenario.now, { installClock: true });
  const win = newsWindow(page);
  await expect(win).toContainText("합성 폴링 기존 기사");
  expect(calls).toBe(1);

  await page.clock.fastForward(30_000);
  await expect(win).toContainText("합성 폴링 신규 기사");
  expect(calls).toBe(2);
  expect(kiwoomNewsRequests(kiwoom)).toEqual([]);
});

const makeNews = (seq: string, time: string, title: string): NewsItem => ({ id: seq, date: "2026-11-09", time, seq, pressCode: "01", categoryCode: "10", pressName: "합성언론", title, symbols: [CODE], symbolName: "삼성전자" });

test("주가를 켜면 날짜 아래에 그날의 선과 기사 점이 보이고, 점을 누르면 그 기사가 열리며 켠 값은 새로고침 뒤에도 남는다", async ({ page, scenario }, info) => {
  setupDockLayout(scenario, true);
  const at = (time: string) => Math.floor(Date.parse(`2026-11-09T${time}:00+09:00`) / 1000);
  scenario.on((url) => /\/api\/bars$/.test(url.pathname), (request) => {
    const query = new URL(request.url()).searchParams;
    const symbol = query.get("symbol") ?? CODE;
    if (query.get("period") !== "5m") return { body: { ...dailyBarsPage(symbol, [{ dt: "20261106", close: 10_000 }, { dt: "20261109", close: 11_000 }]), period: query.get("period") } };
    const bars = ["08:00", "08:30", "09:00", "09:30", "10:00"].map((time, index) => ({ t: at(time), o: 10_000, h: 11_000, l: 10_000, c: 10_000 + index * 250, v: 10 }));
    return { body: { symbol, venue: "combined", period: "5m", bars, current: null, nextBefore: null, seq: null } };
  });
  scenario.on("/api/news", () => ({
    body: {
      nextCursor: null,
      items: [
        makeNews("3", "09:40:00", "인기검색 20종목"),
        makeNews("2", "09:30:00", "삼성전자, 차세대 메모리 공급 계약 체결 소식"),
        makeNews("1", "09:00:00", "삼성전자, 차세대 메모리 공급 계약 체결"),
      ],
    },
  }));
  scenario.on("/api/news/article", () => ({ body: { id: "1", pressName: null, title: null, bodyHtml: "<p>합성 본문</p>" } }));
  await page.goto("/chart");
  const win = newsWindow(page);
  await expect(win.locator(".news-row-title")).toHaveText(["삼성전자, 차세대 메모리 공급 계약 체결"]);
  await expect(win.locator(".news-meta")).toHaveText("합성언론 외 1건");
  await expect(win.getByTestId("news-day-line")).toHaveCount(0);
  await win.getByTestId("news-graph-btn").click();
  await expect(win.locator(".news-line-stroke")).toHaveAttribute("data-tone", "up");
  await expect(win.locator(".news-dot")).toHaveCount(1);
  await win.locator(".news-dot").click();
  await expect(win.locator(".news-body")).toHaveText("합성 본문");
  await expect(win.locator(".news-rest .news-row-title")).toHaveText(["삼성전자, 차세대 메모리 공급 계약 체결 소식"]);
  await info.attach("news-line", { body: await win.screenshot(), contentType: "image/png" });
  await page.keyboard.press("Control+s");
  await pollSaved(() => (scenario.publicMode.documents.body("layouts", DEFAULT_LAYOUT_ID) as { windows?: LayoutWindow[] } | undefined)?.windows?.find((each) => each.kind === "news")).toMatchObject({ graph: true });
  await page.reload();
  await expect(newsWindow(page).getByTestId("news-graph-btn")).toHaveAttribute("aria-pressed", "true");
});
