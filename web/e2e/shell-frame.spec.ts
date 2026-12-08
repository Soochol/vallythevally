import type { Locator, Page } from "@playwright/test";
import { cell, expect, test } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const paint = (target: Locator) => target.evaluate((el) => {
  const style = getComputedStyle(el);
  return { height: el.getBoundingClientRect().height, top: style.borderTopWidth, bottom: style.borderBottomWidth, left: style.borderLeftWidth, background: style.backgroundColor };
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

test("거래소와 봉 주기는 한 구역에 있고 고른 주기만 채운 조각이다", async ({ page }) => {
  const bar = await openWorkspace(page);
  const zone = bar.locator('[data-zone="cell"]');
  await expect(zone.getByRole("combobox", { name: "거래소" })).toBeVisible();
  const periods = zone.getByRole("group", { name: "봉 주기" });
  const chosen = await paint(periods.getByRole("button", { name: "일", exact: true }));
  const other = await paint(periods.getByRole("button", { name: "주", exact: true }));
  expect(chosen.bottom).toBe("0px");
  expect(chosen.background).not.toBe(other.background);
  expect(chosen.height).toBe(other.height);
});

test("쪽 이동 막대는 선 없이 44px 항목을 쌓고 지금 쪽만 면을 가진다", async ({ page }) => {
  await openWorkspace(page);
  const rail = page.getByRole("navigation", { name: "페이지 메뉴" });
  expect(await paint(rail)).toMatchObject({ left: "0px", top: "0px" });
  const current = await paint(rail.getByRole("link", { name: "작업 영역", exact: true }));
  const resting = await paint(rail.getByRole("link", { name: "시장 종합", exact: true }));
  expect(current.height).toBe(44);
  expect(resting.height).toBe(44);
  expect(resting.background).toBe("rgba(0, 0, 0, 0)");
  expect(current.background).not.toBe(resting.background);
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
