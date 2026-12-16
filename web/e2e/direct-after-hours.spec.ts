import type { Page } from "@playwright/test";
import type { Venue } from "../src/api/generated/Venue";
import { afterHoursFrame, exchangeBookFrame, IP_REJECTED, type SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { CODE, hubStreams, kstMs, marketLayout, postToEngine, seedVaultKeys, sendTo, showDirectMeta, test, todayKst } from "./fixtures/direct-app";
import { KEY_ONE } from "./fixtures/vault-engine";
import { activateWindow, cell, expect, type Scenario } from "./harness";

const AFTER_HOURS_KEY = `after_hours|combined|${CODE}`;
const todayStamp = (hhmmss: string): string => `${todayKst().replaceAll("-", "")}${hhmmss}`;
const book = (page: Page) => page.getByTestId("book-window");
const ask = (page: Page) => book(page).getByTestId("book-total-ask");
const bid = (page: Page) => book(page).getByTestId("book-total-bid");
const clock = (page: Page) => book(page).getByTestId("footer-clock");

function setUp(scenario: Scenario, venue: Venue, nxtEnabled: boolean, kind: "common" | "etf" = "common"): void {
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  const state = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...state, venue, revision: state.revision + 1 });
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind, market: "kospi", nxtEnabled } });
}

async function open(page: Page, withKey: boolean): Promise<void> {
  if (withKey) await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, /^10호가/);
  await expect(book(page)).toBeVisible();
}

const directCarries = (kiwoom: SyntheticKiwoom): string[] => kiwoom.liveSockets().flatMap((socket) => kiwoom.registered(socket));

test.describe("장전 시간외 잔량의 직결·허브 경로", () => {
  test.use({ clockStart: todayStamp("083500") });

  test("통합 보기에서 키 사용자는 시간외 잔량을 직결로 받고 허브에는 시간외 구독이 남지 않는다", async ({ page, context, scenario, kiwoom, hub }) => {
    await showDirectMeta(context);
    setUp(scenario, "combined", false);
    await open(page, true);
    await expect.poll(() => directCarries(kiwoom)).toContain(`0E:${CODE}_AL`);
    await expect(clock(page)).toHaveAttribute("data-view", "after-hours");

    sendTo(kiwoom, KEY_ONE.appKey, afterHoursFrame(CODE, "083512", 13_770, 0));
    await expect(ask(page)).toHaveText("13,770");
    await expect(bid(page)).toHaveText("0");
    sendTo(kiwoom, KEY_ONE.appKey, afterHoursFrame(CODE, "083520", 0, 4_200));
    await expect(ask(page)).toHaveText("0");
    await expect(bid(page)).toHaveText("4,200");
    expect(hubStreams(hub)).not.toContain(AFTER_HOURS_KEY);
  });

  test("KRX 보기에서도 시간외 잔량과 호가를 모두 직결로 받는다", async ({ page, context, scenario, kiwoom, hub }) => {
    await showDirectMeta(context);
    setUp(scenario, "krx", true);
    await open(page, true);
    await expect.poll(() => directCarries(kiwoom)).toContain(`0E:${CODE}_AL`);
    await expect.poll(() => hubStreams(hub)).not.toContain(`book|krx|${CODE}`);
    await expect(clock(page)).toHaveAttribute("data-view", "after-hours");

    sendTo(kiwoom, KEY_ONE.appKey, afterHoursFrame(CODE, "083512", 13_770, 0));
    await expect(ask(page)).toHaveText("13,770");
    await expect(bid(page)).toHaveText("0");
    sendTo(kiwoom, KEY_ONE.appKey, afterHoursFrame(CODE, "083520", 0, 4_200));
    await expect(ask(page)).toHaveText("0");
    await expect(bid(page)).toHaveText("4,200");
    expect(hubStreams(hub)).not.toContain(AFTER_HOURS_KEY);
  });

  test("ETF가 직결로 받아 둔 시간외 값은 새로고침 뒤에도 보인다", async ({ page, context, scenario, kiwoom }) => {
    await showDirectMeta(context);
    setUp(scenario, "combined", false, "etf");
    await open(page, true);
    await expect(clock(page)).toHaveAttribute("data-view", "after-hours");
    await expect.poll(() => directCarries(kiwoom)).toContain(`0E:${CODE}_AL`);
    sendTo(kiwoom, KEY_ONE.appKey, afterHoursFrame(CODE, "083512", 13_770, 0));
    await expect(ask(page)).toHaveText("13,770");
    await expect(bid(page)).toHaveText("0");

    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, /^10호가/);
    await expect(clock(page)).toHaveAttribute("data-view", "after-hours");
    await expect(ask(page)).toHaveText("13,770");
    await expect(bid(page)).toHaveText("0");
  });

  test("NXT 보기는 호가를 직결로 받고 시간외 잔량이 와도 시계만 보인다", async ({ page, context, scenario, kiwoom, hub }) => {
    await showDirectMeta(context);
    setUp(scenario, "nxt", true);
    await open(page, true);
    await expect(clock(page)).toHaveAttribute("data-view", "clock");
    await expect.poll(() => directCarries(kiwoom)).toContain(`0D:${CODE}_AL`);
    await expect.poll(() => hubStreams(hub)).not.toContain(`book|nxt|${CODE}`);
    sendTo(kiwoom, KEY_ONE.appKey, afterHoursFrame(CODE, "083512", 13_770, 0));
    sendTo(kiwoom, KEY_ONE.appKey, exchangeBookFrame(CODE, 70_000, { ask: 0, bid: 0 }, { ask: 31, bid: 42 }));
    await expect(ask(page)).toHaveText("310");
    await expect(bid(page)).toHaveText("420");
    expect(hubStreams(hub)).not.toContain(AFTER_HOURS_KEY);
    await expect(book(page).getByRole("button", { name: /시간외|정규장/ })).toHaveCount(0);
  });

  test("직결 자리가 없으면 시간외 잔량은 허브에서 오고 화면에 나온다", async ({ page, context, scenario, kiwoom, hub, owners }) => {
    await showDirectMeta(context);
    owners.answers.claim = { status: 409, body: { code: "key_in_use", place: "app", sinceMs: 1_700_000_000_000 } };
    setUp(scenario, "combined", false);
    await open(page, true);
    await expect.poll(() => hubStreams(hub)).toContain(AFTER_HOURS_KEY);
    hub.push({ channel: "after_hours", venue: "combined", symbol: CODE }, { channel: "after_hours", data: { atMs: kstMs("08:35:12"), totalAsk: 13_770, totalBid: 0 } });
    await expect(ask(page)).toHaveText("13,770");
    await expect(bid(page)).toHaveText("0");
    expect(kiwoom.sockets).toHaveLength(0);
  });

  for (const venue of ["combined", "krx"] as const) {
    test(`${venue} 보기에서 직결이 허브로 바뀌며 더 이른 시각의 스냅숏이 와도 화면은 이른 값으로 되돌아가지 않는다`, async ({ page, context, scenario, kiwoom, hub }) => {
      await showDirectMeta(context);
      setUp(scenario, venue, true);
      await open(page, true);
      if (venue === "combined") await clock(page).click();
      await expect(clock(page)).toHaveAttribute("data-view", "after-hours");
      await expect.poll(() => directCarries(kiwoom)).toContain(`0E:${CODE}_AL`);
      sendTo(kiwoom, KEY_ONE.appKey, afterHoursFrame(CODE, "083512", 13_770, 0));
      await expect(ask(page)).toHaveText("13,770");

      await page.evaluate((selector) => {
        const seen: string[] = [];
        Object.assign(window, { __askSeen: seen });
        const target = document.querySelector(selector)!;
        new MutationObserver(() => seen.push(target.textContent ?? "")).observe(target, { childList: true, characterData: true, subtree: true });
      }, '[data-testid="book-window"] [data-testid="book-total-ask"]');

      kiwoom.tokenBody = () => IP_REJECTED;
      await postToEngine(page, { type: "command", id: 901, command: { type: "reconnect" } });
      await expect.poll(() => kiwoom.liveSockets().length).toBe(0);
      await expect.poll(() => hubStreams(hub)).toContain(AFTER_HOURS_KEY);

      const ref = { channel: "after_hours", venue: "combined", symbol: CODE } as const;
      hub.push(ref, { channel: "after_hours", data: { atMs: kstMs("08:34:00"), totalAsk: 9_999, totalBid: 1 } });
      await expect.poll(() => hubStreams(hub)).toContain(`book|${venue}|${CODE}`);
      hub.push({ channel: "book", venue, symbol: CODE }, { channel: "book", data: { atMs: kstMs("08:34:30"), asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity: 4_321, totalBidQuantity: 8_765, expected: null } });
      await expect(book(page).getByTestId("price-ladder")).toContainText("321");
      hub.push(ref, { channel: "after_hours", data: { atMs: kstMs("08:36:00"), totalAsk: 20_000, totalBid: 5 } });
      await expect(ask(page)).toHaveText("20,000");
      await expect(bid(page)).toHaveText("5");
      const seen = await page.evaluate(() => (window as unknown as { __askSeen: string[] }).__askSeen);
      expect(seen).not.toContain("9,999");
      expect(seen).not.toContain("-");
    });
  }
});
