import { undoLatestToast } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import { HEATMAP_TABLE, seedHeatmapThemes, type HeatmapTable } from "./fixtures/heatmap-data";
import { expectChosen, openTheme, themeItem } from "./fixtures/heatmap-view";
import { expect, pollSaved, test, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const listGroup = (page: Page, name: string) => main(page).getByRole("region", { name: `${name} 목록` });
const table = (): HeatmapTable => structuredClone(HEATMAP_TABLE);
const stored = (scenario: Scenario) => scenario.documents.heatmapThemes();
const storedShape = (scenario: Scenario) => stored(scenario).themes.map((theme) => [theme.name, theme.symbols]);
const groupNames = (page: Page) => main(page).locator(".hm-group h2").allTextContents();
const groupOf = (page: Page, name: string) => main(page).getByRole("region", { name: `${name} 지도` });
const dragTheme = (page: Page, name: string, target: string, x: number) => groupOf(page, name).locator("h2").dragTo(groupOf(page, target), { targetPosition: { x, y: 60 } });
const rowCodes = (page: Page, themeName: string) => listGroup(page, themeName).locator(".hm-list-row").evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.code));

test("테마 머리를 왼쪽·오른쪽 절반에 끌어 놓으면 앞·뒤로 옮겨지고 내 순서로 저장된다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?map=themes&order=rate");
  await expect.poll(() => groupNames(page)).toEqual(["지주", "반도체"]);
  await dragTheme(page, "반도체", "지주", 10);
  await expect(page).toHaveURL(/[?&]order=custom(&|$)/);
  await expect.poll(() => groupNames(page)).toEqual(["반도체", "지주"]);
  await pollSaved(() => storedShape(scenario).map(([name]) => name)).toEqual(["반도체", "지주"]);

  const holdingBox = (await groupOf(page, "지주").boundingBox())!;
  await dragTheme(page, "반도체", "지주", holdingBox.width - 10);
  await expect.poll(() => groupNames(page)).toEqual(["지주", "반도체"]);
  await pollSaved(() => storedShape(scenario).map(([name]) => name)).toEqual(["지주", "반도체"]);
});

test("그룹 순서를 바꾼 저장이 내 순서 보드보다 먼저 끝나도 이전 순서로 돌아가지 않는다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  let releaseCustomBoard: () => void = () => {};
  const customBoardGate = new Promise<void>((resolve) => { releaseCustomBoard = resolve; });
  await page.route((url) => url.pathname === "/api/heatmap/board" && url.searchParams.get("order") === "custom", async (route) => {
    await customBoardGate;
    await route.fallback();
  });
  await page.goto("/heatmap?map=themes&order=rate");
  await expect.poll(() => groupNames(page)).toEqual(["지주", "반도체"]);
  await dragTheme(page, "반도체", "지주", 10);
  await expect.poll(() => groupNames(page)).toEqual(["반도체", "지주"]);
  await pollSaved(() => storedShape(scenario).map(([name]) => name)).toEqual(["반도체", "지주"]);
  await expect(page.getByRole("status", { name: "자료 신선도" }).getByRole("status").filter({ hasText: "자동 저장됨" })).toBeVisible();
  expect(await groupNames(page)).toEqual(["반도체", "지주"]);

  releaseCustomBoard();
  await page.waitForResponse((response) => response.url().includes("/api/heatmap/board") && response.url().includes("order=custom"));
  await expect.poll(() => groupNames(page)).toEqual(["반도체", "지주"]);
});

test("종목을 같은 그룹 안에서 끌어 순서를 바꾸면 내 순서로 자동 전환되고 컨텍스트 메뉴 빼기 뒤 되돌리기로 복원된다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table(), { revision: 100, themes: [{ id: "chips", name: "반도체", symbols: ["005930", "000660", "028260"] }] });
  await page.goto("/heatmap?sort=rate");
  const rowOf = (code: string) => listGroup(page, "반도체").locator(`.hm-list-row[data-code="${code}"]`);
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["028260", "005930", "000660"]);

  await rowOf("000660").dragTo(rowOf("028260"), { targetPosition: { x: 40, y: 2 } });
  await expect(page).toHaveURL(/[?&]sort=custom(&|$)/);
  await expectChosen(page, "종목 정렬", "내 순서");
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["000660", "028260", "005930"]);
  await pollSaved(() => storedShape(scenario)).toEqual([["반도체", ["000660", "028260", "005930"]]]);

  await rowOf("028260").hover();
  await expect(rowOf("028260").locator(".hm-list-rm")).toHaveCount(0);
  await expect(rowOf("028260").getByRole("button", { name: /빼기/ })).toHaveCount(0);

  await rowOf("028260").click({ button: "right" });
  await page.getByRole("menu", { name: "삼성물산 칸 동작" }).getByRole("menuitem", { name: "이 테마에서 빼기" }).click();
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["000660", "005930"]);
  await pollSaved(() => storedShape(scenario)).toEqual([["반도체", ["000660", "005930"]]]);

  await undoLatestToast(page);
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["000660", "028260", "005930"]);
  await pollSaved(() => storedShape(scenario)).toEqual([["반도체", ["000660", "028260", "005930"]]]);
});

test("종목을 지도의 테마로 끌면 이동하고 Ctrl+드래그하면 복제된다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?sort=custom");
  await openTheme(page, "반도체");
  const rowIn = (themeName: string, code: string) => listGroup(page, themeName).locator(`.hm-list-row[data-code="${code}"]`);

  await rowIn("반도체", "000660").dragTo(themeItem(page, "지주"));
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["005930"]);
  await pollSaved(() => storedShape(scenario)).toEqual([["반도체", ["005930"]], ["지주", ["028260", "086520", "000660"]]]);

  await page.keyboard.down("Control");
  await rowIn("반도체", "005930").dragTo(themeItem(page, "지주"));
  await page.keyboard.up("Control");
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["005930"]);
  await openTheme(page, "지주");
  await expect.poll(() => rowCodes(page, "지주")).toEqual(["028260", "086520", "000660", "005930"]);
  await pollSaved(() => storedShape(scenario)).toEqual([["반도체", ["005930"]], ["지주", ["028260", "086520", "000660", "005930"]]]);
});
