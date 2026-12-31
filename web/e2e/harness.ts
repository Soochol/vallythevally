import { test as base, expect, type Locator, type Page, type Request } from "@playwright/test";
import type { Fundamentals } from "../src/api/generated/Fundamentals";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { DEFAULT_LAYOUT_ID, Scenario } from "./fixtures/scenario";
import { measureAfterOpen } from "./measure-after-open";
import { selectMinute } from "./select-option";
import { HELP_PROGRESS_KEY, NO_PROGRESS } from "../src/features/moment-help/progress";
import { TIP_IDS } from "../src/features/moment-help/tips";
export { DEFAULT_LAYOUT_ID, firstChart, withFirstChart, type Scenario } from "./fixtures/scenario";

function envNumberAtLeast(name: string, minimum: number): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < minimum) throw new Error(`${name}는 ${minimum} 이상의 수여야 한다: ${JSON.stringify(raw)}`);
  return value;
}

export const test = base.extend<{ scenario: Scenario; clockStart: string | null; tipsLearned: boolean }>({
  page: async ({ page }, use) => {
    measureAfterOpen(page);
    await use(page);
  },
  clockStart: [null, { option: true }],
  tipsLearned: [true, { option: true }],
  scenario: [async ({ context, clockStart, tipsLearned }, use) => {
    if (tipsLearned) await context.addInitScript(([key, progress]) => {
      if (window.origin !== "null" && localStorage.getItem(key!) === null) localStorage.setItem(key!, progress!);
    }, [HELP_PROGRESS_KEY, JSON.stringify({ ...NO_PROGRESS, learned: TIP_IDS })]);
    const now = clockStart ? Date.parse(`${clockStart.slice(0,4)}-${clockStart.slice(4,6)}-${clockStart.slice(6,8)}T${clockStart.slice(8,10)}:${clockStart.slice(10,12)}:${clockStart.slice(12,14)}+09:00`) : undefined;
    const scenario = new Scenario(now);
    scenario.on("/api/book-replay/access", () => ({ body: { available: false } }));
    scenario.on("/v1/device-key", () => ({ body: {} }));
    scenario.on("/api/book-replay/catalog", () => ({ body: { items: [] } }));
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/book-replay\/days$/.test(url.pathname),
      (request) => {
        const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
        return { body: { symbol, days: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/book-replay\/meta$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        return { body: { symbol, date: url.searchParams.get("date") ?? "", coverage: "day_not_collected", resolution: "minute_only", spanMinutes: 1, covered: [], gapsMs: [], spans: [], minutes: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/trades\/older$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        const venue = url.searchParams.get("venue") ?? "combined";
        return { body: { symbol, venue, coverage: "day_not_collected", trades: [], nextUntilSec: null, gaps: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/brokers\/days$/.test(url.pathname),
      (request) => {
        const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
        return { body: { symbol, days: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/brokers$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        return { body: { symbol, date: url.searchParams.get("date") ?? "", source: "none", snapshots: [], gaps: [], live: false, cursor: "", reset: true } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/after-hours$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        return { body: { symbol, date: url.searchParams.get("date") ?? "", session: url.searchParams.get("session") ?? "pre", totals: null } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/micro-events$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        return { body: { symbol, date: url.searchParams.get("date") ?? "", source: "none", events: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/expected-history$/.test(url.pathname),
      (request) => {
        const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
        return { body: { symbol, day: "2026-11-09", asOf: 0, sessions: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/premarket\/days$/.test(url.pathname),
      (request) => {
        const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
        return { body: { symbol, days: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/premarket\/compare$/.test(url.pathname),
      (request) => {
        const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
        return { body: { symbol, series: [] } };
      },
    );
    scenario.on(
      (url) => url.pathname === "/api/premarket/snapshot",
      (request) => {
        const date = new URL(request.url()).searchParams.get("date") ?? "";
        return { body: { date, availableDates: [], source: "none", rows: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/tick-cvd$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        const period = url.searchParams.get("period") ?? "1m";
        return { body: { symbol, period, state: "disabled", points: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/program-series$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        const period = url.searchParams.get("period") ?? "1m";
        return { body: { symbol, period, state: "disabled", points: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/tape-velocity$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        const period = url.searchParams.get("period") ?? "1m";
        return { body: { symbol, period, state: "disabled", points: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/foreign-broker-series$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        const period = url.searchParams.get("period") ?? "1m";
        return { body: { symbol, period, state: "disabled", points: [] } };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/investor-net-shares$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        const from = url.searchParams.get("from") ?? "";
        const to = url.searchParams.get("to") ?? "";
        return {
          body: {
            symbol,
            from,
            to,
            coverage: { kind: "whole_range" },
            days: [],
            source: "kiwoom",
            skippedDays: [],
            undatedRows: [],
          },
        };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/order-book$/.test(url.pathname),
      (request) => {
        const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
        const body: OrderBook = {
          symbol,
          asks: [],
          bids: [],
          totalAskQuantity: 0,
          totalBidQuantity: 0,
          afterHoursAskQuantity: null,
          afterHoursBidQuantity: null,
          bookTime: null,
          expected: null,
        };
        return { body };
      },
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/fundamentals$/.test(url.pathname),
      (request) => {
        const symbol = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
        const body: Fundamentals = {
          symbol,
          marketCap: null,
          listedShares: null,
          per: null,
          pbr: null,
          roe: null,
          eps: null,
          bps: null,
          foreignExhaustionRate: null,
          creditRate: null,
          high52w: null,
          low52w: null,
          upperLimit: null,
          lowerLimit: null,
        };
        return { body };
      },
    );
    scenario.on(
      (url) => url.pathname === "/api/watch/micro",
      () => {
        return { body: { state: "disabled", rows: [] } };
      },
    );
    scenario.on(
      (url) => url.pathname === "/api/watch/day",
      () => ({ body: { date: null, cellMinutes: 5, lines: [] } }),
    );
    scenario.on(
      (url) => /^\/api\/symbols\/[^/]+\/investor-sides$/.test(url.pathname),
      (request) => ({ body: { symbol: new URL(request.url()).pathname.split("/")[3]!, days: [] } }),
    );
    scenario.on(
      (url) => url.pathname === "/api/whales/flow",
      () => ({ body: { earlierDays: [], stocks: [] } }),
    );
    scenario.on(
      (url) => url.pathname === "/api/whales/lines",
      () => ({ body: { startMinute: 0, endMinute: 0, cellMinutes: 5, lines: [] } }),
    );
    scenario.on(
      (url) => url.pathname === "/api/rankings/flow",
      () => ({ body: { date: null, startMinute: 0, cellMinutes: 5, top: 30, lines: [] } }),
    );
    scenario.bootDelayMs = envNumberAtLeast("VALLY_E2E_BOOT_DELAY_MS", 0) ?? 0;
    const throttle = envNumberAtLeast("VALLY_E2E_CPU_THROTTLE", 1);
    if (throttle !== null) {
      const apply = async (page: Page) => { await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: throttle }); };
      context.on("page", page => { apply(page).catch(() => {}); });
      await Promise.all(context.pages().map(apply));
    }
    await scenario.install(context);
    try { await use(scenario); } finally { await scenario.close(); }
  }, { auto: true }],
});
export { expect };

export const pollSaved = <T>(generator: () => T | Promise<T>, options: { message?: string; timeout?: number } = {}) => expect.poll(generator, { ...options, intervals: [50] });

export async function saveLayout(page: Page): Promise<void> {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) {
      active.blur();
    }
  });
  await page.keyboard.press("Control+s");
}

export const expectMenuOpened = (menu: Locator) => expect.poll(() => menu.evaluate((node) => [node, ...node.children].flatMap((part) => part.getAnimations()).length)).toBe(0);

export const expectSaved = (page: Page) => expect(page.locator("footer.status-bar")).toHaveAttribute("data-save-state", "saved");

export const SEARCH_BUTTON_TITLE = "종목 검색 (/)";

export const cell = (page: Page, n = 1): Locator => page.getByRole("region", { name: new RegExp(`^칸 ${n}: `) });

export const chartFrame = (page: Page, n = 1): Locator =>
  page.locator(".dock-group, .window-frame").filter({ has: cell(page, n) }).first();

export const chartPeriods = (page: Page, n = 1): Locator =>
  chartFrame(page, n).getByRole("group", { name: "봉 주기", exact: true });

export async function pickChartPeriod(page: Page, label: string, n = 1): Promise<void> {
  const group = chartPeriods(page, n);
  await expect(group).toBeVisible();
  if ((await group.getAttribute("data-compact")) !== null) {
    await group.locator("button").first().click();
    await page.getByRole("menu", { name: "봉 주기", exact: true }).getByRole("menuitemradio", { name: label, exact: true }).click();
    return;
  }
  if (/^\d+분$/.test(label)) {
    await selectMinute(group.getByRole("button", { name: "분봉", exact: true }), { label });
  } else {
    await group.getByRole("button", { name: label, exact: true }).click();
  }
}

export const canvasWindow = (page: Page, id: string): Locator => page.locator(`[data-canvas-window="${id}"]`);

export const windowHeader = (page: Page, name: string | RegExp): Locator =>
  page.getByRole("group", { name: typeof name === "string" ? new RegExp(`^${name}( \\d+)? 창 머리$`) : name });

export const windowHeaderById = (page: Page, id: string): Locator => page.locator(`[data-window-header="${id}"]`);

export async function activateWindow(page: Page, name: string | RegExp): Promise<void> {
  const frame = page.locator("[data-canvas-window]").filter({ has: windowHeader(page, name) }).first();
  await frame.locator(".window-panel").dispatchEvent("pointerdown");
  await expect(frame).toHaveAttribute("data-front", "");
}

export async function activateWindowById(page: Page, id: string): Promise<void> {
  const frame = canvasWindow(page, id);
  await frame.locator(".window-panel").dispatchEvent("pointerdown");
  await expect(frame).toHaveAttribute("data-front", "");
}

export function saveChartShare(scenario: Scenario, ratio: number): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const side = layout.windows.filter((w) => w.kind !== "chart").map((w) => w.id);
  const chart = layout.windows.find((w) => w.kind === "chart")!.id;
  const root = { kind: "split", dir: "row", ratio, first: { kind: "group", id: "g1", tabs: [chart], active: chart }, second: { kind: "group", id: "g2", tabs: side, active: side[0] } };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, placement: { v: 1, dock: { root, floats: [] }, canvas: null } });
}

export const chartOf = (c: Locator): Locator => c.locator("[data-bar-count]");

export async function navigateUntilResponse(page: Page, apiPath: string, navigate: () => Promise<unknown>): Promise<void> {
  const fromNewDocument = new WeakSet<Request>();
  let navigating = false;
  const track = (request: Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigating = true;
    else if (navigating) fromNewDocument.add(request);
  };
  page.on("request", track);
  try {
    await Promise.all([page.waitForResponse((response) => fromNewDocument.has(response.request()) && new URL(response.url()).pathname === apiPath), navigate()]);
  } finally {
    page.off("request", track);
  }
}

async function stopClockAt(page: Page, wallMs: number): Promise<void> {
  await page.clock.setFixedTime(wallMs);
  await page.clock.pauseAt(wallMs);
}

export async function installPausedClock(page: Page, wallMs: number): Promise<void> {
  await stopClockAt(page, wallMs);
  await page.clock.setSystemTime(wallMs);
}

export async function pauseClock(page: Page): Promise<void> {
  const running = await page.evaluate(() => ({ wallMs: Date.now(), ticks: performance.now() }));
  await stopClockAt(page, running.wallMs);
  const stoppedTicks = await page.evaluate(() => performance.now());
  await page.clock.setSystemTime(Math.round(running.wallMs + stoppedTicks - running.ticks));
}

export const openChart = (page: Page, url = "/chart") => navigateUntilResponse(page, "/api/bars", () => page.goto(url));

export const reloadChart = (page: Page) => navigateUntilResponse(page, "/api/bars", () => page.reload());

export async function barTimes(chart: Locator): Promise<{ count: number; first: number }> {
  const [count, first] = await Promise.all([chart.getAttribute("data-bar-count"), chart.getAttribute("data-first-bar-t")]);
  return { count: Number(count), first: Number(first) };
}

export async function dragTowardPast(page: Page, chart: Locator, until: () => Promise<void>): Promise<void> {
  await expect(async () => {
    const box = await chart.boundingBox();
    if (!box) throw new Error("차트가 보이지 않습니다");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.3, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.9, y, { steps: 12 });
    await page.mouse.up();
    await until();
  }).toPass({ timeout: 30_000, intervals: [0] });
}

const VENUE_VALUE = { "통합": "combined", KRX: "krx", NXT: "nxt" } as const;
export type VenueName = keyof typeof VENUE_VALUE;

export const desktopVenueCombo = (page: Page): Locator => page.getByRole("combobox", { name: "거래소", exact: true });

export async function pickDesktopVenue(page: Page, venue: VenueName): Promise<void> {
  await desktopVenueCombo(page).click();
  const menu = page.getByRole("menu", { name: "거래소", exact: true });
  await menu.locator(`[data-option-value="${VENUE_VALUE[venue]}"]`).click();
  await expect(menu).toHaveCount(0);
}

export const expectDesktopVenue = (page: Page, venue: VenueName) => expect(desktopVenueCombo(page)).toHaveAttribute("data-value", VENUE_VALUE[venue]);

export async function fixedWait(page: Page, ms: number, reason: string): Promise<void> {
  if (!reason.trim()) throw new Error("fixedWait에는 이유가 필요합니다");
  test.info().annotations.push({ type: "fixed-wait", description: `${ms}ms ${reason}` });
  await page.waitForTimeout(ms);
}

export const shellAlert = (page: Page) => page.getByTestId("shell-alert").filter({ visible: true });

export async function openShellAlert(page: Page) {
  await expect(shellAlert(page)).toBeVisible();
  const profile = page.getByTestId("account-menu-button").filter({ visible: true });
  await ((await profile.count()) > 0 ? profile : shellAlert(page)).click();
  const panel = page.getByTestId("shell-alert-panel");
  await expect(panel).toBeVisible();
  await panel.evaluate(async (node) => {
    const opening = (node.closest(".ui-popover") ?? node).getAnimations().filter((motion) => motion.effect?.getTiming().iterations !== Infinity);
    await Promise.all(opening.map((motion) => motion.finished.catch(() => undefined)));
  });
  return panel;
}
