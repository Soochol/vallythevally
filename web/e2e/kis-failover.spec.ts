import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import { FORBIDDEN_WORDS, secondaryBarsReply } from "./fixtures/kis-failover";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, type Scenario, test as base } from "./harness";

const CODE = "005930";
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const HISTORY = Array.from({ length: 6 }, (_, i) => ({ t: Date.parse(`2026-11-09T09:${String(i * 5).padStart(2, "0")}:00+09:00`) / 1000, o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 100 }));

const test = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

const badge = (page: Page) => cell(page).getByTestId("secondary-badge");
const banner = (page: Page) => page.locator('[data-testid="shell-banner"][data-banner="secondary"]');

function minuteChart(scenario: Scenario, serve: () => "kiwoom" | "kis" = () => "kiwoom") {
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "5m", () => {
    const body = { symbol: CODE, venue: "combined", period: "5m", bars: HISTORY, current: null, nextBefore: null, seq: 500 };
    return serve() === "kis" ? secondaryBarsReply(body) : { body };
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [{ id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

const subscribed = (hub: FakeFeedHub) => hub.messages().filter((m) => m.type === "subscribe" && m.channel === "bars").length;

const sourceState = (hub: FakeFeedHub, state: string) =>
  hub.open()[0]!.sendText({ type: "source", symbolId: hub.symbolId(CODE), channel: "bars", venue: "combined", state } as never);

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  const phone = viewport.width < 600;
  const shown = (locator: Locator) => (phone ? expect(locator).toBeHidden() : expect(locator).toBeVisible());
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("허브가 보조 시세를 알리면 칸 배지와 배너가 뜨고, 주 시세로 돌아오면 거둔다", async ({ page, scenario, hub }) => {
      minuteChart(scenario);
      await page.goto("/");
      await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(HISTORY.length));
      await expect.poll(() => subscribed(hub)).toBe(1);
      await expect(badge(page)).toHaveCount(0);

      sourceState(hub, "secondary");
      await expect(badge(page)).toHaveText("보조 시세");
      await shown(badge(page));
      await expect(banner(page)).toContainText("보조 시세로 보여 드립니다(VI·프로그램·거래원 제외)");
      await expect(banner(page)).not.toContainText(FORBIDDEN_WORDS);
      if (!phone) {
        await badge(page).click();
        await expect(page.getByTestId("secondary-badge-detail")).toContainText("VI·프로그램·거래원은 받지 못합니다");
        await expect(page.getByTestId("secondary-badge-detail")).not.toContainText(FORBIDDEN_WORDS);
        await expect(badge(page)).not.toContainText(FORBIDDEN_WORDS);
      }

      sourceState(hub, "restored");
      await expect(badge(page)).toHaveCount(0);
      await expect(banner(page)).toHaveCount(0);
    });

    test("모르는 원천 상태는 보조 시세로 보지 않는다", async ({ page, scenario, hub }) => {
      minuteChart(scenario);
      await page.goto("/");
      await expect.poll(() => subscribed(hub)).toBe(1);
      sourceState(hub, "tertiary");
      await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(HISTORY.length));
      await expect(badge(page)).toHaveCount(0);
      await expect(banner(page)).toHaveCount(0);
    });

    test("봉을 보조 시세로 받으면 배지가 뜨고, 주 시세가 돌아오면 한 번의 다시 받기로 교체하고 거둔다", async ({ page, scenario }) => {
      let recovered = false;
      minuteChart(scenario, () => (recovered ? "kiwoom" : "kis"));
      await page.clock.install({ time: new Date("2026-12-07T10:00:00+09:00") });
      await page.goto("/");
      const chart = chartOf(cell(page));
      await expect(chart).toHaveAttribute("data-origin", "kis");
      await expect(badge(page)).toHaveText("보조 시세");
      await shown(badge(page));
      await expect(banner(page)).toBeVisible();
      await expect(cell(page).getByTestId("saved-badge")).toHaveCount(0);
      await expect(cell(page).getByTestId("saved-edge")).toHaveCount(0);
      recovered = true;
      await page.clock.fastForward(40_000);
      await expect(badge(page)).toHaveCount(0);
      await expect(chart).not.toHaveAttribute("data-origin", "kis");
      await expect(banner(page)).toHaveCount(0);
    });
  });
}
