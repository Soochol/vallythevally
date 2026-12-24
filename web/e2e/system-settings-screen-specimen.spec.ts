import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DENSITY_SCALE, densityStep } from "../src/persist/density";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, test, type Scenario } from "./harness";
import { openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 } });

const CODES = ["005930", ...Array.from({ length: 19 }, (_, i) => String(950_000 + i * 10))];
const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const specimen = (page: Page) => dialog(page).getByTestId("screen-specimen");
const realWatchRows = (page: Page) => page.getByRole("complementary", { name: "관심종목" }).locator("li[data-code]");
const realLadderRows = (page: Page) => page.getByTestId("book-window").locator(".mw-lr");
const densitySlider = (page: Page) => dialog(page).getByRole("slider", { name: "목록 밀도", exact: true });

interface Metrics {
  readonly height: number;
  readonly fontSize: number;
}

const metrics = (locator: Locator): Promise<Metrics> =>
  locator.evaluate((el) => ({ height: Math.round(el.getBoundingClientRect().height), fontSize: parseFloat(getComputedStyle(el).fontSize) }));

const captionLines = async (locator: Locator): Promise<number> => {
  const text = (await locator.textContent()) ?? "";
  return text.includes("모두") ? 10 : Number(/(\d+)줄/.exec(text)?.[1]);
};

function seedBook(scenario: Scenario) {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "all", name: "기본", symbols: CODES }] });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [...layout.windows, { id: "book", link: null, kind: "book" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: 91_000, lowerLimit: 49_000 } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [{ time: "10:00:01", price: 70_000, quantity: 10, exchange: "krx" }], skippedRows: 0 } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
    body: {
      symbol: "005930",
      asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + i * 100, quantity: 1_000 })),
      bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - i * 100, quantity: 1_000 })),
      totalAskQuantity: 10_000,
      totalBidQuantity: 10_000,
      afterHoursAskQuantity: null,
      afterHoursBidQuantity: null,
      bookTime: null,
      expected: null,
    },
  });
}

async function openScreenTab(page: Page) {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "10호가");
  await expect(realLadderRows(page).first()).toBeVisible();
  await expect(realWatchRows(page).first()).toBeVisible();
  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^화면/ }).click();
  await expect(specimen(page)).toBeVisible();
}

async function expectSpecimenMatchesRealWindows(page: Page, label: string) {
  const listRow = specimen(page).locator('[data-specimen-row="list"]').first();
  const realList = await metrics(realWatchRows(page).first());
  expect((await metrics(listRow)).height, `${label} 관심종목 줄 높이`).toBe(realList.height);
  const realName = await metrics(realWatchRows(page).first().locator("b").first());
  expect((await metrics(listRow.locator("b").first())).fontSize, `${label} 관심종목 이름 글자`).toBe(realName.fontSize);
  const realPrice = await metrics(realWatchRows(page).first().locator('[data-cell="price"]').first());
  expect((await metrics(listRow.locator('[data-cell="price"]'))).fontSize, `${label} 관심종목 가격 글자`).toBe(realPrice.fontSize);

  const ladderRow = specimen(page).locator('[data-specimen-row="ladder"]').first();
  const realLadder = await metrics(realLadderRows(page).first());
  await expect.poll(() => metrics(ladderRow), { message: `${label} 호가 줄` }).toEqual(realLadder);

  const listFrame = await specimen(page).getByTestId("specimen-list-frame").evaluate((el) => el.clientHeight);
  expect(await captionLines(specimen(page).getByTestId("specimen-list-count")), `${label} 관심종목 줄 수`).toBe(Math.floor(listFrame / realList.height));
  const ladderFrame = await specimen(page).getByTestId("specimen-ladder-frame").evaluate((el) => el.clientHeight);
  const realLadderHeight = (await metrics(realLadderRows(page).first())).height;
  expect(await captionLines(specimen(page).getByTestId("specimen-ladder-count")), `${label} 호가 줄 수`).toBe(Math.min(10, Math.floor(ladderFrame / realLadderHeight)));
}

test("목록 밀도 6단계마다 견본의 관심종목·호가 줄 높이와 글자 크기가 실제 관심종목 창·10호가 창의 줄과 같다", async ({ scenario, page }) => {
  seedBook(scenario);
  await openScreenTab(page);

  for (const spec of DENSITY_SCALE) {
    await densitySlider(page).fill(String(densityStep(spec.value)));
    await expect(page.locator("html")).toHaveAttribute("data-density", spec.value);
    await expect(page.getByTestId("book-window")).toHaveAttribute("data-ladder-density", spec.value);
    await expect.poll(async () => (await metrics(realLadderRows(page).first())).height).toBe(spec.ladderRowPx);
    await expectSpecimenMatchesRealWindows(page, spec.value);
  }
});

test("호가 간격을 따로 정하면 견본 호가 줄만 따로 바뀌고 밀도 따르기로 돌리면 목록 밀도를 다시 따른다", async ({ scenario, page }) => {
  seedBook(scenario);
  await openScreenTab(page);
  const ladder = dialog(page).getByTestId("density-ladder");

  await ladder.getByRole("button", { name: "따로 정하기" }).click();
  await ladder.getByRole("slider", { name: "호가 간격 단계" }).fill("6");
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-ladder-density", "spacious");
  await expect.poll(async () => (await metrics(realLadderRows(page).first())).height).toBe(28);
  await expectSpecimenMatchesRealWindows(page, "호가 여유·목록 촘촘");
  expect((await metrics(specimen(page).locator('[data-specimen-row="list"]').first())).height).toBe(46);

  await densitySlider(page).fill("1");
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-ladder-density", "spacious");
  await expectSpecimenMatchesRealWindows(page, "호가 여유·목록 최대 밀집");

  await ladder.getByRole("button", { name: "밀도 따르기" }).click();
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-ladder-density", "nano");
  await expect.poll(async () => (await metrics(realLadderRows(page).first())).height).toBe(14);
  await expectSpecimenMatchesRealWindows(page, "호가 밀도 따름·목록 최대 밀집");
  await expect(specimen(page).getByTestId("specimen-ladder-count")).toHaveText("10줄 모두 보임");
});
