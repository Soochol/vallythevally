import type { Locator, Page } from "@playwright/test";
import { DEFAULT_LAYOUT_ID, expect, firstChart, test, type Scenario } from "./harness";

const watchPanel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const watchRow = (page: Page, code: string) => watchPanel(page).locator(`li[data-code="${code}"]`);

async function dragSymbolTo(source: Locator, target: Locator) {
  await source.dragTo(target);
}

async function seedLayout(scenario: Scenario) {
  for (const code of ["005930", "086520", "005935", "000660", "035420", "035720"]) {
    scenario.reply(`/api/symbols/${code}/order-book`, {
      body: { symbol: code, venue: "krx", asks: [], bids: [], totalAsk: 0, totalBid: 0, t: 1793952000 },
    });
    scenario.reply(`/api/symbols/${code}/trades`, { body: { symbol: code, venue: "combined", trades: [] } });
    scenario.reply(`/api/symbols/${code}/fundamentals`, { body: { symbol: code, marketCap: null, per: null, pbr: null, eps: null, bps: null, shares: null } });
  }
  const currentWatchlists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: currentWatchlists.revision + 1,
    lists: [{ id: "main", name: "기본", symbols: ["005930", "086520", "005935"] }],
  });
  const currentLayout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(currentLayout);
  scenario.documents.saveLayout({
    ...currentLayout,
    revision: currentLayout.revision + 1,
    windows: [
      { ...baseChart, id: "chart-1", link: "a", symbol: "005930" },
      { ...baseChart, id: "chart-2", link: "a", symbol: "005930" },
      { id: "book-1", link: "a", kind: "book" },
      { id: "book-pinned", link: "a", kind: "book", symbol: "005930" },
      { id: "tape_matrix", link: null, kind: "tape_matrix", grid: { cols: 2, rows: 2, cells: [{ symbol: "005930" }] } },
      { id: "watchlist", link: "a", kind: "watchlist" },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          watchlist: { x: 0, y: 0, w: 0.24, h: 0.96 },
          "chart-1": { x: 0.25, y: 0, w: 0.36, h: 0.47 },
          "chart-2": { x: 0.62, y: 0, w: 0.38, h: 0.47 },
          "book-1": { x: 0.25, y: 0.49, w: 0.24, h: 0.47 },
          "book-pinned": { x: 0.5, y: 0.49, w: 0.24, h: 0.47 },
          tape_matrix: { x: 0.75, y: 0.49, w: 0.25, h: 0.47 },
        },
        order: ["watchlist", "chart-1", "chart-2", "book-1", "book-pinned", "tape_matrix"],
      },
    },
  });
}

const chartCell = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"] section[aria-label^="칸 "]`);

test("관심종목에서 연동 차트에 드롭하면 같은 연동 그룹 차트가 모두 변경된다", async ({ scenario, page }) => {
  await seedLayout(scenario);
  await page.goto("/chart");
  await expect(watchRow(page, "086520")).toBeVisible();

  const chartPanel = page.locator('[data-canvas-window="chart-1"] .window-panel');
  await dragSymbolTo(watchRow(page, "086520"), chartPanel);

  await expect(chartCell(page, "chart-1")).toHaveAttribute("aria-label", /에코프로/);
  await expect(chartCell(page, "chart-2")).toHaveAttribute("aria-label", /에코프로/);
});

test("관심종목에서 연동 보조창에 드롭하면 고정 없이 연동 그룹 전체가 변경된다", async ({ scenario, page }) => {
  await seedLayout(scenario);
  await page.goto("/chart");
  await expect(watchRow(page, "005935")).toBeVisible();

  const bookBody = page.locator('[data-canvas-window="book-1"] .window-panel');
  await dragSymbolTo(watchRow(page, "005935"), bookBody);

  await expect(chartCell(page, "chart-1")).toHaveAttribute("aria-label", /삼성전자우/);
  await expect(chartCell(page, "chart-2")).toHaveAttribute("aria-label", /삼성전자우/);
  await expect(page.locator('[data-canvas-window="book-1"] .link-dot[data-locked]')).toHaveCount(0);
});

test("종목을 고정한 창은 목록에서 누른 종목은 따르지 않고 끌어 놓은 종목으로 그 창만 바뀌며 고정은 남는다", async ({ scenario, page }) => {
  await seedLayout(scenario);
  await page.goto("/chart");
  await expect(watchRow(page, "086520")).toBeVisible();

  const pinnedBook = page.locator('[data-canvas-window="book-pinned"]');
  await watchRow(page, "086520").click();
  await expect(chartCell(page, "chart-1")).toHaveAttribute("aria-label", /에코프로/);
  await expect(pinnedBook.getByTestId("book-window")).toHaveAttribute("data-symbol", "005930");

  await dragSymbolTo(watchRow(page, "005935"), pinnedBook.locator(".window-panel"));

  await expect(pinnedBook.getByTestId("book-window")).toHaveAttribute("data-symbol", "005935");
  await expect(chartCell(page, "chart-1")).toHaveAttribute("aria-label", /에코프로/);
  await expect(page.locator('[data-canvas-window="book-pinned"] .link-dot[data-locked]')).toBeVisible();
});

test("관심종목에서 호가 미니 그리드 창에 드롭하면 첫 빈 칸에 들어가고 칸에 드롭하면 그 칸만 바뀐다", async ({ scenario, page }) => {
  await seedLayout(scenario);
  await page.goto("/chart");
  await expect(watchRow(page, "086520")).toBeVisible();

  const matrixBody = page.locator('[data-canvas-window="tape_matrix"] .window-panel');
  await dragSymbolTo(watchRow(page, "086520"), matrixBody);

  await expect(page.getByTestId("tape-cell-1")).toHaveAttribute("data-code", "086520");
  await expect(page.getByTestId("tape-cell-0")).toHaveAttribute("data-code", "005930");

  await dragSymbolTo(watchRow(page, "005935"), page.getByTestId("tape-cell-0"));
  await expect(page.getByTestId("tape-cell-0")).toHaveAttribute("data-code", "005935");
  await expect(page.getByTestId("tape-cell-1")).toHaveAttribute("data-code", "086520");
});

test("관심종목 내부 드래그 순서 변경이 기존대로 동작한다", async ({ scenario, page }) => {
  await seedLayout(scenario);
  await page.goto("/chart");
  await expect(watchRow(page, "005935")).toBeVisible();

  await dragSymbolTo(watchRow(page, "005935"), watchRow(page, "005930"));
  await expect.poll(() =>
    watchPanel(page).locator("li[data-code]").evaluateAll((rows) => rows.map((el) => el.getAttribute("data-code"))),
  ).toEqual(["005935", "005930", "086520"]);
});

async function dragRowWithMouse(page: Page, source: Locator, target: Locator, whileHovering?: () => Promise<void>) {
  await expect(source).toBeVisible();
  await expect(target).toBeVisible();
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  expect(from).not.toBeNull();
  expect(to).not.toBeNull();
  if (from === null || to === null) return;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  if (whileHovering) await whileHovering();
  await page.mouse.up();
}

test("관심종목 같은 묶음에서 아래로 끌어 놓으면 선이 보인 행 바로 앞에 들어가고 바로 아래 행 위에서는 그대로다", async ({ scenario, page }) => {
  await seedLayout(scenario);
  const currentWatchlists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: currentWatchlists.revision + 1,
    lists: [{ id: "main", name: "기본", symbols: ["005930", "086520", "005935", "000660", "035420", "035720"] }],
  });
  await page.goto("/chart");
  await expect(watchRow(page, "035720")).toBeVisible();

  const rowOrder = () =>
    watchPanel(page).locator("li[data-code]").evaluateAll((rows) => rows.map((el) => el.getAttribute("data-code")));

  await dragRowWithMouse(page, watchRow(page, "005930"), watchRow(page, "000660"), async () => {
    await expect(watchRow(page, "000660")).toHaveCSS("box-shadow", /inset/);
  });
  await expect.poll(rowOrder).toEqual(["086520", "005935", "005930", "000660", "035420", "035720"]);

  await dragRowWithMouse(page, watchRow(page, "086520"), watchRow(page, "005935"), async () => {
    await expect(watchRow(page, "005935")).toHaveCSS("box-shadow", /inset/);
  });
  await expect.poll(rowOrder).toEqual(["086520", "005935", "005930", "000660", "035420", "035720"]);

  await dragRowWithMouse(page, watchRow(page, "086520"), watchPanel(page).locator("[data-watch-cell-tail]"));
  await expect.poll(rowOrder).toEqual(["005935", "005930", "000660", "035420", "035720", "086520"]);
});

test("연동 끔 상태의 관심종목에서 종목 클릭 시 외부 차트는 바뀌지 않고 내부 행만 선택되며 드래그 앤 드롭으로만 전송된다", async ({ scenario, page }) => {
  await seedLayout(scenario);
  const current = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...current,
    revision: current.revision + 1,
    windows: current.windows.map((w) => (w.id === "watchlist" ? { ...w, link: null } : w)),
  });
  await page.goto("/chart");
  await expect(watchRow(page, "086520")).toBeVisible();

  await watchRow(page, "086520").locator("button[data-main]").click();
  await expect(watchRow(page, "086520").locator("button[data-main]")).toHaveAttribute("aria-current", "true");
  await expect(chartCell(page, "chart-1")).toHaveAttribute("aria-label", /삼성전자/);
  await expect(chartCell(page, "chart-2")).toHaveAttribute("aria-label", /삼성전자/);

  const chartPanel = page.locator('[data-canvas-window="chart-1"] .window-panel');
  await dragSymbolTo(watchRow(page, "086520"), chartPanel);
  await expect(chartCell(page, "chart-1")).toHaveAttribute("aria-label", /에코프로/);
  await expect(chartCell(page, "chart-2")).toHaveAttribute("aria-label", /에코프로/);
});
