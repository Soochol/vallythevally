import { undoLatestToast } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { WatchGrid } from "../src/api/generated/WatchGrid";
import type { Watchlist } from "../src/api/generated/Watchlist";
import { cell, type Scenario, expect, pollSaved, test, canvasWindow } from "./harness";

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const openColumns = async (page: Page) => {
  await page.getByRole("button", { name: "관심종목 열 설정" }).click();
  const dialog = page.getByRole("dialog", { name: "관심종목 열 설정" });
  await expect(dialog).toBeVisible();
  return dialog;
};
const groupNames = (page: Page) => panel(page).locator("[data-watch-group]").evaluateAll((groups) => groups.map((group) => group.getAttribute("data-watch-group")));

async function seed(
  scenario: Scenario,
  lists: { id: string; name: string; symbols: string[]; groups?: { id: string; name: string; symbols: string[] }[] }[],
  version?: number,
) {
  scenario.documents.saveWatchlists({ lists, revision: 100, ...(version === undefined ? {} : { version }) });
}

function setWatchGrid(scenario: Scenario, grid: WatchGrid) {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((window) => (window.kind === "watchlist" ? { ...window, grid } : window)),
  });
}

const savedWatch = (scenario: Scenario) => scenario.documents.layout().windows.find((window) => window.kind === "watchlist");
const watchPicker = (page: Page, index: number) => canvasWindow(page, "watchlist").locator(`[data-watch-list-picker="${index}"]`);
const pickerMenu = (page: Page) => page.getByRole("menu", { name: "관심종목 목록" });

test("여러 목록은 합치지 않고 그대로 지키며, 옛 list 필드는 slots로 옮겨져 새로고침 뒤에도 유지된다", async ({ scenario, page }) => {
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

  await page.goto("/chart");
  await expect.poll(() => groupNames(page)).toEqual(["c1", "c2"]);
  await expect(page.getByText(/하나로 합쳤습니다/)).toHaveCount(0);
  await pollSaved(() => scenario.documents.watchlists().version).toBe(3);
  expect(scenario.documents.watchlists().lists.map((list) => [list.id, list.name, list.symbols])).toEqual([
    ["A", "기본", ["005930"]],
    ["B", "단타", ["086520"]],
    ["C", "스윙", ["005935", "005930"]],
  ]);

  await page.reload();
  await expect.poll(() => groupNames(page)).toEqual(["c1", "c2"]);
  await expect(page.getByText(/하나로 합쳤습니다/)).toHaveCount(0);
  await page.getByRole("button", { name: "배열 1열 1행" }).click();
  await page.getByTestId("watch-array-2x1").click();
  const secondCell = panel(page).locator('[data-watch-cell="1"]');
  await expect(secondCell).toContainText("이 칸에서 볼 목록");
  await expect(secondCell.getByRole("button", { name: /^기본/ })).toBeVisible();
  await expect(secondCell.getByRole("button", { name: /^단타/ })).toBeVisible();
  await expect(secondCell.getByRole("button", { name: /^스윙/ })).toHaveCount(0);
  await expect(secondCell.getByRole("button", { name: "+ 새 목록" })).toBeVisible();
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedWatch(scenario)).toMatchObject({ grid: { cols: 2, rows: 1, slots: ["C"] } });
  expect(savedWatch(scenario)).not.toHaveProperty("list");
});

test("1×1에서는 창 머리에서 목록을 고르고, 2×2에서는 각 칸 머리에서 독립적으로 고른다", async ({ scenario, page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  const lists: Watchlist[] = [
    { id: "L1", name: "반도체", symbols: ["005930"], groups: [{ id: "g1", name: "", symbols: ["005930"] }] },
    { id: "L2", name: "2차전지", symbols: ["086520"], groups: [{ id: "g2", name: "", symbols: ["086520"] }] },
    { id: "L3", name: "바이오", symbols: ["000660"], groups: [{ id: "g3", name: "", symbols: ["000660"] }] },
  ];
  await seed(scenario, lists, 3);
  setWatchGrid(scenario, { cols: 1, rows: 1, slots: ["L1", "L2"] });

  await page.goto("/chart");
  await expect(watchPicker(page, 0)).toHaveAttribute("data-head", "");
  await expect(watchPicker(page, 0)).toContainText("반도체");
  await expect(panel(page).locator("[data-watch-cell-head]")).toHaveCount(0);

  await page.getByTestId("watch-array-btn").click();
  await page.getByTestId("watch-array-2x2").click();
  await expect(panel(page).locator("[data-watch-cell-head]")).toHaveCount(4);
  for (let i = 0; i < 4; i += 1) {
    await expect(panel(page).locator(`[data-watch-cell-head="${i}"] [data-watch-list-picker="${i}"]`)).toBeVisible();
  }
  await watchPicker(page, 0).click();
  await pickerMenu(page).getByRole("menuitemradio", { name: /^바이오/ }).click();
  await expect(watchPicker(page, 0)).toContainText("바이오");
  await expect(watchPicker(page, 1)).toContainText("2차전지");
  await expect(panel(page).locator('[data-watch-cell="0"] li[data-code="000660"]')).toBeVisible();
  await expect(panel(page).locator('[data-watch-cell="1"] li[data-code="086520"]')).toBeVisible();
});

test("다른 칸에 이미 보이는 목록을 고르면 자리 바꿈을 알리고 두 칸을 맞바꾼다", async ({ scenario, page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await seed(scenario, [
    { id: "L1", name: "반도체", symbols: ["005930"], groups: [{ id: "g1", name: "", symbols: ["005930"] }] },
    { id: "L2", name: "2차전지", symbols: ["086520"], groups: [{ id: "g2", name: "", symbols: ["086520"] }] },
  ], 3);
  setWatchGrid(scenario, { cols: 2, rows: 1, slots: ["L1", "L2"] });

  await page.goto("/chart");
  await expect(watchPicker(page, 0)).toContainText("반도체");
  await watchPicker(page, 0).click();
  const other = pickerMenu(page).getByRole("menuitemradio", { name: /^2차전지/ });
  await expect(other).toContainText("칸 2 · 자리 바꿈");
  await other.click();

  await expect(watchPicker(page, 0)).toContainText("2차전지");
  await expect(watchPicker(page, 1)).toContainText("반도체");
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedWatch(scenario)).toMatchObject({ grid: { cols: 2, rows: 1, slots: ["L2", "L1"] } });
});

test("2×2를 1×1로 줄여도 가려진 목록을 고를 수 있고 다시 늘리면 네 칸이 모두 돌아온다", async ({ scenario, page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await seed(scenario, [
    { id: "L1", name: "반도체", symbols: ["005930"], groups: [{ id: "g1", name: "", symbols: ["005930"] }] },
    { id: "L2", name: "2차전지", symbols: ["086520"], groups: [{ id: "g2", name: "", symbols: ["086520"] }] },
    { id: "L3", name: "바이오", symbols: ["000660"], groups: [{ id: "g3", name: "", symbols: ["000660"] }] },
    { id: "L4", name: "플랫폼", symbols: ["035420"], groups: [{ id: "g4", name: "", symbols: ["035420"] }] },
  ], 3);
  setWatchGrid(scenario, { cols: 2, rows: 2, slots: ["L1", "L2", "L3", "L4"] });

  await page.goto("/chart");
  await expect(watchPicker(page, 3)).toContainText("플랫폼");
  await page.getByTestId("watch-array-btn").click();
  await page.getByTestId("watch-array-1x1").click();
  await expect(panel(page).locator("[data-watch-cell-head]")).toHaveCount(0);

  await watchPicker(page, 0).click();
  await expect(pickerMenu(page).getByRole("menuitemradio")).toHaveCount(4);
  for (const name of ["반도체", "2차전지", "바이오", "플랫폼"]) {
    await expect(pickerMenu(page).getByRole("menuitemradio", { name: new RegExp(`^${name}`) })).toBeEnabled();
  }
  await page.keyboard.press("Escape");

  await page.getByTestId("watch-array-btn").click();
  await page.getByTestId("watch-array-2x2").click();
  for (const [index, name] of ["반도체", "2차전지", "바이오", "플랫폼"].entries()) {
    await expect(watchPicker(page, index)).toContainText(name);
  }
});

test("비어 있는 칸에는 안 보이는 목록과 새 목록 버튼이 나오고 누르면 그 칸에 넣는다", async ({ scenario, page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await seed(scenario, [
    { id: "L1", name: "반도체", symbols: ["005930"], groups: [{ id: "g1", name: "", symbols: ["005930"] }] },
    { id: "L2", name: "2차전지", symbols: ["086520"], groups: [{ id: "g2", name: "", symbols: ["086520"] }] },
    { id: "L3", name: "바이오", symbols: ["000660"], groups: [{ id: "g3", name: "", symbols: ["000660"] }] },
  ], 3);
  setWatchGrid(scenario, { cols: 2, rows: 2, slots: ["L1", "L2"] });

  await page.goto("/chart");
  const emptyCell = panel(page).locator('[data-watch-cell="2"]');
  await expect(emptyCell).toContainText("이 칸에서 볼 목록");
  await expect(emptyCell.getByRole("button", { name: /^반도체/ })).toHaveCount(0);
  await expect(emptyCell.getByRole("button", { name: /^2차전지/ })).toHaveCount(0);
  await expect(emptyCell.getByRole("button", { name: "+ 새 목록" })).toBeVisible();
  await emptyCell.getByRole("button", { name: /^바이오/ }).click();

  await expect(watchPicker(page, 2)).toContainText("바이오");
  await expect(emptyCell.locator('li[data-code="000660"]')).toBeVisible();
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedWatch(scenario)).toMatchObject({ grid: { cols: 2, rows: 2, slots: ["L1", "L2", "L3"] } });
});

test("목록 메뉴에서 새 목록 만들기·이름 바꾸기·지우기 및 되돌리기가 되고 마지막 목록은 지울 수 없다", async ({ scenario, page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await seed(scenario, [
    { id: "L1", name: "반도체", symbols: ["005930"], groups: [{ id: "g1", name: "핵심", symbols: ["005930"] }] },
    { id: "L2", name: "2차전지", symbols: ["086520", "005930"], groups: [{ id: "g2", name: "배터리", symbols: ["086520", "005930"] }] },
  ], 3);
  setWatchGrid(scenario, { cols: 2, rows: 1, slots: ["L1", "L2"] });

  await page.goto("/chart");
  await expect(watchPicker(page, 1)).toContainText("2차전지");

  await watchPicker(page, 1).click();
  await pickerMenu(page).getByRole("menuitem", { name: "목록 지우기" }).click();
  await pollSaved(() => scenario.documents.watchlists().lists.map((list) => list.id)).toEqual(["L1"]);
  expect(scenario.documents.watchlists().lists.flatMap((list) => list.symbols)).toEqual(["005930"]);
  await undoLatestToast(page);
  await pollSaved(() => scenario.documents.watchlists().lists.map((list) => [list.id, list.symbols, list.groups.map((g) => g.name)])).toEqual([
    ["L1", ["005930"], ["핵심"]],
    ["L2", ["086520", "005930"], ["배터리"]],
  ]);
  await expect(watchPicker(page, 1)).toContainText("2차전지");

  await watchPicker(page, 0).click();
  await pickerMenu(page).getByRole("menuitem", { name: "새 목록…" }).click();
  const createDialog = page.getByRole("dialog", { name: "새 목록 만들기" });
  await createDialog.getByRole("textbox", { name: "목록 이름" }).fill("신규");
  await createDialog.getByRole("button", { name: "만들기" }).click();
  await expect(watchPicker(page, 0)).toContainText("신규");

  await watchPicker(page, 0).click();
  await pickerMenu(page).getByRole("menuitem", { name: "이름 바꾸기…" }).click();
  const renameDialog = page.getByRole("dialog", { name: "목록 이름 바꾸기" });
  await renameDialog.getByRole("textbox", { name: "목록 이름" }).fill("주도주");
  await renameDialog.getByRole("button", { name: "저장" }).click();
  await expect(watchPicker(page, 0)).toContainText("주도주");

  await watchPicker(page, 0).click();
  await pickerMenu(page).getByRole("menuitem", { name: "목록 지우기" }).click();
  await watchPicker(page, 1).click();
  await pickerMenu(page).getByRole("menuitem", { name: "목록 지우기" }).click();
  await pollSaved(() => scenario.documents.watchlists().lists.map((list) => list.id)).toEqual(["L1"]);

  await watchPicker(page, 0).click();
  await pickerMenu(page).getByRole("menuitemradio", { name: /^반도체/ }).click();
  await watchPicker(page, 0).click();
  await expect(pickerMenu(page).getByRole("menuitem", { name: /^목록 지우기/ })).toBeDisabled();
});

test("차트 우클릭 관심종목에 넣기 피커는 목록 이름만 보이고 메모 묶음은 보이지 않는다", async ({ scenario, page }) => {
  await seed(scenario, [
    { id: "L1", name: "반도체", symbols: ["000660"], groups: [{ id: "g1", name: "HBM", symbols: ["000660"] }] },
    { id: "L2", name: "2차전지", symbols: ["086520"], groups: [{ id: "g2", name: "양극재", symbols: ["086520"] }] },
  ], 3);

  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const box = (await cell(page).boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.45, { button: "right" });
  await page.getByRole("menu", { name: "드로잉 메뉴", exact: true }).getByRole("menuitem", { name: /관심종목에 넣기/ }).click();

  const picker = page.getByRole("menu", { name: /관심종목에 넣기$/ });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("menuitemcheckbox")).toHaveCount(2);
  await expect(picker.getByRole("menuitemcheckbox", { name: /^반도체/ })).toBeVisible();
  await expect(picker.getByRole("menuitemcheckbox", { name: /^2차전지/ })).toBeVisible();
  await expect(picker.getByText("HBM")).toHaveCount(0);
  await expect(picker.getByText("양극재")).toHaveCount(0);
});

test("켠 열은 새로고침 뒤에도 그대로다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "L0", name: "기본", symbols: ["005930"] }]);
  await page.goto("/chart");
  const dialog = await openColumns(page);
  const uiSaved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/ui-state") && r.ok());
  await dialog.getByRole("switch", { name: "프로그램" }).click();
  await uiSaved;
  await page.reload();
  await panel(page).evaluate((el) => { el.style.flex = "none"; el.style.width = "520px"; });
  await expect(panel(page).locator("[data-list-head] > span")).toHaveText(["", "종목", "", "프로그램", "현재가"]);
});

test("값 열을 켰다 꺼도 패널의 기본 폭을 유지하고 종목 이름이 보인다", async ({ scenario, page }) => {
  await seed(scenario, [{ id: "L0", name: "기본", symbols: ["005930"] }]);
  await page.goto("/chart?symbol=005930");
  const stock = panel(page).locator('li[data-code="005930"]');
  await expect(stock).toContainText("삼성전자");
  const before = (await panel(page).boundingBox())!.width;

  const program = (await openColumns(page)).getByRole("switch", { name: "프로그램" });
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
  await page.goto("/chart?symbol=005930");
  await panel(page).evaluate((el) => { el.style.flex = "none"; el.style.width = "560px"; });

  await page.getByRole("button", { name: "관심종목 열 설정" }).click();
  const dialog = page.getByRole("dialog", { name: "관심종목 열 설정" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("switch", { name: "고래" }).click();
  const uiSaved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/api/ui-state") && r.ok());
  await dialog.getByRole("switch", { name: "프로그램" }).click();
  await expect(panel(page).locator("[data-list-head] > span")).toHaveText(["", "종목", "", "프로그램", "고래", "현재가"]);
  const stock = panel(page).locator('li[data-code="005930"]');
  await expect(stock.locator('[data-cell="program"]')).toHaveText("+3.5억");
  await expect(stock.locator('[data-cell="whale"]')).toHaveText("−1.2억");

  await page.keyboard.press("Escape");
  await uiSaved;
});
