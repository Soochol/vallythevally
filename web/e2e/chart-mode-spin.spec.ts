import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { formatBarTime } from "../src/lib/time";
import { chartReplayBar, chartReplayToggle } from "./book-replay-seed";
import { installChartProbe } from "./chart-probe";
import {
  canvasWindow,
  cell,
  chartPeriods,
  DEFAULT_LAYOUT_ID,
  expect,
  openChart,
  type Scenario,
  windowHeaderById,
} from "./harness";
import { ordersOn, seedDirectRig, test, tradingApi } from "./order-window";
import { at, CODE, hoverCollectedBar, seedReplayScenario } from "./replay-tick-fixture";
import { tokenColor } from "./window-probes";

test.use({ clockStart: "20261125100000", viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 25 };

async function animOf(locator: Locator): Promise<{ name: string; duration: string }> {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return { name: style.animationName, duration: style.animationDuration };
  });
}

async function expectClockSpin(button: Locator, minuteDuration: string | null): Promise<void> {
  const minute = button.locator(".clock-hand-minute");
  const hour = button.locator(".clock-hand-hour");
  await expect(minute).toHaveCount(1);
  await expect(hour).toHaveCount(1);
  if (minuteDuration === null) {
    await expect.poll(() => animOf(minute).then((a) => a.name)).toBe("none");
    await expect.poll(() => animOf(hour).then((a) => a.name)).toBe("none");
    return;
  }
  const hourDuration = `${parseFloat(minuteDuration) * 12}s`;
  await expect.poll(() => animOf(minute)).toEqual({ name: "mode-spin", duration: minuteDuration });
  await expect.poll(() => animOf(hour)).toEqual({ name: "mode-spin", duration: hourDuration });
}

function seedReplayWithLinkedChartAndOrder(scenario: Scenario): void {
  seedReplayScenario(scenario);
  ordersOn(scenario);
  tradingApi(scenario, []);
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, (request) => ({
    body: { symbol: CODE, venue: new URL(request.url()).searchParams.get("venue") ?? "combined", trades: [], skippedRows: 0 },
  }));
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: SETTINGS },
    { id: "cell-1", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SETTINGS },
    { id: "order-0", link: "a", kind: "order", venue: "krx" },
  ];
  const root = {
    kind: "split",
    dir: "row",
    ratio: 0.42,
    first: { kind: "group", id: "g-0", tabs: ["cell-0"], active: "cell-0" },
    second: {
      kind: "split",
      dir: "row",
      ratio: 0.5,
      first: { kind: "group", id: "g-1", tabs: ["cell-1"], active: "cell-1" },
      second: { kind: "group", id: "g-order", tabs: ["order-0"], active: "order-0" },
    },
  };
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
}

function pastTradingDate(scenario: Scenario, back: number): string {
  const daily = scenario.market.page({ symbol: CODE, period: "D" });
  const all = daily.current ? [...daily.bars, daily.current] : daily.bars;
  return formatBarTime(all.at(-1 - back)!.t, "D");
}

function chartFrame(page: Page, n = 1): Locator {
  return page.locator(".dock-group, .window-frame").filter({ has: cell(page, n) });
}

async function enterPastView(page: Page, date: string, n = 1): Promise<void> {
  const frame = chartFrame(page, n);
  await frame.locator("[data-jump-cal-trigger]").click();
  const calendar = page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
  await expect(calendar).toBeVisible();
  for (let step = 0; step < 3 && (await calendar.locator(`[data-date="${date}"]`).count()) === 0; step++) {
    await calendar.getByRole("button", { name: "이전 달", exact: true }).click();
  }
  await calendar.locator(`[data-date="${date}"]`).click();
  await expect(calendar).toBeHidden();
  await expect(frame.locator("[data-jump-chip]")).toBeVisible();
}

async function plateOf(chip: Locator): Promise<{ side: "past" | "live" | "between"; flow: string }> {
  return chip.evaluate((el) => {
    const plate = el.querySelector(".chart-jump-plate")!;
    const box = plate.getBoundingClientRect();
    const covers = (selector: string) => {
      const target = el.querySelector(selector)!.getBoundingClientRect();
      return Math.abs(target.left - box.left) < 1 && Math.abs(target.right - box.right) < 1;
    };
    return { side: covers(".chart-jump-past") ? "past" : covers("[data-jump-live]") ? "live" : "between", flow: getComputedStyle(plate, "::after").animationName };
  });
}

function seedSingleChart(scenario: Scenario, mode: "dock" | "window", period: "5m" | "D", width = 800): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period, chartSettings: SETTINGS };
  if (mode === "dock") {
    const watch: LayoutWindow = { id: "watchlist", link: null, kind: "watchlist" };
    scenario.documents.saveLayout({
      ...layout,
      windows: [chart, watch],
      placement: {
        v: 1,
        dock: {
          root: {
            kind: "split",
            dir: "row",
            ratio: width / 1440,
            first: { kind: "group", id: "g-0", tabs: ["cell-0"], active: "cell-0" },
            second: { kind: "group", id: "g-1", tabs: ["watchlist"], active: "watchlist" },
          },
          floats: [],
        },
        canvas: null,
      },
      revision: layout.revision + 1,
    });
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
    return;
  }
  scenario.documents.saveLayout({
    ...layout,
    windows: [chart],
    placement: {
      v: 1,
      dock: null,
      canvas: { rects: { "cell-0": { x: 0.02, y: 0.02, w: width / 1440, h: 0.85 } }, order: ["cell-0"] },
    },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

test("호가 복기 토글과 주문창 잠금 단추는 탐색 6초·재생 2초로 돌고 다른 연동 차트는 돌지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedReplayWithLinkedChartAndOrder(scenario);
  await seedDirectRig(page, scenario);
  await openChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const toggle1 = chartFrame(page, 1).getByTestId("chart-replay-toggle");
  const toggle2 = chartFrame(page, 2).getByTestId("chart-replay-toggle");
  const orderExit = page.getByTestId("order-replay-exit");
  await expectClockSpin(toggle1, null);
  await expectClockSpin(toggle2, null);

  await toggle1.click();
  await expect(chartReplayBar(page)).toHaveAttribute("data-mode", "explore");
  await expectClockSpin(toggle1, "6s");
  await expectClockSpin(toggle2, null);
  await expect(orderExit).toBeVisible();
  await expectClockSpin(orderExit, "6s");

  await hoverCollectedBar(page, at(9, 0));
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.press("Space");
  const playBtn = chartReplayBar(page).getByTestId("tick-replay-play");
  await expect(playBtn).toHaveAttribute("data-playing", "true");
  await expectClockSpin(toggle1, "2s");
  await expectClockSpin(toggle2, null);
  await expectClockSpin(orderExit, "2s");

  await playBtn.click();
  await expect(playBtn).toHaveAttribute("data-playing", "false");
  await expectClockSpin(toggle1, "6s");
  await expectClockSpin(orderExit, "6s");

  await playBtn.click();
  await expect(playBtn).toHaveAttribute("data-playing", "true");
  await expectClockSpin(toggle1, "2s");
  await chartReplayBar(page).getByTestId("replay-mode-explore").click();
  await expect(chartReplayBar(page)).toHaveAttribute("data-mode", "explore");
  await expectClockSpin(toggle1, "6s");
  await expectClockSpin(orderExit, "6s");

  await orderExit.click();
  await expect(page.getByTestId("order-replay-lock")).toHaveCount(0);
  await expectClockSpin(toggle1, null);
});

test("과거 보기 칩의 고른 면은 과거 쪽에 멈춰 있다가 분봉 복귀 중에만 실시간 쪽에서 빛이 흐른다", async ({ page, scenario }) => {
  seedSingleChart(scenario, "dock", "5m", 1000);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const targetDate = pastTradingDate(scenario, 2);
  await enterPastView(page, targetDate);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const chip = chartFrame(page).locator("[data-jump-chip]");
  await expect.poll(() => plateOf(chip)).toEqual({ side: "past", flow: "none" });

  const livePage = scenario.market.page({ symbol: CODE, period: "5m" });
  const held = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "5m" && !url.searchParams.has("before"));
  await chip.locator("[data-jump-live]").click();
  await held.received;

  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute("data-returning", "");
  await expect.poll(() => plateOf(chip)).toEqual({ side: "live", flow: "chart-jump-progress" });

  held.reply({ body: livePage });
  await expect(chip).toHaveCount(0);

  await chartPeriods(page).getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 일$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await enterPastView(page, targetDate);
  await expect.poll(() => plateOf(chip)).toEqual({ side: "past", flow: "none" });

  await chip.locator("[data-jump-live]").click();
  await expect(chip).toHaveCount(0);
  await expect(chartFrame(page).locator(".chart-jump-chip")).toHaveCount(0);
});

test("prefers-reduced-motion: reduce에서는 모든 회전이 멈추고 활성 복기 단추는 눌린 상태와 진한 면을 유지한다", async ({ page, scenario }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  seedReplayWithLinkedChartAndOrder(scenario);
  await seedDirectRig(page, scenario);
  const pastDate = pastTradingDate(scenario, 2);
  scenario.reply(
    (url) => url.pathname === "/api/bars/jump" && url.searchParams.get("symbol") === CODE,
    { body: scenario.market.jumpPage({ symbol: CODE, period: "1m", date: pastDate }) },
  );
  await openChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");

  const toggle = chartReplayToggle(page).first();
  await toggle.click();
  await page.mouse.move(0, 0);
  await expectClockSpin(toggle, null);
  await expectClockSpin(page.getByTestId("order-replay-exit"), null);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toHaveCSS("color", await tokenColor(page, "--accent-ink"));
  await expect(toggle).toHaveCSS("background-color", await tokenColor(page, "--accent"));

  await enterPastView(page, pastDate, 1);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  const chip = chartFrame(page, 1).locator("[data-jump-chip]");
  await expect.poll(() => plateOf(chip)).toEqual({ side: "past", flow: "none" });

  const held = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") === "1m" && !url.searchParams.has("before"));
  await chip.locator("[data-jump-live]").click();
  await held.received;
  await expect(chip).toHaveAttribute("data-returning", "");
  await expect.poll(() => plateOf(chip)).toEqual({ side: "live", flow: "none" });
  held.reply({ body: { symbol: CODE, venue: "combined", period: "1m", bars: [], current: null, nextBefore: null, seq: null } });
});

for (const mode of ["window", "dock"] as const) {
  for (const { width, lit } of [{ width: 360, lit: "chart-head-more" }, { width: 900, lit: "chart-replay-toggle" }] as const) {
    test(`${mode} 폭 ${width}px 차트는 호가 복기 중에 마우스가 나가도 진한 단추 하나만 남긴다`, async ({ page, scenario }) => {
      seedReplayScenario(scenario);
      seedSingleChart(scenario, mode, "5m", width);
      await openChart(page);
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      const frame = chartFrame(page);
      const button = frame.getByTestId(lit);
      const tools = frame.locator(".head-tools");
      const periods = tools.locator(":scope > :first-child");
      const more = lit === "chart-head-more";
      const leave = async () => {
        await button.blur();
        await page.mouse.move(700, 880);
      };

      await frame.locator(".window-head, .tabbed-head-line").hover();
      const before = (await button.boundingBox())!;
      await button.click();
      if (more) {
        await page.getByTestId("chart-replay-toggle").click();
        await page.keyboard.press("Escape");
      }
      await expect(chartReplayBar(page)).toBeVisible();
      expect((await button.boundingBox())!.x).toBeCloseTo(before.x, 0);

      const [face, ink] = [await tokenColor(page, "--accent"), await tokenColor(page, "--accent-ink")];
      await leave();
      await expect(periods).toHaveCSS("opacity", "0");
      await expect(tools).toHaveCSS("opacity", "1");
      await expect(button).toHaveCSS("opacity", "1");
      await expect(button).toHaveCSS("background-color", face);
      await expect(button).toHaveCSS("color", ink);
      const title = (await frame.locator('[data-head-slot="title"]').boundingBox())!;
      expect(title.x + title.width).toBeLessThanOrEqual((await button.boundingBox())!.x);

      await button.hover();
      await expect(periods).toHaveCSS("opacity", "1");
      await expect(button).toHaveCSS("background-color", face);
      await expect(button).toHaveCSS("color", ink);

      await button.click();
      if (more) {
        await page.getByTestId("chart-replay-toggle").click();
        await page.keyboard.press("Escape");
      }
      await leave();
      await expect(tools).toHaveCSS("opacity", "0");
      await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    });
  }
}

for (const mode of ["window", "dock"] as const) {
  for (const width of [480, 580, 620] as const) {
    test(`${mode} 차트 머리는 과거 보기에서 폭 ${width}px일 때 가로로 넘치지 않는다`, async ({ page, scenario }) => {
      seedSingleChart(scenario, mode, "5m", width);
      await openChart(page);
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await enterPastView(page, pastTradingDate(scenario, 2));
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await page.evaluate(() => document.fonts.ready);

      const header = mode === "dock" ? chartFrame(page).locator(".dock-tabs") : windowHeaderById(page, "cell-0");
      await expect.poll(() => header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    });
  }
}

test("Y 주기 단추는 펼침 머리와 접힘 메뉴에서 '년'으로 보이고 설정의 '모든 연봉에 적용'은 유지된다", async ({ page, scenario }) => {
  seedSingleChart(scenario, "window", "D", 900);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const yearBtn = chartPeriods(page).getByRole("button", { name: "년", exact: true });
  await expect(yearBtn).toBeVisible();
  await yearBtn.click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 년$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await canvasWindow(page, "cell-0").getByRole("button", { name: "지표·설정", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "지표와 차트 설정", exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "모든 연봉에 적용", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  const frame = canvasWindow(page, "cell-0");
  const current = (await frame.boundingBox())!;
  const handle = (await frame.locator('[data-resize-handle="e"]').boundingBox())!;
  const delta = 360 - current.width;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + delta, handle.y + handle.height / 2, { steps: 4 });
  await page.mouse.up();

  const trigger = chartPeriods(page).getByRole("button", { name: "봉 주기 년", exact: true });
  await expect(trigger).toHaveText("년");
  await trigger.click();
  const menu = page.getByRole("menu", { name: "봉 주기", exact: true });
  await expect(menu.getByRole("group", { name: "일~년", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitemradio", { name: "년", exact: true })).toBeVisible();
});
