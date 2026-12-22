import type { Page } from "@playwright/test";
import type { EtfFundDetail } from "../src/api/generated/EtfFundDetail";
import { ETF_DETAILS, etfDetailOf } from "./fixtures/etf-data";
import { contrastOf, inkAndFill } from "./contrast";
import { expect, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets } from "./phone";

const MEGA = etfDetailOf("444200");
const SEMI = etfDetailOf("091160");

const matrix = (page: Page) => page.getByRole("table", { name: "겹침 행렬" });

test.describe("390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("겹침 행렬의 숫자 칸은 대비가 4.5:1 이상이고 대각선은 —다", async ({ page, scenario }) => {
    scenario.reply("/api/etf/funds/091160", { body: { ...SEMI, holdings: MEGA.holdings } });
    await page.goto("/etf?tab=overlap&basket=444200,091160,426030");
    const numbers = matrix(page).locator(".etf-matrix-cell:not(:disabled)");
    await expect(numbers).toHaveCount(6);
    await expect(matrix(page).locator('[data-row="444200"][data-column="091160"]')).toHaveAttribute("data-bps", "10000");
    const pairs = await inkAndFill(numbers);
    const surface = await page.locator("body").evaluate((node) => getComputedStyle(node).backgroundColor);
    for (const ratio of await contrastOf(page, pairs, surface)) expect(ratio).toBeGreaterThanOrEqual(4.5);
    const diagonal = matrix(page).locator(".etf-matrix-cell:disabled");
    await expect(diagonal).toHaveCount(3);
    for (const text of await diagonal.allTextContents()) expect(text).toBe("—");
    await expect(page.getByRole("heading", { name: /^겹침 비율/ })).toBeVisible();
  });

  test("나비 막대 값은 기울임꼴이 아니고 둘째 막대는 상승색이 아니다", async ({ page }) => {
    await page.goto("/etf?tab=overlap&basket=444200,091160");
    await matrix(page).locator('[data-row="444200"][data-column="091160"]').click();
    const butterfly = page.getByRole("region", { name: "공통 종목 나비 막대" });
    await expect(butterfly.locator(".etf-butterfly-row").first()).toBeVisible();
    await expect(butterfly.locator("em")).toHaveCount(0);
    const styles = await butterfly.locator(".etf-bar-value").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fontStyle));
    expect(styles.length).toBeGreaterThan(0);
    for (const style of styles) expect(style).toBe("normal");
    const [up, right] = await Promise.all([
      page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--up)"; document.body.append(probe); const value = getComputedStyle(probe).color; probe.remove(); return value; }),
      butterfly.locator(".etf-bar-right i").first().evaluate((node) => getComputedStyle(node).backgroundColor),
    ]);
    expect(right).not.toBe(up);
  });

  test("휴대폰에서 겹침 행렬과 나비 막대가 가로 넘침과 터치 대상 기준을 지킨다", async ({ page }) => {
    await page.goto("/etf?tab=overlap&basket=444200,091160,426030");
    await expect(matrix(page)).toBeVisible();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await matrix(page).locator('[data-row="444200"][data-column="091160"]').click();
    const butterfly = page.getByRole("region", { name: "공통 종목 나비 막대" });
    await expect(butterfly.locator(".etf-butterfly-row").first()).toBeVisible();
    const trackWidths = await butterfly.locator(".etf-bar-track").evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().width),
    );
    expect(trackWidths.length).toBeGreaterThan(0);
    for (const width of trackWidths) expect(width).toBeGreaterThanOrEqual(20);
    await expectNoHorizontalScroll(page);
  });
});

test.describe("390px/320px 좁은 폭", () => {
  const LONG_NAME_SUFFIX = " 글로벌 반도체 소부장 액티브 커버드콜 합성";
  const longNamedEtfs = (): EtfFundDetail[] => [
    ...ETF_DETAILS,
    { ...ETF_DETAILS[0]!, fund: { ...ETF_DETAILS[0]!.fund, code: "069500", name: "KODEX 200" } },
  ].map((detail) => ({ ...detail, fund: { ...detail.fund, name: `${detail.fund.name}${LONG_NAME_SUFFIX}` } }));

  const serveLongNamedEtfs = (scenario: Scenario) => {
    const details = longNamedEtfs();
    scenario.reply((url) => url.pathname === "/api/etf/funds", { body: { funds: details.map((detail) => detail.fund) } });
    for (const detail of details) scenario.reply((url) => url.pathname === `/api/etf/funds/${detail.fund.code}`, { body: detail });
    return details.map((detail) => detail.fund.code);
  };

  const overflowOf = (page: Page, selector: string) =>
    page.locator(selector).first().evaluate((element) => {
      const container = element.parentElement!;
      const right = container.getBoundingClientRect().right;
      const farthest = Math.max(...[element, ...element.querySelectorAll("*")].map((node) => node.getBoundingClientRect().right));
      return { scrollWidth: element.scrollWidth, parentClientWidth: container.clientWidth, spill: farthest - right };
    });

  test("ETF 좁은 화면에서 겹침 행렬과 목록 칩이 가로로 넘치지 않는다", async ({ page, scenario }) => {
    const basket = serveLongNamedEtfs(scenario).join(",");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`/etf?tab=overlap&basket=${basket}`);
      await expect(page.getByRole("table", { name: "겹침 행렬" }).locator(".etf-matrix-cell")).toHaveCount(16);
      const matrixBox = await overflowOf(page, ".etf-matrix");
      expect(matrixBox.scrollWidth, `${width}px 행렬 ${JSON.stringify(matrixBox)}`).toBeLessThanOrEqual(matrixBox.parentClientWidth);
      expect(matrixBox.spill, `${width}px 행렬 ${JSON.stringify(matrixBox)}`).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px 문서`).toBeLessThanOrEqual(0);

      await page.goto(`/etf?basket=${basket}`);
      const basketStrip = page.getByRole("region", { name: "비교 바구니" });
      await expect(basketStrip).toBeVisible();
      await expect(basketStrip.getByRole("button", { name: "비교 보기 (4/4)" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px 문서`).toBeLessThanOrEqual(0);
    }
  });
});
