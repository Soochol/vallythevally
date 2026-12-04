import type { Page } from "@playwright/test";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, SEARCH_BUTTON_TITLE, test } from "./harness";

test.use({ clockStart: "20261109103000" });

const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });

async function openCommand(page: Page, query: string) {
  await topbar(page).getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색", exact: true });
  const input = dialog.getByRole("combobox", { name: "종목 검색" });
  await input.fill(query);
  return { dialog, input };
}

async function selectSymbol(page: Page, code: string) {
  const { dialog } = await openCommand(page, code);
  await dialog.getByRole("option").filter({ hasText: code }).first().click();
}

test("명령 팔레트에서 투자자로 일별 투자자 창을 열고 연동 색 A 차트 종목을 따른다", async ({ page, scenario }) => {
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: base.windows.map((w) => (w.kind === "chart" ? { ...w, link: "a", symbol: "005930" } : w)),
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const { dialog } = await openCommand(page, "> 투자자");
  await dialog.getByRole("option", { name: /일별 투자자 창 더하기/ }).click();

  const win = page.getByTestId("investors-window");
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-symbol", "005930");
  await expect(win.getByTestId("market-symbol-name")).toContainText("삼성전자");

  await selectSymbol(page, "000660");
  await expect(win).toHaveAttribute("data-symbol", "000660");
  await expect(win.getByTestId("market-symbol-name")).toContainText("SK하이닉스");
});

test("연동 종목이 없으면 미연동 안내, 지수를 따르면 지수 안내를 보인다", async ({ page, scenario }) => {
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: [
      ...base.windows.map((w) => (w.kind === "chart" ? { ...w, link: null, symbol: "IDX:001" } : w)),
      { id: "investors", link: null, kind: "investors" },
    ],
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const win = page.getByTestId("investors-window");
  await expect(win).toBeVisible();
  await expect(win.getByTestId("investors-index-empty")).toContainText("지수에는 투자자별 자료가 없습니다");

  const linkedLayout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...linkedLayout,
    revision: linkedLayout.revision + 1,
    windows: linkedLayout.windows.map((w) => (w.kind === "investors" ? { ...w, link: "b" } : w)),
  });

  await page.reload();
  await expect(win).toBeVisible();
  await expect(win.getByTestId("unlinked-empty-state")).toContainText("연동된 종목이 없습니다");
});

test("보기 설정을 바꾸면 레이아웃에 저장되고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  const base = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = base.windows.find((w) => w.kind === "chart");
  if (!chart || chart.kind !== "chart") throw new Error("기본 차트 창이 없습니다");
  scenario.documents.saveLayout({
    ...base,
    revision: base.revision + 1,
    windows: [
      { ...chart, link: "a", symbol: "005930" },
      { id: "investors", link: "a", kind: "investors" },
    ],
  });

  await page.goto("/");
  const win = page.getByTestId("investors-window");
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-unit", "eok");
  await expect(win).toHaveAttribute("data-preset", "auto");
  await expect(win).toHaveAttribute("data-period", "d20");

  await win.locator('[data-investor-unit="shares"]').click();
  await win.locator('[data-investor-preset="major"]').click();
  await win.locator('[data-investor-period="d60"]').click();

  await pollSaved(() => {
    const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "investors");
    return saved?.kind === "investors" ? saved.view : undefined;
  }).toEqual({ unit: "shares", preset: "major", period: "d60" });

  await page.reload();
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-unit", "shares");
  await expect(win).toHaveAttribute("data-preset", "major");
  await expect(win).toHaveAttribute("data-period", "d60");

  await win.locator('[data-investor-unit="eok"]').click();
  await win.locator('[data-investor-preset="auto"]').click();
  await win.locator('[data-investor-period="d20"]').click();

  await pollSaved(() => {
    const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find((w) => w.kind === "investors");
    return saved?.kind === "investors" ? ("view" in saved ? saved.view : null) : undefined;
  }).toBeNull();
});
