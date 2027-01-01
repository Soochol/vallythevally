import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, reloadChart, type Scenario, test } from "./harness";
import { addDialog, openAdd, openGearDetail } from "./indicator-ui";
import { pinQuote } from "./order-window";
import { useLook } from "./ui-audit-data";
import { accountMenuButton, accountPopover } from "./system-menu";
import { fillCode } from "./code-editor";

test.use({ clockStart: "20261224100055" });

const SHOTS = path.resolve("../target/alerts-shots");
const CODE = "005930";
const OTHER = "000660";
const BASE = 70_000;
const MINUTE = 60;
const BARS = 60;

const stored = (id: string, name: string, source: string): CustomIndicator => ({ id, name, source, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 });
const SIGNALS = stored("signals", "신호", `alert(close > ${BASE}, "골든")\nplot(close, "종가")`);
const tenAlerts = (word: string) => Array.from({ length: 10 }, (_, i) => `alert(close > ${BASE}, "${word} ${i + 1}")`).join("\n");

const banner = (page: Page) => page.getByTestId("indicator-alert-banner");
const bell = (page: Page) => accountMenuButton(page);
const popover = (page: Page) => accountPopover(page);
const rows = (page: Page) => popover(page).getByRole("listitem");
const legend = (page: Page) => cell(page, 1).locator("[data-indicator-row]");

function serve(scenario: Scenario, indicators: readonly CustomIndicator[]): void {
  const held = new Map(indicators.map((document) => [document.id, document]));
  scenario.on((url) => url.pathname === "/api/setup/custom-indicators", () => ({ body: [...held.values()] }));
  scenario.on((url) => url.pathname.startsWith("/api/setup/custom-indicators/"), (request) => {
    const document = { ...request.postDataJSON(), updatedAt: 1 } as CustomIndicator;
    held.set(document.id, document);
    return { body: document };
  });
  pinQuote(scenario, CODE, BASE);
  const liveMinute = Math.floor(scenario.now / 1000 / MINUTE) * MINUTE;
  const history = Array.from({ length: BARS }, (_, i): Bar => ({ t: liveMinute - (BARS - i) * MINUTE, o: BASE - 100, h: BASE + 100, l: BASE - 200, c: BASE - 100, v: 1_000 }));
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    return { body: { symbol: query.get("symbol"), venue: query.get("venue"), period: query.get("period"), bars: history, current: null, nextBefore: null, seq: null } };
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const settings = {
    v: 2, style: "candle", scale: "normal", compare: [], panels: [],
    indicators: indicators.map((document) => ({ id: `on-${document.id}`, spec: { kind: "custom", indicatorId: document.id, params: {} }, panel: "price", visible: true, style: { colors: [], width: 1, plots: {} } })),
  };
  const chart = (id: string, symbol: string, chartSettings: unknown) => ({ id, link: null, kind: "chart" as const, symbol, venue: "combined" as const, period: "1m" as const, chartSettings });
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    placement: {},
    windows: [chart("cell-0", CODE, settings), chart("cell-1", OTHER, { ...settings, indicators: [] })],
  });
}

async function openMarket(page: Page, scenario: Scenario): Promise<void> {
  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
}

async function open(page: Page, scenario: Scenario): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.clock.install({ time: scenario.now });
  await page.goto("/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
}

async function endBar(page: Page, scenario: Scenario, indicators: number, minutesAhead = 0): Promise<void> {
  await expect(page.locator("[data-indicator-row]")).toHaveCount(indicators);
  const t = Math.floor(scenario.now / 1000 / MINUTE) * MINUTE + minutesAhead * MINUTE;
  const bar: Bar = { t, o: BASE - 100, h: BASE + 200, l: BASE - 200, c: BASE + 100, v: 1_000 };
  await pollSaved(() => scenario.live.subscriptions().some((one) => one.symbol === CODE)).toBe(true);
  expect(scenario.live.bar(CODE, bar)).toBeGreaterThan(0);
  const closesAtMs = (t + MINUTE) * 1000;
  await page.clock.fastForward(Math.max(0, closesAtMs - await page.evaluate(() => Date.now())));
  scenario.live.bar(CODE, bar, "confirmed");
}

async function otherChartActive(page: Page): Promise<void> {
  await cell(page, 2).click({ position: { x: 200, y: 200 } });
}

test("끝난 봉에서 맞으면 배너가 뜨고, 차트 보기를 누르면 그 종목 차트로 간다", async ({ page, scenario }) => {
  serve(scenario, [SIGNALS]);
  await open(page, scenario);
  await expect(legend(page)).toHaveCount(1);
  await otherChartActive(page);
  await endBar(page, scenario, 1);

  await expect(banner(page).getByRole("alert")).toContainText("삼성전자 골든");
  await expect(banner(page)).toContainText(/1분봉, 10:0\d/);
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 1개$/);
  await banner(page).getByRole("button", { name: "차트 보기" }).click();
  await expect(banner(page)).toHaveCount(0);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /삼성전자/);
  await expect(bell(page)).not.toHaveAccessibleName(/안 본 알림/);
});

test("받은 알림에 남고, 누르면 그 종목 차트로 간다", async ({ page, scenario }) => {
  serve(scenario, [SIGNALS]);
  await open(page, scenario);
  await otherChartActive(page);
  await endBar(page, scenario, 1);
  await expect(banner(page)).toBeVisible();

  await bell(page).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("삼성전자");
  await expect(rows(page)).toContainText("골든, 1분봉");
  await expect(rows(page)).toContainText("읽지 않음");
  await rows(page).getByRole("button", { name: /골든, 1분봉/ }).click();
  await expect(popover(page)).toHaveCount(0);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /삼성전자/);
  await expect(bell(page)).not.toHaveAccessibleName(/안 본 알림/);
});

test("시장 화면에서 새로 열어도 켜진 지표 알림이 울린다", async ({ page, scenario }) => {
  serve(scenario, [SIGNALS]);
  await openMarket(page, scenario);
  await endBar(page, scenario, 1);
  await expect(banner(page).getByRole("alert")).toContainText("삼성전자 골든");
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 1개$/);
});

test("지표 설정에서 끈 알림은 새로 고쳐도 꺼져 있고, 켜면 다시 울린다", async ({ page, scenario }) => {
  serve(scenario, [SIGNALS]);
  await open(page, scenario);
  const toggle = () => page.getByRole("switch", { name: "이 지표의 알림" });
  await openGearDetail(page, "신호");
  await expect(toggle()).toBeChecked();
  await toggle().click();
  await expect(toggle()).not.toBeChecked();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+s");
  await pollSaved(() => JSON.stringify(scenario.documents.layout(DEFAULT_LAYOUT_ID)).includes('"alertsOff":true')).toBe(true);

  await reloadChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await endBar(page, scenario, 1);
  await expect(legend(page)).toContainText("70,100");
  await openGearDetail(page, "신호");
  await expect(toggle()).not.toBeChecked();
  await expect(banner(page)).toHaveCount(0);
  await toggle().click();
  await page.keyboard.press("Escape");
  await endBar(page, scenario, 1, 1);
  await expect(banner(page).getByRole("alert")).toContainText("삼성전자 골든");
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 1개$/);
});

test("코드 판에서 만든 alert만 든 지표가 차트에 들어가 울린다", async ({ page, scenario }) => {
  serve(scenario, []);
  await open(page, scenario);
  await openAdd(page);
  await addDialog(page).getByRole("button", { name: "새로 만들기" }).click();
  const panel = page.getByRole("complementary", { name: "지표 코드 판" });
  await fillCode(panel.getByRole("textbox", { name: "지표 코드" }), `alert(close > ${BASE}, "돌파")`);
  await expect(legend(page)).toHaveCount(1);
  await panel.getByRole("button", { name: "닫기", exact: true }).click();
  await endBar(page, scenario, 1);
  await expect(banner(page).getByRole("alert")).toContainText("삼성전자 돌파");
});

async function shoot(target: Page | Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: "disabled" });
}

for (const theme of ["light", "dark"] as const) {
  test(`알림 화면을 남긴다 (${theme})`, async ({ page, scenario }) => {
    serve(scenario, [SIGNALS]);
    await useLook(page, `editorial-${theme}`);
    await open(page, scenario);
    await otherChartActive(page);
    await endBar(page, scenario, 1);
    await expect(banner(page)).toBeVisible();
    await shoot(page, `banner-${theme}`);
    await bell(page).click();
    await expect(rows(page)).toHaveCount(1);
    await shoot(page, `received-${theme}`);
    await page.keyboard.press("Escape");
    await openGearDetail(page, "신호");
    await expect(page.getByRole("switch", { name: "이 지표의 알림" })).toBeVisible();
    await shoot(page, `settings-${theme}`);
    await page.keyboard.press("Escape");
    await openAdd(page);
    await addDialog(page).getByRole("button", { name: "새로 만들기" }).click();
    const panel = page.getByRole("complementary", { name: "지표 코드 판" });
    const dictionary = panel.getByRole("region", { name: "함수 사전" });
    await dictionary.getByRole("searchbox").fill("alert");
    await dictionary.getByText("알림 울리기").first().click();
    await shoot(page, `dictionary-${theme}`);
  });

  test(`한 번에 20개가 울려도 배너 하나이고 받은 알림에 모두 남는다 (${theme})`, async ({ page, scenario }) => {
    serve(scenario, [stored("up", "돌파 모음", tenAlerts("돌파")), stored("dip", "눌림 모음", tenAlerts("눌림"))]);
    await useLook(page, `editorial-${theme}`);
    await open(page, scenario);
    await endBar(page, scenario, 2);
    await expect(banner(page)).toHaveCount(1);
    await expect(banner(page)).toContainText("이어서 19건 더 울림");
    await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 20개$/);
    await shoot(page, `twenty-banner-${theme}`);
    await bell(page).click();
    await expect(rows(page)).toHaveCount(4);
    await popover(page).getByRole("button", { name: "20개 모두 보기", exact: true }).click();
    await expect(rows(page)).toHaveCount(20);
    await shoot(page, `twenty-received-${theme}`);
  });
}
