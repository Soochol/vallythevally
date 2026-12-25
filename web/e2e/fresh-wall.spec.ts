import type { FreshWallsPage } from "../src/api/generated/FreshWallsPage";
import { parseChartSettings } from "../src/chart/settings";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, pickChartPeriod, pickDesktopVenue, pollSaved, test, type Scenario, saveLayout } from "./harness";
import { openAdd, openSettingsFromLegend, closeGear } from "./indicator-ui";

const savedFreshWall = (scenario: Scenario) =>
  parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings)
    .indicators.find((i) => i.spec.kind === "freshWall");

test("새 호가 벽을 더하면 벽이 범례에 보이고 기준창을 바꾸면 그 기준창으로 다시 받는다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const lastBar = bars[bars.length - 1]!;
  const low = Math.round(lastBar.c) + 100;
  const high = low + 400;
  const bornBar = bars[Math.max(0, bars.length - 20)]!;
  const requested: { symbol: string; window: string }[] = [];

  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/fresh-walls$/.test(url.pathname),
    (request) => {
      const url = new URL(request.url());
      const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
      const window = url.searchParams.get("window") ?? "";
      const date = url.searchParams.get("date") ?? "";
      requested.push({ symbol, window });
      const peakQty = window === "20" ? 9_000 : 7_000;
      const bornMs = bornBar.t * 1000;
      const body: FreshWallsPage = {
        symbol,
        date,
        source: "store",
        windowMs: Number(window) * 60_000,
        walls: [
          {
            wall: { id: 1, side: "ask", lowWon: low, highWon: high, bornMs, addedFromMs: bornMs, addedToMs: bornMs, qty: peakQty, peakQty, levelMedianQty: 500 },
            endedMs: null,
            points: [{ recvMs: bornMs, qty: peakQty }],
          },
        ],
      };
      return { body };
    },
  );

  await page.goto("/chart?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "새 호가 벽", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const wallRow = page.locator("[data-indicator-row]").filter({ hasText: "새 호가 벽" });
  await expect(wallRow).toHaveCount(1);
  const prices = `${low.toLocaleString("ko-KR")}~${high.toLocaleString("ko-KR")}`;
  await expect(wallRow).toContainText(`매도벽 ${prices} +7,000`);
  expect(requested.some((r) => r.symbol === "005930" && r.window === "10")).toBe(true);

  await openSettingsFromLegend(page, wallRow.getByRole("button", { name: /^새 호가 벽.* 설정 열기$/ }));
  const panel = page.getByRole("dialog", { name: "차트 설정 패널" });
  const windowInput = panel.getByRole("textbox", { name: "기준창", exact: true });
  await windowInput.fill("20");
  await closeGear(page);
  await page.mouse.move(0, 0);

  await expect(wallRow).toContainText(`매도벽 ${prices} +9,000`);
  expect(requested.some((r) => r.symbol === "005930" && r.window === "20")).toBe(true);

  await pickChartPeriod(page, "일");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(wallRow).toHaveCount(0);
});

test("새 호가 벽 표시 방식은 숫자만이 기본이고 라인만·둘다 전환이 레이아웃 설정에 저장된다", async ({ page, scenario }) => {
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/fresh-walls$/.test(url.pathname),
    (request) => {
      const url = new URL(request.url());
      const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
      const window = url.searchParams.get("window") ?? "10";
      const date = url.searchParams.get("date") ?? "";
      const body: FreshWallsPage = {
        symbol,
        date,
        source: "store",
        windowMs: Number(window) * 60_000,
        walls: [],
      };
      return { body };
    },
  );

  await page.goto("/chart?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "새 호가 벽", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const wallRow = page.locator("[data-indicator-row]").filter({ hasText: "새 호가 벽" });
  await expect(wallRow).toHaveCount(1);
  await saveLayout(page);
  await pollSaved(() => savedFreshWall(scenario)?.spec).toMatchObject({ kind: "freshWall", display: "number" });

  await openSettingsFromLegend(page, wallRow.getByRole("button", { name: /^새 호가 벽.* 설정 열기$/ }));
  const panel = page.getByRole("dialog", { name: "차트 설정 패널" });
  const displayGroup = panel.getByRole("group", { name: "표시 방식", exact: true });
  await expect(displayGroup.getByRole("button", { name: "숫자만", exact: true })).toHaveAttribute("aria-pressed", "true");

  await displayGroup.getByRole("button", { name: "라인만", exact: true }).click();
  await expect(displayGroup.getByRole("button", { name: "라인만", exact: true })).toHaveAttribute("aria-pressed", "true");
  await saveLayout(page);
  await pollSaved(() => savedFreshWall(scenario)?.spec).toMatchObject({ kind: "freshWall", display: "line" });

  await displayGroup.getByRole("button", { name: "둘다", exact: true }).click();
  await expect(displayGroup.getByRole("button", { name: "둘다", exact: true })).toHaveAttribute("aria-pressed", "true");
  await saveLayout(page);
  await pollSaved(() => savedFreshWall(scenario)?.spec).toMatchObject({ kind: "freshWall", display: "both" });
});

test.describe("과거 보기 새 호가 벽", () => {
  test.use({ clockStart: "20261109100000" });

  test("과거 보기 날짜 이동 시 수집된 과거 벽·미수집 안내·조회 실패와 단일 거래소 통합호가 기준 안내를 정확히 표시한다", async ({ page, scenario }) => {
    const pastWithWalls = "2026-11-05";
    const pastWithWallsKey = "20261105";
    const pastEmpty = "2026-11-04";
    const pastEmptyKey = "20261104";
    const pastFailedKey = "20261103";

    const pastJump = scenario.market.jumpPage({ symbol: "005930", period: "5m", date: pastWithWalls });
    const pastLast = pastJump.bars[pastJump.bars.length - 1]!;
    const low = Math.round(pastLast.c) + 100;
    const high = low + 300;
    const bornMs = pastJump.bars[Math.max(0, pastJump.bars.length - 4)]!.t * 1000;

    const requestedDates: string[] = [];
    scenario.on(
      (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/fresh-walls$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        const date = url.searchParams.get("date") ?? "";
        requestedDates.push(date);
        if (date === pastFailedKey) {
          return { status: 500, body: { error: { code: "internal", message: "boom" } } };
        }
        if (date === pastEmptyKey) {
          const body: FreshWallsPage = { symbol, date, source: "none", windowMs: 600_000, walls: [] };
          return { body };
        }
        if (date === pastWithWallsKey) {
          const body: FreshWallsPage = {
            symbol,
            date,
            source: "store",
            windowMs: 600_000,
            walls: [
              {
                wall: { id: 1, side: "ask", lowWon: low, highWon: high, bornMs, addedFromMs: bornMs, addedToMs: bornMs, qty: 8_500, peakQty: 8_500, levelMedianQty: 400 },
                endedMs: null,
                points: [{ recvMs: bornMs, qty: 8_500 }],
              },
            ],
          };
          return { body };
        }
        const body: FreshWallsPage = {
          symbol,
          date,
          source: "flow",
          windowMs: 600_000,
          walls: [],
        };
        return { body };
      },
    );

    await page.clock.setFixedTime(new Date(scenario.now));
    await page.goto("/chart?symbol=005930&period=5m");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const dialog = await openAdd(page);
    await dialog.getByRole("option", { name: "새 호가 벽", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.mouse.move(2, 2);

    const wallRow = page.locator("[data-indicator-row]").filter({ hasText: "새 호가 벽" });
    await expect(wallRow).toHaveCount(1);

    const calTrigger = page.locator(".dock-group, .window-frame").filter({ has: cell(page) }).locator("[data-jump-cal-trigger]");
    const jumpCalendar = page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
    const prices = `${low.toLocaleString("ko-KR")}~${high.toLocaleString("ko-KR")}`;

    await calTrigger.click();
    await jumpCalendar.locator(`[data-date="${pastWithWalls}"]`).click();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await page.mouse.move(2, 2);
    await expect(wallRow).toContainText(`매도벽 ${prices} +8,500`);
    expect(requestedDates).toContain(pastWithWallsKey);

    await pickDesktopVenue(page, "KRX");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await page.mouse.move(2, 2);
    await expect(wallRow).toContainText("통합호가 기준");

    await calTrigger.click();
    await jumpCalendar.locator(`[data-date="${pastEmpty}"]`).click();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await page.mouse.move(2, 2);
    await expect(wallRow).toContainText("자료 없음");

    await page.locator(".dock-group, .window-frame").filter({ has: cell(page) }).locator("[data-jump-prev]").click();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await page.mouse.move(2, 2);
    await expect(wallRow).toContainText("호가 벽 조회 실패");
  });
});
