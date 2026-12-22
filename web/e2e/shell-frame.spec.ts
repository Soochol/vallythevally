import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { cell, chartPeriods, expect, test } from "./harness";

const SCREENS = path.resolve("../target/ux-screens");

test.use({ viewport: { width: 1440, height: 900 } });

const paint = (target: Locator) => target.evaluate((el) => {
  const style = getComputedStyle(el);
  return { height: el.getBoundingClientRect().height, top: style.borderTopWidth, bottom: style.borderBottomWidth, left: style.borderLeftWidth, background: style.backgroundColor, color: style.color, weight: style.fontWeight };
});

async function openWorkspace(page: Page): Promise<Locator> {
  await page.goto("/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  return page.getByRole("toolbar", { name: "차트 도구 막대" });
}

test("상단 바는 44px, 상태 줄은 24px이고 둘 다 선 없이 바탕 위에 놓인다", async ({ page }) => {
  const bar = await openWorkspace(page);
  expect(await paint(bar)).toMatchObject({ height: 44, bottom: "0px" });
  expect(await paint(page.locator("footer.status-bar"))).toMatchObject({ height: 24, top: "0px" });
});

test("상단 바에는 거래소와 봉 주기가 없고 봉 주기는 차트 창 머리에서 고른 주기만 글자색과 굵기로 가린다", async ({ page }) => {
  const bar = await openWorkspace(page);
  await expect(bar.getByRole("combobox", { name: "거래소" })).toHaveCount(0);
  await expect(bar.getByRole("group", { name: "봉 주기" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "옆 막대" }).getByRole("combobox", { name: "거래소" })).toBeVisible();
  const periods = chartPeriods(page);
  const chosen = await paint(periods.getByRole("button", { name: "일", exact: true }));
  const other = await paint(periods.getByRole("button", { name: "주", exact: true }));
  expect(chosen.bottom).toBe("0px");
  expect(other.background).toBe("rgba(0, 0, 0, 0)");
  expect(chosen.color).not.toBe(other.color);
  expect(chosen.weight).toBe("600");
  expect(chosen.height).toBe(other.height);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") {
    await mkdir(SCREENS, { recursive: true });
    await page.screenshot({ path: path.join(SCREENS, "after-topbar-1440x900.png") });
  }
});

test("옆 막대는 선 없이 44px 항목을 쌓고 누른 소통 판 항목만 면을 가진다", async ({ page }) => {
  await openWorkspace(page);
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  expect(await paint(rail)).toMatchObject({ left: "0px", top: "0px" });
  const resting = await paint(rail.getByRole("link", { name: "시장 종합", exact: true }));
  const panelBtn = rail.getByRole("button", { name: "이 종목", exact: true });
  await panelBtn.click();
  const active = await paint(panelBtn);
  expect(active.height).toBe(44);
  expect(resting.height).toBe(44);
  expect(resting.background).toBe("rgba(0, 0, 0, 0)");
  expect(active.background).not.toBe(resting.background);
});

test("작업 영역 조작은 테두리 상자가 없고 창 더하기만 면 버튼이다", async ({ page }) => {
  const bar = await openWorkspace(page);
  const cluster = bar.getByRole("group", { name: "작업영역" });
  expect(await paint(cluster)).toMatchObject({ top: "0px", left: "0px" });
  const add = await paint(bar.getByRole("button", { name: "창 더하기", exact: true }));
  const open = await paint(bar.getByRole("button", { name: /^열린 창/ }));
  expect(open.left).toBe("0px");
  expect(add.left).toBe("0px");
  expect(add.background).not.toBe(open.background);
});
