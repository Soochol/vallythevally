import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { cell, chartFrame, DEFAULT_LAYOUT_ID, expect, openChart, test } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const WINDOWS: LayoutWindow[] = [
  { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
  { id: "watchlist", link: null, kind: "watchlist" },
];
const PAST_BOTTOM = { x: 0.3, y: 0.1, w: 0.6, h: 0.95 };

const PLACEMENTS = [
  { mode: "canvas", name: "캔버스", placement: { v: 1, dock: null, canvas: { rects: { "cell-0": PAST_BOTTOM, watchlist: { x: 0, y: 0, w: 0.25, h: 0.5 } }, order: ["watchlist", "cell-0"] } } },
  { mode: "dock", name: "도킹의 뜬 창", placement: { v: 1, dock: { root: { kind: "group", id: "g1", tabs: ["watchlist"], active: "watchlist" }, floats: [{ id: "f1", tabs: ["cell-0"], active: "cell-0", rect: PAST_BOTTOM }] }, canvas: null } },
] as const;

test("캔버스에서 화면 오른쪽 끝까지 걸친 창의 닫기 단추가 화면 안에서 눌린다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const rects = { "cell-0": { x: 0, y: 0, w: 0.5, h: 0.8 }, watchlist: { x: 0.99, y: 0.1, w: 0.4, h: 0.5 } };
  scenario.documents.saveLayout({ ...layout, windows: WINDOWS, placement: { v: 1, dock: null, canvas: { rects, order: ["cell-0", "watchlist"] } }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await openChart(page);
  const close = page.getByRole("button", { name: "관심종목 닫기" });

  await expect(close).toBeInViewport({ ratio: 1 });
  await close.click();

  await expect(close).toHaveCount(0);
});

for (const { mode, name, placement } of PLACEMENTS) {
  test(`${name}에서 화면 아래로 걸친 차트에 초점이 가도 창이 위로 밀리지 않는다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    scenario.documents.saveLayout({ ...layout, windows: WINDOWS, placement, revision: layout.revision + 1 });
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: mode });
    await openChart(page);
    const before = (await chartFrame(page).boundingBox())!;
    const workspace = (await page.getByRole("main", { name: "작업 영역" }).boundingBox())!;
    expect(before.y + before.height).toBeGreaterThan(workspace.y + workspace.height);

    await cell(page).focus();

    await expect(cell(page)).toBeFocused();
    expect(await chartFrame(page).boundingBox()).toEqual(before);
  });
}
