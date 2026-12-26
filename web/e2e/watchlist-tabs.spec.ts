import type { Page } from "@playwright/test";
import { cell, expect, pollSaved, type Scenario, test } from "./harness";

const WATCHLISTS_PATH = "/api/watchlists";
const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);
const memo = (page: Page) => panel(page).locator('[data-watch-group="memo"] [data-memo]');

function seed(scenario: Scenario): void {
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [{
      id: "L",
      name: "기본",
      symbols: ["005930", "086520"],
      groups: [{ id: "first", name: "", symbols: ["005930"] }, { id: "memo", name: "처음 메모", symbols: ["086520"] }],
    }],
  });
}

const readsOf = (scenario: Scenario, page: Page) =>
  scenario.requests.filter((request) => request.method() === "GET" && new URL(request.url()).pathname === WATCHLISTS_PATH && request.frame().page() === page).length;

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(row(page, "086520")).toBeVisible();
}

const setVisibility = (page: Page, value: "hidden" | "visible") =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    if (state === "visible") window.dispatchEvent(new Event("focus"));
  }, value);

test("다른 탭에서 빼고 되돌리고 메모를 고친 관심종목이 돌아온 탭에 새로고침 없이 한 번의 요청으로 나온다", async ({ page, scenario, context }) => {
  seed(scenario);
  await open(page);
  const other = await context.newPage();
  await open(other);
  const saved = () => scenario.documents.watchlists().lists[0]!;
  const opened = readsOf(scenario, page);

  await setVisibility(page, "hidden");
  await row(other, "005930").locator("[data-main]").focus();
  await other.keyboard.press("Delete");
  await pollSaved(() => saved().symbols).toEqual(["086520"]);
  await expect(row(page, "005930")).toHaveCount(1);
  await setVisibility(page, "visible");
  await expect(row(page, "005930")).toHaveCount(0);
  expect(readsOf(scenario, page)).toBe(opened + 1);

  await setVisibility(page, "hidden");
  await other.keyboard.press("Control+z");
  await pollSaved(() => saved().symbols).toContain("005930");
  await memo(other).focus();
  await other.keyboard.press("Enter");
  await other.getByRole("textbox", { name: "메모 글자" }).fill("고친 메모");
  await pollSaved(() => saved().groups.map((group) => group.name)).toContain("고친 메모");
  await expect(memo(page)).toContainText("처음 메모");
  await setVisibility(page, "visible");
  await expect(row(page, "005930")).toHaveCount(1);
  await expect(memo(page)).toContainText("고친 메모");
  expect(readsOf(scenario, page)).toBe(opened + 2);
});
