import type { Locator, Page } from "@playwright/test";
import { readyStatus, screenerScenario } from "./fixtures/screener";
import { cell, chartOf, expect, type Scenario, test } from "./harness";
import { expectInputsReadable, PHONE, PHONE_LANDSCAPE } from "./phone";

async function seedWatchlist(scenario: Scenario) {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: ["005930", "000660", "035420"] } : list)),
  });
}

async function dragDown(page: Page, target: Locator, distance: number, steps = 8) {
  const box = await target.boundingBox();
  if (!box) throw new Error("Drag target has no bounding box");
  const startX = Math.round(box.x + box.width / 2);
  const startY = Math.round(box.y + box.height / 2);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (let step = 1; step <= steps; step += 1) {
    const y = startY + (distance * step) / steps;
    await page.mouse.move(startX, y);
  }
  await page.mouse.up();
}

test.describe("휴대폰 세로 시트와 키보드", () => {
  test.use(PHONE);

  test("검색 시트가 --kb-inset 291px일 때 입력칸과 첫 결과 행을 키보드 위에 유지한다", async ({ page, scenario }) => {
    await seedWatchlist(scenario);
    await page.goto("/");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "검색" }).click();

    const dialog = page.getByRole("dialog", { name: "종목 검색" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("[role='option']").first()).toBeVisible();

    await page.evaluate(() => {
      document.documentElement.style.setProperty("--kb-inset", "291px");
      document.documentElement.dataset.kbOpen = "";
    });

    const visibleLimit = 844 - 291;
    const metrics = await dialog.evaluate((el) => {
      const dialogRect = el.getBoundingClientRect();
      const inputRect = el.querySelector("input")!.getBoundingClientRect();
      const firstRowRect = el.querySelector("[role='option']")!.getBoundingClientRect();
      return {
        dialogTop: Math.round(dialogRect.top),
        dialogBottom: Math.round(dialogRect.bottom),
        inputHeight: Math.round(inputRect.height),
        inputBottom: Math.round(inputRect.bottom),
        firstRowBottom: Math.round(firstRowRect.bottom),
      };
    });

    expect(metrics.dialogTop).toBeLessThanOrEqual(16);
    expect(metrics.dialogBottom).toBeLessThanOrEqual(visibleLimit + 1);
    expect(metrics.inputHeight).toBeGreaterThanOrEqual(44);
    expect(metrics.inputBottom).toBeLessThanOrEqual(visibleLimit);
    expect(metrics.firstRowBottom).toBeLessThanOrEqual(visibleLimit);
    await expectInputsReadable(page);
  });

  test("시트 손잡이를 30px 끌면 남고 120px 끌면 닫힌다", async ({ page }) => {
    await page.goto("/");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await page.getByRole("button", { name: "시스템 설정" }).click();

    const dialog = page.getByRole("dialog", { name: "시스템 설정" });
    await expect(dialog).toBeVisible();
    const handle = dialog.locator("[data-sheet-handle]");
    await expect(handle).toBeVisible();
    const handleBox = await handle.boundingBox();
    expect(handleBox!.height).toBeGreaterThanOrEqual(24);

    await dragDown(page, handle, 30, 10);
    await expect(dialog).toBeVisible();

    await dragDown(page, handle, 120, 10);
    await expect(dialog).toBeHidden();
  });

  test("본문 스크롤이 맨 위가 아닐 때 본문 끌기는 시트를 닫지 않는다", async ({ page, scenario }) => {
    await seedWatchlist(scenario);
    await page.goto("/");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "검색" }).click();

    const dialog = page.getByRole("dialog", { name: "종목 검색" });
    await expect(dialog).toBeVisible();
    const list = dialog.getByRole("listbox");
    await expect(list.locator("[role='option']").first()).toBeVisible();

    const scrolled = await list.evaluate((el) => {
      const filler = document.createElement("li");
      filler.setAttribute("role", "presentation");
      filler.style.height = "1200px";
      el.appendChild(filler);
      el.scrollTop = 120;
      return el.scrollTop;
    });
    expect(scrolled).toBeGreaterThan(0);

    await dragDown(page, list, 120, 10);
    await expect(dialog).toBeVisible();
  });

  test("중첩 시트에서 안쪽 시트 손잡이를 끌면 안쪽 시트만 닫힌다", async ({ page, scenario }) => {
    screenerScenario(scenario, { status: readyStatus() });
    const existing = scenario.documents.screens();
    scenario.documents.saveScreens({
      revision: existing.revision + 1,
      screens: [
        {
          id: "scr-nested-test",
          name: "중첩 확인용",
          markets: ["kospi"],
          exclude: [],
          conditions: [{ kind: "new_high", period: "D", recentBars: 20, field: "high", n: 60 }],
        },
      ],
    });
    await page.goto("/");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "스크리너" }).click();
    await page.locator("aside[aria-label='스크리너']").getByRole("button", { name: "편집", exact: true }).click();

    const screenDialog = page.getByRole("dialog", { name: "조건식 편집" });
    await expect(screenDialog).toBeVisible();
    await screenDialog.getByRole("button", { name: "삭제", exact: true }).click();

    const nestedBackdrop = page.locator(".ui-dialog-backdrop[data-nested]");
    await expect(nestedBackdrop).toBeVisible();
    const innerDialog = nestedBackdrop.locator("[role='dialog']");
    const innerHandle = innerDialog.locator("[data-sheet-handle]");
    await expect(innerHandle).toBeVisible();

    await dragDown(page, innerHandle, 120, 10);
    await expect(nestedBackdrop).toBeHidden();
    await expect(screenDialog).toBeVisible();
  });

  test("휴대폰 입력 요소들의 계산된 글자 크기가 16px 이상이다", async ({ page, scenario }) => {
    screenerScenario(scenario, { status: readyStatus() });
    const existing = scenario.documents.screens();
    scenario.documents.saveScreens({
      revision: existing.revision + 1,
      screens: [
        {
          id: "scr-font-test",
          name: "입력 크기 확인",
          markets: ["kospi"],
          exclude: [],
          conditions: [{ kind: "new_high", period: "D", recentBars: 20, field: "high", n: 60 }],
        },
      ],
    });

    await page.goto("/");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    await page.getByRole("button", { name: "지표", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "지표 더하기" })).toBeVisible();
    await expectInputsReadable(page);
    await page.keyboard.press("Escape");

    await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "스크리너" }).click();
    await page.locator("aside[aria-label='스크리너']").getByRole("button", { name: "편집", exact: true }).click();
    const screenDialog = page.getByRole("dialog", { name: "조건식 편집" });
    await expect(screenDialog).toBeVisible();
    await expectInputsReadable(page);
    await screenDialog.getByRole("button", { name: "조건 1 신고가 기간", exact: true }).click();
    await expect(screenDialog.locator(".sentence-token-input")).toBeVisible();
    await expectInputsReadable(page);

    await page.goto("/heatmap");
    await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
    await expectInputsReadable(page);
  });
});

test.describe("휴대폰 가로 검색 시트 키보드 대응", () => {
  test.use(PHONE_LANDSCAPE);

  test("가로에서 키보드가 열리면 손잡이와 보조 줄을 숨기고 입력칸과 결과 두 줄 이상을 보인다", async ({ page, scenario }) => {
    await seedWatchlist(scenario);
    await page.goto("/");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await page.getByRole("navigation", { name: "휴대폰 탭" }).getByRole("button", { name: "검색" }).click();

    const dialog = page.getByRole("dialog", { name: "종목 검색" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("[role='option']").nth(1)).toBeVisible();

    await page.evaluate(() => {
      document.documentElement.style.setProperty("--kb-inset", "210px");
      document.documentElement.dataset.kbOpen = "";
    });

    await expect(dialog.locator("[data-sheet-handle]")).toBeHidden();
    await expect(dialog.locator("[data-testid='search-target-bar']")).toBeHidden();

    const visibleLimit = 390 - 210;
    const metrics = await dialog.evaluate((el) => {
      const inputRect = el.querySelector("input")!.getBoundingClientRect();
      const rows = [...el.querySelectorAll("[role='option']")].slice(0, 2).map((row) => Math.round(row.getBoundingClientRect().bottom));
      return {
        inputBottom: Math.round(inputRect.bottom),
        secondRowBottom: rows[1] ?? 9999,
      };
    });

    expect(metrics.inputBottom).toBeLessThanOrEqual(visibleLimit);
    expect(metrics.secondRowBottom).toBeLessThanOrEqual(visibleLimit + 1);
  });
});
