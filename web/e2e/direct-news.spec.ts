import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { CHART_SETTINGS, CODE, OTHER, registeredSymbols, seedVaultKeys, showDirectMeta, test, APP_ORIGIN } from "./fixtures/direct-app";
import type { ApiAnswer, ApiRequest, SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, fixedWait, pollSaved, SEARCH_BUTTON_TITLE, type Scenario } from "./harness";
import { withDrawingRail } from "./drawing-probe";

test.use({ clockStart: "20261109100500" });

const SHOTS_DIR = process.env.VALLY_NEWS_SHOTS_DIR ?? "";

interface RawNewsRow {
  readonly ssil: string;
  readonly ctim: string;
  readonly nwck: string;
  readonly nwgbcd?: string;
  readonly ngbcd?: string;
  readonly stk_cd?: string;
  readonly nwobj: string;
  readonly nwissr?: string;
  readonly hnam?: string;
}

function newsRow(row: RawNewsRow): Record<string, string> {
  return {
    ssil: row.ssil,
    ctim: row.ctim,
    nwck: row.nwck,
    nwgbcd: row.nwgbcd ?? "01",
    ngbcd: row.ngbcd ?? "10",
    stk_cd: row.stk_cd ?? CODE,
    nwobj: row.nwobj,
    nwissr: row.nwissr ?? "합성언론",
    hnam: row.hnam ?? "가람전자",
  };
}

function newsListBody(rows: readonly RawNewsRow[]): string {
  return JSON.stringify({
    return_code: 0,
    return_msg: "",
    result_list: rows.map(newsRow),
  });
}

function newsArticleBody(nwbdy: string, nwissr = "합성통신", nwobj = ""): string {
  return JSON.stringify({
    return_code: 0,
    return_msg: "",
    nwbdy,
    nwissr,
    nwobj,
  });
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

function trackFrontDoorNews(page: Page): string[] {
  const hits: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === APP_ORIGIN && (url.pathname.includes("/api/news") || url.pathname.includes("/api/dostk/news"))) {
      hits.push(url.pathname);
    }
  });
  return hits;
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
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => owners.of("claim").length).toBeGreaterThanOrEqual(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
}

const topbar = (page: Page): Locator => page.getByRole("toolbar", { name: "차트 도구 막대" });
const newsWindow = (page: Page): Locator => page.locator(".news-window").first();

async function addNewsWindow(page: Page): Promise<void> {
  await topbar(page).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^뉴스/ }).click();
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

test("키움 키 없이 뉴스 창을 열면 키 연결 안내를 보이고 프론트도어 뉴스 요청은 0건이다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await showDirectMeta(context, gateway);
  setupDockLayout(scenario, false);
  const frontDoor = trackFrontDoorNews(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addNewsWindow(page);
  const win = newsWindow(page);
  await expect(win).toContainText("키움 키를 연결하면 뉴스를 볼 수 있습니다");
  await expect(win.getByRole("button", { name: "키 연결" })).toBeVisible();
  expect(frontDoor).toEqual([]);
  expect(kiwoom.apiRequests.filter((r) => r.apiId === "ka07020" || r.apiId === "ka07021")).toEqual([]);
});

test("ka07020 오류 시 다시 시도를 보이고 클릭하면 프론트도어 요청 없이 목록을 불러온다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  let attempts = 0;
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    if (request.apiId === "ka07020") {
      attempts += 1;
      if (attempts === 1) return { status: 502, body: "{}" };
      return { body: newsListBody([{ ssil: "20261109", ctim: "093000", nwck: "0001", nwobj: "합성 재시도 성공 기사" }]) };
    }
    return undefined;
  };
  setupDockLayout(scenario, true);
  const frontDoor = trackFrontDoorNews(page);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const win = newsWindow(page);
  await expect(win).toContainText("뉴스를 불러오지 못했습니다");
  const retry = win.getByRole("button", { name: "다시 시도" });
  await expect(retry).toBeVisible();
  expect(frontDoor).toEqual([]);

  await retry.click();
  await expect(win).toContainText("합성 재시도 성공 기사");
  expect(attempts).toBe(2);
  expect(frontDoor).toEqual([]);
});

test("창 더하기로 연 뉴스 창은 범위만 레이아웃에 저장하고 새로고침 시 날짜는 오늘로 돌아간다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    if (request.apiId === "ka07020") {
      return {
        body: newsListBody([
          {
            ssil: request.body.ssil || "20261109",
            ctim: "091000",
            nwck: "0001",
            stk_cd: request.body.stk_cd || CODE,
            nwobj: `합성 기사 ${request.body.stk_cd || "ALL"} ${request.body.ssil}`,
          },
        ]),
      };
    }
    return undefined;
  };
  setupDockLayout(scenario, false);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  await addNewsWindow(page);
  const win = newsWindow(page);
  await expect(win).toContainText(`합성 기사 ${CODE} 20261109`);

  await win.getByRole("radiogroup", { name: "뉴스 범위" }).getByRole("radio", { name: "전체" }).click();
  await expect(win).toContainText("합성 기사 ALL 20261109");

  await pickCalendarDate(page, "2026-11-06");
  await expect(win.getByTestId("news-date-btn")).toHaveText("11/06");
  await expect(win).toContainText("합성 기사 ALL 20261106");

  const readSavedNews = () => {
    const doc = scenario.publicMode.documents.body("layouts", DEFAULT_LAYOUT_ID) as { windows?: LayoutWindow[] } | undefined;
    return doc?.windows?.find((w) => w.kind === "news");
  };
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
  await expect(reloadedWin.getByRole("radiogroup", { name: "뉴스 범위" }).getByRole("radio", { name: "전체" })).toHaveAttribute("aria-checked", "true");
  await expect(reloadedWin.getByTestId("news-date-btn")).toHaveText("오늘");
  await expect(reloadedWin.getByTestId("news-date-chip")).toHaveCount(0);
  await expect(reloadedWin).toContainText("합성 기사 ALL 20261109");
});

test("날짜별 등락률·휴장, 1회 본문 조회와 HTML 정제, 전체 범위 날짜 전용 헤더를 검증한다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  const hostileHtml = [
    "<script>alert(1)</script>",
    '<img src="https://evil.example/x.png" onerror="alert(2)">',
    '<a href="https://ad.example">광고</a>',
    "<style>.x{color:red}</style>",
    '<ahref="https://bad.example">깨진태그</a>',
    "<p>정상 합성 문단입니다",
    "<table><tr><td>셀A<td>셀B</table>",
  ].join("");

  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return {
        body: dailyBarsBody([
          { dt: "20261109", close: 10_080 },
          { dt: "20261106", close: 10_080 },
          { dt: "20261105", close: 10_500 },
          { dt: "20261104", close: 10_000 },
        ]),
      };
    }
    if (request.apiId === "ka07020") {
      if (request.body.stk_cd === "") {
        return {
          body: newsListBody([
            { ssil: "20261109", ctim: "092000", nwck: "0101", nwobj: "합성 전체 기사 오늘", hnam: "나래반도체" },
            { ssil: "20261107", ctim: "110000", nwck: "0102", nwobj: "합성 전체 기사 주말", hnam: "" },
          ]),
        };
      }
      return {
        body: newsListBody([
          { ssil: "20261105", ctim: "085000", nwck: "0004", nwobj: "합성 기사 목요일" },
          { ssil: "20261109", ctim: "093000", nwck: "0001", nwobj: "합성 기사 본문 확인" },
          { ssil: "20261106", ctim: "141000", nwck: "0003", nwobj: "합성 기사 금요일" },
          { ssil: "20261107", ctim: "100000", nwck: "0002", nwobj: "합성 기사 토요일" },
        ]),
      };
    }
    if (request.apiId === "ka07021") {
      return { body: newsArticleBody(hostileHtml, "합성통신", "합성 기사 본문 확인") };
    }
    return undefined;
  };
  setupDockLayout(scenario, true, 0.6);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const win = newsWindow(page);
  await expect(win).toContainText("합성 기사 본문 확인");
  await assertToolbarSingleLineNoOverflow(win);

  const dates = await win.locator(".news-day").evaluateAll((els) => els.map((el) => el.getAttribute("data-date")));
  expect(dates).toEqual(["2026-11-09", "2026-11-07", "2026-11-06", "2026-11-05"]);

  await expect(win.locator('.news-day[data-date="2026-11-09"] .news-return')).toHaveText("0.00%");
  await expect(win.locator('.news-day[data-date="2026-11-06"] .news-return')).toHaveText("-4.00%");
  await expect(win.locator('.news-day[data-date="2026-11-05"] .news-return')).toHaveText("+5.00%");
  await expect(win.locator('.news-day[data-date="2026-11-07"] .win-tag')).toHaveText("휴장");

  const headline = win.getByRole("button", { name: /합성 기사 본문 확인/ });
  await headline.click();
  const body = win.locator(".news-body");
  await expect(body).toContainText("정상 합성 문단입니다");
  await expect(win.locator(".news-meta")).toContainText("합성통신");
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
  expect(kiwoom.apiRequests.filter((r) => r.apiId === "ka07021")).toHaveLength(1);

  await saveShot(win, "news-normal.png");

  await headline.click();
  await expect(body).toHaveCount(0);
  await headline.click();
  await expect(body).toContainText("정상 합성 문단입니다");
  expect(kiwoom.apiRequests.filter((r) => r.apiId === "ka07021")).toHaveLength(1);

  await win.getByRole("radiogroup", { name: "뉴스 범위" }).getByRole("radio", { name: "전체" }).click();
  await expect(win).toContainText("합성 전체 기사 오늘");
  await expect(win.locator(".news-return")).toHaveCount(0);
  await expect(win.locator('.news-day .win-tag', { hasText: "휴장" })).toHaveCount(0);
  const allHeaders = await win.locator(".news-day-bar").allInnerTexts();
  expect(allHeaders.every((text) => !text.includes("%") && !text.includes("휴장"))).toBe(true);
});

async function assertToolbarSingleLineNoOverflow(win: Locator): Promise<void> {
  const metrics = await win.evaluate((root) => {
    const toolbar = root.querySelector('[data-testid="news-toolbar"]') as HTMLElement;
    const dateBtn = root.querySelector('[data-testid="news-date-btn"]') as HTMLElement;
    const search = root.querySelector(".news-search") as HTMLElement;
    const scope = root.querySelector(".news-scope") as HTMLElement;
    const todayX = root.querySelector('[data-testid="news-date-today"]') as HTMLElement | null;
    const toolbarRect = toolbar.getBoundingClientRect();
    const dateRect = dateBtn.getBoundingClientRect();
    const searchRect = search.getBoundingClientRect();
    const scopeRect = scope.getBoundingClientRect();
    const todayRect = todayX ? todayX.getBoundingClientRect() : null;
    return {
      winOverflow: root.scrollWidth - root.clientWidth,
      toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth,
      toolbarRight: toolbarRect.right,
      dateRight: dateRect.right,
      dateTop: dateRect.top,
      searchLeft: searchRect.left,
      searchTop: searchRect.top,
      scopeTop: scopeRect.top,
      scopeRight: scopeRect.right,
      todayTop: todayRect ? todayRect.top : null,
      dateAnchorRight: (todayRect ? todayRect.right : dateRect.right),
    };
  });
  expect(metrics.winOverflow).toBeLessThanOrEqual(0);
  expect(metrics.toolbarOverflow).toBeLessThanOrEqual(0);
  expect(metrics.dateAnchorRight).toBeLessThanOrEqual(metrics.searchLeft + 1);
  expect(Math.abs(metrics.dateTop - metrics.searchTop)).toBeLessThan(6);
  expect(Math.abs(metrics.dateTop - metrics.scopeTop)).toBeLessThan(6);
  if (metrics.todayTop !== null) {
    expect(Math.abs(metrics.dateTop - metrics.todayTop)).toBeLessThan(6);
  }
  expect(metrics.scopeRight).toBeLessThanOrEqual(metrics.toolbarRight + 1);
}

test("도구 막대 순서·한 줄 정렬·오늘/과거 칩과 280px 폭 넘침 없음을 검증한다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    if (request.apiId === "ka07020") {
      return { body: newsListBody([{ ssil: request.body.ssil || "20261109", ctim: "093000", nwck: "0001", nwobj: "합성 좁은 폭 검증 헤드라인 테스트" }]) };
    }
    return undefined;
  };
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
});

test("달력 주말 선택·미래 비활성·빈 날짜 고정, 이전 뉴스 더 보기 중복 제거, 제목 검색을 검증한다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261106", close: 70_000 }, { dt: "20261105", close: 69_000 }]) };
    }
    if (request.apiId === "ka07020") {
      if (request.body.ssil === "20261109") {
        return { body: newsListBody([{ ssil: "20261109", ctim: "090000", nwck: "0001", nwobj: "합성 오늘 초기 기사" }]) };
      }
      if (request.continueFlag === "Y" && request.continueKey === "p2") {
        return {
          body: newsListBody([
            { ssil: "20261106", ctim: "150000", nwck: "0010", nwobj: "합성 금요일 공통 기사" },
            { ssil: "20261105", ctim: "110000", nwck: "0009", nwobj: "합성 목요일 추가 기사" },
          ]),
        };
      }
      return {
        continueKey: "p2",
        body: newsListBody([{ ssil: "20261106", ctim: "150000", nwck: "0010", nwobj: "합성 금요일 공통 기사" }]),
      };
    }
    return undefined;
  };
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
  const page2Req = kiwoom.apiRequests.find((r) => r.apiId === "ka07020" && r.continueKey === "p2");
  expect(page2Req?.continueFlag).toBe("Y");

  const listCountBeforeSearch = kiwoom.apiRequests.filter((r) => r.apiId === "ka07020").length;
  await win.getByTestId("news-search").fill("목요일");
  await expect(win).toContainText("합성 목요일 추가 기사");
  await expect(win).not.toContainText("합성 금요일 공통 기사");
  expect(kiwoom.apiRequests.filter((r) => r.apiId === "ka07020")).toHaveLength(listCountBeforeSearch);
});

test("연동 종목 전환 시 늦게 도착한 이전 종목 응답이 덮어쓰지 않고 선택한 과거 날짜를 유지한다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  const heldOldReceived = deferred<void>();
  const releaseOld = deferred<ApiAnswer>();
  let heldOnce = false;

  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | Promise<ApiAnswer | undefined> | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    if (request.apiId === "ka07020") {
      if (request.body.stk_cd === CODE && request.body.ssil === "20261106" && !heldOnce) {
        heldOnce = true;
        heldOldReceived.resolve();
        return releaseOld.promise;
      }
      if (request.body.stk_cd === OTHER) {
        return { body: newsListBody([{ ssil: "20261106", ctim: "130000", nwck: "0020", stk_cd: OTHER, nwobj: "합성 새종목 기사" }]) };
      }
      return { body: newsListBody([{ ssil: "20261109", ctim: "090000", nwck: "0001", nwobj: "합성 초기 종목 기사" }]) };
    }
    return undefined;
  };
  setupDockLayout(scenario, true);

  await bootDirectReady(page, kiwoom, owners, scenario.now);
  const win = newsWindow(page);
  await expect(win).toContainText("합성 초기 종목 기사");

  await pickCalendarDate(page, "2026-11-06");
  await heldOldReceived.promise;

  await switchSymbol(page, OTHER);
  await expect(win).toContainText("합성 새종목 기사");
  await expect(win.getByTestId("news-date-btn")).toHaveText("11/06");

  releaseOld.resolve({
    body: newsListBody([{ ssil: "20261106", ctim: "140000", nwck: "0099", stk_cd: CODE, nwobj: "합성 늦은 이전종목 기사" }]),
  });
  await fixedWait(page, 200, "지연된 이전 종목 ka07020 응답이 화면을 덮어쓰지 않음을 확인");
  await expect(win).toContainText("합성 새종목 기사");
  await expect(win).not.toContainText("합성 늦은 이전종목 기사");
  await expect(win.getByTestId("news-date-btn")).toHaveText("11/06");
});

test("같은 그룹 차트 봉 클릭은 뉴스 날짜를 옮기고 드래그와 그리기 도구 클릭은 옮기지 않는다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    if (request.apiId === "ka07020") {
      const ssil = request.body.ssil || "20261109";
      return { body: newsListBody([{ ssil, ctim: "100000", nwck: "0001", nwobj: `합성 차트연동 기사 ${ssil}` }]) };
    }
    return undefined;
  };
  setupDockLayout(scenario, true, 0.7);
  withDrawingRail(scenario);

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

  const trendBtn = page.getByRole("navigation", { name: "드로잉 도구" }).getByRole("button", { name: "추세선", exact: true });
  await trendBtn.click();
  await expect(trendBtn).toHaveAttribute("aria-pressed", "true");
  await page.mouse.click(box!.x + box!.width - 320, clickY);
  await fixedWait(page, 150, "그리기 도구 활성 중 차트 클릭으로 뉴스 날짜가 바뀌지 않음을 확인");
  await expect(win.getByTestId("news-date-btn")).toHaveText(movedLabel);
});

test("오늘 날짜가 보일 때 30초마다 새 뉴스를 폴링해 위에 붙인다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  let calls = 0;
  kiwoom.apiAnswer = (request: ApiRequest): ApiAnswer | undefined => {
    if (request.apiId === "ka10081") {
      return { body: dailyBarsBody([{ dt: "20261109", close: 70_000 }, { dt: "20261106", close: 69_000 }]) };
    }
    if (request.apiId === "ka07020") {
      calls += 1;
      if (calls === 1) {
        return { body: newsListBody([{ ssil: "20261109", ctim: "090000", nwck: "0001", nwobj: "합성 폴링 기존 기사" }]) };
      }
      return {
        body: newsListBody([
          { ssil: "20261109", ctim: "100500", nwck: "0002", nwobj: "합성 폴링 신규 기사" },
          { ssil: "20261109", ctim: "090000", nwck: "0001", nwobj: "합성 폴링 기존 기사" },
        ]),
      };
    }
    return undefined;
  };
  setupDockLayout(scenario, true);

  await bootDirectReady(page, kiwoom, owners, scenario.now, { installClock: true });
  const win = newsWindow(page);
  await expect(win).toContainText("합성 폴링 기존 기사");
  expect(calls).toBe(1);

  await page.clock.fastForward(30_000);
  await expect(win).toContainText("합성 폴링 신규 기사");
  expect(calls).toBe(2);
});
