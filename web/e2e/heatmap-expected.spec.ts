import type { Page } from "@playwright/test";
import { HEATMAP_TABLE, heatmapQuote, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109085500" });

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const tile = (page: Page, code: string) => main(page).locator(`.hm-tile[data-code="${code}"]`);
const watched = (scenario: Scenario, code: string) => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes(code));
const quote = (rate: number, price: number) => ({ ...heatmapQuote("000660", { rate, traded: 200_000 }, "realtime"), price });

const PAIRS = [
  { code: "005930", price: 101_970, rate: 3, priceText: "101,970", rateText: "+3.00%" },
  { code: "000660", price: 128_700, rate: 30, priceText: "128,700", rateText: "+30.00%" },
  { code: "028260", price: 1_287_000, rate: 30, priceText: "1,287,000", rateText: "+30.00%" },
] as const;

const pairQuotes = (source: "expected" | "realtime") =>
  PAIRS.map(({ code, price, rate }) => ({ ...heatmapQuote(code, { rate, traded: 200_000 }, source), price }));

const listRow = (page: Page, code: string) => main(page).locator(`.hm-list-row[data-code="${code}"]`);

const numberBoxes = (page: Page, code: string) =>
  listRow(page, code).evaluate((row) => {
    const inkOf = (selector: string) => {
      const range = document.createRange();
      range.selectNodeContents(row.querySelector(selector)!);
      const { left, right } = range.getBoundingClientRect();
      return { left, right };
    };
    const cellOf = (selector: string) => {
      const { left, right } = row.querySelector(selector)!.getBoundingClientRect();
      return { left, right };
    };
    return {
      nameRight: cellOf(".hm-list-name").right,
      price: inkOf(".hm-list-price"),
      rate: inkOf(".hm-list-rate"),
      chip: cellOf(".hm-list-rate"),
      tradedLeft: cellOf(".hm-list-traded").left,
    };
  });

const columnsOf = (page: Page, code: string) => listRow(page, code).evaluate((row) => getComputedStyle(row).gridTemplateColumns);

async function expectSeparateNumbers(page: Page) {
  for (const { code, priceText, rateText } of PAIRS) {
    await expect(listRow(page, code).locator(".hm-list-price")).toHaveText(`${priceText}*`);
    await expect(listRow(page, code).locator(".hm-list-rate")).toHaveText(`${rateText}*`);
    const boxes = await numberBoxes(page, code);
    expect.soft(boxes.price.left - boxes.nameRight, `${priceText} name`).toBeGreaterThanOrEqual(0);
    expect.soft(boxes.chip.left - boxes.price.right, `${priceText} price over chip`).toBeGreaterThanOrEqual(0);
    expect.soft(boxes.rate.left - boxes.chip.left, `${rateText} left of chip`).toBeGreaterThanOrEqual(0);
    expect.soft(boxes.chip.right - boxes.rate.right, `${rateText} right of chip`).toBeGreaterThanOrEqual(0);
  }
}

for (const { view, path, width } of [
  { view: "리스트", path: "/heatmap?view=list", width: 1280 },
  { view: "좁은 리스트", path: "/heatmap?view=list", width: 800 },
  { view: "확대 목록", path: "/heatmap?view=list&zoom=chips", width: 1280 },
  { view: "좁은 확대 목록", path: "/heatmap?view=list&zoom=chips", width: 800 },
] as const) {
  test(`PC ${view}의 예상 시세 줄은 현재가와 등락률 칩이 겹치지 않고 체결 줄의 열은 그대로다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width, height: 900 });
    seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), { revision: 100, themes: [{ id: "chips", name: "반도체", symbols: PAIRS.map((pair) => pair.code) }] });
    await page.goto(path);
    await pollSaved(() => watched(scenario, PAIRS[2].code)).toBe(true);
    const traded = await columnsOf(page, PAIRS[0].code);
    expect(traded).toMatch(view.includes("확대") ? / 60px 60px 42px$/ : / 60px 60px 54px$/);

    scenario.live.emit({ type: "quotes", venue: "combined", quotes: pairQuotes("expected") });
    await expectSeparateNumbers(page);
    const folder = process.env.VALLY_E2E_SHOTS;
    if (folder) await main(page).screenshot({ path: `${folder}/heatmap-list-expected-${width}${view.includes("확대") ? "-zoom" : ""}.png` });

    scenario.live.emit({ type: "quotes", venue: "combined", quotes: pairQuotes("realtime") });
    for (const { code } of PAIRS) {
      await expect(listRow(page, code)).not.toContainText("*");
      expect.soft(await columnsOf(page, code), `${code} traded columns`).toBe(traded);
    }
  });
}

test("예상 시세 타일은 등락률 뒤와 카드 현재가 뒤에 별표를 단다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap?view=board&size=equal&order=custom");
  const target = tile(page, "000660");
  await expect(target).toHaveAttribute("data-side", "down");
  await pollSaved(() => watched(scenario, "000660")).toBe(true);
  const before = await target.boundingBox();

  scenario.live.emit({ type: "quotes", venue: "krx", quotes: [{ ...quote(5, 120_000), source: "expected" }] });
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ ...quote(9, 123_400), source: "expected" }] });
  await expect(target).toHaveAccessibleName("SK하이닉스 +9.00% 예상체결");
  await expect(target.locator(".hm-tile-rate")).toHaveText("+9.00%*");
  await expect(target).not.toHaveAttribute("title", /.+/);
  expect(await target.boundingBox()).toEqual(before);

  await target.hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("123,400*");

  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(8, 122_000)] });
  await expect(target).toHaveAccessibleName("SK하이닉스 +8.00%");
  await expect(target.locator(".hm-tile-rate")).toHaveText("+8.00%");
  await expect(card).toContainText("122,000");
  await expect(card).not.toContainText("*");
});
