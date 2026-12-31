import type { Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import { HEATMAP_TABLE, heatmapQuote, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { readout } from "./fixtures/heatmap-view";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109085500" });

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const tile = (page: Page, code: string) => main(page).locator(`.hm-tile[data-code="${code}"]`);
const watched = (scenario: Scenario, code: string) => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes(code));
const quote = (rate: number, price: number) => ({ ...heatmapQuote("000660", { rate, traded: 200_000 }, "realtime"), price });

const PAIRS = [
  { code: "005930", price: 101_970, rate: 3, priceText: "101,970", rateText: "+3.00%", tradedText: "3,000억" },
  { code: "000660", price: 128_700, rate: 30, priceText: "128,700", rateText: "+30.00%", tradedText: "2,000억" },
  { code: "028260", price: 1_287_000, rate: 11.11, priceText: "1,287,000", rateText: "+11.11%", tradedText: "500억" },
] as const;
const SHORT_THEME_CODE = "086520";

const pairQuotes = (source: "expected" | "realtime") =>
  PAIRS.map(({ code, price, rate }) => ({ ...heatmapQuote(code, { rate, traded: 200_000 }, source), price }));
const shortQuotes = () => PAIRS.map(({ code }) => heatmapQuote(code, HEATMAP_TABLE[code]!, "realtime"));

const listRow = (page: Page, code: string) => main(page).locator(`.hm-list-row[data-code="${code}"]`);

const rowBoxes = (page: Page, code: string) =>
  listRow(page, code).evaluate((row) => {
    const edges = ({ left, right, width }: DOMRect) => ({ left, right, width });
    const cellOf = (selector: string) => edges(row.querySelector(selector)!.getBoundingClientRect());
    const inkOf = (selector: string) => {
      const range = document.createRange();
      range.selectNodeContents(row.querySelector(selector)!);
      return edges(range.getBoundingClientRect());
    };
    const more = row.querySelector(".hm-list-row-more");
    return {
      row: edges(row.getBoundingClientRect()),
      name: cellOf(".hm-list-name"),
      priceCell: cellOf(".hm-list-price"),
      price: inkOf(".hm-list-price"),
      chip: cellOf(".hm-list-rate"),
      rate: inkOf(".hm-list-rate"),
      traded: cellOf(".hm-list-traded"),
      tradedInk: inkOf(".hm-list-traded"),
      more: more && edges(more.getBoundingClientRect()),
    };
  });

async function expectSeparateNumbers(page: Page, mark: "" | "*") {
  for (const { code, priceText, rateText, tradedText } of PAIRS) {
    await expect(listRow(page, code).locator(".hm-list-price")).toHaveText(`${priceText}${mark}`);
    await expect(listRow(page, code).locator(".hm-list-rate")).toHaveText(`${rateText}${mark}`);
    await expect(listRow(page, code).locator(".hm-list-traded")).toHaveText(tradedText);
  }
  for (const { code, priceText, rateText } of PAIRS) {
    const boxes = await rowBoxes(page, code);
    const label = `${priceText}${mark} ${rateText}${mark}`;
    expect.soft(boxes.name.width, `${label} name width`).toBeGreaterThan(30);
    expect.soft(boxes.price.left - boxes.name.right, `${label} name to price`).toBeGreaterThanOrEqual(0);
    expect.soft(boxes.chip.left - boxes.price.right, `${label} price to chip`).toBeGreaterThanOrEqual(0);
    expect.soft(boxes.rate.left - boxes.chip.left, `${label} rate inside chip left`).toBeGreaterThanOrEqual(0);
    expect.soft(boxes.chip.right - boxes.rate.right, `${label} rate inside chip right`).toBeGreaterThanOrEqual(0);
    expect.soft(boxes.traded.left - boxes.chip.right, `${label} chip to traded`).toBeGreaterThanOrEqual(0);
    expect.soft(boxes.row.right - boxes.traded.right, `${label} traded inside row`).toBeGreaterThanOrEqual(0);
    expect.soft((boxes.more?.left ?? boxes.row.right) - boxes.tradedInk.right, `${label} traded ink inside ${boxes.more ? "more button" : "row"}`).toBeGreaterThanOrEqual(0);
  }
}

async function expectShortColumns(page: Page, code: string, { leadWidth, priceWidth, rateWidth, gap }: { leadWidth: number; priceWidth: number; rateWidth: number; gap: number }, tradedWidth: number, moreWidth: number) {
  const { row, name, priceCell, chip, traded } = await rowBoxes(page, code);
  const near = (value: number, wanted: number, label: string) => expect.soft(value, `${code} ${label}`).toBeCloseTo(wanted, 0);
  near(name.width, row.width - leadWidth - priceWidth - rateWidth - tradedWidth - moreWidth - gap * 3, "name width");
  near(priceCell.width, priceWidth, "price column");
  near(chip.right - priceCell.right, rateWidth + gap, "rate column with its gap");
  near(traded.width, tradedWidth, "traded column");
}

async function expectAlignedWithHead(page: Page) {
  const head = await main(page).locator(".hm-zoom-cols > span:not(:empty)").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().right));
  for (const { code, priceText } of PAIRS) {
    const { priceCell, chip, traded } = await rowBoxes(page, code);
    [priceCell, chip, traded].forEach((cell, index) => expect.soft(cell.right, `${priceText} under head ${index + 1}`).toBeCloseTo(head[index + 1]!, 0));
  }
}

for (const { view, width, touch, density } of [
  { view: "확대 목록", width: 1280, touch: false, density: "compact" },
  { view: "좁은 확대 목록", width: 800, touch: false, density: "compact" },
  { view: "터치 확대 목록", width: 1920, touch: true, density: "compact" },
  { view: "여유 밀도 확대 목록", width: 1280, touch: false, density: "spacious" },
] as const) {
  test.describe(view, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: touch });

    test(`PC ${view}의 긴 현재가는 등락률 칩과 겹치지 않고 짧은 값만 있으면 열 폭이 그대로다`, async ({ page, scenario }) => {
      const moreWidth = touch ? 48 : 0;
      const columns = { leadWidth: 10 + 4, priceWidth: 60, rateWidth: 60, gap: 4 };
      const tradedWidth = 48;
      const emit = (quotes: Quote[]) => scenario.live.emit({ type: "quotes", venue: "combined", quotes });
      const shoot = async (kind: string) => {
        const folder = process.env.VALLY_E2E_SHOTS;
        if (folder) await main(page).screenshot({ path: `${folder}/heatmap-list-${kind}-${width}-zoom${touch ? "-touch" : ""}-${density}.png` });
      };
      seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), {
        revision: 100,
        themes: [
          { id: "chips", name: "반도체", symbols: PAIRS.map((pair) => pair.code) },
          { id: "holding", name: "지주", symbols: [SHORT_THEME_CODE] },
        ],
      });
      await page.addInitScript((value) => localStorage.setItem("vally.density", value), density);
      await page.goto("/heatmap?view=list&zoom=chips");
      await pollSaved(() => watched(scenario, PAIRS[2].code)).toBe(true);
      for (const { code } of PAIRS) await expectShortColumns(page, code, columns, tradedWidth, moreWidth);

      for (const [source, mark] of [["realtime", ""], ["expected", "*"]] as const) {
        emit(pairQuotes(source));
        await expectSeparateNumbers(page, mark);
        await expectAlignedWithHead(page);
        await shoot(source);
      }

      emit(shortQuotes());
      await expect(listRow(page, PAIRS[2].code)).toContainText("105,000");
      for (const { code } of PAIRS) await expectShortColumns(page, code, columns, tradedWidth, moreWidth);
      await shoot("short");
    });
  });
}

for (const { view, width, touch, density } of [
  { view: "리스트", width: 1280, touch: false, density: "compact" },
  { view: "좁은 리스트", width: 800, touch: false, density: "compact" },
  { view: "터치 리스트", width: 1920, touch: true, density: "compact" },
  { view: "여유 밀도 리스트", width: 1280, touch: false, density: "spacious" },
] as const) {
  test.describe(view, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: touch });

    test(`PC ${view}는 값이 길어도 막대·이름·현재가·등락률이 가운데 선부터 차례로 겹치지 않는다`, async ({ page, scenario }) => {
      seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE), { revision: 100, themes: [{ id: "chips", name: "반도체", symbols: [...PAIRS.map((pair) => pair.code), SHORT_THEME_CODE] }] });
      await page.addInitScript((value) => localStorage.setItem("vally.density", value), density);
      await page.goto("/heatmap?view=list");
      await pollSaved(() => watched(scenario, PAIRS[2].code)).toBe(true);

      for (const [source, mark] of [["realtime", ""], ["expected", "*"]] as const) {
        const falling = { ...heatmapQuote(SHORT_THEME_CODE, { rate: -29.99, traded: 200_000 }, source), price: 1_287_000 };
        scenario.live.emit({ type: "quotes", venue: "combined", quotes: [...pairQuotes(source), falling] });
        for (const { code, priceText, rateText } of [...PAIRS, { code: SHORT_THEME_CODE, priceText: "1,287,000", rateText: "−29.99%" }]) {
          await expect(listRow(page, code).locator(".hm-list-price")).toHaveText(`${priceText}${mark}`);
          await expect(listRow(page, code).locator(".hm-list-rate")).toHaveText(`${rateText}${mark}`);
          const { row, parts } = await listRow(page, code).evaluate((el) => {
            const edges = (box: DOMRect) => ({ left: box.left, right: box.right, width: box.width });
            const inkOf = (cell: Element) => {
              const range = document.createRange();
              range.selectNodeContents(cell);
              return edges(cell.matches(".hm-list-name, .hm-wing-bar") ? cell.getBoundingClientRect() : range.getBoundingClientRect());
            };
            return { row: edges(el.getBoundingClientRect()), parts: [...el.querySelectorAll(".hm-wing-bar, .hm-list-name, .hm-list-price, .hm-list-rate, .hm-list-traded")].map(inkOf).filter((box) => box.width > 0) };
          });
          expect(parts.length).toBeGreaterThanOrEqual(4);
          expect.soft(parts[1]!.width, `${priceText} name width`).toBeGreaterThan(30);
          const fell = row.right - parts[0]!.right < parts[0]!.left - row.left;
          const outward = fell ? parts.map(({ left, right }) => ({ left: -right, right: -left })) : parts;
          const edge = fell ? -row.left : row.right;
          outward.forEach((part, index) => expect.soft((outward[index + 1]?.left ?? edge) - part.right, `${priceText}${mark} part ${index}`).toBeGreaterThanOrEqual(0));
        }
      }
    });
  });
}

test("예상 시세 타일은 등락률 뒤와 카드 현재가 뒤에 별표를 단다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap?view=board&map=themes&size=equal&order=custom");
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
  const card = readout(page);
  await expect(card).toContainText("123,400*");

  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [quote(8, 122_000)] });
  await expect(target).toHaveAccessibleName("SK하이닉스 +8.00%");
  await expect(target.locator(".hm-tile-rate")).toHaveText("+8.00%");
  await expect(card).toContainText("122,000");
  await expect(card).not.toContainText("*");
});
