import type { Page } from "@playwright/test";
import type { Quote } from "../src/api/generated/Quote";
import type { WatchGrid } from "../src/api/generated/WatchGrid";
import type { Watchlist } from "../src/api/generated/Watchlist";
import { DEFAULT_LAYOUT_ID, expect, firstChart, openChart, type Scenario, test } from "./harness";
import { expectOverlayScrollbar } from "./overlay-scrollbar";

const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const makeCodes = (count: number, base = 910_000): string[] =>
  Array.from({ length: count }, (_, i) => String(base + i));

const makeQuote = (symbol: string, price = 50_000): Quote => ({
  symbol,
  price,
  change: 500,
  changeRate: 1.01,
  volume: 120_000,
  tradedMillionWon: 6_000,
  t: 1794186000,
  source: "realtime",
  venue: "combined",
});

function stubSyntheticSymbols(scenario: Scenario, codes: readonly string[]) {
  const codeSet = new Set(codes);
  scenario.on(
    (url) => url.pathname.startsWith("/api/symbols/") && codeSet.has(url.pathname.split("/").pop() ?? ""),
    (request) => {
      const code = new URL(request.url()).pathname.split("/").pop()!;
      return { body: { code, name: `종목${code}`, kind: "common", market: "kospi", nxtEnabled: false } };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      return { body: requested.map((code, i) => makeQuote(code, 10_000 + i * 10)) };
    },
  );
}

for (const { name, grid } of [
  { name: "한 칸", grid: undefined },
  { name: "두 칸", grid: { cols: 2, rows: 1, slots: ["L0", "L1"] } },
] satisfies { name: string; grid: WatchGrid | undefined }[]) {
  test(`작업 영역 아래로 걸친 관심종목 ${name} 창도 끝까지 내리면 마지막 종목이 보인다`, async ({ page, scenario }) => {
    const lists: Watchlist[] = [0, 1].map((index) => {
      const symbols = makeCodes(30, 910_000 + index * 100);
      return { id: `L${index}`, name: `목록${index}`, symbols, groups: [{ id: `g${index}`, name: "", symbols }] };
    });
    stubSyntheticSymbols(scenario, lists.flatMap(({ symbols }) => symbols));
    scenario.documents.saveWatchlists({ revision: 100, version: 3, lists });
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    scenario.documents.saveLayout({
      ...layout,
      revision: layout.revision + 1,
      windows: [
        { ...firstChart(layout), id: "chart-1" },
        { id: "watchlist", link: null, kind: "watchlist", ...(grid ? { grid } : {}) },
      ],
      placement: {
        v: 1,
        dock: null,
        canvas: {
          rects: { "chart-1": { x: 0, y: 0, w: 0.2, h: 0.96 }, watchlist: { x: 0.21, y: 0.2, w: 0.79, h: 0.96 } },
          order: ["chart-1", "watchlist"],
        },
      },
    });
    await openChart(page, "/chart");
    const scroller = panel(page).locator("[data-watch-scroller]").last();
    const lastRow = scroller.locator("li").last();
    await expect(lastRow).toBeAttached();
    await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const workspace = (await page.getByRole("main", { name: "작업 영역" }).boundingBox())!;
    const frame = (await page.locator('[data-canvas-window="watchlist"]').boundingBox())!;
    expect(frame.y + frame.height).toBeGreaterThan(workspace.y + workspace.height + 40);
    await expect.poll(async () => {
      const box = (await lastRow.boundingBox())!;
      return box.y + box.height;
    }).toBeLessThanOrEqual(workspace.y + workspace.height);
  });
}

test("관심종목이 넘치면 마우스를 올릴 때만 막대가 겹쳐 뜨고 끌면 목록이 움직인다", async ({ page, scenario }) => {
  const symbols = makeCodes(80);
  stubSyntheticSymbols(scenario, symbols);
  scenario.documents.saveWatchlists({ revision: 100, version: 3, lists: [{ id: "L0", name: "목록0", symbols, groups: [{ id: "g0", name: "", symbols }] }] });
  await openChart(page, "/chart");
  const cell = panel(page).locator("[data-watch-cell]");
  await expect(cell.locator("li").first()).toBeVisible();
  await expectOverlayScrollbar(page, cell.locator("[data-watch-scroller]"), cell.locator("[data-overlay-scrollbar]"));
});
