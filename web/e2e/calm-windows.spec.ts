import type { Locator, Page } from "@playwright/test";
import { DEFAULT_LAYOUT_ID, expect, type Scenario, test } from "./harness";
import { CHART_WINDOW } from "./window-style-scenes";
import { serveMarketData } from "./ui-audit-data";

const TRADES_ID = "calm-trades";

async function openBeside(page: Page, scenario: Scenario): Promise<Locator> {
  serveMarketData(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const rects = { [CHART_WINDOW.id]: { x: 0, y: 0, w: 0.6, h: 0.9 }, [TRADES_ID]: { x: 0.62, y: 0, w: 0.3, h: 0.9 } };
  scenario.documents.saveLayout({ ...layout, windows: [CHART_WINDOW, { id: TRADES_ID, link: "a", kind: "trades" }], placement: { v: 1, dock: null, canvas: { rects, order: Object.keys(rects) } }, revision: layout.revision + 1 });
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, placementMode: "canvas", revision: state.revision + 1 });
  await page.goto("/chart");
  const chart = page.locator(`[data-canvas-window="${CHART_WINDOW.id}"]`);
  await expect(chart).toBeVisible();
  return chart;
}

const backgroundOf = (target: Locator) => target.evaluate((element) => getComputedStyle(element).backgroundColor);

for (const theme of ["editorial-dark", "editorial-light"]) {
  test(`창 머리에서 여는 팝오버는 모두 물방울 면을 쓴다: ${theme}`, async ({ page, scenario }) => {
    await page.addInitScript((key) => localStorage.setItem("vally.theme", key), theme);
    const chart = await openBeside(page, scenario);
    const openers = [chart.locator(".link-dot"), chart.locator(".inline-sym-trigger"), chart.getByRole("button", { name: "과거 날짜 선택", exact: true }), chart.getByRole("combobox", { name: "가격축 방식" })];
    const looks = new Set<string>();
    for (const opener of openers) {
      await opener.click();
      const popover = page.locator(".ui-popover:popover-open:not(.ui-tooltip)");
      await expect(popover).toHaveCount(1);
      await expect.poll(() => popover.evaluate((element) => getComputedStyle(element).borderRadius)).toBe("21px");
      looks.add(await popover.evaluate((element) => { const { backgroundColor, boxShadow } = getComputedStyle(element); return `${backgroundColor} ${boxShadow}`; }));
      await page.keyboard.press("Escape");
      await expect(popover).toHaveCount(0);
    }
    expect(looks.size).toBe(1);
  });
}

test("창 머리 단추에는 면이 없고 가리킨 단추 밑으로 동그라미가 미끄러져 온다", async ({ page, scenario }) => {
  const chart = await openBeside(page, scenario);
  const actions = chart.locator(".window-head .window-actions");
  const gear = actions.getByRole("button", { name: "지표·설정", exact: true });
  const enlarge = actions.getByRole("button", { name: "차트 크게 보기", exact: true });
  const plate = () => actions.evaluate((element) => {
    const face = getComputedStyle(element, "::before");
    return { opacity: face.opacity, fromEnd: Number.parseFloat(face.right) + Number.parseFloat(face.width) / 2, shadow: face.boxShadow, border: face.borderTopWidth };
  });
  const fromEndOf = async (button: Locator) => {
    const [frame, box] = [(await actions.boundingBox())!, (await button.boundingBox())!];
    return frame.x + frame.width - box.x - box.width / 2;
  };
  for (const button of [gear, enlarge]) {
    await button.hover();
    await expect.poll(async () => Math.abs((await plate()).fromEnd - await fromEndOf(button))).toBeLessThan(1);
    await expect.poll(async () => (await plate()).opacity).toBe("1");
    expect(await plate()).toMatchObject({ shadow: "none", border: "0px" });
    expect(await backgroundOf(button)).toBe("rgba(0, 0, 0, 0)");
  }
  await expect(actions).toHaveAttribute("data-plate", "gliding");
  await chart.locator(".window-panel").hover();
  await expect.poll(async () => (await plate()).opacity).toBe("0");
});
