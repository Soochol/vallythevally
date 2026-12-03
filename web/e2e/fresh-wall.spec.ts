import type { FreshWallsPage } from "../src/api/generated/FreshWallsPage";
import { parseChartSettings } from "../src/chart/settings";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, test, type Scenario } from "./harness";
import { openAdd } from "./indicator-ui";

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

  await page.goto("/?symbol=005930&period=5m");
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

  await wallRow.getByRole("button", { name: /^새 호가 벽.* 설정 열기$/ }).click();
  const panel = page.getByRole("complementary", { name: "차트 설정 패널" });
  const windowInput = panel.getByRole("textbox", { name: "기준창", exact: true });
  await windowInput.fill("20");
  await panel.getByRole("button", { name: "패널 닫기", exact: true }).click();
  await page.mouse.move(0, 0);

  await expect(wallRow).toContainText(`매도벽 ${prices} +9,000`);
  expect(requested.some((r) => r.symbol === "005930" && r.window === "20")).toBe(true);

  const periods = page.getByRole("toolbar").getByRole("group", { name: "봉 주기" });
  await periods.getByRole("button", { name: "일", exact: true }).click();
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

  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "새 호가 벽", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const wallRow = page.locator("[data-indicator-row]").filter({ hasText: "새 호가 벽" });
  await expect(wallRow).toHaveCount(1);
  await pollSaved(() => savedFreshWall(scenario)?.spec).toMatchObject({ kind: "freshWall", display: "number" });

  await wallRow.getByRole("button", { name: /^새 호가 벽.* 설정 열기$/ }).click();
  const panel = page.getByRole("complementary", { name: "차트 설정 패널" });
  const displayGroup = panel.getByRole("group", { name: "표시 방식", exact: true });
  await expect(displayGroup.getByRole("button", { name: "숫자만", exact: true })).toHaveAttribute("aria-pressed", "true");

  await displayGroup.getByRole("button", { name: "라인만", exact: true }).click();
  await expect(displayGroup.getByRole("button", { name: "라인만", exact: true })).toHaveAttribute("aria-pressed", "true");
  await pollSaved(() => savedFreshWall(scenario)?.spec).toMatchObject({ kind: "freshWall", display: "line" });

  await displayGroup.getByRole("button", { name: "둘다", exact: true }).click();
  await expect(displayGroup.getByRole("button", { name: "둘다", exact: true })).toHaveAttribute("aria-pressed", "true");
  await pollSaved(() => savedFreshWall(scenario)?.spec).toMatchObject({ kind: "freshWall", display: "both" });
});
