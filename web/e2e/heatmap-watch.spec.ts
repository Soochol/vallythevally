import type { Page } from "@playwright/test";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

const TODAY = "2026-11-09";
const star = { met: true, reason: "이유" };
const member = (symbol: string, name: string, changeRate: number) => ({ symbol, name, price: 50_000, changeRate, highRate: 12, tradedMillionWon: 100_000 });

function seed(scenario: Scenario) {
  seedHeatmapThemes(scenario, HEATMAP_TABLE);
  scenario.on("/api/heatmap/leading-sectors", () => ({
    body: {
      isToday: true,
      isShownDay: true,
      latest: {
        date: TODAY,
        asOf: Date.parse(`${TODAY}T10:00:00+09:00`) / 1000,
        sectors: [{
          name: "바이오-대표/제약",
          summary: "공장을 짓기로 해, 주문이 늘 수 있습니다",
          article: { press: "가나일보", url: "https://news.example/1", date: TODAY },
          stars: { recent: star, settled: star, direct: star, money: star, newMarket: star },
          members: [member("000660", "SK하이닉스", 9), member("005930", "삼성전자", 12)],
        }],
      },
    },
  }));
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [
      { id: "L1", name: "기본", symbols: ["035420"], groups: [{ id: "g1", name: "", symbols: ["035420"] }] },
      { id: "L2", name: "단타", symbols: ["028260"], groups: [{ id: "g2", name: "지주", symbols: ["028260"] }] },
    ],
  });
}

const savedGroups = (scenario: Scenario) => () => scenario.documents.watchlists().lists.map((list) => [list.name, ...list.groups.map((group) => [group.name, ...group.symbols])]);
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const BEFORE = [["기본", ["", "035420"]], ["단타", ["지주", "028260"]]];

test("주도섹터를 관심종목에 넣으면 섹터 이름의 묶음이 목록 맨 끝에 생기고 다시 누르거나 Ctrl+Z로 빠진다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/heatmap?view=leading");
  const detail = main(page).getByRole("region", { name: "바이오-대표/제약 목록" });
  await detail.getByRole("button", { name: "관심종목에 넣기" }).click();
  const menu = page.getByRole("menu", { name: "바이오-대표/제약 관심종목에 넣기" });
  const basic = menu.getByRole("menuitemcheckbox", { name: /^기본/ });
  await basic.click();
  await pollSaved(savedGroups(scenario)).toEqual([["기본", ["", "035420"], ["바이오-대표/제약", "005930", "000660"]], BEFORE[1]]);
  await expect(basic).toHaveAttribute("aria-checked", "true");
  await basic.click();
  await pollSaved(savedGroups(scenario)).toEqual(BEFORE);
  await basic.click();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(detail.getByRole("button", { name: "‘기본’에 있음" })).toBeVisible();
  await page.keyboard.press("Control+z");
  await pollSaved(savedGroups(scenario)).toEqual(BEFORE);
  await expect(detail.getByRole("button", { name: "관심종목에 넣기" })).toBeVisible();
});

test("주도섹터 칸을 우클릭해 섹터 이름의 새 목록에 넣는다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/heatmap?view=leading");
  await main(page).getByRole("region", { name: "바이오-대표/제약", exact: true }).getByRole("button", { name: "바이오-대표/제약", exact: true }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "바이오-대표/제약 관심종목에 넣기" });
  await menu.getByRole("menuitem", { name: "새 목록에 넣기" }).click();
  await expect(menu.getByRole("textbox", { name: "새 목록 이름" })).toHaveValue("바이오-대표/제약");
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await pollSaved(savedGroups(scenario)).toEqual([...BEFORE, ["바이오-대표/제약", ["바이오-대표/제약", "005930", "000660"]]]);
});

test("히트맵 테마는 이미 있는 묶음에 빠진 종목만 채운다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/heatmap?view=board");
  await main(page).getByRole("button", { name: /^지주,/ }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "지주 관심종목에 넣기" });
  await menu.getByRole("menuitemcheckbox", { name: /^단타.*빠진 1종목 넣기/ }).click();
  await pollSaved(savedGroups(scenario)).toEqual([BEFORE[0], ["단타", ["지주", "028260", "086520"]]]);
  await page.keyboard.press("Escape");
  await expect(main(page).getByRole("region", { name: "지주 목록" }).getByRole("button", { name: "‘단타’에 있음" })).toBeVisible();
});
