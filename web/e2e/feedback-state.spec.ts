import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, windowHeader } from "./harness";

const CHART_SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
test.use({ clockStart: "20261109093230", viewport: { width: 1440, height: 900 } });

function linkedChart(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

async function openBrokersWindow(page: Page, scenario: Scenario) {
  linkedChart(scenario);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^거래원 입체분석/ }).click();
  await expect(windowHeader(page, "거래원 입체분석")).toHaveCount(1);
  await page.getByRole("button", { name: "거래원 입체분석 크게 보기", exact: true }).click();
}

const brokers = (page: Page) => page.getByTestId("brokers-window");

test("받아오는 중이 8초를 넘으면 스켈레톤 아래에 늦다는 안내와 다시 시도를 보인다", async ({ page, scenario }) => {
  await page.clock.install();
  const pending = scenario.hold((url) => /^\/api\/symbols\/[^/]+\/brokers$/.test(url.pathname));
  await openBrokersWindow(page, scenario);
  await pending.received;
  const skeleton = brokers(page).getByRole("status", { name: "거래원 불러오는 중" });
  await expect(skeleton).toBeVisible();
  await page.clock.runFor(7000);
  await expect(skeleton).not.toContainText("서버 응답이 늦습니다");
  await page.clock.runFor(1000);
  await expect(skeleton).toContainText("아직 받는 중 · 서버 응답이 늦습니다");
  await expect(skeleton.getByRole("button", { name: "다시 시도" })).toBeVisible();
});

test("자료를 기다리는 빈 상태는 없음과 다른 모양(점 세 개)으로 그린다", async ({ page, scenario }) => {
  await openBrokersWindow(page, scenario);
  const waiting = brokers(page).locator('.ui-state[data-kind="waiting"]');
  await expect(waiting).toContainText("거래원 스냅샷을 기다리는 중입니다");
  await expect(waiting.locator(".ui-state-wait > span")).toHaveCount(3);
});
