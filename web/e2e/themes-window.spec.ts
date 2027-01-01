import type { Locator, Page } from "@playwright/test";
import type { HeatmapBoardMember } from "../src/api/generated/HeatmapBoardMember";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { boardTheme, themeBoardOf } from "./fixtures/heatmap-data";
import { activateWindowById, DEFAULT_LAYOUT_ID, expect, type Scenario, test } from "./harness";
import { ALL_DENSITIES, applyDensity, sizeWindow } from "./window-probes";

const MIN_WIDTH = 254;
const WIDE_WIDTH = 480;

const SHIPS: readonly HeatmapBoardMember[] = [
  { symbol: "009540", name: "HD한국조선해양", price: 42_000, changeRate: -0.64, tradedMillionWon: 81_000 },
  { symbol: "042660", name: "한화오션과 아주 긴 이름의 종목 이름", price: 1_042_000, changeRate: 2.1, tradedMillionWon: 1_234_567 },
  { symbol: "010140", name: "삼성중공업", price: 12_000, changeRate: 5.5, tradedMillionWon: 12_000 },
];
const CHIPS: readonly HeatmapBoardMember[] = [
  { symbol: "000660", name: "SK하이닉스", price: 200_000, changeRate: -3.2, tradedMillionWon: 90_000 },
  { symbol: "005930", name: "삼성전자", price: 70_000, changeRate: -1.1, tradedMillionWon: 20_000 },
];
const BOARD = themeBoardOf([
  boardTheme("chips", "반도체", -2.82, CHIPS),
  boardTheme("ships", "조선기자재와 해양플랜트 관련 아주 긴 이름의 테마", 1.96, SHIPS),
  boardTheme("parts", "부품", 4.1, [SHIPS[2]!]),
]);

const themeRows = (win: Locator) => win.locator(".thm-row");

async function openThemes(page: Page, scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [...layout.windows, { id: "themes", link: null, kind: "themes" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.on((url) => url.pathname === "/api/watch/day", () => ({
    body: { date: "2026-11-09", cellMinutes: 5, lines: ["009540", "042660", "010140", "000660", "005930"].map((symbol) => ({ symbol, startMinute: 540, rates: [0, 1, 2, 1] })) },
  }));
  await page.goto("/chart");
  await activateWindowById(page, "themes");
  const win = page.getByTestId("themes-window");
  await expect(win.getByTestId("theme-row-ships")).toBeVisible();
  return win;
}

const serveBoard = (scenario: Scenario) => scenario.on("/api/heatmap/board", () => ({ body: BOARD }));

const layoutProblems = (win: Locator) =>
  win.evaluate((root) => {
    const problems: string[] = [];
    const bounds = root.getBoundingClientRect();
    const bar = root.querySelector<HTMLElement>(".thm-bar")!;
    if (bar.scrollWidth > bar.clientWidth + 1) problems.push(`도구 줄 잘림 ${bar.scrollWidth}/${bar.clientWidth}`);
    for (const row of root.querySelectorAll<HTMLElement>(".thm-row, .thm-member")) {
      const name = row.dataset.testid;
      const cells = [...row.children].map((cell) => cell.getBoundingClientRect());
      if (row.scrollWidth > row.clientWidth + 1) problems.push(`${name} 가로로 잘림`);
      cells.forEach((cell, index) => {
        if (cell.right > bounds.right + 0.5) problems.push(`${name} 창 밖`);
        const next = cells[index + 1];
        if (next !== undefined && cell.right > next.left + 0.5) problems.push(`${name} ${index}번째 칸이 다음 칸과 겹침`);
      });
      const figures = row.querySelector<HTMLElement>(".thm-figures")!;
      if (figures.scrollWidth > figures.clientWidth + 1) problems.push(`${name} 숫자 잘림`);
      const price = row.matches(".thm-member") ? row.querySelector<HTMLElement>(".thm-words small") : null;
      if (price !== null && price.scrollWidth > price.clientWidth) problems.push(`${name} 현재가 잘림`);
    }
    return problems;
  });

test("테마 줄은 앞장선 종목·오늘의 선·등락률·거래대금을 보이고, 등락률순과 거래대금순으로 세운다", async ({ page, scenario }, info) => {
  serveBoard(scenario);
  const win = await openThemes(page, scenario);
  await sizeWindow(win, WIDE_WIDTH);
  await expect(win.locator(".thm-bar .ui-seg-item")).toHaveText(["등락률순", "거래대금순"]);
  await expect(themeRows(win).locator("b")).toHaveText(["부품", /^조선기자재/, "반도체"]);
  await expect(win.getByTestId("theme-row-ships").locator(".thm-words small")).toHaveText("삼성중공업 · 한화오션과 아주 긴 이름의 종목 이름 · HD한국조선해양");
  await expect(win.getByTestId("theme-row-chips").locator(".thm-words small")).toHaveText("SK하이닉스 · 삼성전자");
  await expect(win.getByTestId("theme-row-chips").locator(".thm-figures")).toHaveText("−2.82%1,100억");
  await expect(themeRows(win).locator(".thm-day-stroke")).toHaveCount(3);
  await info.attach("themes", { body: await win.screenshot(), contentType: "image/png" });
  await win.getByRole("group", { name: "테마 정렬" }).getByRole("button", { name: "거래대금순" }).click();
  await expect(themeRows(win).locator("b")).toHaveText([/^조선기자재/, "반도체", "부품"]);
});

test("테마를 누르면 종목이 등락률 순서로 펼쳐지고, 다시 누르면 접힌다", async ({ page, scenario }, info) => {
  serveBoard(scenario);
  const win = await openThemes(page, scenario);
  await sizeWindow(win, WIDE_WIDTH);
  const ships = win.getByTestId("theme-row-ships");
  await ships.click();
  await expect(win.locator(".thm-member b")).toHaveText(["삼성중공업", /^한화오션/, "HD한국조선해양"]);
  await expect(win.getByTestId("theme-member-010140").locator(".thm-words small")).toHaveText("12,000");
  await expect(win.getByTestId("theme-member-010140").locator(".thm-figures")).toHaveText("+5.50%120억");
  await expect(win.locator(".thm-member .thm-day-stroke")).toHaveCount(3);
  await info.attach("members", { body: await win.screenshot(), contentType: "image/png" });
  await ships.click();
  await expect(win.locator(".thm-member")).toHaveCount(0);
});

test("테마 창은 최소 너비와 모든 밀도에서 도구 줄·테마 줄·펼친 종목이 겹치거나 잘리지 않는다", async ({ page, scenario }, info) => {
  serveBoard(scenario);
  const win = await openThemes(page, scenario);
  await win.getByTestId("theme-row-ships").click();
  await expect(win.getByTestId("theme-member-042660")).toBeVisible();
  for (const width of [MIN_WIDTH, 290, WIDE_WIDTH]) {
    await sizeWindow(win, width);
    await info.attach(`${width}px`, { body: await win.screenshot(), contentType: "image/png" });
    for (const density of ALL_DENSITIES) {
      await applyDensity(page, density);
      expect(await layoutProblems(win), `${density} ${width}px`).toEqual([]);
      expect((await win.locator(".thm-bar").boundingBox())!.height, `${density} 도구 줄`).toBe(32);
    }
  }
});

test("갱신에 실패하면 보이던 테마를 남기고 알린다", async ({ page, scenario }) => {
  let calls = 0;
  scenario.on("/api/heatmap/board", () => {
    calls += 1;
    return calls === 1 ? { body: BOARD } : { status: 500, body: { error: { code: "internal", message: "일시 오류", reason: null, retryAt: null, manualActionRequired: false } } };
  });
  await page.clock.install({ time: scenario.now });
  const win = await openThemes(page, scenario);
  await page.clock.fastForward(31_000);
  await expect.poll(async () => {
    await page.clock.fastForward(5_000);
    return win.getByTestId("themes-stale").count();
  }).toBe(1);
  await expect(win.getByTestId("theme-row-ships")).toBeVisible();
});

test("히트맵에 테마가 없으면 어디서 만드는지 알린다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows: [...layout.windows, { id: "themes", link: null, kind: "themes" }], placement: {}, revision: layout.revision + 1 });
  scenario.on("/api/heatmap/board", () => ({ body: themeBoardOf([]) }));
  await page.goto("/chart");
  await activateWindowById(page, "themes");
  await expect(page.getByTestId("themes-window")).toContainText("히트맵에 테마를 만들면 여기에 보입니다");
});

test("구성 종목을 우클릭하거나 Shift+F10을 누르면 종목 이름이 있는 메뉴가 열린다", async ({ page, scenario }) => {
  serveBoard(scenario);
  const win = await openThemes(page, scenario);
  await win.getByTestId("theme-row-ships").click();
  const member = win.getByTestId("theme-member-010140");
  await member.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "삼성중공업 행 동작" });
  await expect(menu.locator(".pop-frame-title")).toContainText("삼성중공업");
  await expect(menu.getByRole("menuitem")).toHaveText([/^관심종목에 넣기/, /^코드 복사/]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await member.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(member).toBeFocused();
});
