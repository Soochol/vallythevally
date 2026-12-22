import type { Page } from "@playwright/test";
import { serveBacktest } from "./fixtures/backtest-data";
import { serveBoard, serveRequests } from "./fixtures/cardless-samples";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { serveMarketRankings } from "./fixtures/market-data";
import { main, section } from "./fixtures/market-page";
import { setupPublicOpsSession } from "./fixtures/operator/opsData";
import { DEFAULT_LAYOUT_ID, expect, test, type Scenario } from "./harness";
import { CLOCK, useLook } from "./ui-audit-data";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: CLOCK });

const THEMES = ["editorial-dark", "editorial-light"] as const;
const FRAME_SURFACES = [".app-shell", ".desktop-topbar", ".page-rail"] as const;
const CLEAR_BOX = "rgba(0, 0, 0, 0) 0px 0px";
const TITLE_LOOKS = { "page-frame-title": ["28px 700"], "page-section-title": ["24px 700"], "page-part-title": ["18px 700"] } as const;

interface CardlessView {
  readonly name: string;
  readonly open: (page: Page, scenario: Scenario) => Promise<void>;
  readonly boxes: string;
  readonly titles: readonly (keyof typeof TITLE_LOOKS)[];
  readonly dividers: number;
}

const openPage = (url: string, ready: string, serve: (scenario: Scenario) => void = () => undefined): CardlessView["open"] => async (page, scenario) => {
  serve(scenario);
  await page.goto(url);
  await expect(page.locator(ready).first()).toBeVisible();
};

const openOps = (tab: string, ready: string): CardlessView["open"] => async (page, scenario) => {
  setupPublicOpsSession(scenario, { roles: ["operator", "catalog_editor"] });
  await page.goto("/ops");
  await page.getByRole("tablist", { name: "운영 탭" }).getByRole("tab", { name: tab }).click();
  await expect(page.locator(ready).first()).toBeVisible();
};

const openHeatmap = (query: string, ready: string): CardlessView["open"] =>
  openPage(`/heatmap?${query}`, ready, (scenario) => seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE)));

const openJournal: CardlessView["open"] = async (page) => {
  await page.goto("/journal");
  await page.getByTestId("journal-enable-demo").click();
  await expect(page.locator(".jrn-row").first()).toBeVisible();
};

const openAnalytics: CardlessView["open"] = async (page, scenario) => {
  await openJournal(page, scenario);
  await page.getByTestId("journal-go-analytics").click();
  await expect(page.locator(".jrn-an-hero")).toBeVisible();
};

const openBacktest = (tab: string): CardlessView["open"] => async (page, scenario) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.locator('[data-kpi="total"]')).not.toHaveAttribute("data-value", "");
  await page.getByRole("tablist", { name: "결과 보기" }).getByRole("tab", { name: tab, exact: true }).click();
  await expect(page.locator(".bt-tabpanel:not([hidden]) .page-section-title").first()).toBeVisible();
};

const WORK_VIEWS: readonly CardlessView[] = [
  { name: "히트맵 목록", open: openHeatmap("view=list", ".hm-list-group"), boxes: ".hm-list-group", titles: ["page-frame-title"], dividers: 0 },
  { name: "히트맵 테마별", open: openHeatmap("view=board&map=themes", ".hm-group"), boxes: ".hm-group", titles: ["page-frame-title", "page-part-title"], dividers: 0 },
  { name: "히트맵 테마 크게", open: openHeatmap("zoom=chips", ".hm-zoom-side"), boxes: ".hm-zoom-side", titles: ["page-frame-title", "page-section-title"], dividers: 0 },
  { name: "매매 복기", open: openJournal, boxes: ".jrn-list-col, .jrn-detail-col", titles: ["page-frame-title", "page-section-title", "page-part-title"], dividers: 1 },
  { name: "매매 복기 수익 분석", open: openAnalytics, boxes: ".jrn-an-hero", titles: ["page-frame-title", "page-section-title"], dividers: 0 },
  ...["성과", "거래", "검증"].map((tab): CardlessView => ({
    name: `백테스트 ${tab}`,
    open: openBacktest(tab),
    boxes: ".bt-result-pane, .bt-tabpanel:not([hidden]) > .bt-section:first-child",
    titles: ["page-frame-title", "page-section-title", "page-part-title"],
    dividers: 0,
  })),
];

const OPS_VIEWS: readonly CardlessView[] = [
  { name: "운영 서비스 상태", open: openOps("서비스 상태", ".ops-columns"), boxes: ".sys-card", titles: ["page-frame-title", "page-part-title"], dividers: 0 },
  { name: "운영 수집 현황판", open: openOps("수집 현황판", "[aria-labelledby=collector-keys]"), boxes: ".sys-card:not([aria-labelledby=collector-today]), .collector-change", titles: ["page-frame-title", "page-part-title"], dividers: 0 },
  { name: "운영 공지·메시지", open: openOps("공지·메시지", ".ops-broadcast"), boxes: ".ops-comm-card", titles: ["page-frame-title", "page-part-title"], dividers: 0 },
  { name: "운영 신고·제재", open: openOps("신고·제재", ".ops-moderation"), boxes: ".ops-comm-card", titles: ["page-frame-title", "page-part-title"], dividers: 0 },
  { name: "운영 요청사항", open: openOps("요청사항", ".rq-pane"), boxes: ".rq-list-top, .rq-pane", titles: ["page-frame-title"], dividers: 1 },
];

const CARDLESS_VIEWS: readonly CardlessView[] = [
  {
    name: "시장 종합",
    open: async (page, scenario) => {
      serveMarketRankings(scenario);
      await openMarket(page);
    },
    boxes: ".mk-card, .mk-mcol, .iv-market, .iv-who, .rt-rotation, .rt-sectors, .wl-wall, .wl-featured, .mk-disc-list",
    titles: ["page-frame-title", "page-section-title", "page-part-title"],
    dividers: 0,
  },
  { name: "ETF 동시 매집", open: openPage("/etf?tab=accumulation", ".etf-acc-table tbody tr"), boxes: ".etf-acc-radar, .etf-acc-table, .etf-summary-cell", titles: ["page-frame-title", "page-section-title"], dividers: 0 },
  { name: "ETF 자금 흐름", open: openPage("/etf?tab=flows", ".etf-flow-bar-row"), boxes: ".etf-flow-rank-box, .etf-summary-cell", titles: ["page-frame-title", "page-section-title"], dividers: 0 },
  { name: "ETF 구성", open: openPage("/etf?code=444200&tab=holdings", ".etf-treemap"), boxes: ".etf-panel > .etf-card:not(.etf-card-wide)", titles: ["page-frame-title", "page-section-title"], dividers: 1 },
  { name: "ETF 겹침", open: openPage("/etf?tab=overlap&basket=444200,091160", ".etf-unique-item"), boxes: ".etf-overlap-top > :first-child", titles: ["page-frame-title", "page-section-title", "page-part-title"], dividers: 1 },
  { name: "게시판 목록", open: openPage("/board", ".bl-row", serveBoard), boxes: ".bl-list", titles: ["page-frame-title"], dividers: 0 },
  { name: "게시판 글", open: openPage("/board/post-1", ".board-comment-item", serveBoard), boxes: ".board-detail-card, .bl-read", titles: ["page-frame-title", "page-section-title", "page-part-title"], dividers: 1 },
  { name: "요청사항 새 요청", open: openPage("/requests", ".rq-form", serveRequests), boxes: ".rq-pane", titles: ["page-frame-title", "page-part-title"], dividers: 1 },
  ...WORK_VIEWS,
  ...OPS_VIEWS,
  { name: "요청사항 답변", open: openPage("/requests/request-1", ".rq-msg", serveRequests), boxes: ".rq-pane", titles: ["page-frame-title", "page-part-title"], dividers: 1 },
];

const backgroundOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).backgroundColor);

const tokenColor = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.background = `var(${name})`;
    document.documentElement.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, token);

async function expectSurfaces(page: Page, selectors: readonly string[], color: string): Promise<void> {
  for (const selector of selectors) await expect.poll(() => backgroundOf(page, selector), selector).toBe(color);
}

async function openMarket(page: Page): Promise<void> {
  await page.goto("/market?view=breadth");
  await expect(section(page, "disclosures").locator(".mk-disc-item").first()).toBeVisible();
  await section(page, "leaders").scrollIntoViewIfNeeded();
  await expect(section(page, "leaders").locator(".iv-market")).toHaveCount(2);
  await section(page, "breadth").scrollIntoViewIfNeeded();
  await expect(section(page, "breadth").locator(".wl-stock").first()).toBeVisible();
  await main(page).evaluate((root) => root.scrollTo({ top: 0, behavior: "instant" }));
}

async function contentBox(page: Page) {
  return page.locator("main.page-stage .page-frame").evaluate((frame) => {
    const title = frame.querySelector(".page-frame-title")!.getBoundingClientRect();
    const body = frame.querySelector(".page-frame-body")!.getBoundingClientRect();
    const stage = frame.closest(".page-stage")!;
    const stageLeft = stage.getBoundingClientRect().left;
    return {
      width: Math.round(body.width),
      titleOffset: Math.round(title.left - body.left),
      titleGap: Math.round(body.top - title.bottom),
      sideDifference: Math.round(Math.abs(body.left - stageLeft - (stageLeft + stage.clientWidth - body.right))),
    };
  });
}

for (const theme of THEMES) {
  test(`${theme}: 카드 없는 페이지와 차트는 둘레까지 같은 바탕을 쓰고 창 면만 다르며 홈도 같은 바탕을 쓴다`, async ({ page, scenario }) => {
    await useLook(page, theme);
    serveMarketRankings(scenario);
    seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
    serveRequests(scenario);
    serveBacktest(scenario);
    await openMarket(page);
    const shared = await tokenColor(page, "--page-bg");
    const base = await tokenColor(page, "--bg");
    const windowColor = await tokenColor(page, "--surface");
    const find = await tokenColor(page, "--raised");
    expect(new Set([shared, base, windowColor, find]).size).toBe(4);
    await expectSurfaces(page, [...FRAME_SURFACES, ".page-stage"], shared);
    await expect.poll(() => backgroundOf(page, ".page-find")).toBe(find);

    const rail = page.getByRole("navigation", { name: "옆 막대" });
    for (const name of ["ETF", "요청사항", "히트맵", "매매 복기", "백테스트"]) {
      await rail.getByRole("link", { name, exact: true }).click();
      await expect(page.getByRole("main", { name, exact: true })).toBeVisible();
      await expectSurfaces(page, [...FRAME_SURFACES, ".page-stage"], shared);
    }
    await rail.getByRole("link", { name: "차트", exact: true }).click();
    await expect(page.locator(".page-stage")).toHaveCount(0);
    await expect(page.locator("[data-cardless]")).toHaveCount(0);
    await expectSurfaces(page, [...FRAME_SURFACES, ".drawing-toolbar"], shared);
    await expectSurfaces(page, [".window-frame", ".window-frame[data-kind=chart]"], windowColor);
    await expect.poll(() => backgroundOf(page, ".shell-search")).toBe(find);

    await rail.getByRole("link", { name: "홈", exact: true }).click();
    await expect(page.getByTestId("logged-in-home")).toBeVisible();
    await expect(page.locator(".app-shell[data-cardless][data-page-bg]")).toHaveCount(1);
    await expectSurfaces(page, [...FRAME_SURFACES, ".page-stage"], shared);
  });

  for (const path of ["/", "/market"]) {
    test(`${theme}: ${path}를 처음 여는 동안 뼈대 화면도 같은 바탕이다`, async ({ page, scenario }) => {
      await useLook(page, theme);
      const held = scenario.hold((url, request) => request.method() === "GET" && url.pathname.startsWith("/api/layouts/"));
      await page.goto(path);
      await held.received;
      await expect(page.locator("[data-shell-skeleton]")).toBeVisible();
      const shared = await tokenColor(page, "--page-bg");
      await expectSurfaces(page, FRAME_SURFACES, shared);
      held.reply({ body: scenario.documents.layout(DEFAULT_LAYOUT_ID) });
      await expect(page.locator("[data-shell-skeleton]")).toHaveCount(0);
      await expectSurfaces(page, FRAME_SURFACES, shared);
    });
  }
}

const boxLooks = (page: Page, selector: string) =>
  page.locator("main.page-stage").locator(selector).evaluateAll((nodes) => [
    ...new Set(nodes.map((node) => {
      const style = getComputedStyle(node);
      return `${style.backgroundColor} ${style.padding} ${style.borderTopWidth}`;
    })),
  ]);

const heavyTexts = (page: Page) =>
  page.locator("main.page-stage").evaluate((root) => {
    const found = new Map<string, Set<string>>();
    for (const element of root.querySelectorAll("*")) {
      const style = getComputedStyle(element);
      const hasText = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "");
      if (!hasText || Number(style.fontWeight) < 700) continue;
      const kind = ["page-frame-title", "page-section-title", "page-part-title"].find((name) => element.closest(`.${name}`) !== null) ?? element.className.toString();
      found.set(kind, (found.get(kind) ?? new Set()).add(`${style.fontSize} ${style.fontWeight}`));
    }
    return Object.fromEntries([...found].map(([kind, looks]) => [kind, [...looks]]));
  });

const splitDividers = (page: Page) =>
  page.locator("main.page-stage .page-split").evaluateAll((nodes) =>
    nodes.map((node) => getComputedStyle(node, "::before")).filter((line) => line.display !== "none").map((line) => line.width),
  );

for (const view of CARDLESS_VIEWS) {
  test(`${view.name}: 카드 상자가 없고 굵기 700은 28·24·18px 제목에만 쓰며 목록과 내용은 1px 세로선으로 나눈다`, async ({ page, scenario }) => {
    await view.open(page, scenario);
    expect(await boxLooks(page, view.boxes)).toEqual([CLEAR_BOX]);
    expect(await heavyTexts(page)).toEqual(Object.fromEntries(view.titles.map((title) => [title, TITLE_LOOKS[title]])));
    expect(await splitDividers(page)).toEqual(Array.from({ length: view.dividers }, () => "1px"));
  });
}

test("히트맵 테마 크게 보기의 요약 줄은 옆 칸 높이만큼 늘어나지 않는다", async ({ page, scenario }) => {
  await openHeatmap("zoom=chips", ".hm-zoom-side .hm-summary")(page, scenario);
  const side = page.locator(".hm-zoom-side");
  const summary = (await side.locator(".hm-summary").boundingBox())!;
  const area = (await side.boundingBox())!;
  expect(summary.height).toBeLessThan(area.height / 4);
});

for (const theme of THEMES) {
  test(`${theme}: 매매 복기와 백테스트에 남는 면은 옅은 면이다`, async ({ page, scenario }) => {
    await useLook(page, theme);
    await openAnalytics(page, scenario);
    await page.getByRole("group", { name: "기간별 보기" }).getByRole("button", { name: "달력", exact: true }).click();
    const well = await tokenColor(page, "--page-well");
    await expectSurfaces(page, ["button.jrn-cal-c:not(.jrn-cal-up, .jrn-cal-dn, .jrn-cal-empty, .jrn-cal-out)"], well);
    await openBacktest("검증")(page, scenario);
    await expectSurfaces(page, [".bt-code-pane", ".bt-verdict", ".bt-checks li"], well);
  });
}

for (const width of [1440, 1920]) {
  test(`${width}px ETF 겹침의 가로선은 구획마다 하나씩이고 붙어 겹치지 않는다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width, height: 900 });
    await openPage("/etf?tab=overlap&basket=444200,091160", ".etf-unique-item")(page, scenario);
    const lines = await page.locator(".etf-panel").evaluate((panel) =>
      [...panel.querySelectorAll(":scope > *, :scope > * > *")]
        .filter((node) => getComputedStyle(node).borderTopWidth !== "0px")
        .map((node) => Math.round(node.getBoundingClientRect().top)),
    );
    const rows = [...new Set(lines)].sort((a, b) => a - b);
    expect(rows.length).toBeGreaterThan(0);
    for (const [index, top] of rows.entries()) if (index > 0) expect(top - rows[index - 1]!).toBeGreaterThan(48);
  });
}

test("요청사항의 목록 제목과 오른쪽 제목은 같은 높이에 놓인다", async ({ page, scenario }) => {
  serveRequests(scenario);
  for (const url of ["/requests", "/requests/request-1"]) {
    await page.goto(url);
    await expect(page.locator(".rq-pane .page-part-title")).toBeVisible();
    const tops = await page.locator("main.page-stage .page-part-title").evaluateAll((nodes) =>
      nodes.map((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        return [box.top, box.height];
      }),
    );
    expect(tops).toHaveLength(2);
    expect(tops[0]).toEqual(tops[1]);
  }
});

test("카드 없는 페이지 옆에 연 소통 판의 글은 판 안 제목 크기를 지킨다", async ({ page, scenario }) => {
  serveBoard(scenario);
  await page.goto("/etf");
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^게시판/ }).click();
  const panel = page.getByTestId("comm-panel");
  await panel.locator(".bl-mini").first().click();
  await expect(panel.locator(".board-detail-title")).toHaveCSS("font-size", "17px");
  await expect(panel.locator(".board-comments-title")).toHaveCSS("font-size", "15px");
  await expect(panel.locator(".board-detail-card")).toHaveCSS("border-radius", "8px");
});

test.describe("2560×1300", () => {
  test.use({ viewport: { width: 2560, height: 1300 } });

  for (const view of CARDLESS_VIEWS) {
    test(`${view.name}: 본문은 1656px로 가운데 놓이고 제목은 본문 왼쪽 선에서 24px 위에 있다`, async ({ page, scenario }) => {
      await view.open(page, scenario);
      expect(await contentBox(page)).toEqual({ width: 1656, titleOffset: 0, titleGap: 24, sideDifference: 0 });
    });
  }
});
