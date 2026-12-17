import type { FeedClientMessage } from "../src/api/generated/contract/FeedClientMessage";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { WHALE_STREAM_SYMBOL } from "../src/feed/frame";
import type { StreamRef } from "../src/feed/protocol";
import { whaleSummaryRowOf } from "../src/test/whaleSummary";
import { FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import type { PublicSession } from "./fixtures/public-mode-data";
import { DEFAULT_LAYOUT_ID, expect, test as base, type Scenario } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const WHALES: StreamRef = { channel: "whales", venue: "combined", symbol: WHALE_STREAM_SYMBOL };
const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const sec = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);

const test = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

function whaleLayout(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "whale", link: "a", kind: "whale" },
  ];
  const group = (id: string, tab: string) => ({ kind: "group" as const, id, tabs: [tab], active: tab });
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: {
      v: 1,
      dock: {
        root: { kind: "split", dir: "row", ratio: 0.45, first: group("g1", "cell-0"), second: group("g2", "whale") },
        floats: [],
      },
      canvas: null,
    },
    revision: layout.revision + 1,
  });
}

const whaleSubscribes = (hub: FakeFeedHub) =>
  hub
    .messages()
    .filter((m): m is Extract<FeedClientMessage, { type: "subscribe" }> => m.type === "subscribe" && m.channel === "whales" && m.venue === "combined" && m.symbol === WHALE_STREAM_SYMBOL);

test("공개 모드 로그인 뒤 고래 창은 허브 스냅샷·델타·재연결 resumeAfter·수집 끊김 배지를 반영한다", async ({ page, scenario, hub }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  whaleLayout(scenario);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  const win = page.getByTestId("whale-window");
  await expect(win).toBeVisible();
  await expect.poll(() => whaleSubscribes(hub).length).toBe(1);

  hub.push(WHALES, {
    channel: "whales",
    data: {
      reset: true,
      watchedCount: 2_650,
      events: [
        { id: 3, at: sec("10:00:03"), code: "005930", side: "buy", price: 75_000, quantity: 3_000, amountWon: 225_000_000 },
        { id: 2, at: sec("10:00:02"), code: "000660", side: "sell", price: 180_000, quantity: 1_000, amountWon: 180_000_000 },
        { id: 1, at: sec("10:00:01"), code: "035420", side: "buy", price: 210_000, quantity: 700, amountWon: 147_000_000 },
      ],
      summaries: [
        whaleSummaryRowOf("005930", [{ at: sec("10:00:03"), signedWon: 225_000_000 }]),
        whaleSummaryRowOf("000660", [{ at: sec("10:00:02"), signedWon: -180_000_000 }]),
        whaleSummaryRowOf("035420", [{ at: sec("10:00:01"), signedWon: 147_000_000 }]),
      ],
    },
  });

  const rows = win.locator("tbody tr[data-symbol]");
  await expect(rows).toHaveCount(2);
  await win.getByRole("radio", { name: "체결", exact: true }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute("data-symbol", "005930");
  await expect(win.getByTestId("whale-status-badge")).toHaveCount(0);

  hub.push(WHALES, {
    channel: "whales",
    data: {
      reset: false,
      watchedCount: 2_650,
      events: [{ id: 4, at: sec("10:00:05"), code: "000660", side: "buy", price: 181_000, quantity: 1_500, amountWon: 271_500_000 }],
      summaries: [
        whaleSummaryRowOf("000660", [{ at: sec("10:00:02"), signedWon: -180_000_000 }, { at: sec("10:00:05"), signedWon: 271_500_000 }]),
      ],
    },
  });

  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveAttribute("data-symbol", "000660");

  hub.open()[0]!.close(1006, "");
  await expect(win.getByTestId("whale-status-badge")).toContainText("수집 끊김");
  await expect(rows).toHaveCount(4);

  await expect.poll(() => whaleSubscribes(hub).length).toBe(2);
  expect(whaleSubscribes(hub)[1]).toMatchObject({ resumeAfter: 2, resumeEpoch: hub.epoch });
  await expect(win.getByTestId("whale-status-badge")).toHaveCount(0);
  await expect(rows).toHaveCount(4);

  const whaleSymbolId = hub.symbolId(WHALE_STREAM_SYMBOL);
  hub.open()[0]!.sendText({ type: "source", channel: "whales", venue: "combined", symbolId: whaleSymbolId, state: "interrupted" });
  await expect(win.getByTestId("whale-status-badge")).toContainText("수집 끊김");
  await win.evaluate((element) => {
    element.style.width = "340px";
  });
  expect(await win.locator(".win-toolbar").evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expect(win.getByRole("button", { name: "고래 기준 금액" })).toBeInViewport({ ratio: 1 });
  const toolbarBoxes = await win.locator(".win-toolbar").evaluate((toolbar) => {
    const bar = toolbar.getBoundingClientRect();
    const items = [toolbar.querySelector(".ui-seg"), toolbar.querySelector("[data-testid=whale-status-badge]"), toolbar.querySelector("[data-testid=whale-threshold]")].map((element) => element!.getBoundingClientRect());
    return { bar: { left: bar.left, right: bar.right }, items: items.map((box) => ({ left: box.left, right: box.right })) };
  });
  expect(toolbarBoxes.items.every((box) => box.left >= toolbarBoxes.bar.left && box.right <= toolbarBoxes.bar.right)).toBe(true);
  for (let index = 1; index < toolbarBoxes.items.length; index += 1) expect(toolbarBoxes.items[index]!.left).toBeGreaterThanOrEqual(toolbarBoxes.items[index - 1]!.right);
  await expect(rows).toHaveCount(4);

  hub.open()[0]!.sendText({ type: "source", channel: "whales", venue: "combined", symbolId: whaleSymbolId, state: "restored" });
  await expect(win.getByTestId("whale-status-badge")).toHaveCount(0);
  await expect(rows).toHaveCount(4);
  expect(scenario.live.opened).toBe(0);
});

test("허브가 WHALE:ALL을 unsupported_stream으로 거절하면 원천 미연결 빈 상태를 보인다", async ({ page, scenario, hub }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  whaleLayout(scenario);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  const win = page.getByTestId("whale-window");
  await expect(win).toBeVisible();
  await expect.poll(() => whaleSubscribes(hub).length).toBe(1);

  hub.open()[0]!.sendText({ type: "rejected", channel: "whales", venue: "combined", symbol: WHALE_STREAM_SYMBOL, reason: "unsupported_stream" });

  await expect(win).toContainText("고래 체결 원천이 연결되지 않았습니다");
  await expect(win.getByRole("status", { name: "고래 체결을 불러오는 중" })).toHaveCount(0);
  expect(scenario.live.opened).toBe(0);
});
