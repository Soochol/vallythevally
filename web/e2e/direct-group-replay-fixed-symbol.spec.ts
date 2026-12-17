import type { Page } from "@playwright/test";
import { expect, pollSaved } from "./harness";
import { type Api, test, writesTo } from "./order-window";
import {
  barOf,
  chartRegion,
  chartWindow,
  clickTimelineAtSecond,
  CLOCK_START,
  frame,
  GROUP_A,
  GROUP_B,
  openExplore,
  openPlan,
  orderOf,
  type Plan,
  releaseFocus,
  saveShot,
  secOfDay,
  toggleOf,
} from "./group-replay-fixture";

test.use({ clockStart: CLOCK_START });

const BLOCKED_REASON = `연동 종목(${GROUP_B.name})과 달라 복기할 수 없습니다. 종목 고정을 풀거나 연동을 끄세요.`;
const cellIn = (root: ReturnType<typeof orderOf>, side: "buy" | "sell", price: number) =>
  root.locator(`[data-order-cell][data-side="${side}"][data-price="${price}"]`);
const requestCount = (api: Api) => ({ writes: api.writes.length, kiwoom: api.kiwoomOrders.length });

const FIXED_SYMBOL_PLAN: Plan = {
  windows: [
    chartWindow("cell-0", GROUP_A, "1m", "a"),
    chartWindow("cell-2", GROUP_A, "5m", "a"),
    { id: "order-a", link: "a", kind: "order", venue: "krx" },
    { id: "order-a2", link: "a", kind: "order", venue: "krx" },
  ],
  rows: [
    ["cell-0", "cell-2"],
    ["order-a", "order-a2"],
  ],
  viewport: { width: 1600, height: 1100 },
};

const NARROW_FIXED_PLAN: Plan = {
  windows: [
    chartWindow("cell-0", GROUP_A, "1m", "a"),
    chartWindow("cell-2", GROUP_A, "5m", "a"),
  ],
  rows: [["cell-0", "cell-2"]],
  rects: {
    "cell-0": { x: 0.005, y: 0.01, w: 0.65, h: 0.96 },
    "cell-2": { x: 0.665, y: 0.01, w: 0.21, h: 0.96 },
  },
  viewport: { width: 1400, height: 900 },
};

async function setWindowLocked(page: Page, id: string, locked: boolean): Promise<void> {
  const dot = frame(page, id).locator(".link-dot");
  await dot.click();
  const toggle = page.getByRole("switch", { name: "이 창 종목 고정" });
  await expect(toggle).toHaveAttribute("aria-checked", locked ? "false" : "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", locked ? "true" : "false");
  await page.keyboard.press("Escape");
  if (locked) await expect(dot).toHaveAttribute("data-locked", "");
  else await expect(dot).not.toHaveAttribute("data-locked");
}

async function switchCellSymbol(page: Page, id: string, code: string): Promise<void> {
  await chartRegion(page, id).locator("[data-inline-symbol-trigger]").click();
  const input = page.getByTestId("inline-symbol-input");
  await input.fill(code);
  await input.press("Enter");
}

test("다른 종목으로 고정된 호가주문창은 같은 연동 색 복기 중에도 잠기지 않고 주문이 나간다", async ({ page, scenario }) => {
  const api = await openPlan(page, scenario, FIXED_SYMBOL_PLAN);
  const orderA = orderOf(page, "order-a");
  const orderA2 = orderOf(page, "order-a2");
  await expect(orderA).toHaveAttribute("data-writable", "");
  await expect(orderA2).toHaveAttribute("data-writable", "");

  await setWindowLocked(page, "cell-2", true);
  await setWindowLocked(page, "order-a2", true);
  await switchCellSymbol(page, "cell-0", GROUP_B.code);

  await expect(chartRegion(page, "cell-0")).toHaveAttribute("aria-label", new RegExp(`^칸 \\d+: ${GROUP_B.name} `));
  await expect(chartRegion(page, "cell-2")).toHaveAttribute("aria-label", new RegExp(`^칸 \\d+: ${GROUP_A.name} `));
  await expect(orderA).toHaveAttribute("data-symbol", GROUP_B.code);
  await expect(orderA2).toHaveAttribute("data-symbol", GROUP_A.code);

  await openExplore(page, "cell-0");
  await clickTimelineAtSecond(page, "cell-0", secOfDay(9, 2, 30));

  await expect(orderA).toHaveAttribute("data-replay-locked", "");
  await expect(orderA.getByTestId("order-replay-lock")).toContainText("복기 중 · 주문 잠금");
  await cellIn(orderA, "buy", 190_000).dblclick();
  await expect(orderA.getByTestId("order-status")).toContainText("호가 복기를 해제해야 주문이 들어갑니다");
  expect(requestCount(api)).toEqual({ writes: 0, kiwoom: 0 });

  await expect(orderA2).not.toHaveAttribute("data-replay-locked");
  await expect(orderA2.getByTestId("order-replay-lock")).toHaveCount(0);
  await cellIn(orderA2, "buy", 71_000).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ side: "buy", price: 71_000, code: GROUP_A.code });
  await expect(orderA).toHaveAttribute("data-replay-locked", "");
});

test("다른 종목으로 고정된 차트의 복기 버튼은 비활성화되고 툴팁·토스트로 이유를 보이며 고정을 풀면 다시 동작한다", async ({ page, scenario }) => {
  await openPlan(page, scenario, FIXED_SYMBOL_PLAN);
  await setWindowLocked(page, "cell-2", true);
  await setWindowLocked(page, "order-a2", true);
  await switchCellSymbol(page, "cell-0", GROUP_B.code);
  await expect(chartRegion(page, "cell-0")).toHaveAttribute("aria-label", new RegExp(`^칸 \\d+: ${GROUP_B.name} `));

  const cell2Toggle = toggleOf(page, "cell-2");
  await expect(cell2Toggle).toHaveAttribute("aria-disabled", "true");

  await cell2Toggle.hover();
  const colors = await cell2Toggle.evaluate((el) => {
    const style = getComputedStyle(el);
    const probe = document.createElement("span");
    probe.style.color = "var(--text-off)";
    document.body.append(probe);
    const tokenColor = getComputedStyle(probe).color;
    probe.remove();
    return { color: style.color, opacity: style.opacity, tokenColor };
  });
  expect(colors.color).toBe(colors.tokenColor);
  expect(colors.opacity).toBe("1");

  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(BLOCKED_REASON);
  await saveShot(page, "group-replay-fixed-symbol-tooltip");

  await page.mouse.move(0, 0);
  await releaseFocus(page);
  await expect(tooltip).toHaveCount(0);

  await cell2Toggle.focus();
  await expect(cell2Toggle).toBeFocused();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(BLOCKED_REASON);

  await openExplore(page, "cell-0");
  await cell2Toggle.click({ force: true });
  await expect(barOf(page, "cell-0")).toBeVisible();
  await expect(barOf(page, "cell-2")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: BLOCKED_REASON })).toBeVisible();

  await setWindowLocked(page, "cell-2", false);
  await expect(cell2Toggle).not.toHaveAttribute("aria-disabled");
  await cell2Toggle.click();
  await expect(barOf(page, "cell-2")).toBeVisible();
});

test("좁은 창에서 접힌 복기 버튼도 비활성화되고 누르면 복기를 옮기지 않으며 토스트를 띄운다", async ({ page, scenario }) => {
  await openPlan(page, scenario, NARROW_FIXED_PLAN);
  await setWindowLocked(page, "cell-2", true);
  await switchCellSymbol(page, "cell-0", GROUP_B.code);
  await expect(chartRegion(page, "cell-0")).toHaveAttribute("aria-label", new RegExp(`^칸 \\d+: ${GROUP_B.name} `));

  await openExplore(page, "cell-0");
  const cell2Frame = frame(page, "cell-2");
  await cell2Frame.hover();
  const more = cell2Frame.getByTestId("chart-head-more");
  await expect(more).toBeVisible();
  await more.click();

  const foldedToggle = page.getByTestId("chart-head-tools").getByTestId("chart-replay-toggle");
  await expect(foldedToggle).toHaveAttribute("aria-disabled", "true");
  await foldedToggle.click({ force: true });
  await expect(barOf(page, "cell-0")).toBeVisible();
  await expect(barOf(page, "cell-2")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: BLOCKED_REASON })).toBeVisible();
});
