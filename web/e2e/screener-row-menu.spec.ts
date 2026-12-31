import { toasts } from "./fixtures/toasts";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { allResult } from "./fixtures/screener";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario, test } from "./screener-harness";
import { openScreener, panel, rowOf, rows, updateBand, waitForUpdateToFinish, rerun, sortResults } from "./screener-page";
import { firstChart, saveLayout } from "./harness";

const result = allResult();
const [first, second] = result.rows;
const last = result.rows.at(-1)!;
const menu = (page: Page) => page.getByRole("menu", { name: /행 동작$/ });
const listMenu = (page: Page) => page.getByRole("menu", { name: /관심종목에 넣기$/ });
const toast = (page: Page) => toasts(page).last();
const compareOf = async (scenario: Scenario) => (firstChart(await scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings as { compare: string[] }).compare;

test.beforeEach(async ({ scenario, screener, page }) => {
  const layout = scenario.documents.layout();
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: layout.windows.map((w) => (w.kind === "chart" || w.kind === "screener" ? { ...w, link: "a" } : w)),
  });
  scenario.documents.saveScreens({ revision: 1, screens: [{ id: "all", name: "모든 종목", markets: [], exclude: [], conditions: [] }] });
  scenario.documents.saveWatchlists({
    revision: 100,
    version: 3,
    lists: [
      { id: "lead", name: "선도", symbols: [first!.symbol], groups: [{ id: "g1", name: "선도메모", symbols: [first!.symbol] }] },
      { id: "watch", name: "관찰", symbols: [], groups: [{ id: "g2", name: "관찰메모", symbols: [] }] },
    ],
  });
  screener.showResult(result);
  await page.goto("/chart");
  await openScreener(page);
  await updateBand(page).getByRole("button", { name: "처음 받기", exact: true }).click();
  await waitForUpdateToFinish(page);
  await rerun(page);
  await expect(rows(page)).toHaveCount(result.rows.length);
});

const openMenu = (page: Page, code: string) => rowOf(page, code).getByRole("button").click({ button: "right" });

test("우클릭은 머리와 세 항목의 메뉴를 열고 칸의 종목을 바꾸지 않으며, 관심종목에 넣기는 메뉴를 둔 채 옆에 목록을 연다", async ({ scenario, page }) => {
  const label = await cell(page).getAttribute("aria-label");
  await openMenu(page, second!.symbol);
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).locator(".pop-frame-title")).toContainText(second!.name);
  await expect(menu(page).locator(".pop-frame-aside")).toHaveText(second!.symbol);
  await expect(menu(page).getByRole("menuitem")).toHaveText([/^관심종목에 넣기/, "이 종목이 걸린 날 보기", /^코드 복사/]);
  expect(await cell(page).getAttribute("aria-label")).toBe(label);
  await expect(rowOf(page, second!.symbol).getByRole("button")).not.toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);

  await openMenu(page, first!.symbol);
  const putItem = menu(page).getByRole("menuitem", { name: /^관심종목에 넣기/ });
  await expect(putItem).toContainText("선도 ▸");
  await putItem.click();
  await expect(menu(page)).toBeVisible();
  await expect(listMenu(page)).toBeVisible();
  await expect(listMenu(page).getByRole("menuitemcheckbox")).toHaveCount(2);
  await expect(listMenu(page).getByRole("menuitemcheckbox", { name: /^선도/ })).toHaveAttribute("aria-checked", "true");
  await expect(listMenu(page).getByText("선도메모")).toHaveCount(0);
  await expect(listMenu(page).getByText("관찰메모")).toHaveCount(0);
  await expect(listMenu(page).getByText("그룹 없음")).toHaveCount(0);
  await listMenu(page).getByRole("menuitemcheckbox", { name: /^관찰/ }).click();
  await expect(listMenu(page)).toBeVisible();
  await expect(toast(page)).toContainText(`${first!.name} · 관찰에 넣었습니다`);
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => [l.name, l.symbols])).toEqual([
    ["선도", [first!.symbol]],
    ["관찰", [first!.symbol]],
  ]);
  await expect(putItem).toContainText("선도 외 1 ▸");
  await page.keyboard.press("Escape");
  await expect(listMenu(page)).toHaveCount(0);
  await expect(putItem).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);

  await openMenu(page, first!.symbol);
  await expect(menu(page).getByRole("menuitem", { name: /^관심종목에 넣기/ })).toContainText("선도 외 1 ▸");
  await menu(page).getByRole("menuitem", { name: /^관심종목에 넣기/ }).click();
  await listMenu(page).getByRole("menuitemcheckbox", { name: /^관찰/ }).click();
  await pollSaved(() => scenario.documents.watchlists().lists.map((l) => [l.name, l.symbols])).toEqual([
    ["선도", [first!.symbol]],
    ["관찰", []],
  ]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(listMenu(page)).toHaveCount(0);
  await expect(menu(page)).toHaveCount(0);
});

test("Shift+↵는 활성 칸에 비교 종목을 넣고 알리며 이미 있으면 거절한다", async ({ scenario, page }) => {
  const button = rowOf(page, second!.symbol).getByRole("button");
  await button.press("Shift+Enter");
  await expect(toast(page)).toContainText(`비교에 추가했습니다: ${second!.name}`);
  await saveLayout(page);
  await pollSaved(() => compareOf(scenario)).toEqual([second!.symbol]);
  await button.press("Shift+Enter");
  await expect(toast(page)).toContainText("이미 비교에 있습니다");
});

test("Shift+F10으로 열고 옆 목록까지 펼친 뒤 Esc로 닫아도 그 줄로 초점이 돌아가며 Shift+↵는 비교에 추가다", async ({ page }) => {
  const button = rowOf(page, second!.symbol).getByRole("button");
  await button.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  await menu(page).getByRole("menuitem", { name: /^관심종목에 넣기/ }).click();
  await expect(listMenu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(listMenu(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await expect(toast(page)).toContainText(`비교에 추가했습니다: ${second!.name}`);
});

test("아래 가장자리의 줄에서 열어도 메뉴가 화면 안에 있다", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 520 });
  const target = rowOf(page, last.symbol);
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.click(Math.min(box.x + box.width - 16, 1008), box.y + box.height - 12, { button: "right" });
  await expect(menu(page)).toBeVisible();
  const inside = await menu(page).evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
  expect(inside).toBe(true);
});

test("결과 표 정렬과 키보드 이동, 행에서 Enter로 칸 열기를 연결한다", async ({ page }) => {
  for (const descending of [true, false]) {
    await sortResults(page, "현재가");
    await expect(panel(page).getByRole("columnheader", { name: "현재가", exact: true })).toHaveAttribute("aria-sort", descending ? "descending" : "ascending");
    const prices = result.rows.map((r) => r.close).sort((a, b) => descending ? b - a : a - b);
    await expect.poll(() => rows(page).evaluateAll((items) => items.map((r) => Number(r.querySelector('[data-cell="close"]')?.textContent?.replaceAll(/[^0-9]/g, ""))))).toEqual(prices);
  }
  await rows(page).first().getByRole("button").click();
  const nextCode = await rows(page).nth(1).getAttribute("data-code");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => rows(page).filter({ has: page.locator('[aria-current="true"]') }).getAttribute("data-code")).toBe(nextCode);
  const next = result.rows.find((r) => r.symbol === nextCode)!;
  await expect(cell(page)).toHaveAttribute("aria-label", `칸 1: ${next.name} 통합 일`);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await mkdir(resolve("../target/ux-screens"), { recursive: true });
    for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(size);
      await page.screenshot({ path: resolve(`../target/ux-screens/screener-results-${size.width}x${size.height}.png`) });
    }
  }
  const other = result.rows.find((r) => r.symbol !== nextCode)!;
  await rowOf(page, other.symbol).getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(cell(page)).toHaveAttribute("aria-label", `칸 1: ${other.name} 통합 일`);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).not.toHaveAttribute("data-bar-count", "0");
});

test("고른 결과 행은 구분선 없이 왼쪽 선을 두고 마우스 이동·클릭 시 키 포커스를 남기지 않으며 방향키 탐색은 포커스를 유지한다", async ({ page }) => {
  const shadows = await page.evaluate(() => {
    const sample = (value: string) => {
      const el = document.createElement("i");
      el.style.boxShadow = value;
      document.body.append(el);
      const computed = getComputedStyle(el).boxShadow;
      el.remove();
      return computed;
    };
    return {
      divider: sample("inset 0 1px 0 var(--line-subtle)"),
      leftBar: sample("var(--sel-ring-start)"),
      focusRing: sample("inset 0 0 0 2px var(--accent)"),
    };
  });
  const readRowStyle = (row: ReturnType<typeof rows>) =>
    row.evaluate((el) => {
      const button = el.querySelector<HTMLButtonElement>("button[data-result-row]")!;
      return {
        bg: getComputedStyle(el).backgroundColor,
        boxShadow: getComputedStyle(el).boxShadow,
        borderLeftWidth: getComputedStyle(el).borderLeftWidth,
        beforeContent: getComputedStyle(el, "::before").content,
        buttonOutline: getComputedStyle(button).outlineStyle,
        focusVisible: button.matches(":focus-visible"),
      };
    });

  const row0 = rows(page).nth(0);
  const row1 = rows(page).nth(1);
  const row2 = rows(page).nth(2);

  await row0.getByRole("button").click();
  await expect(row0).toHaveAttribute("aria-selected", "true");
  await expect(row0.getByRole("button")).not.toBeFocused();
  const row0ClickStyle = await readRowStyle(row0);
  expect(row0ClickStyle.bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(row0ClickStyle.boxShadow).toContain(shadows.leftBar);
  expect(row0ClickStyle.borderLeftWidth).toBe("0px");
  expect(row0ClickStyle.beforeContent).toBe("none");
  expect(row0ClickStyle.buttonOutline).toBe("none");
  expect(row0ClickStyle.focusVisible).toBe(false);

  await row1.getByRole("button").click();
  await expect(row1).toHaveAttribute("aria-selected", "true");
  await expect(row1.getByRole("button")).not.toBeFocused();
  const row1ClickStyle = await readRowStyle(row1);
  expect(row1ClickStyle.bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(row1ClickStyle.boxShadow).toContain(shadows.leftBar);
  expect(row1ClickStyle.boxShadow).not.toContain(shadows.focusRing);
  expect(row1ClickStyle.boxShadow).not.toContain(shadows.divider);
  expect(row1ClickStyle.borderLeftWidth).toBe("0px");
  expect(row1ClickStyle.beforeContent).toBe("none");
  expect(row1ClickStyle.buttonOutline).toBe("none");
  expect(row1ClickStyle.focusVisible).toBe(false);

  await page.keyboard.press("ArrowDown");
  await expect(row2).toHaveAttribute("aria-selected", "true");
  await expect(row2.getByRole("button")).toBeFocused();
  const row2KeyStyle = await readRowStyle(row2);
  expect(row2KeyStyle.bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(row2KeyStyle.focusVisible).toBe(true);
  expect(row2KeyStyle.boxShadow).toContain(shadows.leftBar);
  expect(row2KeyStyle.boxShadow).not.toContain(shadows.focusRing);
  expect(row2KeyStyle.boxShadow).not.toContain(shadows.divider);
  expect(row2KeyStyle.buttonOutline).toBe("none");

  await row0.hover();
  await expect(row2.getByRole("button")).not.toBeFocused();
  const row2AfterMove = await readRowStyle(row2);
  expect(row2AfterMove.focusVisible).toBe(false);
  expect(row2AfterMove.boxShadow).toContain(shadows.leftBar);
  expect(row2AfterMove.boxShadow).not.toContain(shadows.focusRing);
  expect(row2AfterMove.boxShadow).not.toContain(shadows.divider);

  await page.keyboard.press("ArrowUp");
  await expect(row1).toHaveAttribute("aria-selected", "true");
  await expect(row1.getByRole("button")).toBeFocused();
  expect((await readRowStyle(row1)).focusVisible).toBe(true);

  await row1.getByRole("button").click();
  await expect(row1.getByRole("button")).not.toBeFocused();
  const row1AfterReclick = await readRowStyle(row1);
  expect(row1AfterReclick.focusVisible).toBe(false);
  expect(row1AfterReclick.boxShadow).toContain(shadows.leftBar);
  expect(row1AfterReclick.boxShadow).not.toContain(shadows.focusRing);
  expect(row1AfterReclick.boxShadow).not.toContain(shadows.divider);

  await row1.getByRole("button").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(row1.getByRole("button")).not.toBeFocused();
});
