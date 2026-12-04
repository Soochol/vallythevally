import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { activateWindowById, cell, DEFAULT_LAYOUT_ID, expect, firstChart, test, type Scenario } from "./harness";
import { BASE, snapshot } from "./order-window";

const CODES = ["005930", "000660", "042700", "035420", "035720"] as const;

const EXTRA_SYMBOLS: Readonly<Record<string, string>> = {
  "042700": "한미반도체",
  "035420": "NAVER",
  "035720": "카카오",
};

function stubBooks(scenario: Scenario, codes: readonly string[] = CODES) {
  for (const code of codes) {
    if (EXTRA_SYMBOLS[code]) {
      scenario.reply(`/api/symbols/${code}`, {
        body: {
          code,
          name: EXTRA_SYMBOLS[code],
          market: "kospi",
          kind: "common",
          sector: null,
          nxtEnabled: false,
          tickSize: 100,
          listed: true,
        },
      });
    }
    scenario.reply(`/api/symbols/${code}/order-book`, { body: snapshot(BASE) });
    scenario.reply(`/api/symbols/${code}/trades`, { body: { symbol: code, venue: "combined", trades: [] } });
    scenario.reply(`/api/symbols/${code}/fundamentals`, { body: { symbol: code, marketCap: null, per: null, pbr: null, eps: null, bps: null, shares: null } });
  }
}

test("360×260 최소 창에서 상단 바와 카드 가로 넘침이 없고 종목명 폭이 보장된다", async ({ page, scenario }) => {
  stubBooks(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(layout);
  const windows: LayoutWindow[] = [
    baseChart,
    { id: "tape_matrix", link: null, kind: "tape_matrix" },
  ];
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [baseChart.id]: { x: 0, y: 0, w: 0.45, h: 0.9 },
          tape_matrix: { x: 0.48, y: 0, w: 0.5, h: 0.9 },
        },
        order: [baseChart.id, "tape_matrix"],
      },
    },
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "vally:tape-matrix:tape_matrix",
      JSON.stringify({ cols: "2", depth: "5", symbols: ["005930", "000660"] }),
    );
  });

  await page.goto("/");
  const tmWin = page.getByTestId("tape-matrix-window");
  await expect(tmWin).toBeVisible();
  await tmWin.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "360px";
    target.style.height = "260px";
  });

  const firstCard = tmWin.getByTestId("tape-card-005930");
  await expect(firstCard.locator(".tm-lvl").first()).toBeVisible();

  const metrics = await tmWin.evaluate((winEl) => {
    const head = winEl.querySelector<HTMLElement>(".tm-head")!;
    const card = winEl.querySelector<HTMLElement>('[data-testid="tape-card-005930"]')!;
    const title = card.querySelector<HTMLElement>(".tm-card-title")!;
    return {
      headOverflow: head.scrollWidth - head.clientWidth,
      cardOverflow: card.scrollWidth - card.clientWidth,
      titleWidth: title.getBoundingClientRect().width,
    };
  });
  expect(metrics.headOverflow).toBeLessThanOrEqual(0);
  expect(metrics.cardOverflow).toBeLessThanOrEqual(0);
  expect(metrics.titleWidth).toBeGreaterThan(20);
});

test("720×500·1종목에서 맞춤 단수가 10단을 그리고 단수·열 수 전환이 반영된다", async ({ page, scenario }) => {
  stubBooks(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(layout);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [baseChart, { id: "tape_matrix", link: null, kind: "tape_matrix" }],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [baseChart.id]: { x: 0, y: 0, w: 0.35, h: 0.9 },
          tape_matrix: { x: 0.37, y: 0, w: 0.62, h: 0.9 },
        },
        order: [baseChart.id, "tape_matrix"],
      },
    },
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const tmWin = page.getByTestId("tape-matrix-window");
  await expect(tmWin).toBeVisible();
  await tmWin.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "720px";
    target.style.height = "500px";
  });

  const card = tmWin.getByTestId("tape-card-005930");
  await expect(card.locator(".tm-lvl")).toHaveCount(20);
  await expect(tmWin.getByTestId("tape-matrix-grid")).toHaveAttribute("data-depth", "10");

  await tmWin.getByRole("button", { name: "5단", exact: true }).click();
  await expect(card.locator(".tm-lvl")).toHaveCount(10);
  await expect(tmWin.getByTestId("tape-matrix-grid")).toHaveAttribute("data-depth", "5");

  await tmWin.getByRole("button", { name: "10단", exact: true }).click();
  await expect(card.locator(".tm-lvl")).toHaveCount(20);

  await tmWin.getByRole("button", { name: "2열", exact: true }).click();
  await expect(tmWin.getByTestId("tape-matrix-grid")).toHaveAttribute("data-cols", "2");
});

test("관심종목 그룹으로 채우고 편집 모드에서 순서를 바꾼다", async ({ page, scenario }) => {
  stubBooks(scenario);
  scenario.documents.saveWatchlists({
    revision: 10,
    lists: [
      {
        id: "main",
        name: "기본",
        symbols: ["005930", "000660", "042700"],
        groups: [{ id: "semi", name: "반도체", symbols: ["000660", "042700"] }],
      },
    ],
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [...layout.windows, { id: "tape_matrix", link: null, kind: "tape_matrix" }],
    placement: {},
  });

  await page.goto("/");
  await activateWindowById(page, "tape_matrix");
  const tmWin = page.getByTestId("tape-matrix-window");
  await expect(tmWin).toBeVisible();

  await tmWin.getByTestId("tape-group-btn").click();
  await page.getByTestId("tape-group-fill-group:main:semi").click();
  await expect(tmWin.getByTestId("tape-card-000660")).toBeVisible();
  await expect(tmWin.getByTestId("tape-card-042700")).toBeVisible();
  await expect(tmWin.getByTestId("tape-card-005930")).toHaveCount(0);

  await tmWin.getByTestId("tape-edit-btn").click();
  await tmWin.getByTestId("tape-move-next-000660").click();
  await tmWin.getByTestId("tape-edit-done").click();

  await expect.poll(() =>
    tmWin.locator('[data-testid="tape-matrix-grid"] [data-code]').evaluateAll((els) => els.map((el) => el.getAttribute("data-code"))),
  ).toEqual(["042700", "000660"]);
});

test("같은 연동 색 카드 클릭은 10호가창 종목을 바꾸고 선택 테두리를 표시한다", async ({ page, scenario }) => {
  stubBooks(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const baseChart = firstChart(layout);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [
      { ...baseChart, id: "chart-a", link: "a", symbol: "005930" },
      { id: "book-a", link: "a", kind: "book" },
      { id: "tape_matrix", link: "a", kind: "tape_matrix" },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          "chart-a": { x: 0, y: 0, w: 0.32, h: 0.9 },
          "book-a": { x: 0.34, y: 0, w: 0.24, h: 0.9 },
          tape_matrix: { x: 0.6, y: 0, w: 0.39, h: 0.9 },
        },
        order: ["chart-a", "book-a", "tape_matrix"],
      },
    },
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "vally:tape-matrix:tape_matrix",
      JSON.stringify({ cols: "2", depth: "5", symbols: ["005930", "000660"] }),
    );
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const tmWin = page.getByTestId("tape-matrix-window");
  const hynixCard = tmWin.getByTestId("tape-card-000660");
  await expect(hynixCard).toBeVisible();

  await hynixCard.click();
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "000660");
  await expect(hynixCard).toHaveAttribute("data-selected", "");
});
