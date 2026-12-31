import type { Page } from "@playwright/test";
import { expect, test, type Scenario } from "./harness";
import { serveBacktest } from "./fixtures/backtest-data";
import { serveBoard, serveRequests } from "./fixtures/cardless-samples";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { serveMarketRankings } from "./fixtures/market-data";
import {
  PAGE_UI_CEILINGS,
  UI_CEILINGS,
  measurePageBaseline,
  measureUi,
  measureUiDetails,
  type PageUiMetrics,
  type UiMetrics,
} from "./ui-audit";
import { CLOCK, openTradingWorkspace, seedWatchlist, serveMarketData, useLook } from "./ui-audit-data";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: CLOCK });

const LABELS: Record<keyof UiMetrics, string> = {
  borderSides: "보이는 테두리 변 수",
  controlHeights: "조작부 높이 가짓수",
  directionTextPercent: "등락색 글자 비율(%)",
  semiboldTextPercent: "600 이상 굵기 글자 비율(%)",
};

const PAGE_STARTS: readonly number[] = [20];
const PAGE_METRIC_KEYS: readonly (keyof PageUiMetrics)[] = ["borderSides", "controlHeights", "semiboldTextPercent"];

interface PageAuditView {
  readonly name: string;
  readonly open: (page: Page, scenario: Scenario) => Promise<void>;
  readonly ceilings?: Partial<PageUiMetrics>;
  readonly ownStarts?: readonly string[];
}

interface PageAuditGroup {
  readonly group: string;
  readonly prepare: (page: Page, scenario: Scenario) => Promise<void>;
  readonly views: readonly PageAuditView[];
}

async function waitPageReady(page: Page): Promise<void> {
  await expect(page.locator("main.page-stage")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

const openUrl = (url: string): PageAuditView["open"] => async (page) => {
  await page.goto(url);
  await waitPageReady(page);
};

async function prepareBase(page: Page, scenario: Scenario): Promise<void> {
  await useLook(page);
  seedWatchlist(scenario);
}

const HEADLINE_CEILINGS: Partial<PageUiMetrics> = { semiboldTextPercent: 24 };

const PAGE_AUDIT_GROUPS: readonly PageAuditGroup[] = [
  {
    group: "홈",
    prepare: async (page, scenario) => {
      await prepareBase(page, scenario);
      serveMarketData(scenario);
      serveMarketRankings(scenario);
    },
    views: [
      { name: "market-flow", open: openUrl("/?view=flow") },
      { name: "market-rotation", open: openUrl("/?view=rotation"), ownStarts: ["button.home-row"] },
      { name: "market-breadth", open: openUrl("/?view=breadth"), ceilings: HEADLINE_CEILINGS, ownStarts: ["b.num"] },
    ],
  },
  {
    group: "히트맵",
    prepare: async (page, scenario) => {
      await prepareBase(page, scenario);
      seedHeatmapThemes(scenario, HEATMAP_TABLE);
    },
    views: [
      { name: "heatmap-list", open: openUrl("/heatmap?view=list"), ceilings: HEADLINE_CEILINGS, ownStarts: ["li.hm-theme-side"] },
      { name: "heatmap-board-all", open: openUrl("/heatmap?view=board&map=all"), ceilings: HEADLINE_CEILINGS },
      { name: "heatmap-board-themes", open: openUrl("/heatmap?view=board&map=themes") },
      { name: "heatmap-zoom", open: openUrl("/heatmap?zoom=chips") },
    ],
  },
  {
    group: "ETF",
    prepare: prepareBase,
    views: [
      { name: "etf", open: openUrl("/etf") },
      { name: "etf-fund", open: openUrl("/etf?code=444200") },
    ],
  },
  {
    group: "게시판",
    prepare: async (page, scenario) => {
      await prepareBase(page, scenario);
      serveBoard(scenario);
    },
    views: [
      { name: "board-list", open: openUrl("/board") },
      { name: "board-post", open: openUrl("/board/post-1") },
    ],
  },
  {
    group: "요청사항",
    prepare: async (page, scenario) => {
      await prepareBase(page, scenario);
      serveRequests(scenario);
    },
    views: [
      { name: "requests-new", open: openUrl("/requests") },
      { name: "requests-answer", open: openUrl("/requests/request-1") },
    ],
  },
  {
    group: "매매 복기",
    prepare: prepareBase,
    views: [
      {
        name: "journal-studio",
        open: async (page) => {
          await page.goto("/journal");
          const enableDemo = page.getByTestId("journal-enable-demo");
          await expect(enableDemo).toBeVisible();
          await enableDemo.click();
          await expect(enableDemo).toBeHidden();
          await waitPageReady(page);
        },
      },
      {
        name: "journal-income-day",
        open: async (page) => {
          await page.getByTestId("journal-go-analytics").click();
          await expect(page.getByTestId("income-table")).toBeVisible();
          await waitPageReady(page);
        },
      },
      {
        name: "journal-income-month",
        ceilings: HEADLINE_CEILINGS,
        open: async (page) => {
          await page.getByRole("button", { name: "월간", exact: true }).click();
          await page.getByRole("button", { name: "보유 포함", exact: true }).click();
          await expect(page.getByTestId("income-table")).toContainText("보유");
          await waitPageReady(page);
        },
      },
    ],
  },
  {
    group: "백테스트",
    prepare: async (page, scenario) => {
      await prepareBase(page, scenario);
      serveBacktest(scenario);
    },
    views: [
      {
        name: "backtest-perf",
        open: async (page) => {
          await page.goto("/backtest");
          await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();
          await expect(page.locator(".bt-headline-title")).toBeVisible();
          await waitPageReady(page);
        },
      },
      {
        name: "backtest-trades",
        open: async (page) => {
          await page.getByRole("button", { name: "표로 보기" }).click();
          await expect(page.getByRole("region", { name: "거래 내역" })).toBeVisible();
          await waitPageReady(page);
        },
      },
      {
        name: "backtest-code",
        open: async (page) => {
          await page.getByRole("group", { name: "전략", exact: true }).getByRole("button", { name: "전략 코드" }).click();
          await expect(page.getByRole("textbox", { name: "전략 코드" })).toBeVisible();
          await waitPageReady(page);
        },
      },
      {
        name: "backtest-new",
        open: async (page) => {
          await page.getByRole("button", { name: "새 전략", exact: true }).click();
          await expect(page.getByRole("dialog", { name: "새 전략" })).toBeVisible();
          await waitPageReady(page);
        },
      },
    ],
  },
];

test("기본 작업 화면의 산만함 수치가 상한을 넘지 않는다", async ({ page, scenario }) => {
  await openTradingWorkspace(page, scenario);
  const metrics = await measureUi(page);
  test.info().annotations.push({ type: "ui-audit", description: JSON.stringify(metrics) });
  console.log(`ui-audit: ${JSON.stringify(metrics)}`);
  for (const key of Object.keys(LABELS) as (keyof UiMetrics)[]) {
    expect.soft(metrics[key], LABELS[key]).toBeLessThanOrEqual(UI_CEILINGS[key]);
  }
});

for (const group of PAGE_AUDIT_GROUPS) {
  test(`페이지 감사 ${group.group}`, async ({ page, scenario }) => {
    await group.prepare(page, scenario);
    for (const view of group.views) {
      await view.open(page, scenario);
      const details = await measureUiDetails(page);
      const baseline = await measurePageBaseline(page);
      const summary = JSON.stringify({
        name: view.name,
        ...details.metrics,
        heights: details.heights,
        frameInnerLeft: baseline.frameInnerLeft,
        actualStarts: baseline.actualStarts,
        unexpected: baseline.unexpected.map((u) => `${u.x}@${u.selector}(${u.kind}:${u.text.slice(0, 12)})`),
        borders: details.borderSamples.slice(0, 10).map((b) => `${b.selector}[${b.sides.join("")}]`),
        semibold: details.semiboldSamples.slice(0, 10).map((s) => `${s.selector}:${s.text.slice(0, 10)}`),
      });
      console.log(`page-audit: ${summary}`);
      test.info().annotations.push({ type: "page-audit", description: summary });
      for (const key of PAGE_METRIC_KEYS) {
        expect.soft(details.metrics[key], `${view.name} ${LABELS[key]}`).toBeLessThanOrEqual({ ...PAGE_UI_CEILINGS, ...view.ceilings }[key]);
      }
      expect.soft(baseline.expectedStarts, `${view.name} 기대 시작선`).toEqual(PAGE_STARTS);
      expect.soft(baseline.unexpected.filter(({ selector }) => !view.ownStarts?.includes(selector)), `${view.name} 기대 밖 시작선`).toEqual([]);
    }
  });
}
