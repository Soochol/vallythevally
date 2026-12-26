import type { Locator, Page } from "@playwright/test";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import { cell, DEFAULT_LAYOUT_ID, expect, reloadChart, test, type Scenario } from "./harness";
import { addDialog, closeAdd, openAdd, openGearDetail, switchOn } from "./indicator-ui";

const stored = (id: string, name: string, source: string): CustomIndicator => ({ id, name, source, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 });
const GAP = stored("gap", "이격", 'n = param(20, 2, 200, label="기간")\nplot(close - sma(close, n), "이격")');
const MEAN = stored("mean", "내 평균선", 'plot(sma(close, 10), "평균")');
const SESSION = { provider: "google" as const, createdAt: 1 };

const chartSettings = (panels: { id: string; stretch: number }[], indicatorId: string, panel: string) => ({
  v: 2, style: "candle", scale: "normal", compare: [], panels,
  indicators: [{ id: "c1", spec: { kind: "custom", indicatorId, params: {} }, panel, visible: true, style: { colors: [], width: 1, plots: {} } }],
});

function library(scenario: Scenario, ...initial: CustomIndicator[]): Map<string, CustomIndicator> {
  const held = new Map(initial.map((document) => [document.id, document]));
  scenario.on((url) => url.pathname === "/api/setup/custom-indicators", () => ({ body: [...held.values()] }));
  scenario.on((url) => url.pathname.startsWith("/api/setup/custom-indicators/"), (request) => {
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/").at(-1)!);
    if (request.method() === "DELETE") {
      held.delete(id);
      return { status: 204 };
    }
    const document = { ...request.postDataJSON(), updatedAt: 1 } as CustomIndicator;
    held.set(id, document);
    return { body: document };
  });
  return held;
}

const panel = (page: Page) => page.getByRole("complementary", { name: "지표 코드 판" });
const code = (page: Page) => panel(page).getByRole("textbox", { name: "지표 코드" });
const legend = (page: Page, n = 1) => cell(page, n).locator("[data-indicator-row]");
const dictionary = (page: Page) => panel(page).getByRole("region", { name: "함수 사전" });
const names = (held: Map<string, CustomIndicator>) => () => [...held.values()].map((document) => document.name);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

async function open(page: Page, width = 1600): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const nameField = (page: Page) => panel(page).getByRole("textbox", { name: "지표 이름" });
const status = (page: Page) => panel(page).locator(".ci-saved");
const loadList = (page: Page) => page.getByRole("dialog", { name: "지표 불러오기" });
const close = (page: Page) => panel(page).getByRole("button", { name: "닫기", exact: true }).click();

async function startNew(page: Page): Promise<void> {
  await openAdd(page);
  await addDialog(page).getByRole("button", { name: "새로 만들기" }).click();
  await expect(nameField(page)).toHaveValue("새 지표");
}

test("코드 판은 화면 오른쪽 절반을 덮고 작업 영역의 배치는 바꾸지 않는다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  const workspace = page.getByRole("main", { name: "작업 영역" });
  const before = await boxOf(workspace);
  await startNew(page);

  for (const [width, height] of [[1600, 900], [1280, 720]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => await boxOf(panel(page))).toEqual({ x: width / 2, y: 0, width: width / 2, height });
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => await boxOf(workspace)).toEqual(before);
});

test("새 지표를 열고 아무것도 적지 않고 닫으면 차트의 선도 저장한 지표도 남지 않는다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const before = await legend(page).count();
  await startNew(page);
  await expect(status(page)).toHaveText("코드를 넣으면 내 지표에 저장됩니다");

  await close(page);
  await expect(panel(page)).toHaveCount(0);
  await expect(legend(page)).toHaveCount(before);
  expect(held.size).toBe(0);
});

test("예시를 고르면 코드와 이름과 설명이 채워지고 계정에 저장한 시각을 보인다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  await startNew(page);

  await dictionary(page).getByRole("button", { name: "20일 평균선 그리기 넣기" }).click();
  await expect(nameField(page)).toHaveValue("20일 평균선 그리기");
  await expect(panel(page).getByRole("textbox", { name: "지표 설명" })).not.toHaveValue("");
  await expect(status(page)).toHaveText(/^계정에 저장됨 · \d\d:\d\d$/);
  await expect(legend(page).filter({ hasText: "20일 평균" })).toHaveCount(1);
  await expect.poll(names(held)).toEqual(["20일 평균선 그리기"]);
});

test("코드를 고치면 선과 조절 막대가 따라오고, 틀린 코드는 줄과 이유를 보이며 차트는 마지막 그림을 둔다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  await startNew(page);

  await code(page).fill('k = param(2, 1, 5, label="배수")\nplot(close * k, "곱")');
  const row = legend(page).filter({ hasText: "곱" });
  await expect(row).toContainText(/곱 [\d,]+/);
  const doubled = await row.innerText();
  await panel(page).getByRole("slider", { name: "배수" }).press("ArrowRight");
  await expect(row).not.toHaveText(doubled, { useInnerText: true });
  const tripled = await row.innerText();
  await expect.poll(names(held)).toEqual(["새 지표"]);

  await code(page).fill('plot(clos, "곱")');
  await expect(status(page)).toHaveText("아직 저장되지 않았습니다 · 마지막으로 맞은 코드가 남아 있습니다");
  await expect(panel(page).getByRole("button", { name: /^1줄: / })).toBeVisible();
  await expect(row).toHaveText(tripled, { useInnerText: true });
});

test("함수 사전에서 눌러서, 키보드로, 코드에 끌어서, 차트에 끌어서 넣는다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);

  await dictionary(page).getByRole("button", { name: "20일 평균선 그리기 넣기" }).click();
  await expect(code(page)).toContainText('plot(sma(close, 20), "20일 평균")');

  const search = dictionary(page).getByRole("searchbox", { name: "함수 사전에서 찾기" });
  await search.fill("이격도");
  await search.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(code(page)).toContainText('"이격도"');

  await search.fill("");
  const recipe = (name: RegExp) => dictionary(page).getByRole("button", { name }).first();
  await recipe(/^.*하루에 보통 몇 퍼센트/).dragTo(code(page));
  await expect(code(page)).toContainText("atr(14)");

  await recipe(/^.*고점에서 얼마나/).dragTo(cell(page));
  await expect(code(page)).toContainText("highest(high, 60)");
  await expect(legend(page).filter({ hasText: "고점 대비" })).toHaveCount(1);
});

test("기본 지표의 코드는 고치기 전에는 아무것도 바꾸지 않고, 고치면 복사본이 그 자리를 대신하며 되돌릴 수 있다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const builtin = cell(page).getByRole("button", { name: "이동평균 5 설정 열기" });
  await expect(builtin).toHaveCount(1);
  const openCode = async () => {
    await (await openGearDetail(page, "이동평균")).getByRole("button", { name: "코드 열기" }).click();
    await expect(status(page)).toContainText("기본 지표는 그대로 남습니다");
    await expect(code(page)).toContainText("plot(sma(close, 5)");
  };

  await openCode();
  await close(page);
  await expect(panel(page)).toHaveCount(0);
  await expect(builtin).toHaveCount(1);
  await expect(cell(page)).not.toContainText("내 이동평균");
  expect(held.size).toBe(0);

  await openCode();
  await panel(page).getByRole("button", { name: "5 봉 수 늘리기" }).click();
  await expect(code(page)).toContainText("plot(sma(close, 6)");
  await expect(cell(page).getByRole("button", { name: "이동평균 6 설정 열기" })).toHaveCount(1);
  expect(held.size).toBe(0);
  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(builtin).toHaveCount(1);

  const dragRight = async (number: Locator) => {
    const box = await boxOf(number);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  };
  for (const number of [panel(page).getByRole("spinbutton", { name: "5 · 봉 수" }), code(page).locator(".ci-num").first()]) {
    await dragRight(number);
    await expect(builtin).toHaveCount(0);
    await expect(code(page)).not.toContainText("plot(sma(close, 5)");
    await expect(status(page)).toContainText("기본 지표는 그대로 남습니다");
    await panel(page).getByRole("button", { name: "되돌리기" }).click();
    await expect(builtin).toHaveCount(1);
  }
  expect(held.size).toBe(0);

  await code(page).fill('plot(sma(close, 7), "7")');
  await expect(cell(page)).toContainText("내 이동평균");
  await expect(builtin).toHaveCount(0);
  await expect.poll(names(held)).toEqual(["내 이동평균"]);

  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(cell(page)).not.toContainText("내 이동평균");
  await expect(builtin).toHaveCount(1);
  await expect.poll(names(held)).toEqual([]);
});

test("복사본은 판을 닫았다 열어도 처음 코드로 되돌릴 수 있다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  await (await openGearDetail(page, "이동평균")).getByRole("button", { name: "코드 열기" }).click();
  await panel(page).getByRole("button", { name: "복사본 만들기" }).click();
  await expect(status(page)).toContainText("복사본을 만들었습니다");
  await expect.poll(names(held)).toEqual(["내 이동평균"]);
  await code(page).fill('plot(sma(close, 7), "7")');
  await expect.poll(() => [...held.values()][0]!.source).toContain('plot(sma(close, 7), "7")');
  await close(page);

  const detail = await openGearDetail(page, "내 이동평균");
  await detail.getByRole("button", { name: "코드 열기" }).click();
  await panel(page).getByRole("button", { name: "처음 코드로" }).click();
  await expect(code(page)).toContainText("plot(sma(close, 5)");
  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(code(page)).toContainText("plot(sma(close, 7)");
});

test("불러오기에서 차트에 없던 지표를 열고, 내 지표를 복사하고 지우고 되돌린다", async ({ page, scenario }) => {
  const held = library(scenario, MEAN);
  await open(page);
  await startNew(page);
  const openLoad = () => panel(page).getByRole("button", { name: "불러오기" }).click();

  await openLoad();
  await loadList(page).getByRole("textbox", { name: "불러올 지표 찾기" }).fill("rsi");
  await page.keyboard.press("Enter");
  await expect(code(page)).toContainText("rsi(close, 14)");
  await expect(cell(page).getByRole("button", { name: /^RSI( .*)? 설정 열기$/ })).toHaveCount(1);

  await openLoad();
  await loadList(page).getByRole("button", { name: /^내 평균선/ }).first().hover();
  await loadList(page).getByRole("button", { name: "내 평균선 복사" }).click();
  await expect.poll(names(held)).toEqual(["내 평균선", "내 평균선 복사본"]);

  await loadList(page).getByRole("button", { name: /^내 평균선 복사본/ }).first().hover();
  await loadList(page).getByRole("button", { name: "내 평균선 복사본 지우기" }).click();
  await expect.poll(names(held)).toEqual(["내 평균선"]);
  await loadList(page).getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect.poll(() => names(held)().sort()).toEqual(["내 평균선", "내 평균선 복사본"]);

  await loadList(page).getByRole("button", { name: /^내 평균선 설명 없음/ }).click();
  await expect(nameField(page)).toHaveValue("내 평균선");
  await openLoad();
  await loadList(page).getByRole("button", { name: /^내 평균선 설명 없음/ }).hover();
  await loadList(page).getByRole("button", { name: "내 평균선 지우기", exact: true }).click();
  await expect(nameField(page)).toHaveValue("새 지표");
  await expect.poll(names(held)).toEqual(["내 평균선 복사본"]);
  await loadList(page).getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect.poll(() => names(held)().sort()).toEqual(["내 평균선", "내 평균선 복사본"]);
});

test("기본 지표를 고친 뒤 봉 주기를 바꾸고 되돌려도 고친 봉 주기의 기본 지표가 돌아온다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const builtin = cell(page).getByRole("button", { name: "이동평균 5 설정 열기" });
  await (await openGearDetail(page, "이동평균")).getByRole("button", { name: "코드 열기" }).click();
  await code(page).fill('plot(sma(close, 7), "7")');
  await expect.poll(names(held)).toEqual(["내 이동평균"]);

  const periods = page.locator("[data-code-stage]").getByRole("group", { name: "봉 주기", exact: true });
  await status(page).click();
  await page.keyboard.press("BracketRight");
  await expect(periods.getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect.poll(names(held)).toEqual([]);
  await status(page).click();
  await page.keyboard.press("BracketLeft");
  await expect(periods.getByRole("button", { name: "일", exact: true })).toHaveAttribute("aria-pressed", "true");

  await expect(builtin).toHaveCount(1);
  await expect(cell(page)).not.toContainText("내 이동평균");
});

test("새 지표를 만들고 아무것도 적지 않은 채 새로 고치면 저장한 지표도 차트의 선도 남지 않는다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const before = await legend(page).count();
  await startNew(page);
  await expect(legend(page)).toHaveCount(before);
  await reloadChart(page);

  await expect(legend(page)).toHaveCount(before);
  expect(JSON.stringify(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows)).not.toContain('"custom"');
  await expect(panel(page)).toHaveCount(0);
  expect(held.size).toBe(0);
});

test("숫자를 바꾸면 그 차트만, 코드를 바꾸면 그 지표를 쓰는 차트 모두가 바뀐다", async ({ page, scenario }) => {
  library(scenario, GAP);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const settings = chartSettings([{ id: "p1", stretch: 1 }], "gap", "p1");
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    placement: {},
    windows: ["005930", "000660"].map((symbol, index) => ({ id: `cell-${index}`, link: null, kind: "chart", symbol, venue: "combined", period: "D", chartSettings: settings })),
  });
  await open(page);
  await expect(legend(page, 2).filter({ hasText: "이격 20" })).toHaveCount(1);

  const detail = await openGearDetail(page, "이격");
  await detail.getByRole("textbox", { name: "기간" }).fill("5");
  await detail.getByRole("textbox", { name: "기간" }).press("Enter");
  await expect(legend(page, 1).filter({ hasText: "이격 5" })).toHaveCount(1);
  await expect(legend(page, 2).filter({ hasText: "이격 20" })).toHaveCount(1);

  await detail.getByRole("button", { name: "코드 열기" }).click();
  await code(page).fill(`${GAP.source}\nplot(close, "종가")`);
  for (const chart of [1, 2]) await expect(legend(page, chart).filter({ hasText: "이격" })).toContainText("종가");
});

test("로그인 전에도 만들어 그리고, 저장을 누르면 로그인을 안내하며, 로그인한 뒤에도 고치던 코드가 남는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  scenario.publicMode.visitorAccess = "charts";
  scenario.publicMode.documents.omitLayouts();
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/trades$/.test(url.pathname), () => ({ body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } }));
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/program-trades$/.test(url.pathname), () => ({ body: { symbol: "005930", points: [], skippedRows: 0 } }));
  await open(page);
  await startNew(page);
  await code(page).fill('plot(close * 2, "두 배")');
  await expect(legend(page).filter({ hasText: "두 배" })).toHaveCount(1);
  await code(page).fill('plot(close * 2, "두 배")\nplot(clos, "틀림")');

  await panel(page).getByRole("button", { name: "저장", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "로그인" });
  await dialog.getByRole("button", { name: "Google로 로그인" }).click();
  await page.waitForURL(/\/v1\/session\/google\/start/);
  scenario.publicMode.session = SESSION;
  await page.goto("/");

  await expect(code(page)).toContainText('plot(clos, "틀림")');
  await expect(legend(page).filter({ hasText: "두 배" })).toHaveCount(1);
  await expect.poll(() => scenario.publicMode.documents.ids("custom_indicators").length).toBe(1);
});

test("내 지표를 지우면 차트에서 빠지고 바로 되돌릴 수 있다", async ({ page, scenario }) => {
  const held = library(scenario, MEAN);
  await open(page);
  await switchOn(page, "내 평균선");
  const row = legend(page).filter({ hasText: "평균" }).filter({ hasText: "내 평균선" });
  await expect(row).toHaveCount(1);

  await closeAdd(page);
  const detail = await openGearDetail(page, "내 평균선");
  await detail.getByRole("button", { name: "지우기", exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect.poll(names(held)).toEqual([]);
  await expect(page.getByRole("status").filter({ hasText: "‘내 평균선’ 지표를 지웠습니다" })).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(row).toHaveCount(1);
  await expect.poll(names(held)).toEqual(["내 평균선"]);
});

test("없는 내 지표를 가리키는 레이아웃도 오류 없이 열린다", async ({ page, scenario }) => {
  library(scenario);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    placement: {},
    windows: [{
      id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D",
      chartSettings: chartSettings([], "gone", "price"),
    }],
  });
  await open(page);
  await openAdd(page);
  await expect(addDialog(page).getByRole("button", { name: "새로 만들기" })).toBeVisible();
  await expect(legend(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("프로그램 수급과 기준점 VWAP도 코드로 열리고, 고치면 복사본이 차트가 받은 자료로 그린다", async ({ page, scenario }) => {
  const held = library(scenario);
  const sample = scenario.market.page({ symbol: "005930", period: "1m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/program-series$/.test(url.pathname),
    () => ({
      body: {
        symbol: "005930", period: "1m", state: "ready",
        points: bars.map((bar, i) => ({ t: bar.t, netBuyAmountMillionWon: Math.round(9_000 * Math.sin(i / 25)), netBuyQty: 3_000 + i, buyAmountMillionWon: 500, sellAmountMillionWon: 260, programSharePct: 18 + (i % 9) })),
      },
    }),
  );
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = {
    v: 2, style: "candle", scale: "normal", compare: [], panels: [{ id: "flow", stretch: 0.6 }],
    indicators: [
      { id: "vwap", spec: { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: "open", anchorTime: null }, panel: "price", visible: true, style: { colors: [], width: 1 } },
      { id: "program", spec: { kind: "programFlow", view: "lineOscillator", displayMode: "both", aggregation: "cumulative", unit: "eok", showShare: true }, panel: "flow", visible: true, style: { colors: [], width: 1 } },
    ],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    placement: {},
    windows: [{ id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "1m", chartSettings }],
  });
  await open(page);

  const openFrom = async (id: string) => {
    await page.locator(`[data-indicator-row="${id}"] [data-indicator-edit]`).click();
    await page.locator("[data-legend-pop]").getByRole("button", { name: "코드 열기" }).click();
  };
  await openFrom("program");
  await expect(code(page)).toContainText('plot(program_net, "순매수", own_scale=True)');
  await expect(code(page)).toContainText('plot(program_day, "누적")');
  await code(page).fill('plot(program_net, "순매수", own_scale=True)\nplot(program_day, "당일 누적")\nplot(program_share, "비중", own_scale=True)');
  const copy = legend(page).filter({ hasText: "내 프로그램 수급" });
  await expect(copy).toContainText(/당일 누적 [−\d]/);
  await expect(copy).toContainText(/비중 [\d.]+/);
  await expect(page.locator('[data-indicator-row="program"]')).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "당일 누적 색 바꾸기" }).locator("i")).toHaveAttribute("data-auto", "signed");

  await close(page);
  await openFrom("vwap");
  await expect(code(page)).toContainText("vwap = cum(price * volume) / cum(volume)");
  await code(page).press("Control+End");
  await page.keyboard.type('\nplot(vwap + sd * 3, "+3σ")');
  await expect(legend(page).filter({ hasText: "내 기준점 VWAP" })).toContainText(/\+3σ [\d,]+/);
  await expect.poll(names(held)).toEqual(["내 프로그램 수급", "내 기준점 VWAP"]);
});

test("옮긴 적 없는 채팅 창은 코드 판이 열리면 판 왼쪽으로 비킨다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
  const chatWindow = page.getByTestId("chat-window");
  await expect(chatWindow).toBeVisible();

  await startNew(page);
  await expect(panel(page)).toBeVisible();
  await expect.poll(async () => {
    const chat = await boxOf(chatWindow);
    return chat.x + chat.width <= (await boxOf(panel(page))).x + 1;
  }).toBe(true);
});
