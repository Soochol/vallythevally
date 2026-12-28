import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const IDS = ["cell-0", "cell-1", "cell-2", "watchlist"] as const;
const group = (id: string) => ({ kind: "group", id: `g-${id}`, tabs: [id], active: id });
const half = (dir: "row" | "column", first: unknown, second: unknown) => ({ kind: "split", dir, ratio: 0.5, first, second });

const lines = (page: Page) => page.locator("[data-flowing-light]:not([data-leaving])");
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

async function open(page: Page, scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = IDS.map((id) =>
    id === "watchlist" ? { id, link: null, kind: "watchlist" } : { id, link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS });
  const root = half("row", half("column", group("cell-0"), group("cell-2")), half("column", group("cell-1"), group("watchlist")));
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

test("도킹 경계를 가리키거나 끌면 선에 빛이 켜지고 크기 글자는 나오지 않으며 놓으면 꺼진다", async ({ page, scenario }) => {
  await open(page, scenario);
  const divider = page.getByRole("separator", { name: "좌우 창 경계" });
  const from = await boxOf(divider);
  const middle = from.x + from.width / 2;
  await expect(lines(page)).toHaveCount(0);
  await page.mouse.move(middle, from.y + 200);
  await expect(lines(page)).toHaveCount(1);
  await page.mouse.down();
  await page.mouse.move(middle - 90, from.y + 230, { steps: 8 });
  await expect.poll(async () => Math.round((await boxOf(divider)).x - from.x)).toBe(-90);
  await expect(lines(page)).toHaveCount(1);
  await expect(page.getByText(/\d+px/)).toHaveCount(0);
  await page.mouse.up();
  await page.mouse.move(from.x - 300, from.y + 230);
  await expect(page.locator("[data-flowing-light]")).toHaveCount(0);
});

test("도킹 공통 모서리를 끌면 만나는 두 선에 빛이 켜지고 Esc를 누르면 그대로다", async ({ page, scenario }) => {
  await open(page, scenario);
  const junction = page.locator("[data-dock-junction]").first();
  const from = await boxOf(junction);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 50, { steps: 8 });
  await expect(lines(page)).toHaveCount(2);
  await expect(page.getByText(/\d+px/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await boxOf(junction)).toEqual(from);
});
