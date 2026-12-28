import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { activateWindowById, DEFAULT_LAYOUT_ID, expect, type Scenario, test } from "./harness";
import { ALL_DENSITIES, applyDensity, sizeWindow } from "./window-probes";

const MIN_WIDTH = 300;
const WIDE_WIDTH = 480;

const THEMES = [
  { code: "319", name: "조선기자재와 해양플랜트 관련 아주 긴 이름의 테마", stockCount: 345, changeRate: 3.21, periodReturn: 8.0, rising: 120, falling: 180, leaders: ["042660"] },
  { code: "320", name: "반도체 장비", stockCount: 12, changeRate: 5.42, periodReturn: 9.0, rising: 11, falling: 1, leaders: [] },
  { code: "321", name: "2차전지", stockCount: 18, changeRate: -1.87, periodReturn: -2.0, rising: 4, falling: 14, leaders: [] },
];

const MEMBERS = [
  { symbol: "010140", name: "삼성중공업", price: 12_000, changeRate: 5.5, periodReturn: 6.0, volume: 1_200_000, limit: "none" },
  { symbol: "042660", name: "한화오션과 아주 긴 이름의 종목 이름", price: 1_042_000, changeRate: 2.1, periodReturn: 4.0, volume: 123_456_789, limit: "none" },
  { symbol: "009540", name: "HD한국조선해양", price: 42_000, changeRate: -0.64, periodReturn: 1.0, volume: 81_000, limit: "none" },
];

async function openThemes(page: Page, scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [...layout.windows, { id: "themes", link: null, kind: "themes" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.on("/api/kiwoom-themes", () => ({
    status: 200,
    body: { periodDays: 1, fetchedAt: 1_764_200_000, themes: THEMES, pages: 1, complete: true, skipped: 0 },
  }));
  scenario.on("/api/kiwoom-themes/319", () => ({
    status: 200,
    body: { code: "319", periodDays: 1, fetchedAt: 1_764_200_000, members: MEMBERS },
  }));
  await page.goto("/chart");
  await activateWindowById(page, "themes");
  const win = page.getByTestId("themes-window");
  await expect(win.getByTestId("theme-row-319")).toBeVisible();
  return win;
}

const layoutProblems = (win: Locator) =>
  win.evaluate((root) => {
    const problems: string[] = [];
    const hits = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const rootRect = root.getBoundingClientRect();
    const bar = root.querySelector<HTMLElement>(".thm-bar")!;
    if (bar.scrollWidth > bar.clientWidth + 1) problems.push(`도구 줄 잘림 ${bar.scrollWidth}/${bar.clientWidth}`);
    const barItems = [...bar.querySelectorAll<HTMLElement>(":scope > :not(.win-toolbar-trailing), :scope > .win-toolbar-trailing > *")].filter((item) => item.getBoundingClientRect().width > 0);
    barItems.forEach((item, index) => {
      const rect = item.getBoundingClientRect();
      if (rect.right > rootRect.right + 1 || rect.left < rootRect.left - 1) problems.push(`도구 줄 창 밖 ${item.className}`);
      for (const other of barItems.slice(index + 1)) if (hits(rect, other.getBoundingClientRect())) problems.push(`도구 줄 겹침 ${item.className} / ${other.className}`);
    });
    for (const row of root.querySelectorAll<HTMLElement>(".thm-row, .thm-colhead")) {
      const cells = [...row.children].filter((cell) => (cell as HTMLElement).getBoundingClientRect().width > 0) as HTMLElement[];
      if (row.scrollWidth > row.clientWidth + 1) problems.push(`${row.className} 가로로 잘림`);
      cells.forEach((cell, index) => {
        for (const other of cells.slice(index + 1)) if (hits(cell.getBoundingClientRect(), other.getBoundingClientRect())) problems.push(`${row.className} 칸 겹침 ${cell.className} / ${other.className}`);
      });
    }
    for (const member of root.querySelectorAll<HTMLElement>(".thm-member")) {
      const tag = member.querySelector<HTMLElement>(".thm-leader");
      const parts = [...member.querySelectorAll<HTMLElement>(".thm-name, .thm-leader")];
      const cells = [...member.children] as HTMLElement[];
      cells.forEach((cell, index) => {
        if (cell.getBoundingClientRect().width === 0) return;
        for (const other of cells.slice(index + 1)) {
          if (other.getBoundingClientRect().width > 0 && hits(cell.getBoundingClientRect(), other.getBoundingClientRect())) problems.push(`${member.dataset.testid} 칸 겹침 ${cell.className} / ${other.className}`);
        }
      });
      if (tag !== null) {
        const name = member.querySelector<HTMLElement>(".thm-name")!;
        if (hits(tag.getBoundingClientRect(), name.getBoundingClientRect())) problems.push(`${member.dataset.testid} 주도 표지가 이름과 겹침`);
        for (const sibling of cells.slice(1)) {
          if (sibling.getBoundingClientRect().width > 0 && hits(tag.getBoundingClientRect(), sibling.getBoundingClientRect())) problems.push(`${member.dataset.testid} 주도 표지가 ${sibling.className}와 겹침`);
        }
        if (tag.getBoundingClientRect().right > member.getBoundingClientRect().right + 0.5) problems.push(`${member.dataset.testid} 주도 표지가 줄 밖`);
      }
      for (const part of parts) if (part.getBoundingClientRect().right > member.getBoundingClientRect().right + 0.5) problems.push(`${member.dataset.testid} ${part.className} 줄 밖`);
    }
    return problems;
  });

test("테마 도구 줄은 공용 고르기와 받는 상태를 쓰고, 열 이름 줄에 테마 수·등락률·오른 종목이 있다", async ({ page, scenario }) => {
  const win = await openThemes(page, scenario);
  await sizeWindow(win, WIDE_WIDTH);
  expect((await win.locator(".thm-bar").boundingBox())!.height).toBe(32);
  await expect(win.locator(".thm-bar .ui-seg[data-variant=plain]")).toHaveCount(1);
  await expect(win.locator(".thm-bar .ui-seg-item")).toHaveText(["등락률순", "상승비율순", "종목수순"]);
  await expect(page.getByTestId("themes-live-status")).toBeVisible();
  const head = win.locator(".thm-colhead");
  await expect(head).toHaveClass(/ui-colhead/);
  await expect(head).toContainText("테마 3개");
  await expect(head).toContainText("등락률");
  await expect(head).toContainText("오른 종목");
});

test("테마 줄 사이에는 구분선이 없고, 상승 비율(%)은 줄에 올리면 말풍선으로 보인다", async ({ page, scenario }) => {
  const win = await openThemes(page, scenario);
  await sizeWindow(win, WIDE_WIDTH);
  const look = await win.evaluate((root) => {
    const lines = [...root.querySelectorAll<HTMLElement>(".thm-group, .thm-row, .thm-members")].map((el) => {
      const css = getComputedStyle(el);
      return css.borderTopWidth + css.borderBottomWidth + css.boxShadow;
    });
    return { lines, ratioTexts: [...root.querySelectorAll<HTMLElement>(".thm-row")].map((row) => row.querySelector(".thm-ratio")!.textContent) };
  });
  expect(look.lines.every((line) => line === "0px0pxnone")).toBe(true);
  expect(look.ratioTexts).toEqual(["11/12", "120/345", "4/18"]);
  const row = win.getByTestId("theme-row-320");
  await expect(row).toHaveAttribute("title", "상승 11 / 전체 12 (92%)");
  await expect(row).not.toContainText("%)");
  await expect(row).not.toContainText("92%");
  await expect(win.getByTestId("theme-row-321").locator(".thm-bar-up")).toHaveCSS("width", /^\d/);
  expect(await win.locator(".thm-bar-down").count()).toBe(0);
});

test("펼친 테마의 종목은 이름·주도 표지·현재가·등락률·거래량이 겹치지 않고 순번은 없다", async ({ page, scenario }) => {
  const win = await openThemes(page, scenario);
  await sizeWindow(win, WIDE_WIDTH);
  await win.getByTestId("theme-row-319").click();
  await expect(win.getByTestId("theme-member-042660")).toBeVisible();
  await expect(win.getByTestId("theme-member-042660").locator(".win-tag")).toHaveText("주도");
  await expect(win.getByTestId("theme-member-010140").locator(".win-tag")).toHaveCount(0);
  await expect(win.getByTestId("theme-member-010140")).not.toContainText(/^\s*1/);
  expect(await win.getByTestId("theme-row-319").evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  expect(await layoutProblems(win)).toEqual([]);
});

test("테마 창은 최소 너비와 모든 밀도에서 도구 줄·열 이름·줄·펼친 종목이 겹치거나 잘리지 않는다", async ({ page, scenario }) => {
  const win = await openThemes(page, scenario);
  await win.getByTestId("theme-row-319").click();
  await expect(win.getByTestId("theme-member-042660")).toBeVisible();
  for (const width of [MIN_WIDTH, WIDE_WIDTH]) {
    await sizeWindow(win, width);
    for (const density of ALL_DENSITIES) {
      await applyDensity(page, density);
      expect(await layoutProblems(win), `${density} ${width}px`).toEqual([]);
      expect((await win.locator(".thm-bar").boundingBox())!.height, `${density} 도구 줄`).toBe(32);
    }
  }
});

test("구성 종목을 우클릭하거나 Shift+F10을 누르면 종목 이름이 있는 메뉴가 열린다", async ({ page, scenario }) => {
  const win = await openThemes(page, scenario);
  await win.getByTestId("theme-row-319").click();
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
