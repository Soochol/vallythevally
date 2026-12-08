import type { Locator, Page } from "@playwright/test";
import { cellAt, center, chipAt, dragChip, openOrder, openOrderWindow, ordersOn, tradingApi, win, writesTo } from "./order-window";
import { expect, test } from "./harness";

const ghostOf = (page: Page): Locator => page.getByTestId("order-ghost");
const SAMPLE = () => [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 70_000, 7), openOrder("0000003", "buy", 69_900, 3)];
const REACH_PX = 16;

async function expectGhostBeside(page: Page, pointer: { x: number; y: number }): Promise<void> {
  const viewport = page.viewportSize()!;
  await expect(async () => {
    const box = (await ghostOf(page).boundingBox())!;
    const gapX = Math.max(box.x - pointer.x, pointer.x - (box.x + box.width));
    const gapY = Math.max(box.y - pointer.y, pointer.y - (box.y + box.height));
    expect(gapX).toBeGreaterThan(0);
    expect(gapX).toBeLessThanOrEqual(REACH_PX);
    expect(gapY).toBeGreaterThan(0);
    expect(gapY).toBeLessThanOrEqual(REACH_PX);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }).toPass();
  expect(await ghostOf(page).evaluate((node) => node.matches(":popover-open"))).toBe(true);
}

const SOURCES = [
  { name: "주문 칩", pick: async (page: Page) => chipAt(page, "buy", 70_000) },
  { name: "합계 칸", pick: async (page: Page) => page.getByTestId("order-total-buy") },
  {
    name: "주문 목록 항목",
    pick: async (page: Page) => {
      await chipAt(page, "buy", 70_000).click({ button: "right" });
      return page.getByRole("menuitem", { name: "7 취소" });
    },
  },
];

for (const source of SOURCES) test(`${source.name}을 끌면 미리보기가 최상위 층에서 포인터 옆, 화면 안에 보인다`, async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario, SAMPLE());
  await openOrderWindow(page, scenario);
  expect((await win(page).boundingBox())!.y).toBeGreaterThan(200);
  const to = await center(cellAt(page, "buy", 69_800));
  await dragChip(page, await source.pick(page), to, false);
  await expectGhostBeside(page, to);
  const viewport = page.viewportSize()!;
  const corner = { x: viewport.width - 4, y: viewport.height - 4 };
  await page.mouse.move(corner.x, corner.y, { steps: 4 });
  await expectGhostBeside(page, corner);
  await page.keyboard.press("Escape");
  await expect(ghostOf(page)).toHaveCount(0);
});

test("끄는 동안 포인터 이동은 사다리 배치를 읽지 않고 놓을 곳이 바뀔 때만 미리보기를 다시 그린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario, SAMPLE());
  await openOrderWindow(page, scenario);
  const first = await center(cellAt(page, "buy", 69_800));
  const second = await center(cellAt(page, "buy", 69_700));
  await dragChip(page, chipAt(page, "buy", 70_000), first, false);
  await expect(ghostOf(page)).toContainText("69,800원");
  await page.evaluate(() => {
    const seen = { reads: 0, redraws: 0 };
    Object.assign(window, { dragSeen: seen });
    const rect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.closest('[data-testid="order-ladder"], [data-testid="order-ghost"]')) seen.reads += 1;
      return rect.call(this);
    };
    const fromPoint = document.elementFromPoint.bind(document);
    document.elementFromPoint = (x, y) => {
      seen.reads += 1;
      return fromPoint(x, y);
    };
    const ghost = document.querySelector('[data-testid="order-ghost"]')!;
    new MutationObserver((records) => {
      seen.redraws += records.filter((record) => record.attributeName !== "style").length;
    }).observe(ghost, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const seen = () => page.evaluate(() => ({ ...(window as unknown as { dragSeen: { reads: number; redraws: number } }).dragSeen }));
  for (const offset of [-3, 3, -2, 2]) await page.mouse.move(first.x + offset, first.y + offset / 2, { steps: 3 });
  expect(await seen()).toEqual({ reads: 0, redraws: 0 });
  await page.mouse.move(second.x, second.y, { steps: 8 });
  await expect(ghostOf(page)).toContainText("69,700원");
  const after = await seen();
  expect(after.reads).toBe(0);
  expect(after.redraws).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
});

test("전체 호가를 끄는 중에 스크롤하면 같은 자리의 새 가격이 놓을 곳이 된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, SAMPLE());
  await openOrderWindow(page, scenario);
  await page.getByTestId("order-explorer").click();
  await expect(chipAt(page, "buy", 70_000)).toBeVisible();
  const to = await center(cellAt(page, "buy", 69_800));
  await dragChip(page, chipAt(page, "buy", 70_000), to, false);
  await expect(ghostOf(page)).toContainText("69,800원");
  await page.getByTestId("order-ladder").evaluate((element) => {
    const row = element.querySelector<HTMLElement>(".mw-lr")!;
    element.scrollTop += row.offsetHeight * 2;
  });
  await expect(ghostOf(page)).toContainText("69,600원");
  await page.mouse.up();
  await expect.poll(() => writesTo(api, "modify").map((write) => write.body.price)).toEqual([69_600, 69_600]);
});
