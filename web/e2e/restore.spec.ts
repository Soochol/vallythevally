import type { Page } from "@playwright/test";
import { cell, chartPeriods, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, test, withFirstChart, pickDesktopVenue, expectDesktopVenue, type Scenario } from "./harness";
import { layoutTrigger, addWindow } from "./workspace-overview";

test("바꾼 종목·거래소·봉 주기가 저장하지 않아도 브라우저 초안으로 새로고침 뒤에 남는다", async ({ page, scenario }) => {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 일");

  await pickDesktopVenue(page, "NXT");
  await pollSaved(() => scenario.documents.uiPrefs().venue).toBe("nxt");
  await chartPeriods(page).getByRole("button", { name: "주", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 NXT 주");
  expect(scenario.requests.filter((r) => r.method() === "PUT" && new URL(r.url()).pathname.startsWith("/api/layouts/"))).toHaveLength(0);

  const expectRestored = async () => {
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 NXT 주");
    await expectDesktopVenue(page, "NXT");
    await expect(chartPeriods(page).getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
  };
  await page.reload();
  await expectRestored();

  await page.reload();
  await expectRestored();
});

test("종목과 화면 변경을 저장하면 창 목록과 배치째 서버에 남고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 일");

  await addWindow(page, /^체결/);
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/layouts/") && r.ok());
  await page.keyboard.press("Control+s");
  await saved;

  const stored = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  expect(Object.keys(stored).sort()).toEqual(["id", "name", "placement", "revision", "sync", "updatedAt", "windows"]);
  expect(stored.placement).toMatchObject({ v: 1 });
  expect(stored.windows.map((w) => [w.id, w.kind])).toEqual([["cell-0", "chart"], ["watchlist", "watchlist"], ["screener", "screener"], ["trades", "trades"]]);
  expect(firstChart(stored)).toMatchObject({ symbol: "005930", venue: "combined", period: "D" });

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 일");
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.map((w) => w.kind)).toEqual(["chart", "watchlist", "screener", "trades"]);
});

async function plantUnsavedLayout(page: Page, scenario: Scenario, extraWindow: Record<string, unknown>) {
  const stored = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const draft = { ...stored, windows: [...withFirstChart(stored, { period: "W" }), extraWindow] };
  const unsaved = { path: `/api/layouts/${DEFAULT_LAYOUT_ID}`, body: JSON.stringify(draft), revision: stored.revision + 1 };
  await page.addInitScript((value) => localStorage.setItem("vv.unsaved.layout", JSON.stringify(value)), unsaved);
}

test("브라우저 미저장본에 옛 개체 목록 창이 있으면 그 창만 빠진 채 초안으로 복원되고 저장하면 서버에 반영된다", async ({ page, scenario }) => {
  await plantUnsavedLayout(page, scenario, { id: "objects", link: null, kind: "objects" });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 코스피 주");
  await expect(layoutTrigger(page)).toHaveAttribute("data-layout-dirty", "true");
  expect(scenario.requests.filter((r) => r.method() === "PUT" && new URL(r.url()).pathname.startsWith("/api/layouts/"))).toHaveLength(0);

  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/layouts/") && r.ok());
  await page.keyboard.press("Control+s");
  await saved;
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.map((w) => w.kind)).toEqual(["chart", "watchlist", "screener"]);
  expect(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).period).toBe("W");
});

test("브라우저 미저장본에 모르는 창 종류가 있으면 미저장본을 거절하고 저장된 배치를 연다", async ({ page, scenario }) => {
  await plantUnsavedLayout(page, scenario, { id: "mystery", link: null, kind: "mystery" });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 코스피 일");
  expect(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).period).toBe("D");
});
