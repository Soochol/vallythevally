import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { serveBacktest } from "./fixtures/backtest-data";
import { CommunityFixture, makeSampleBroadcast, makeSamplePost } from "./fixtures/community";
import { RequestsFixture } from "./fixtures/requests";
import { toasts } from "./fixtures/toasts";
import { cell, expect, pollSaved, type Scenario, test } from "./harness";
import { pinQuote } from "./order-window";
import { useLook } from "./ui-audit-data";
import { accountMenuButton, accountPopover, openSettingsTab } from "./system-menu";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const CODE = "005930";
const BASE = 70_000;
const DAY = 86_400;
const BARS = 60;
const PRICE_KEY = "vally.priceAlerts";
const ETF_KEY = "vally.etfAlerts";
const COMM_KEY = "vally.commPanel";

test.use({ viewport: { width: 1440, height: 900 } });

async function saveEvidence(page: Page, filename: string): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, filename) });
}

function serveChart(scenario: Scenario) {
  pinQuote(scenario, CODE, BASE);
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/trades$/.test(url.pathname), (request) => ({
    body: { symbol: new URL(request.url()).pathname.split("/")[3] ?? "", venue: "combined", trades: [], skippedRows: 0 },
  }));
  const last = Math.floor((scenario.now / 1000 + 9 * 3600) / DAY) * DAY - 9 * 3600;
  const bars = Array.from({ length: BARS }, (_, i): Bar => ({ t: last - (BARS - 1 - i) * DAY, o: BASE - 500, h: BASE + 1_000, l: BASE - 1_000, c: BASE, v: 1_000 }));
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    return { body: { symbol: query.get("symbol"), venue: query.get("venue"), period: query.get("period"), bars, current: null, nextBefore: null, seq: null } };
  });
}

async function seedStorage(page: Page, key: string, value: unknown) {
  await page.addInitScript(([storageKey, text]) => {
    if (localStorage.getItem(storageKey) === null) localStorage.setItem(storageKey, text);
  }, [key, JSON.stringify(value)] as const);
}

const rungAlert = (now: number, id: string, price: number, agoMs: number) => ({
  id,
  code: CODE,
  name: "삼성전자",
  price,
  side: "up",
  armedAtMs: now - agoMs - 60_000,
  ring: { atMs: now - agoMs, price, seen: false },
});

const waitingAlert = (now: number, id: string, code: string, name: string, price: number, side: "up" | "down") => ({ id, code, name, price, side, armedAtMs: now - 60_000, ring: null });

const etfRings = (now: number) => ({
  rules: [],
  rungKeys: [],
  rings: [{ id: "etf-1", day: "2026-11-09", code: "000660", name: "SK하이닉스", kind: "added", fundCount: 2, fundName: null, rungAtMs: now - 240_000, seen: false }],
});

const reply = (now: number, id: string, agoMs: number, body: string) => ({
  id,
  kind: "reply",
  title: "\"반도체 수급 정리\" 글에 댓글이 달렸습니다",
  body,
  refId: "post-1",
  readAtMs: null,
  createdAtMs: now - agoMs,
});

function community(scenario: Scenario) {
  const now = scenario.now;
  return new CommunityFixture(scenario, {
    posts: [
      makeSamplePost({ id: "post-1", title: "반도체 수급 정리", body: "외국인과 기관의 순매수를 정리했습니다." }),
      makeSamplePost({ id: "pick-1", title: "추천받은 분석 글", body: "추천 글 본문입니다." }),
      makeSamplePost({ id: "notice-1", title: "정기 점검 공지", body: "점검 일정 전문입니다." }),
    ],
    broadcasts: [
      makeSampleBroadcast({ id: "bc-1", title: "정기 점검 안내", body: "오늘 18시부터 30분간 점검이 예정되어 있습니다. 점검 중에는 화면이 잠시 끊길 수 있고 끝나면 저절로 다시 이어집니다.", noticePostId: "notice-1", createdAtMs: now - 600_000 }),
    ],
    notifications: [
      reply(now, "reply-1", 120_000, "첫 댓글입니다"),
      reply(now, "reply-2", 90_000, "둘째 댓글입니다"),
      reply(now, "reply-3", 60_000, "기관도 같이 보면 좋겠습니다"),
      { id: "pick-n", kind: "editor_pick", title: "글이 운영 추천에 올랐습니다", body: "추천받은 분석 글", refId: "pick-1", readAtMs: null, createdAtMs: now - 300_000 },
      { id: "answer-n", kind: "request_reply", title: "요청에 답변이 왔습니다", body: "확인해 고쳤습니다", refId: "r-1", readAtMs: null, createdAtMs: now - 480_000 },
    ],
  });
}

async function seedAlerts(page: Page, scenario: Scenario) {
  const now = scenario.now;
  await seedStorage(page, PRICE_KEY, [
    rungAlert(now, "rung-1", 69_500, 30_000),
    waitingAlert(now, "wait-up", CODE, "삼성전자", 72_000, "up"),
    waitingAlert(now, "wait-down", CODE, "삼성전자", 69_000, "down"),
    waitingAlert(now, "wait-none", "999999", "시세 없는 종목", 1_000, "up"),
  ]);
  await seedStorage(page, ETF_KEY, etfRings(now));
}

const bell = (page: Page) => accountMenuButton(page);
const pop = (page: Page) => accountPopover(page);
const rows = (page: Page) => pop(page).locator("li.al-row");
const row = (page: Page, key: string) => pop(page).locator(`li.al-row[data-alert-key="${key}"]`);
const banner = (page: Page) => page.getByTestId("price-alert-banner");

async function openChart(page: Page) {
  await page.goto(`/chart?symbol=${CODE}`);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const received = (page: Page) => pop(page).getByRole("region", { name: "받은 알림", exact: true });
const waiting = (page: Page) => pop(page).getByRole("region", { name: "걸어 둔 가격", exact: true });
const showAll = (section: ReturnType<typeof received>, count: number) => section.getByRole("button", { name: `${count}개 모두 보기`, exact: true }).click();

async function openBell(page: Page) {
  await bell(page).click();
  await expect(pop(page)).toBeVisible();
}

async function openAllReceived(page: Page, count: number) {
  await openBell(page);
  await showAll(received(page), count);
  await expect(rows(page)).toHaveCount(count);
}

const ALL_KEYS = ["price:rung-1", "replies:post-1:unseen", "etf:etf-1", "notification:pick-n", "notification:answer-n", "broadcast:bc-1"];

const BELL_ROUTES = ["/chart", "/", "/heatmap", "/etf", "/journal", "/backtest", "/board", "/requests"] as const;
const BELL_SLICES = [
  { name: "시세 화면", routes: BELL_ROUTES.slice(0, 4) },
  { name: "기록·커뮤니티 화면", routes: BELL_ROUTES.slice(4) },
] as const;

test("종을 확인하는 화면 묶음은 PC의 모든 화면을 네 개 이하로 나눠 빠짐없이 담는다", () => {
  expect(BELL_SLICES.flatMap((slice) => slice.routes)).toEqual([...BELL_ROUTES]);
  expect(BELL_SLICES.every((slice) => slice.routes.length <= 4)).toBe(true);
});

for (const slice of BELL_SLICES) {
  test(`PC의 모든 화면에서 계정 단추 하나에 안 본 알림 수가 붙는다 (${slice.name})`, async ({ page, scenario }) => {
    serveChart(scenario);
    community(scenario);
    serveBacktest(scenario);
    await seedAlerts(page, scenario);

    for (const route of slice.routes) {
      await page.goto(route);
      await expect(bell(page)).toHaveCount(1);
      await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 6개$/);
      await expect(bell(page).locator(".acct-count")).toHaveText("6");
      await expect(page.getByRole("button", { name: /^알림(, 안 본 알림 \d+개)?$/ })).toHaveCount(0);
    }
  });
}

test("로그인하지 않은 방문자에게는 종이 없다", async ({ page, scenario }) => {
  serveChart(scenario);
  scenario.publicMode.enable(null);
  await page.goto("/heatmap");
  await expect(page.getByRole("button", { name: /로그인/ }).first()).toBeVisible();
  await expect(bell(page)).toHaveCount(0);
});

for (const viewport of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  test(`${viewport.width}×${viewport.height}에서 종 팝오버를 열고 닫아도 창의 자리와 크기가 그대로다`, async ({ page, scenario }) => {
    serveChart(scenario);
    community(scenario);
    await seedAlerts(page, scenario);
    await page.setViewportSize(viewport);
    await openChart(page);
    const places = () => page.locator("main, .window-frame, .dock-group").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return [box.x, box.y, box.width, box.height];
      }),
    );
    await expect(page.locator(".window-frame, .dock-group").nth(1)).toBeVisible();
    const before = await places();

    await openAllReceived(page, ALL_KEYS.length);
    expect(await places()).toEqual(before);
    await received(page).getByRole("button", { name: "줄이기", exact: true }).click();
    await showAll(waiting(page), 3);
    expect(await places()).toEqual(before);

    await page.keyboard.press("Escape");
    await expect(pop(page)).toHaveCount(0);
    expect(await places()).toEqual(before);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`받은 알림은 모든 종류가 최신순 한 목록이고 안 본 줄이 구별된다 (${theme})`, async ({ page, scenario }) => {
    serveChart(scenario);
    community(scenario);
    await seedAlerts(page, scenario);
    await useLook(page, `editorial-${theme}`);
    await page.clock.setFixedTime(scenario.now);
    await openChart(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await openBell(page);
    await expect(rows(page)).toHaveCount(4);
    await saveEvidence(page, `alerts-popover-${theme}.png`);
    await showAll(received(page), ALL_KEYS.length);

    await expect(rows(page)).toHaveCount(ALL_KEYS.length);
    expect(await rows(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-alert-key")))).toEqual(ALL_KEYS);
    await expect(row(page, "price:rung-1")).toContainText("69,500원을 넘었습니다");
    await expect(row(page, "etf:etf-1")).toContainText("SK하이닉스");
    await expect(row(page, "notification:pick-n")).toContainText("글이 운영 추천에 올랐습니다");
    await expect(row(page, "notification:answer-n")).toContainText("요청에 답변이 왔습니다");
    await expect(row(page, "broadcast:bc-1")).toContainText("정기 점검 안내");
    await expect(row(page, "price:rung-1")).toHaveAttribute("data-unseen", "");
    await expect(row(page, "price:rung-1")).toContainText("읽지 않음");
    await saveEvidence(page, `alerts-received-${theme}.png`);
  });

  test(`걸어 둔 가격은 남은 거리를 선 위의 점으로 보인다 (${theme})`, async ({ page, scenario }) => {
    serveChart(scenario);
    await seedAlerts(page, scenario);
    await useLook(page, `editorial-${theme}`);
    await openChart(page);
    await openBell(page);
    await expect(waiting(page).getByTestId("alert-near-dot")).toHaveCount(2);
    await saveEvidence(page, `alerts-waiting-${theme}.png`);
  });
}

test("같은 글의 안 본 댓글 셋은 한 줄이고 종은 하나로 세며 누르면 셋 다 읽음이 된다", async ({ page, scenario }) => {
  serveChart(scenario);
  const fixture = new CommunityFixture(scenario, {
    posts: [makeSamplePost({ id: "post-1", title: "반도체 수급 정리", body: "외국인과 기관의 순매수를 정리했습니다." })],
    notifications: [
      reply(scenario.now, "reply-1", 120_000, "첫 댓글입니다"),
      reply(scenario.now, "reply-2", 90_000, "둘째 댓글입니다"),
      reply(scenario.now, "reply-3", 60_000, "기관도 같이 보면 좋겠습니다"),
    ],
  });
  await openChart(page);
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 1개$/);
  await openBell(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("댓글 3개");
  await expect(rows(page)).toContainText("기관도 같이 보면 좋겠습니다");

  await rows(page).getByRole("button").click();
  await expect(page).toHaveURL(/\/board\/post-1$/);
  await expect(pop(page)).toHaveCount(0);
  await expect(bell(page)).not.toHaveAccessibleName(/안 본 알림/);
  await pollSaved(() => [...fixture.readNotificationIds].sort()).toEqual(["reply-1", "reply-2", "reply-3"]);
});

test("알림을 누르면 그곳으로 가고 팝오버가 닫히며 공지는 그 자리에서 펼쳐진다", async ({ page, scenario }) => {
  serveChart(scenario);
  community(scenario);
  scenario.reply("/v1/requests/r-1", { status: 404, body: { code: "not_found", message: "없는 요청입니다" } });
  await seedAlerts(page, scenario);
  await page.goto("/heatmap");

  await openAllReceived(page, ALL_KEYS.length);
  const notice = row(page, "broadcast:bc-1");
  const main = notice.locator(".al-row-main");
  const folded = (await notice.boundingBox())!.height;
  await main.click();
  await expect(main).toHaveAttribute("aria-expanded", "true");
  expect((await notice.boundingBox())!.height).toBeGreaterThan(folded);
  await expect(page).toHaveURL(/\/heatmap$/);
  await notice.getByRole("button", { name: "공지 글 보기", exact: true }).click();
  await expect(page).toHaveURL(/\/board\/notice-1$/);
  await expect(pop(page)).toHaveCount(0);

  await openAllReceived(page, ALL_KEYS.length);
  await row(page, "notification:pick-n").getByRole("button").click();
  await expect(page).toHaveURL(/\/board\/pick-1$/);
  await expect(pop(page)).toHaveCount(0);

  await openAllReceived(page, ALL_KEYS.length);
  await row(page, "notification:answer-n").getByRole("button").click();
  await expect(page).toHaveURL(/\/requests\/r-1$/);
  await expect(pop(page)).toHaveCount(0);

  await openBell(page);
  await row(page, "price:rung-1").locator(".al-row-main").click();
  await expect(page).toHaveURL(/\/chart$/);
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);
  await expect(pop(page)).toHaveCount(0);
});

test("열기만 해서는 읽음이 아니고 누른 줄만 읽음이며 모두 읽음은 새로 고침 뒤에도 남는다", async ({ page, scenario }) => {
  serveChart(scenario);
  community(scenario);
  await seedAlerts(page, scenario);
  await openChart(page);

  await openAllReceived(page, ALL_KEYS.length);
  await page.keyboard.press("Escape");
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 6개$/);

  await openAllReceived(page, ALL_KEYS.length);
  await row(page, "broadcast:bc-1").locator(".al-row-main").click();
  await expect(row(page, "broadcast:bc-1")).not.toHaveAttribute("data-unseen", "");
  await expect(pop(page).locator("li.al-row[data-unseen]")).toHaveCount(5);
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 5개$/);

  await pop(page).getByRole("button", { name: "모두 읽음", exact: true }).click();
  await expect(pop(page).locator("li.al-row[data-unseen]")).toHaveCount(0);
  await expect(pop(page).getByRole("button", { name: "모두 읽음", exact: true })).toHaveCount(0);
  await expect(bell(page)).not.toHaveAccessibleName(/안 본 알림/);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openAllReceived(page, ALL_KEYS.length);
  await expect(pop(page).locator("li.al-row[data-unseen]")).toHaveCount(0);
  await expect(bell(page)).not.toHaveAccessibleName(/안 본 알림/);
});

test("걸어 둔 가격은 정한 가격과 지금 가격과 남은 비율을 보이고 시세가 없으면 점을 숨긴다", async ({ page, scenario }) => {
  serveChart(scenario);
  await seedAlerts(page, scenario);
  await openChart(page);
  await openBell(page);

  const waits = pop(page).locator("li.al-wait");
  await expect(waits.getByText(/^\d+,\d+$/)).toHaveText(["69,000", "72,000"]);
  const up = waits.filter({ hasText: "72,000" });
  await expect(up).toContainText("삼성전자");
  await expect(up).toContainText("지금 70,000");
  await expect(up).toContainText("2.86% 오르면");
  await expect(up.getByTestId("alert-near-dot")).toBeVisible();
  await expect(waits.filter({ hasText: "69,000" })).toContainText("1.43% 내리면");

  await showAll(waiting(page), 3);
  await expect(received(page)).toHaveCount(0);
  await expect(pop(page).getByRole("button", { name: /^받은 알림 2/ })).toBeVisible();
  const none = waits.last();
  await expect(none).toContainText("시세 없는 종목");
  await expect(none).not.toContainText("%");

  await up.hover();
  await up.getByRole("button", { name: "삼성전자 72,000원 알림 지우기" }).click();
  await expect(waits).toHaveCount(2);
  await expect(received(page)).toBeVisible();
  for (const [name, price] of [["삼성전자 69,000원 알림 지우기", "69,000"], ["시세 없는 종목 1,000원 알림 지우기", "1,000"]] as const) {
    await waits.filter({ hasText: price }).hover();
    await pop(page).getByRole("button", { name }).click();
  }
  await expect(waiting(page)).toHaveCount(0);
});

test("현재가가 정한 가격을 이미 지났으면 더 움직여야 한다고 말하지 않고 점을 끝에 둔다", async ({ page, scenario }) => {
  serveChart(scenario);
  await seedStorage(page, PRICE_KEY, [
    waitingAlert(scenario.now, "passed-up", CODE, "삼성전자", 68_000, "up"),
    waitingAlert(scenario.now, "passed-down", CODE, "삼성전자", 72_000, "down"),
  ]);
  await openChart(page);
  await openBell(page);

  const waits = pop(page).locator("li.al-wait");
  for (const [price, passed] of [["68,000", "2.86% 지남"], ["72,000", "2.86% 지남"]] as const) {
    const wait = waits.filter({ hasText: price });
    await expect(wait).toContainText(passed);
    await expect(wait).not.toContainText(/오르면|내리면/);
    const line = (await wait.locator(".al-near").boundingBox())!;
    const dot = (await wait.getByTestId("alert-near-dot").boundingBox())!;
    expect(Math.abs(dot.x + dot.width / 2 - (line.x + line.width))).toBeLessThanOrEqual(1);
  }
});

test("지우기와 다시 걸기는 팝오버에서, 소리와 브라우저 알림은 시스템 설정의 소리에서 쓴다", async ({ page, scenario }) => {
  serveChart(scenario);
  await seedAlerts(page, scenario);
  await openChart(page);
  await openBell(page);

  await row(page, "price:rung-1").getByRole("button", { name: "다시 걸기" }).click();
  await expect(row(page, "price:rung-1")).toHaveCount(0);
  await expect(waiting(page).getByRole("button", { name: "4개 모두 보기", exact: true })).toBeVisible();

  await row(page, "etf:etf-1").hover();
  await row(page, "etf:etf-1").getByRole("button", { name: /^SK하이닉스 .* 알림 지우기$/ }).click();
  await expect(rows(page)).toHaveCount(0);
  await expect(received(page)).toHaveCount(0);
  await expect(pop(page).getByRole("switch")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await openSettingsTab(page, "소리");
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settings.getByRole("switch", { name: "가격 알림 소리", exact: true })).toBeVisible();
  await expect(settings.getByRole("switch", { name: "다른 탭을 볼 때 브라우저 알림", exact: true })).toBeVisible();
});

test("알림이 하나도 없으면 프로필 줄과 안내만 남는다", async ({ page, scenario }) => {
  serveChart(scenario);
  await openChart(page);
  await openBell(page);
  await expect(pop(page)).toContainText("받은 알림이 없습니다");
  await expect(pop(page)).toContainText("차트 가격축 옆 +를 눌러 가격 알림을 겁니다");
  await expect(pop(page).getByRole("region")).toHaveCount(0);
});

async function countSounds(page: Page) {
  await page.addInitScript(() => {
    const note = () => {
      document.documentElement.dataset.sounds = String(Number(document.documentElement.dataset.sounds ?? "0") + 1);
    };
    const tone = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      note();
      return tone.call(this);
    };
    const clip = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function () {
      note();
      return clip.call(this);
    };
    const say = SpeechSynthesis.prototype.speak;
    SpeechSynthesis.prototype.speak = function (utterance) {
      note();
      say.call(this, utterance);
    };
  });
}

test("실시간으로 온 댓글·요청 답변·일반 공지는 종의 수만 늘리고 배너도 토스트도 소리도 없다", async ({ page, scenario }) => {
  serveChart(scenario);
  const now = scenario.now;
  const fixture = new CommunityFixture(scenario, { notifications: [] });
  await countSounds(page);
  await openChart(page);
  await cell(page).click();
  await expect(bell(page)).not.toHaveAccessibleName(/안 본 알림/);
  await pollSaved(() => fixture.liveWaitingCount).toBeGreaterThanOrEqual(1);

  const arrivals = [
    reply(now, "live-reply", 0, "실시간 댓글"),
    { id: "live-answer", kind: "request_reply", title: "요청에 답변이 왔습니다", body: "답변", refId: "r-1", readAtMs: null, createdAtMs: now },
  ] as const;
  for (const [index, notification] of arrivals.entries()) {
    fixture.notifications.push({ ...notification });
    fixture.pushLiveEvent("inbox", { notification });
    await expect(bell(page)).toHaveAccessibleName(new RegExp(`, 안 본 알림 ${index + 1}개$`));
  }
  fixture.pushBroadcast(makeSampleBroadcast({ id: "live-bc", title: "일반 공지", createdAtMs: now }));
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 3개$/);

  await expect(banner(page)).toHaveCount(0);
  await expect(page.getByTestId("important-notice-banner")).toHaveCount(0);
  await expect(toasts(page)).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-sounds", /./);
});

test("가격에 닿으면 전처럼 배너와 소리가 나고 종의 수가 늘며 팝오버를 열면 배너가 접힌다", async ({ page, scenario }) => {
  serveChart(scenario);
  await seedStorage(page, PRICE_KEY, [waitingAlert(scenario.now, "wait-up", CODE, "삼성전자", BASE + 500, "up")]);
  await countSounds(page);
  await openChart(page);
  await cell(page).click();

  const subs = () => scenario.live.messages.flatMap((message) => (message.type === "subscribe_feed" && message.kind === "trades" && message.symbol === CODE ? [message.sub] : []));
  await pollSaved(() => subs().length).toBeGreaterThan(0);
  for (const sub of subs()) scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: scenario.now / 1000 + 61, price: BASE + 600, qty: 1, venue: null, strength: 100 }] });

  await expect(banner(page).getByRole("alert")).toContainText("70,500원 넘음");
  await expect(page.locator("html")).toHaveAttribute("data-sounds", /./);
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 1개$/);
  await openBell(page);
  await expect(banner(page)).toHaveCount(0);
  await expect(bell(page)).toHaveAccessibleName(/, 안 본 알림 1개$/);
});

test("중요 공지 띠의 알림에서 보기는 팝오버에서 그 공지를 펼친다", async ({ page, scenario }) => {
  serveChart(scenario);
  new CommunityFixture(scenario, {
    broadcasts: [
      makeSampleBroadcast({ id: "bc-normal", title: "최신 일반 안내", createdAtMs: scenario.now - 1_000 }),
      makeSampleBroadcast({ id: "bc-important", severity: "important", title: "긴급 점검 공지", body: "오늘 18시부터 30분간 점검합니다.", createdAtMs: scenario.now - 60_000 }),
    ],
  });
  await openChart(page);
  await page.getByTestId("important-notice-banner").getByRole("button", { name: "알림에서 보기", exact: true }).click();
  await expect(row(page, "broadcast:bc-important").locator(".al-row-main")).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "broadcast:bc-important")).toBeInViewport();
  await expect(row(page, "broadcast:bc-normal").locator(".al-row-main")).toHaveAttribute("aria-expanded", "false");
});

test("옛 판을 연 채 저장된 브라우저도 판 없이 뜨고 게시판·요청사항은 페이지로 간다", async ({ page, scenario }) => {
  serveChart(scenario);
  new RequestsFixture(scenario);
  await seedStorage(page, COMM_KEY, { open: true, tab: "board", sheetWidths: { board: "half" } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openChart(page);
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  await expect(rail).toBeVisible();
  await expect(page.locator(".comm-sheet")).toHaveCount(0);
  await expect(rail.getByRole("button", { name: /^(가격 알림|소식|게시판|요청사항)/ })).toHaveCount(0);
  await expect(rail.getByRole("link", { name: /^(가격 알림|소식)/ })).toHaveCount(0);

  const pages = rail.locator('[data-group="common"]');
  await pages.getByRole("link", { name: "게시판", exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(pages.getByRole("link", { name: "게시판", exact: true })).toHaveAttribute("aria-current", "page");
  await pages.getByRole("link", { name: "요청사항", exact: true }).click();
  await expect(page).toHaveURL(/\/requests$/);
  await expect(page.locator(".comm-sheet")).toHaveCount(0);
  expect(errors).toEqual([]);
});
