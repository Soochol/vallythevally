import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { densityStep, type Density } from "../src/persist/density";
import { activateWindowById, cell, DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import { BASE, CODE, snapshot } from "./order-window";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const watchHeadTemplate = (page: Page) =>
  page.getByRole("complementary", { name: "관심종목" }).locator('[aria-hidden="true"][style*="grid-template-columns"]').first().evaluate((el) => (el as HTMLElement).style.gridTemplateColumns);

async function pickDensity(page: Page, target: Density) {
  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^화면/ }).click();
  await dialog(page).getByRole("slider", { name: "목록 밀도", exact: true }).fill(String(densityStep(target)));
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
}

test("관심종목 열 폭은 목록 밀도의 행 글자가 13px보다 크면 늘고 작아도 줄지 않는다", async ({ page, scenario }) => {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "all", name: "기본", symbols: ["005930", "000660"] }] });
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, watchColumns: ["price", "changeRate", "program"], revision: ui.revision + 1 });
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("complementary", { name: "관심종목" }).evaluate((el) => { el.style.flex = "none"; el.style.width = "520px"; });

  await expect.poll(() => watchHeadTemplate(page)).toBe("30px minmax(104px, 0.7fr) minmax(46px, 1fr) 69px 82px");

  await pickDensity(page, "spacious");
  await expect.poll(() => watchHeadTemplate(page)).toBe("30px minmax(111px, 0.7fr) minmax(46px, 1fr) 74px 88px");

  await pickDensity(page, "nano");
  await expect.poll(() => watchHeadTemplate(page)).toBe("30px minmax(96px, 0.7fr) minmax(46px, 1fr) 64px 76px");
});

test("호가 미니 그리드 호가 글자는 목록 밀도의 보조 행 글자를 따른다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [...layout.windows, { id: "tape_matrix", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 1, cells: [{ symbol: CODE }] } }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.reply(`/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindowById(page, "tape_matrix");
  const card = page.getByTestId("tape-cell-0");
  const fonts = () => card.locator(".tm-lvl").first().evaluate((row) => [row.querySelector(".tm-px"), row.querySelector(".tm-qty")].map((el) => parseFloat(getComputedStyle(el!).fontSize)));

  await expect.poll(fonts).toEqual([12, 12]);
  await pickDensity(page, "spacious");
  await expect.poll(fonts).toEqual([13, 13]);
  await pickDensity(page, "nano");
  await expect.poll(fonts).toEqual([11, 11]);
});
