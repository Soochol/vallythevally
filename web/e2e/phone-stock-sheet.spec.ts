import type { CDPSession, Locator, Page } from "@playwright/test";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { serveRankings } from "./fixtures/ranking-data";
import { HEATMAP_NAMES, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import {
  emulateSafeArea,
  expectNoHorizontalScroll,
  expectSafeAreaRespected,
  expectTouchTargets,
  openPhonePlace,
  PHONE,
  PHONE_LANDSCAPE,
  phoneChoice,
  phoneView,
} from "./phone";

const WATCH_CODES = ["005930", "000660", "035420", "000810", "028260", "086520", "010140", "009540", "042660", "196170", "051910", "058470"];
const SHORT_PHONE = { width: 390, height: 520 } as const;

interface Point {
  readonly x: number;
  readonly y: number;
}

declare global {
  interface Window {
    __heldMotion?: Animation[];
    __releaseMotion?: () => void;
  }
}

function seedWatchlist(scenario: Scenario, symbols: readonly string[] = WATCH_CODES): void {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, index) => (index === 0 ? { ...list, symbols: [...symbols] } : list)),
  });
}

const sheet = (page: Page): Locator => page.getByTestId("phone-stock-sheet");
const handle = (page: Page): Locator => page.getByRole("button", { name: "종목 닫기", exact: true });
const stockName = (page: Page): Locator => sheet(page).getByTestId("phone-stock-name");

async function expectOpen(page: Page): Promise<void> {
  await expect(sheet(page)).toHaveAttribute("data-phase", "open");
}

async function expectClosed(page: Page): Promise<void> {
  await expect(sheet(page)).toHaveCount(0);
}

async function holdMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = Element.prototype.animate;
    const held: Animation[] = [];
    window.__heldMotion = held;
    Element.prototype.animate = function (keyframes, options) {
      const animation = original.call(this, keyframes, options);
      animation.pause();
      held.push(animation);
      return animation;
    };
    window.__releaseMotion = () => {
      Element.prototype.animate = original;
      for (const animation of held) if (animation.playState === "paused") animation.play();
    };
  });
}

async function seekMotion(page: Page, ratio: number): Promise<void> {
  await page.evaluate((at) => {
    for (const animation of window.__heldMotion ?? []) animation.currentTime = Number(animation.effect?.getComputedTiming().duration ?? 0) * at;
  }, ratio);
}

async function releaseMotion(page: Page): Promise<void> {
  await page.evaluate(() => window.__releaseMotion?.());
}

async function touchPath(page: Page, points: readonly Point[], stepMs: number): Promise<void> {
  const session: CDPSession = await page.context().newCDPSession(page);
  const start = Date.now() / 1000;
  const [first, ...rest] = points;
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first!], timestamp: start });
  for (const [index, point] of rest.entries()) {
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point], timestamp: start + ((index + 1) * stepMs) / 1000 });
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: start + (points.length * stepMs) / 1000 });
  await session.detach();
}

function line(from: Point, to: Point, steps: number): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => ({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }));
}

async function headerGrip(page: Page): Promise<Point> {
  const box = (await sheet(page).getByTestId("phone-stock-header").locator(".phone-stock-price-row").boundingBox())!;
  return { x: box.x + 60, y: box.y + box.height / 2 };
}

async function dragHeaderDown(page: Page, distance: number, stepMs = 100): Promise<void> {
  const from = await headerGrip(page);
  await touchPath(page, line(from, { x: from.x, y: from.y + distance }, 8), stepMs);
}

type CloseWay = "drag" | "handle" | "back";

async function closeSheet(page: Page, way: CloseWay): Promise<void> {
  if (way === "drag") await dragHeaderDown(page, 260);
  if (way === "handle") await handle(page).click();
  if (way === "back") await page.goBack();
  await expectClosed(page);
}

async function scrollBackground(page: Page): Promise<number> {
  return page.evaluate(() => {
    const candidates = [...document.querySelectorAll<HTMLElement>("[data-phone-pane] *, [data-phone-pane]")];
    const target = candidates.find((el) => el.offsetParent !== null && el.closest("[inert]") === null && el.scrollHeight > el.clientHeight + 60 && /(auto|scroll)/.test(getComputedStyle(el).overflowY));
    if (!target) return 0;
    target.dataset.sheetScrollProbe = "1";
    if (target.scrollTop === 0) target.scrollTop = 60;
    return target.scrollTop;
  });
}

const probeTop = (page: Page): Promise<number> => page.evaluate(() => document.querySelector<HTMLElement>("[data-sheet-scroll-probe]")?.scrollTop ?? -1);

async function visibleRow(rows: Locator): Promise<Locator> {
  await expect(rows.first()).toBeVisible();
  let index = -1;
  await expect
    .poll(async () => {
      index = await rows.evaluateAll((nodes) =>
        nodes.findIndex((node) => {
          const box = node.getBoundingClientRect();
          let scroller = node.parentElement;
          while (scroller !== null && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
          const frame = scroller?.getBoundingClientRect() ?? document.documentElement.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          const inside = box.top >= frame.top + 48 && box.bottom <= frame.bottom - 8 && box.left >= 0 && box.right <= window.innerWidth;
          return box.height > 0 && inside && hit !== null && node.contains(hit);
        }),
      );
      return index;
    })
    .toBeGreaterThanOrEqual(0);
  return rows.nth(index);
}

interface Background {
  readonly name: string;
  readonly open: (page: Page) => Promise<void>;
  readonly view: (page: Page) => Promise<Locator | null>;
  readonly rows: (page: Page) => Locator;
}

const BACKGROUNDS: readonly Background[] = [
  {
    name: "관심",
    open: async (page) => {
      await page.goto("/?screen=watch");
    },
    view: async () => null,
    rows: (page) => page.locator("[data-phone-pane='watch'] tr[data-code] [data-main]"),
  },
  {
    name: "순위의 둘째 보기",
    open: async (page) => {
      await page.goto("/?screen=rank");
      await openPhonePlace(page, "상승");
      await expect(page.locator("[data-phone-view='tradeAmount']")).toBeHidden();
    },
    view: async (page) => phoneView(page, "상승"),
    rows: (page) => page.locator("[data-phone-pane='rank'] [data-rank-symbol]"),
  },
  {
    name: "/heatmap",
    open: async (page) => {
      await page.goto("/heatmap");
      await phoneChoice(page, "히트맵 보기").getByRole("radio", { name: "목록", exact: true }).click();
      await page.locator(".hm-phone-group-toggle").first().click();
      await expect(page.locator(".hm-list-phone-stock .hm-list-phone-rate").first()).toHaveText(/\d/);
    },
    view: async (page) => phoneChoice(page, "히트맵 보기").getByRole("radio", { name: "목록", exact: true }),
    rows: (page) => page.locator(".hm-list-phone-stock"),
  },
  {
    name: "/market?view=breadth",
    open: async (page) => {
      await page.goto("/market?view=breadth");
      await page.locator(".phone-mk-featured-row").first().scrollIntoViewIfNeeded();
    },
    view: async (page) => phoneView(page, "등락"),
    rows: (page) => page.locator(".phone-mk-featured-row"),
  },
];

function seedBackgrounds(scenario: Scenario): void {
  serveRankings(scenario);
  const codes = Object.keys(HEATMAP_NAMES);
  seedHeatmapThemes(scenario, Object.fromEntries(codes.map((code, i) => [code, { rate: i - 3, traded: 100_000 + i }])), {
    revision: 100,
    themes: [
      { id: "a", name: "묶음 가", symbols: codes },
      { id: "b", name: "묶음 나", symbols: codes },
    ],
  });
  seedWatchlist(scenario);
}

test.use(PHONE);

test("목록에서 누르면 한 장이 아래에서 올라오고 종목명이 누른 줄에서 머리로 간다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.goto("/?screen=watch");
  const row = page.locator("[data-phone-pane='watch'] tr[data-code]").filter({ hasText: "삼성전자" });
  await expect(row).toBeVisible();
  const rowName = (await row.locator("[data-symbol-name]").boundingBox())!;

  await holdMotion(page);
  await row.click();
  await expect(sheet(page)).toHaveAttribute("data-phase", "opening");
  const ghost = page.getByTestId("phone-stock-ghost");
  await expect(ghost).toHaveText("삼성전자");

  await seekMotion(page, 0);
  const ghostStart = (await ghost.boundingBox())!;
  expect(Math.abs(ghostStart.x - rowName.x)).toBeLessThan(3);
  expect(Math.abs(ghostStart.y - rowName.y)).toBeLessThan(3);
  expect((await sheet(page).boundingBox())!.y).toBeGreaterThan(800);

  await seekMotion(page, 0.3);
  const midway = (await sheet(page).boundingBox())!;
  expect(midway.y).toBeGreaterThan(40);
  expect(midway.y).toBeLessThan(700);
  await expect(row.locator("[data-symbol-name]")).toBeHidden();
  await expect(stockName(page)).toBeHidden();

  await releaseMotion(page);
  await expectOpen(page);
  await expect(ghost).toHaveCount(0);
  await expect(stockName(page)).toHaveText("삼성전자");
  await expect(stockName(page)).toBeVisible();
  const target = (await stockName(page).boundingBox())!;
  expect(target.y).toBeLessThan(80);
});

test("누른 줄의 종목명이 없으면 종목명 옮기기 없이 올라온다", async ({ page }) => {
  await page.goto("/?screen=watch");
  await page.getByTestId("phone-site-header").getByRole("button", { name: "종목 검색", exact: true }).click();
  const search = page.getByRole("dialog", { name: "종목 검색" });
  await search.getByRole("combobox").fill("SK하이닉스");
  await holdMotion(page);
  await search.getByRole("option").first().click();
  await expect(sheet(page)).toHaveAttribute("data-phase", "opening");
  await releaseMotion(page);
  await expectOpen(page);
  await expect(page.getByTestId("phone-stock-ghost")).toHaveCount(0);
  await expect(stockName(page)).toHaveText("SK하이닉스");
  await expect(stockName(page)).toBeVisible();
});

test("올라오는 한 장의 이유 뱃지는 커서가 지나가도 카드를 열지 않고 다 올라온 뒤에는 연다", async ({ page }) => {
  await page.goto("/?screen=watch");
  await page.getByTestId("phone-site-header").getByRole("button", { name: "종목 검색", exact: true }).click();
  const search = page.getByRole("dialog", { name: "종목 검색" });
  await search.getByRole("combobox").fill("삼성전자");
  await holdMotion(page);
  await search.getByRole("option").first().click();
  await expect(sheet(page)).toHaveAttribute("data-phase", "opening");
  const badge = sheet(page).getByTestId("move-reason-badge");
  const card = page.getByTestId("move-reason-card");
  await expect(badge).toBeAttached();
  await seekMotion(page, 0.5);
  const rising = (await badge.boundingBox())!;
  await page.mouse.move(rising.x + rising.width / 2, rising.y + rising.height / 2);
  await expect(card).toHaveCount(0);

  await page.mouse.move(0, 0);
  await releaseMotion(page);
  await expectOpen(page);
  await badge.hover();
  await expect(card).toHaveCount(1);
});

for (const background of BACKGROUNDS) {
  test(`${background.name} 위의 한 장은 끌어내리기·손잡이·뒤로 가기로 닫혀 보던 화면·보기·스크롤·주소가 그대로다`, async ({ page, scenario }) => {
    seedBackgrounds(scenario);
    await page.setViewportSize(SHORT_PHONE);
    await background.open(page);
    const rows = background.rows(page);
    await expect(rows.first()).toBeVisible();
    await scrollBackground(page);
    for (const way of ["drag", "handle", "back"] as const) {
      const row = await visibleRow(rows);
      const url = page.url();
      const top = await probeTop(page);
      await row.click();
      await expectOpen(page);
      await expect(page.getByTestId("phone-stage")).toHaveAttribute("inert", "");
      await closeSheet(page, way);
      expect(page.url()).toBe(url);
      await expect.poll(() => probeTop(page), { message: way }).toBe(top);
      const view = await background.view(page);
      if (view !== null) await expect(view).toHaveAttribute(await view.getAttribute("role") === "radio" ? "aria-checked" : "aria-selected", "true");
    }
  });
}

test("/etf 상품 화면에서 연 ETF 차트는 닫으면 그 상품 화면이다", async ({ page }) => {
  await page.goto("/etf?code=444200");
  await expect(page.getByRole("table", { name: "구성 종목 목록" })).toBeVisible();
  for (const way of ["drag", "handle", "back"] as const) {
    const url = page.url();
    await page.getByRole("button", { name: "상품 더 보기", exact: true }).click();
    await page.getByRole("button", { name: "ETF 차트 보기", exact: true }).click();
    await expectOpen(page);
    await closeSheet(page, way);
    expect(page.url()).toBe(url);
    await expect(page.getByTestId("phone-etf-screen")).toHaveAttribute("data-etf-mode", "fund");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

async function openFromWatch(page: Page, name = "삼성전자"): Promise<void> {
  await page.locator("[data-phone-pane='watch'] tr[data-code]").filter({ hasText: name }).click();
  await expectOpen(page);
}

test("조금 끌거나 가로로 끌면 제자리고 본문 세로 스크롤로는 닫히지 않는다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.setViewportSize(SHORT_PHONE);
  await page.goto("/?screen=watch");
  await openFromWatch(page);
  const url = page.url();

  await dragHeaderDown(page, 60);
  await expectOpen(page);
  await expect.poll(async () => Math.round((await sheet(page).boundingBox())!.y)).toBe(0);

  const from = await headerGrip(page);
  await touchPath(page, [...line(from, { x: from.x, y: from.y + 30 }, 3), ...line({ x: from.x, y: from.y + 30 }, { x: from.x + 300, y: from.y + 140 }, 6)], 100);
  await expectOpen(page);

  await sheet(page).getByRole("tab", { name: "정보", exact: true }).click();
  const body = (await sheet(page).locator(".phone-stock-tab-body").boundingBox())!;
  await touchPath(page, line({ x: 200, y: body.y + 40 }, { x: 200, y: body.y + body.height - 10 }, 8), 16);
  await expectOpen(page);
  expect(page.url()).toContain("section=info");
  expect(page.url().replace("section=info", "section=chart")).toBe(url);
});

test("빠르게 튕기면 짧게 끌어도 닫힌다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.goto("/?screen=watch");
  await openFromWatch(page);
  await dragHeaderDown(page, 100, 8);
  await expectClosed(page);
});

test("한 장 안에서 종목을 세 번 넘기고 보기를 바꿔도 뒤로 한 번이면 닫히고 새로고침 뒤에도 보던 화면으로 온다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  scenario.reply((url) => url.pathname.endsWith("/trades"), { body: { symbol: "000810", venue: "combined", trades: [], skippedRows: 0 } });
  await page.goto("/?screen=watch");
  const watchUrl = page.url();
  await openFromWatch(page);

  const header = sheet(page).getByTestId("phone-stock-header");
  for (const position of ["2/", "3/", "4/"]) {
    const from = await headerGrip(page);
    await touchPath(page, line({ x: 330, y: from.y }, { x: 40, y: from.y }, 6), 40);
    await expect(header).toContainText(position);
  }
  await sheet(page).getByRole("tab", { name: "호가", exact: true }).click();
  await expect(page).toHaveURL(/section=book/);
  await page.goBack();
  await expectClosed(page);
  expect(page.url()).toBe(watchUrl);

  await page.goForward();
  await expectOpen(page);
  await page.reload();
  await expectOpen(page);
  await expect(page.locator("[data-phone-pane='watch']")).toHaveCount(1);
  await handle(page).click();
  await expectClosed(page);
  expect(page.url()).toBe(watchUrl);
  await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();
});

test("주소로 바로 연 종목은 닫으면 앱 안의 오늘 또는 마지막 화면에 남는다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.goto("/?screen=stock&code=005930");
  await expectOpen(page);
  await handle(page).click();
  await expectClosed(page);
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();

  await openPhonePlace(page, "관심종목");
  await page.goto("/?screen=stock&code=000660");
  await expectOpen(page);
  await handle(page).click();
  await expectClosed(page);
  await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();
});

type Finger = Point & { readonly id: number };

const touch = (session: CDPSession, type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", touchPoints: Finger[]) =>
  session.send("Input.dispatchTouchEvent", { type, touchPoints });

async function startHeaderDrag(page: Page): Promise<{ session: CDPSession; finger: (dy: number) => Finger }> {
  const from = await headerGrip(page);
  const session = await page.context().newCDPSession(page);
  const finger = (dy: number): Finger => ({ x: from.x, y: from.y + dy, id: 1 });
  await touch(session, "touchStart", [finger(0)]);
  for (const dy of [15, 30, 45, 60]) await touch(session, "touchMove", [finger(dy)]);
  await expect(sheet(page)).toHaveAttribute("data-phase", "dragging");
  return { session, finger };
}

async function expectRested(page: Page): Promise<void> {
  await expectOpen(page);
  await expect.poll(async () => Math.round((await sheet(page).boundingBox())!.y)).toBe(0);
}

for (const [name, travel] of [["덜 끌었으면 제자리고", 60], ["넉넉히 끌었으면 닫힌다", 260]] as const) {
  test(`끄는 중 머리에 둘째 손가락이 닿아도 먼저 끈 손가락이 끌기의 주인이라 ${name}`, async ({ page, scenario }) => {
    seedWatchlist(scenario);
    await page.goto("/?screen=watch");
    await openFromWatch(page);
    const { session, finger } = await startHeaderDrag(page);
    const second: Finger = { x: finger(0).x + 140, y: finger(60).y, id: 2 };
    await touch(session, "touchStart", [finger(60), second]);
    for (const dy of [90, travel]) await touch(session, "touchMove", [finger(dy), second]);
    await touch(session, "touchEnd", []);
    if (travel >= 130) await expectClosed(page);
    else await expectRested(page);
  });
}

const INTERRUPTIONS: readonly { readonly name: string; readonly interrupt: (page: Page, session: CDPSession) => Promise<void> }[] = [
  { name: "포인터가 취소되면", interrupt: async (_page, session) => { await touch(session, "touchCancel", []); } },
  {
    name: "종목이 바뀐 뒤 손을 떼면",
    interrupt: async (page, session) => {
      await page.evaluate(() => {
        history.replaceState(history.state, "", "/?screen=stock&code=000660");
        dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      });
      await expect(stockName(page)).toHaveText("SK하이닉스");
      await touch(session, "touchEnd", []);
    },
  },
  {
    name: "화면이 가로로 돈 뒤 손을 떼면",
    interrupt: async (page, session) => {
      await page.setViewportSize(PHONE_LANDSCAPE.viewport);
      await expect(sheet(page).getByTestId("phone-stock-header")).toHaveCount(0);
      await touch(session, "touchEnd", []);
    },
  },
];

for (const { name, interrupt } of INTERRUPTIONS) {
  test(`끄는 중 ${name} 한 장은 끄는 상태에 남지 않는다`, async ({ page, scenario }) => {
    seedWatchlist(scenario);
    await page.goto("/?screen=watch");
    await openFromWatch(page);
    const { session } = await startHeaderDrag(page);
    await interrupt(page, session);
    await expectRested(page);
  });
}

test("목록 줄을 두 번 눌러도 기록은 한 번만 쌓여 한 번 닫으면 목록이다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.goto("/?screen=watch");
  const row = page.locator("[data-phone-pane='watch'] tr[data-code]").filter({ hasText: "삼성전자" });
  await expect(row).toBeVisible();
  const url = page.url();
  const entries = await page.evaluate(() => history.length);
  const box = (await row.boundingBox())!;
  await page.mouse.dblclick(box.x + 80, box.y + box.height / 2);
  await expectOpen(page);
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);
  await handle(page).click();
  await expectClosed(page);
  expect(page.url()).toBe(url);
});

test("덮인 채 오래 지나도 바탕의 자료는 남아 닫으면 스크롤이 그대로고 덮인 동안에는 다시 받지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize(SHORT_PHONE);
  await page.clock.install({ time: scenario.now });
  await page.goto("/etf?code=444200");
  await expect(page.getByRole("table", { name: "구성 종목 목록" })).toBeVisible();
  await scrollBackground(page);
  const top = await probeTop(page);
  expect(top).toBeGreaterThan(0);
  await page.getByTestId("phone-site-header").getByRole("button", { name: "종목 검색", exact: true }).click();
  const search = page.getByRole("dialog", { name: "종목 검색" });
  await search.getByRole("combobox").fill("삼성전자");
  await page.clock.runFor(1_000);
  await search.getByRole("option").first().click();
  await expectOpen(page);
  const etfRequests = () => scenario.requests.filter((r) => new URL(r.url()).pathname.includes("/etf")).length;
  const covered = etfRequests();
  await page.clock.runFor("06:00");
  expect(etfRequests()).toBe(covered);
  await handle(page).click();
  await expectClosed(page);
  await expect.poll(() => probeTop(page)).toBe(top);
});

const HIDDEN_BACKGROUNDS = [
  { name: "마지막 화면", record: false },
  { name: "기록에 남은 바탕", record: true },
] as const;

for (const { name, record } of HIDDEN_BACKGROUNDS) {
  test(`${name}이 볼 수 없는 화면이면 종목 뒤와 닫은 뒤가 시장 오늘이다`, async ({ page, scenario }) => {
    scenario.publicMode.enable({ provider: "google", createdAt: Math.floor(scenario.now / 1000) });
    if (record) {
      await page.goto("/?screen=watch");
      await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();
      await page.evaluate(() => {
        history.replaceState(history.state, "", "/ops");
        history.pushState({ idx: 1, key: "zz", usr: { phoneBackground: { pathname: "/ops", search: "" }, phonePushed: true } }, "", "/?screen=stock&code=005930");
      });
      await page.reload();
    } else {
      await page.addInitScript(() => localStorage.setItem("vally.phone.state", JSON.stringify({ lastPlaceHref: "/ops" })));
      await page.goto("/?screen=stock&code=005930");
    }
    await expectOpen(page);
    await expect(page.locator("[data-phone-pane='home']")).toHaveCount(1);
    await handle(page).click();
    await expectClosed(page);
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await expect(page.getByTestId("phone-tab-bar")).toBeVisible();
  });
}

function watchedNow(scenario: Scenario): readonly string[] {
  return scenario.live.messages.filter((m) => m.type === "watch").at(-1)?.symbols ?? [];
}

function liveSubs(scenario: Scenario, type: "subscribe" | "subscribe_feed"): number {
  const subs = new Set<string>();
  for (const m of scenario.live.messages) {
    if (m.type === type) subs.add(m.sub);
    else if (m.type === "unsubscribe") subs.delete(m.sub);
  }
  return subs.size;
}

function whaleSubs(scenario: Scenario): number {
  return scenario.live.messages.reduce((count, m) => (m.type === "subscribe_whales" ? count + 1 : m.type === "unsubscribe_whales" ? Math.max(0, count - 1) : count), 0);
}

const rankingPosts = (scenario: Scenario): number => scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/rankings").length;

test("한 장이 덮는 동안 바탕 실시간 구독과 주기 조회가 없고 닫으면 다시 붙는다", async ({ page, scenario }) => {
  seedWatchlist(scenario, ["000660", "035420"]);
  serveRankings(scenario);
  await page.clock.install({ time: scenario.now });
  await page.goto("/?screen=watch");
  await expect.poll(() => [...watchedNow(scenario)].sort()).toEqual(["000660", "035420"]);
  await openFromWatch(page, "SK하이닉스");
  await expect.poll(() => watchedNow(scenario).filter((code) => code !== "000660")).toEqual([]);
  await handle(page).click();
  await expectClosed(page);
  await expect.poll(() => [...watchedNow(scenario)].sort()).toEqual(["000660", "035420"]);

  await openPhonePlace(page, "순위");
  const rows = page.locator("[data-phone-pane='rank'] [data-rank-symbol]");
  await expect(rows.first()).toBeVisible();
  await page.clock.runFor(61_000);
  await expect.poll(() => rankingPosts(scenario)).toBeGreaterThan(1);
  await rows.first().click();
  await expectOpen(page);
  const covered = rankingPosts(scenario);
  await page.clock.runFor(61_000);
  expect(rankingPosts(scenario)).toBe(covered);
  await handle(page).click();
  await expectClosed(page);
  await page.clock.runFor(61_000);
  await expect.poll(() => rankingPosts(scenario)).toBeGreaterThan(covered);

  await openPhonePlace(page, "고래");
  await expect.poll(() => whaleSubs(scenario)).toBe(1);
  await page.getByTestId("phone-view-row").getByRole("tab", { name: "거래대금", exact: true }).click();
  await openPhonePlace(page, "고래");
  await expect.poll(() => whaleSubs(scenario)).toBe(1);
  await page.getByTestId("phone-site-header").getByRole("button", { name: "종목 검색", exact: true }).click();
  const search = page.getByRole("dialog", { name: "종목 검색" });
  await search.getByRole("combobox").fill("삼성전자");
  await search.getByRole("option").first().click();
  await expectOpen(page);
  await expect.poll(() => whaleSubs(scenario)).toBe(0);
  await expect.poll(() => liveSubs(scenario, "subscribe")).toBe(1);
  await handle(page).click();
  await expectClosed(page);
  await expect.poll(() => whaleSubs(scenario)).toBe(1);
  await expect.poll(() => liveSubs(scenario, "subscribe")).toBe(0);
  await expect.poll(() => liveSubs(scenario, "subscribe_feed")).toBe(0);
});

test("연결이 끊기기 전후로 차트 상자의 자리와 높이가 같고 머리에 짧은 표시가 뜬다", async ({ page, scenario }) => {
  await page.goto("/?screen=stock&code=005930");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const stageBox = () => page.getByTestId("phone-stock-chart-stage").boundingBox();
  const before = await stageBox();
  scenario.live.link({ ...CONNECTED_KIWOOM, state: "failed", problem: null, retryAt: null, message: "raw" });
  const status = sheet(page).getByTestId("phone-stock-header").getByRole("status").filter({ hasText: "연결 실패" });
  await expect(status).toBeVisible();
  expect(await stageBox()).toEqual(before);
  await expectNoHorizontalScroll(page);
  scenario.live.link(CONNECTED_KIWOOM);
  await expect(status).toHaveCount(0);
  expect(await stageBox()).toEqual(before);
});

test("동작 줄이기에서는 열기·닫기·종목명 옮기기가 바로 바뀐다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?screen=watch");
  await holdMotion(page);
  await openFromWatch(page);
  await expect(page.getByTestId("phone-stock-ghost")).toHaveCount(0);
  await expect(stockName(page)).toBeVisible();
  await handle(page).click();
  await expectClosed(page);
  expect(await page.evaluate(() => window.__heldMotion?.length ?? 0)).toBe(0);
});

for (const width of [360, 390] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`${width} 폭 ${theme}의 한 장은 가로로 넘치지 않고 누를 자리와 안전 영역을 지킨다`, async ({ page }) => {
      await page.setViewportSize({ width, height: 780 });
      await page.goto("/?screen=stock&code=005930");
      await page.evaluate((next) => {
        document.documentElement.dataset.theme = next;
      }, theme);
      await emulateSafeArea(page);
      await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
      await expectNoHorizontalScroll(page);
      await expectTouchTargets(page, { allow: [".chart-legend button", "[data-indicator-row] button"] });
      await expectSafeAreaRespected(page, sheet(page));
      const grip = (await handle(page).boundingBox())!;
      expect(grip.height).toBeGreaterThanOrEqual(44);
      expect(grip.width).toBeGreaterThanOrEqual(44);
    });
  }
}

for (const width of [360, 390] as const) {
  for (const period of ["D", "240m"] as const) {
    test(`${width} 폭 ${period} 차트의 주기 칸과 도구 세 단추는 밀지 않고 44px 이상으로 눌린다`, async ({ page }) => {
      await page.setViewportSize({ width, height: 780 });
      await page.addInitScript((p) => localStorage.setItem("vally.phone.state", JSON.stringify({ period: p, lastMinute: "240m" })), period);
      await page.goto("/?screen=stock&code=005930");
      await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
      const toolbar = sheet(page).getByTestId("phone-chart-toolbar");
      const periods = toolbar.getByRole("navigation", { name: "봉 주기" });
      await expect(periods.getByRole("button")).toHaveText(["240분", "일", "주", "월", ""]);
      const reachable = (buttons: Locator) =>
        buttons.evaluateAll((nodes) =>
          nodes.map((node) => {
            const box = node.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= window.innerWidth + 0.5 && hit !== null && node.contains(hit);
          }),
        );
      await expect.poll(() => reachable(periods.getByRole("button"))).toEqual(Array(5).fill(true));
      expect(await periods.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      const tools = toolbar.locator(".phone-chart-toolbar-actions").getByRole("button");
      await expect.poll(() => reachable(tools)).toEqual([true, true, true]);
      expect(await tools.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))).toEqual(["지표", "그리기", "더 보기"]);
    });
  }
}

test("360 폭의 더 보기에는 가격 알림선·복기·차트 이미지가 이름과 함께 있고 복기 중이면 단추가 알린다", async ({ page, scenario }) => {
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/?screen=stock&code=005930");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const toolbar = sheet(page).getByTestId("phone-chart-toolbar");
  const more = toolbar.getByRole("button", { name: "더 보기", exact: true });
  await more.click();
  const menu = page.getByRole("menu", { name: "더 보기" });
  await expect(menu.getByRole("menuitem", { name: "가격 알림선" })).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("menuitem", { name: "차트 이미지 내려받기" })).toBeInViewport({ ratio: 1 });
  await expectTouchTargets(page, { allow: [".chart-legend button", "[data-indicator-row] button"] });
  const replay = menu.getByRole("menuitemcheckbox", { name: "복기" });
  await expect(replay).toHaveAttribute("aria-checked", "false");
  await replay.click();
  await expect(menu).toHaveCount(0);
  const busy = toolbar.getByRole("button", { name: "더 보기 (복기 중)", exact: true });
  await expect(busy).toHaveAttribute("data-active", "");
  await busy.click();
  await expect(replay).toHaveAttribute("aria-checked", "true");
  await replay.click();
  await expect(more).not.toHaveAttribute("data-active", "");
});

test("저장된 주기의 칸은 360 폭에서 열자마자 보인다", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.addInitScript(() => {
    localStorage.setItem("vally.phone.state", JSON.stringify({ period: "M" }));
  });
  await page.goto("/?screen=stock&code=005930");
  const pressed = sheet(page).locator(".phone-chart-period-nav [aria-pressed='true']");
  await expect(pressed).toHaveText("월");
  await expect(pressed).toBeInViewport({ ratio: 1 });
  const more = sheet(page).getByRole("button", { name: "다른 주기", exact: true });
  await expect(more).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => {
    const chip = (await pressed.boundingBox())!;
    return (await more.boundingBox())!.x - (chip.x + chip.width);
  }).toBeGreaterThanOrEqual(-0.5);
});

test("이동평균이 폭보다 많으면 범례를 가로로 밀어 보고 스크롤 막대는 보이지 않는다", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.addInitScript((base) => {
    const ma = [5, 10, 20, 60, 120, 240, 480, 600, 720].map((period, index) => ({
      id: `ma-${period}`,
      spec: { kind: "ma", method: "sma", period },
      panel: "price",
      visible: true,
      style: { colors: [`ind-${(index % 5) + 1}`], width: 1 },
    }));
    localStorage.setItem("vally.phone.state", JSON.stringify({ chartSettings: { ...base, indicators: ma, panels: [] } }));
  }, SAVED_CHART_BASE_SETTINGS);
  await page.goto("/?screen=stock&code=005930");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const legend = sheet(page).locator(".phone-chart-legend-ma");
  await expect(legend).toContainText("720");
  const metrics = await legend.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
    const last = el.lastElementChild!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { overflow: getComputedStyle(el).overflowX, scrollable: el.scrollWidth - el.clientWidth, scrolled: el.scrollLeft, bar: (el as HTMLElement).offsetHeight - el.clientHeight, lastRight: last.right, right: box.right };
  });
  expect(metrics.overflow).toBe("auto");
  expect(metrics.scrollable).toBeGreaterThan(0);
  expect(metrics.scrolled).toBeGreaterThan(0);
  expect(metrics.bar).toBe(0);
  expect(metrics.lastRight).toBeLessThanOrEqual(metrics.right + 0.5);
});

test.describe("844×390 가로", () => {
  test.use(PHONE_LANDSCAPE);

  test("머리와 하단 메뉴 없이 차트와 차트 도구만 보이고 뒤로 가기로 닫힌다", async ({ page, scenario }) => {
    seedWatchlist(scenario);
    await page.goto("/?screen=watch");
    await openFromWatch(page);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expect(sheet(page).getByTestId("phone-stock-header")).toHaveCount(0);
    await expect(sheet(page).getByTestId("phone-site-header")).toHaveCount(0);
    await expect(sheet(page).getByRole("tablist", { name: "종목 하단 메뉴" })).toHaveCount(0);
    await expect(handle(page)).toHaveCount(0);
    const toolbar = sheet(page).locator(".phone-chart-toolbar");
    for (const name of ["지표", "가격 알림선", "그리기", "차트 이미지 내려받기", "호가 띠", "세로로"]) {
      await expect(toolbar.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    expect((await page.getByTestId("phone-stock-chart-stage").boundingBox())!.height).toBeGreaterThanOrEqual(300);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page, { allow: [".chart-legend button", "[data-indicator-row] button"] });

    await toolbar.getByRole("button", { name: "호가 띠", exact: true }).click();
    await expect(page.getByTestId("phone-stock-landscape-book")).toBeVisible();
    await page.goBack();
    await expectClosed(page);
    await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();
  });
});

test("바탕이 실시간을 다시 붙일 때까지 히트맵 구독도 내려간다", async ({ page, scenario }) => {
  seedBackgrounds(scenario);
  await page.goto("/heatmap");
  await phoneChoice(page, "히트맵 보기").getByRole("radio", { name: "목록", exact: true }).click();
  for (const toggle of await page.locator(".hm-phone-group-toggle").all()) await toggle.click();
  await expect.poll(() => watchedNow(scenario).length).toBeGreaterThan(3);
  await page.locator(".hm-list-phone-stock").filter({ hasText: "삼성전자" }).first().click();
  await expectOpen(page);
  await pollSaved(() => watchedNow(scenario).filter((code) => code !== "005930")).toEqual([]);
  await handle(page).click();
  await expectClosed(page);
  await expect.poll(() => watchedNow(scenario).length).toBeGreaterThan(3);
});

test("닫히는 동안에도 보던 화면의 줄을 바로 누를 수 있다", async ({ page, scenario }) => {
  seedWatchlist(scenario);
  await page.goto("/?screen=watch");
  const rows = page.locator("[data-phone-pane='watch'] tr[data-code]");
  await rows.filter({ hasText: "삼성전자" }).click();
  await expectOpen(page);
  await holdMotion(page);
  await handle(page).click();
  await expect(sheet(page)).toHaveAttribute("data-phase", "closing");
  await seekMotion(page, 0.5);
  const top = (await rows.first().boundingBox())!;
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("tr[data-code]") !== null, { x: top.x + top.width / 2, y: top.y + top.height / 2 });
  expect(hit).toBe(true);
  await releaseMotion(page);
  await expectClosed(page);
});
