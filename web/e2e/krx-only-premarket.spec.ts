import type { Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import { expect, type Scenario, test } from "./harness";
import { PHONE } from "./phone";

const NXT_STOCK = "005930";
const KRX_ONLY_STOCK = "005935";
const YESTERDAY_CLOSE = Date.parse("2026-11-09T15:30:00+09:00") / 1000;

test.use({ clockStart: "20261110082500" });

function seedPremarket(scenario: Scenario) {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [{ id: "L", name: "기본", symbols: [NXT_STOCK, KRX_ONLY_STOCK], groups: [{ id: "g", name: "", symbols: [NXT_STOCK, KRX_ONLY_STOCK] }] }],
  });
  scenario.reply(`/api/symbols/${NXT_STOCK}`, { body: { code: NXT_STOCK, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
  scenario.reply(`/api/symbols/${KRX_ONLY_STOCK}`, { body: { code: KRX_ONLY_STOCK, name: "삼성전자우", kind: "common", market: "kospi", nxtEnabled: false } });
  const quote = (symbol: string, traded: number): Quote => ({ symbol, price: 184_400, change: 3_600, changeRate: 1.99, volume: traded, tradedMillionWon: traded, t: YESTERDAY_CLOSE, source: "polled", venue: "combined" });
  scenario.on((url) => url.pathname === "/api/quotes", () => ({ body: [quote(NXT_STOCK, 206_100), quote(KRX_ONLY_STOCK, 0)] }));
}

async function expectNameCentered(page: Page, rowSelector: string) {
  const offset = await page.locator(rowSelector).evaluate((row) => {
    const name = [...row.querySelectorAll("*")].find((el) => el.childElementCount === 0 && el.textContent === "삼성전자우")!;
    const middle = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
    return Math.abs(middle(name) - middle(row));
  });
  expect(offset).toBeLessThanOrEqual(1.5);
}

test("KRX가 열리기 전 관심종목은 KRX 전용 종목의 이름만 줄 가운데에 보인다", async ({ page, scenario }, info) => {
  seedPremarket(scenario);
  await page.goto(`/chart?symbol=${NXT_STOCK}`);
  const panel = page.getByRole("complementary", { name: "관심종목" });
  await expect(panel.locator(`li[data-code="${NXT_STOCK}"]`)).toContainText("184,400");
  const row = panel.locator(`li[data-code="${KRX_ONLY_STOCK}"]`);
  await expect(row.locator("[data-main]")).toContainText("삼성전자우");
  await expect(row.locator("[data-main]")).not.toContainText(/[—0-9]/);
  await expectNameCentered(page, `li[data-code="${KRX_ONLY_STOCK}"] [data-main]`);
  await panel.screenshot({ path: info.outputPath("desktop.png") });
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("KRX가 열리기 전 관심종목은 KRX 전용 종목의 이름만 줄 가운데에 보인다", async ({ page, scenario }, info) => {
    seedPremarket(scenario);
    await page.goto("/?screen=watch");
    const section = page.locator("section[aria-label='관심종목']");
    await expect(section).toContainText("184,400");
    await expect(section.getByTestId("phone-rate-tally")).toHaveText("2종목 오름 1 내림 0 보합 0 값 없음 1");
    const row = section.locator("tr", { hasText: "삼성전자우" });
    await expect(row).not.toContainText(/[—0-9]/);
    await expectNameCentered(page, "section[aria-label='관심종목'] tr:has-text('삼성전자우')");
    await page.screenshot({ path: info.outputPath("phone.png") });
  });
});
