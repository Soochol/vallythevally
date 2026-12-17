import type { Page } from "@playwright/test";
import { type Scenario, expect, pollSaved, test } from "./harness";

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const openColumns = async (page: Page) => {
  await panel(page).getByRole("button", { name: "관심종목 열 설정" }).click();
  const dialog = page.getByRole("dialog", { name: "관심종목 열 설정" });
  await expect(dialog).toBeVisible();
  return dialog;
};
const groupNames = (page: Page) => panel(page).locator("[data-watch-group]").evaluateAll((groups) => groups.map((group) => group.getAttribute("data-watch-group")));

async function seed(scenario: Scenario, lists: { id: string; name: string; symbols: string[]; groups?: { id: string; name: string; symbols: string[] }[] }[]) {
  scenario.documents.saveWatchlists({ lists, revision: 100 });
}

test("여러 목록은 종목을 모두 지키며 그룹으로 합쳐 저장하고, 목록을 정해 둔 창은 그 그룹만 보이며 새로고침 뒤에도 그대로다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "A", name: "기본", symbols: ["005930"], groups: [{ id: "a1", name: "반도체", symbols: ["005930"] }, { id: "a2", name: "공통", symbols: [] }] },
    { id: "B", name: "단타", symbols: ["086520"], groups: [{ id: "b1", name: "기본", symbols: ["086520"] }] },
    { id: "C", name: "스윙", symbols: ["005935", "005930"], groups: [{ id: "c1", name: "공통", symbols: ["005935"] }, { id: "c2", name: "관찰", symbols: ["005930"] }] },
  ]);
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((window) => (window.kind === "watchlist" ? { ...window, list: "C" } : window)),
  });
  const savedWatch = () => scenario.documents.layout().windows.find((window) => window.kind === "watchlist");

  await page.goto("/");
  await expect(page.getByText("관심종목 목록 3개를 그룹으로 합쳤습니다")).toBeVisible();
  await expect.poll(() => groupNames(page)).toEqual(["c1", "c2"]);
  await pollSaved(() => scenario.documents.watchlists().lists.map((list) => [list.symbols, list.groups.map((group) => [group.name, group.symbols])])).toEqual([[
    ["005930", "086520", "005935"],
    [["반도체", ["005930"]], ["기본 · 공통", []], ["단타", ["086520"]], ["스윙 · 공통", ["005935"]], ["관찰", ["005930"]]],
  ]]);
  await pollSaved(savedWatch).toMatchObject({ grid: { cols: 1, rows: 1, cells: [], hidden: ["a1", "a2", "b1"] } });
  expect(savedWatch()).not.toHaveProperty("list");

  await page.reload();
  await expect.poll(() => groupNames(page)).toEqual(["c1", "c2"]);
  await expect(page.getByText(/그룹으로 합쳤습니다/)).toHaveCount(0);
  await panel(page).getByRole("button", { name: "가려진 3그룹" }).click();
  await page.getByRole("menu", { name: "가려진 그룹" }).getByRole("menuitem", { name: "모두 보이기" }).click();
  await expect.poll(() => groupNames(page)).toEqual(["a1", "a2", "b1", "c1", "c2"]);
});

test("켠 열은 새로고침 뒤에도 그대로다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "L0", name: "기본", symbols: ["005930"] }]);
  await page.goto("/");
  const dialog = await openColumns(page);
  const uiSaved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/ui-state") && r.ok());
  await dialog.getByRole("checkbox", { name: "프로그램" }).click();
  await uiSaved;
  await page.reload();
  await panel(page).evaluate((el) => { el.style.flex = "none"; el.style.width = "400px"; });
  await expect(panel(page).locator("[data-list-head] > span")).toHaveText(["", "종목", "프로그램", "현재가"]);
});

test("값 열을 켰다 꺼도 패널의 기본 폭을 유지하고 종목 이름이 보인다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "L0", name: "기본", symbols: ["005930"] }]);
  await page.goto("/?symbol=005930");
  const stock = panel(page).locator('li[data-code="005930"]');
  await expect(stock).toContainText("삼성전자");
  const before = (await panel(page).boundingBox())!.width;

  const program = (await openColumns(page)).getByRole("checkbox", { name: "프로그램" });
  await program.click();
  await expect(program).toBeChecked();
  await program.click();
  await expect(program).not.toBeChecked();
  await page.keyboard.press("Escape");

  await expect.poll(async () => (await panel(page).boundingBox())!.width).toBe(before);
  await expect(stock).toBeVisible();
  await expect(stock).toContainText("삼성전자");
  await expect(panel(page).getByRole("region", { name: "종목 정보" })).toHaveCount(0);
});

test("열 설정 팝오버에서 켠 수급(프로그램·고래) 열은 켠 순서와 상관없이 정해진 순서로 보인다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "L0", name: "기본", symbols: ["005930"] }]);
  scenario.on("/api/watch/micro", () => ({
    body: { state: "ready", rows: [{ symbol: "005930", programNetMillionWon: 350, whaleNetMillionWon: -120 }] },
  }));
  await page.goto("/?symbol=005930");
  await panel(page).evaluate((el) => { el.style.flex = "none"; el.style.width = "480px"; });

  await panel(page).getByRole("button", { name: "관심종목 열 설정" }).click();
  const dialog = page.getByRole("dialog", { name: "관심종목 열 설정" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("checkbox", { name: "고래" }).click();
  const uiSaved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/ui-state") && r.ok());
  await dialog.getByRole("checkbox", { name: "프로그램" }).click();
  await expect(panel(page).locator("[data-list-head] > span")).toHaveText(["", "종목", "프로그램", "고래", "현재가"]);
  const stock = panel(page).locator('li[data-code="005930"]');
  await expect(stock.locator('[data-cell="program"]')).toHaveText("+3.5억");
  await expect(stock.locator('[data-cell="whale"]')).toHaveText("−1.2억");

  await page.keyboard.press("Escape");
  await uiSaved;
});
