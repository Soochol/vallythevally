import type { Page } from "@playwright/test";
import { tradingMs, tradingStamp } from "./fixtures/direct-app";
import { CommunityFixture, makeSamplePost } from "./fixtures/community";
import { FakeFeedHub, showFeedHubMeta } from "./fixtures/feed-hub";
import { hubExpected, hubTrade } from "./fixtures/krx-only-opening";
import { expect, pollSaved, type Scenario, test as base } from "./harness";
import { openPhoneMenuItem, PHONE } from "./phone";

const test = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

test.use({ clockStart: tradingStamp("08:55:00") });

const CODE = "000660";

function seed(scenario: Scenario): void {
  new CommunityFixture(scenario, {
    posts: [makeSamplePost({ id: "p-hynix", title: "SK하이닉스 HBM 증설 일정 정리", symbols: [CODE] })],
    chatMessages: [{ id: 1, accountId: "user-2", authorName: "민수", authorIsOperator: false, isMine: false, hidden: false, createdAtMs: Date.parse("2026-11-09T08:54:00+09:00"), body: `$${CODE} 동시호가 어떤가요` }],
  });
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: [CODE], groups: [{ id: "g1", name: "반도체", symbols: [CODE] }] } : list)),
  });
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "SK하이닉스", kind: "common", market: "kospi", nxtEnabled: true } });
  scenario.on((url) => url.pathname === "/api/quotes", () => ({ body: [] }));
}

const subscribed = (hub: FakeFeedHub) => hub.messages().some((message) => message.type === "subscribe" && message.channel === "expected" && message.symbol === CODE);

const lastTradeYesterday = (hub: FakeFeedHub) => hubTrade(hub, CODE, { atMs: tradingMs("08:49:59") - 86_400_000, price: 99_500, previousClose: 100_000 });
const announceExpected = (hub: FakeFeedHub) => hubExpected(hub, CODE, tradingMs("08:55:01"), 101_970, 99_000);
const announceFirstTrade = (hub: FakeFeedHub) => hubTrade(hub, CODE, { atMs: tradingMs("09:00:20"), price: 101_970, previousClose: 99_000 });

async function shot(page: Page, name: string): Promise<void> {
  const folder = process.env.VALLY_E2E_SHOTS;
  if (folder) await page.screenshot({ path: `${folder}/${name}.png` });
}

const groupRate = (page: Page) => page.locator(".phone-watch-memo-rate");
const boardTag = (page: Page) => page.getByTestId("phone-board-post").locator(`[data-symbol="${CODE}"]`);
const chatChip = (page: Page) => page.locator(".ch-sym-rate");

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("관심 그룹 평균·게시판 목록·채팅이 예상체결가에 *를 붙이고 첫 체결 뒤에는 붙이지 않는다", async ({ page, scenario, hub }) => {
    seed(scenario);
    await page.goto("/?screen=watch");
    lastTradeYesterday(hub);
    await pollSaved(() => subscribed(hub)).toBe(true);

    announceExpected(hub);
    await expect(groupRate(page)).toHaveText("▲ 3.00%* 예상체결");
    await shot(page, "phone-group-expected");

    await openPhoneMenuItem(page, "커뮤니티");
    await expect(boardTag(page)).toHaveText("SK하이닉스+3.00%* 예상체결");
    await shot(page, "phone-board-expected");

    await openPhoneMenuItem(page, "채팅");
    await expect(chatChip(page)).toHaveText("+3.00%* 예상체결");
    await shot(page, "phone-chat-expected");

    await page.goBack();
    await page.goBack();
    await expect(groupRate(page)).toHaveText("▲ 3.00%* 예상체결");
    announceFirstTrade(hub);
    await expect(groupRate(page)).toHaveText("▲ 3.00%");
    await shot(page, "phone-group-traded");

    await page.goForward();
    await expect(boardTag(page)).toHaveText("SK하이닉스+3.00%");
    await shot(page, "phone-board-traded");

    await page.goForward();
    await expect(chatChip(page)).toHaveText("+3.00%");
    await shot(page, "phone-chat-traded");
  });
});

test("PC에서 관심종목을 띄운 채 연 채팅은 첫 체결이 오면 열린 채로 *를 떼어낸다", async ({ page, scenario, hub }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seed(scenario);
  await page.goto("/");
  lastTradeYesterday(hub);
  await pollSaved(() => subscribed(hub)).toBe(true);
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();

  announceExpected(hub);
  await expect(chatChip(page)).toHaveText("+3.00%* 예상체결");
  await shot(page, "desktop-chat-expected");

  announceFirstTrade(hub);
  await expect(chatChip(page)).toHaveText("+3.00%");
  await shot(page, "desktop-chat-traded");
});
