import type { Page } from "@playwright/test";
import type { FeedProgramRow } from "../src/api/generated/FeedProgramRow";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { ProgramTradePoint } from "../src/api/generated/ProgramTradePoint";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, SEARCH_BUTTON_TITLE, test, pollSaved } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const kstSeconds = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;

const point = (time: string, netQuantity: number): ProgramTradePoint => ({ time, price: 70_000, buyQuantity: 100, sellQuantity: 60, netQuantity, buyAmount: 0, sellAmount: 0, netAmount: netQuantity * 70_000_000 });
const liveRow = (clock: string, netQty: number, netQtyChange: number, netAmount: number): FeedProgramRow =>
  ({ t: kstSeconds(clock), price: 70_100, sellQty: 3_000, sellAmount: 0, buyQty: 5_000, buyAmount: 0, netQty, netQtyChange, netAmount, netAmountChange: 0 });

function linkStock(scenario: Scenario, symbol: string, points: ProgramTradePoint[]) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [{ id: "cell-0", link: "a", kind: "chart", symbol, venue: "combined", period: "D", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === `/api/symbols/${symbol}/program-trades`, { body: { symbol, points, skippedRows: 0 } });
}

async function openProgramWindow(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^프로그램 체결/ }).click();
}

async function emitLive(scenario: Scenario, frame: (sub: string) => Parameters<Scenario["live"]["emit"]>[0]) {
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "subscribe_feed" && m.kind === "program")).toBe(true);
  const subscribe = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "program");
  if (subscribe?.type !== "subscribe_feed") throw new Error("프로그램 구독이 없습니다");
  scenario.live.emit(frame(subscribe.sub));
}

function activeProgramSub(scenario: Scenario, symbol: string): string | undefined {
  const unsubscribed = new Set(
    scenario.live.messages.flatMap((m) => (m.type === "unsubscribe" ? [m.sub] : [])),
  );
  const matching = scenario.live.messages.filter(
    (m) => m.type === "subscribe_feed" && m.kind === "program" && m.symbol === symbol && !unsubscribed.has(m.sub),
  );
  const last = matching.at(-1);
  return last?.type === "subscribe_feed" ? last.sub : undefined;
}

async function emitLiveFor(scenario: Scenario, symbol: string, frame: (sub: string) => Parameters<Scenario["live"]["emit"]>[0]) {
  await pollSaved(() => activeProgramSub(scenario, symbol)).toBeDefined();
  const sub = activeProgramSub(scenario, symbol);
  if (!sub) throw new Error(`${symbol} 프로그램 구독이 없습니다`);
  scenario.live.emit(frame(sub));
}

async function switchSymbol(page: Page, code: string) {
  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(code);
  const option = dialog.getByRole("option").filter({ hasText: code });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog).toBeHidden();
}

const rowsOf = (page: Page) => page.getByTestId("program-row");

test("조회 행 뒤에 실시간 행이 붙고 겹치는 조회 행은 사라지며 누적 숫자와 증감 부호·색이 맞다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10), point("09:01:00", 30), point("09:02:00", 20)]);
  await openProgramWindow(page);
  await page.locator('[data-canvas-window="program"]').evaluate((el) => { el.style.width = "420px"; });
  await expect(rowsOf(page)).toHaveCount(3);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+20");
  await expect(page.getByTestId("program-window").getByRole("columnheader")).toHaveText(["시각", "현재가", "순매수 증감"]);

  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:02:00", 25, 5, 1_050) }));
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:03:00", 15, -10, 1_050) }));

  await expect(rowsOf(page)).toHaveCount(4);
  await expect(rowsOf(page).evaluateAll((rows) => rows.map((row) => `${row.getAttribute("data-source")} ${row.querySelector(".pg-time")?.textContent}`))).resolves.toEqual([
    "live 09:03:00",
    "live 09:02:00",
    "history 09:01:00",
    "history 09:00:00",
  ]);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+15");
  await expect(page.getByTestId("program-net-amount")).toHaveCount(0);
  await page.getByTestId("program-net-toggle").click();
  await expect(page.getByTestId("program-net-amount")).toHaveText("+10.50억원");
  await page.getByTestId("program-net-toggle").click();
  await expect(page.getByTestId("program-net-qty")).toHaveText("+15");
  await expect(page.getByTestId("program-buy-qty")).toHaveText("5,000");
  await expect(page.getByTestId("program-sell-qty")).toHaveText("3,000");
  await expect(page.locator(".pg-bar")).toHaveCount(0);
  const trendWidth = () => page.getByTestId("program-trend").evaluate((el) => Math.round(el.getBoundingClientRect().width));
  await expect.poll(trendWidth).toBe(54);
  for (const [width, spark] of [[260, 54], [220, 36]] as const) {
    await page.locator('[data-canvas-window="program"]').evaluate((el, value) => { el.style.width = `${value}px`; }, width);
    await expect(page.getByTestId("program-trend")).toBeVisible();
    await expect.poll(trendWidth, { message: `${width}px` }).toBe(spark);
  }
  await page.locator('[data-canvas-window="program"]').evaluate((el) => { el.style.width = "420px"; });
  const sellChange = rowsOf(page).nth(0).getByTestId("program-change").locator("em");
  const buyChange = rowsOf(page).nth(1).getByTestId("program-change").locator("em");
  await expect(sellChange).toHaveText(/^−10/);
  await expect(sellChange).toHaveClass(/mw-down/);
  await expect(buyChange).toHaveText(/^\+5/);
  await expect(buyChange).toHaveClass(/mw-up/);
  await expect(page.getByTestId("program-window").locator(".win-toolbar")).toHaveCount(0);
  expect(await page.getByTestId("program-window").locator(".win-summary").evaluate((el) => el.getBoundingClientRect().height)).toBe(28);
});

test("장중에 연결이 끊겼다 이어져도 실시간 행 사이에 끊김을 표시하지 않는다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10)]);
  await openProgramWindow(page);
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 12, 2, 100) }));
  await expect(rowsOf(page)).toHaveCount(2);
  await emitLive(scenario, (sub) => ({ type: "feed_link", sub, live: false, at: kstSeconds("09:02:00") }));
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:03:00", 20, 8, 200) }));
  await expect(rowsOf(page)).toHaveCount(3);
  await expect(page.getByTestId("program-gap")).toHaveCount(0);
});

test("작업 영역으로 돌아오면 당일 프로그램 체결을 다시 받는 동안 실시간 행을 그대로 두고 응답이 오면 채운다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10)]);
  await openProgramWindow(page);
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 12, 2, 100) }));
  await expect(rowsOf(page)).toHaveCount(2);

  await page.getByRole("navigation").getByRole("link", { name: "히트맵" }).click();
  await expect(page.getByTestId("program-net-qty")).toBeHidden();
  const refetch = scenario.hold((url) => url.pathname === "/api/symbols/005930/program-trades");
  await page.getByRole("navigation", { name: "사이트 메뉴" }).getByRole("link", { name: "차트", exact: true }).click();
  await refetch.received;
  await expect(page.getByTestId("program-net-qty")).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await rowsOf(page).count()).toBe(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+12");

  refetch.reply({ body: { symbol: "005930", points: [point("09:00:00", 10), point("09:01:00", 12), point("09:02:00", 18)], skippedRows: 0 } });
  await expect(rowsOf(page)).toHaveCount(3);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+18");
});

test("돌아왔다가 재조회 응답 전에 다시 떠나면 숨은 동안 온 응답이 다음 복귀 화면을 비우지 않는다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10)]);
  await openProgramWindow(page);
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 12, 2, 100) }));
  await expect(rowsOf(page)).toHaveCount(2);
  const heatmap = page.getByRole("navigation").getByRole("link", { name: "히트맵" });
  const workspace = page.getByRole("navigation", { name: "사이트 메뉴" }).getByRole("link", { name: "차트", exact: true });

  await heatmap.click();
  await expect(page.getByTestId("program-net-qty")).toBeHidden();
  const first = scenario.hold((url) => url.pathname === "/api/symbols/005930/program-trades");
  await workspace.click();
  await first.received;
  await heatmap.click();
  await expect(page.getByTestId("program-net-qty")).toBeHidden();
  first.reply({ body: { symbol: "005930", points: [point("09:00:00", 10)], skippedRows: 0 } });
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  const second = scenario.hold((url) => url.pathname === "/api/symbols/005930/program-trades");
  await workspace.click();
  await second.received;
  await expect(page.getByTestId("program-net-qty")).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await rowsOf(page).count()).toBe(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+12");
});

test("프로그램매매 자료가 없는 종목은 빈 상태를 보인다", async ({ page, scenario }) => {
  linkStock(scenario, "0000D0", []);
  await openProgramWindow(page);
  await expect(page.getByText("이 종목은 자료가 없습니다")).toBeVisible();
  await expect(rowsOf(page)).toHaveCount(0);
});

test("장 종료 후 직전 마감일 폴백을 배지와 함께 보이고 실시간이 오면 전일 행을 지우고 전환한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [{ id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  let calls = 0;
  scenario.on((url) => url.pathname === "/api/symbols/005930/program-trades", () => {
    calls += 1;
    if (calls === 1) {
      return { body: { symbol: "005930", date: "20261106", points: [point("09:00:00", 10), point("15:20:00", 80)], skippedRows: 0 } };
    }
    return { body: { symbol: "005930", points: [], skippedRows: 0 } };
  });

  await openProgramWindow(page);
  await expect(rowsOf(page)).toHaveCount(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+80");
  await expect(page.getByTestId("program-fallback-date")).toHaveText("11-06 마감");
  await expect(page.getByTestId("program-window").locator(".win-toolbar")).toHaveCount(0);
  expect(await page.getByTestId("program-window").locator(".win-summary").evaluate((el) => el.getBoundingClientRect().height)).toBe(28);

  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 15, 15, 105) }));
  await expect(page.getByTestId("program-fallback-date")).toHaveCount(0);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+15");
  await expect(rowsOf(page)).toHaveCount(1);
  await expect(rowsOf(page).first()).toHaveAttribute("data-source", "live");
});

test("종목을 바꿨다 돌아오면 캐시된 이력을 다시 조회하지 않고 즉시 보이며 실시간 행도 이어 붙는다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  let callsA = 0;
  let callsB = 0;
  scenario.on((url) => url.pathname === "/api/symbols/005930/program-trades", () => {
    callsA += 1;
    return { body: { symbol: "005930", points: [point("09:00:00", 10), point("09:01:00", 30)], skippedRows: 0 } };
  });
  scenario.on((url) => url.pathname === "/api/symbols/000660/program-trades", () => {
    callsB += 1;
    return { body: { symbol: "000660", points: [point("09:00:00", 100)], skippedRows: 0 } };
  });

  await openProgramWindow(page);
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "005930");
  await expect(rowsOf(page)).toHaveCount(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+30");
  expect(callsA).toBe(1);
  expect(callsB).toBe(0);

  await switchSymbol(page, "000660");
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "000660");
  await expect(rowsOf(page)).toHaveCount(1);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+100");
  expect(callsB).toBe(1);

  await switchSymbol(page, "005930");
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "005930");
  await expect(rowsOf(page)).toHaveCount(2);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+30");
  expect(callsA).toBe(1);

  await emitLiveFor(scenario, "005930", (sub) => ({ type: "feed_program", sub, row: liveRow("09:02:00", 45, 15, 2_000) }));
  await expect(rowsOf(page)).toHaveCount(3);
  await expect(rowsOf(page).evaluateAll((rows) => rows.map((row) => `${row.getAttribute("data-source")} ${row.querySelector(".pg-time")?.textContent}`))).resolves.toEqual([
    "live 09:02:00",
    "history 09:01:00",
    "history 09:00:00",
  ]);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+45");
  expect(callsA).toBe(1);
});

test("프로그램 구독 거절은 바닥 상태 자리에 표시하고 링크 끊김은 표시하지 않는다", async ({ page, scenario }) => {
  linkStock(scenario, "005930", [point("09:00:00", 10)]);
  await openProgramWindow(page);
  await expect(rowsOf(page)).toHaveCount(1);

  const slot = page.getByTestId("program-status-slot");
  await emitLive(scenario, (sub) => ({ type: "sub_error", sub, code: "realtime_limit" }));
  await expect(slot.getByTestId("feed-rejected")).toContainText("실시간 종목 수를 넘어 프로그램이 갱신되지 않습니다");

  await emitLive(scenario, (sub) => ({ type: "feed_subscribed", sub, kind: "program" }));
  await expect(slot.getByTestId("feed-rejected")).toHaveCount(0);

  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:01:00", 20, 10, 1_040) }));
  await expect(rowsOf(page)).toHaveCount(2);
  await emitLive(scenario, (sub) => ({ type: "feed_link", sub, live: false, at: kstSeconds("09:02:00") }));
  await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("09:03:00", 25, 5, 1_050) }));
  await expect(rowsOf(page)).toHaveCount(3);
  await expect(page.getByTestId("program-window")).not.toContainText(/끊김|다시 잇는 중/);
});

test.describe("장 마감 뒤", () => {
  test.use({ clockStart: "20261109213000" });

  test("프로그램 창은 끊김 알림에 끊김 줄을 남기지 않는다", async ({ page, scenario }) => {
    linkStock(scenario, "005930", [point("09:00:00", 10)]);
    await openProgramWindow(page);
    await expect(rowsOf(page)).toHaveCount(1);
    await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("19:58:00", 25, 5, 1_050) }));
    await emitLive(scenario, (sub) => ({ type: "feed_link", sub, live: false, at: kstSeconds("21:30:00") }));
    await emitLive(scenario, (sub) => ({ type: "feed_program", sub, row: liveRow("19:59:00", 35, 10, 1_060) }));
    await expect(rowsOf(page)).toHaveCount(3);
    await expect(page.getByTestId("program-gap")).toHaveCount(0);
  });
});

test("프로그램 표는 400개 조회 점에서도 300줄로 잘리지 않고 맨 처음 시각까지 스크롤된다", async ({ page, scenario }) => {
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const manyPoints: ProgramTradePoint[] = Array.from({ length: 400 }, (_, i) => {
    const mins = Math.floor(i / 60);
    const secs = i % 60;
    return point(`09:${pad2(mins)}:${pad2(secs)}`, (i + 1) * 10);
  });
  linkStock(scenario, "005930", manyPoints);
  await openProgramWindow(page);
  await expect(rowsOf(page).first()).toContainText("09:06:39");
  await page.locator(".pg-body").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.getByTestId("program-window").locator(".pg-time", { hasText: "09:00:00" })).toBeVisible();
});

test("순매수 수량·금액에 이름표가 있고 폭 315px에서는 현재가 열이 보이며 200px에서는 숨고 줄 안 요소가 겹치지 않는다", async ({ page, scenario }) => {
  const nets = [10, 12, 14, 16, 18, 20, 22, 24, 26, 60];
  linkStock(scenario, "005930", nets.map((net, index) => point(`09:${String(index).padStart(2, "0")}:00`, net)));
  await openProgramWindow(page);
  const frame = page.locator('[data-canvas-window="program"]');
  const win = page.getByTestId("program-window");
  await expect(rowsOf(page)).toHaveCount(10);
  await expect(win.locator(".win-figure-label")).toHaveText(["순매수"]);
  await expect(win.locator(".win-figure-value").first()).toContainText("+60");

  const fit = () => win.evaluate((root) => {
    const frameBox = root.getBoundingClientRect();
    const rectOf = (element: Element) => element.getBoundingClientRect();
    const visible = (element: Element) => rectOf(element).width > 0;
    const groups = {
      toolbar: [...root.querySelectorAll(".win-toolbar > *, .win-toolbar-trailing > *")].filter((el) => !el.classList.contains("win-toolbar-trailing")),
      summary: [...root.querySelectorAll(".win-summary > *")],
      head: [...root.querySelectorAll(".pg-th > [role=columnheader]")],
      row: [...root.querySelectorAll("[data-testid=program-row]")[0]!.querySelectorAll("[role=cell]")],
    };
    const report: Record<string, { inside: boolean; overlaps: number; count: number }> = {};
    for (const [name, elements] of Object.entries(groups)) {
      const boxes = elements.filter(visible).map(rectOf);
      let overlaps = 0;
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          if (boxes[i]!.left < boxes[j]!.right - 0.5 && boxes[j]!.left < boxes[i]!.right - 0.5) overlaps += 1;
        }
      }
      report[name] = { inside: boxes.every((box) => box.left >= frameBox.left - 0.5 && box.right <= frameBox.right + 0.5), overlaps, count: boxes.length };
    }
    const priceHead = root.querySelector(".pg-th .pg-price")!;
    return { width: Math.round(frameBox.width), priceVisible: visible(priceHead), report, summaryLeft: Math.round(rectOf(root.querySelector(".win-summary .win-figure-label")!).left - frameBox.left), headLeft: Math.round(rectOf(root.querySelector(".pg-th > [role=columnheader]")!).left - frameBox.left) };
  });

  for (const width of [200, 220, 260, 315, 480]) {
    await frame.evaluate((element, value) => { element.style.width = `${value}px`; }, width);
    await expect.poll(async () => (await fit()).width, { message: `${width}px` }).toBeLessThanOrEqual(width);
    const result = await fit();
    const note = `${width}px ${JSON.stringify(result)}`;
    expect(result.priceVisible, note).toBe(width >= 260);
    for (const [name, group] of Object.entries(result.report)) {
      expect(group.inside, `${name} ${note}`).toBe(true);
      expect(group.overlaps, `${name} ${note}`).toBe(0);
    }
    expect(result.summaryLeft, note).toBe(12);
    expect(result.headLeft, note).toBe(12);
  }
});

test("큰 변화 줄은 창 가장자리에서 4px 들어간 둥근 면이고 글자·스파크라인은 12px 안쪽이며 현재가 열 오른쪽은 창 너비의 65%이다", async ({ page, scenario }) => {
  const nets = [10, 12, 14, 16, 18, 20, 22, 24, 26, 60];
  linkStock(scenario, "005930", nets.map((net, index) => point(`09:${String(index).padStart(2, "0")}:00`, net)));
  await openProgramWindow(page);
  const frame = page.locator('[data-canvas-window="program"]');
  const win = page.getByTestId("program-window");
  await expect(rowsOf(page)).toHaveCount(10);
  await frame.evaluate((element) => { element.style.width = "315px"; });
  await expect.poll(() => win.evaluate((root) => Math.round(root.getBoundingClientRect().width))).toBeLessThanOrEqual(315);
  await page.mouse.move(2, 2);
  const look = await win.evaluate((root) => {
    const box = root.getBoundingClientRect();
    const row = root.querySelector("[data-testid=program-row][data-hl]")!;
    const rowBox = row.getBoundingClientRect();
    const lastCell = row.lastElementChild!.getBoundingClientRect();
    const spark = root.querySelector(".mw-spark")!.getBoundingClientRect();
    const priceHead = root.querySelector(".pg-th .pg-price")!.getBoundingClientRect();
    return {
      width: box.width,
      left: rowBox.left - box.left,
      right: box.right - rowBox.right,
      textRight: box.right - lastCell.right,
      sparkRight: box.right - spark.right,
      priceRight: priceHead.right - box.left,
      radius: getComputedStyle(row).borderTopLeftRadius,
      hasToolbar: root.querySelector(".win-toolbar") !== null,
    };
  });
  const note = JSON.stringify(look);
  expect(look.left, note).toBe(4);
  expect(look.right, note).toBe(4);
  expect(look.textRight, note).toBe(12);
  expect(look.sparkRight, note).toBeGreaterThanOrEqual(12);
  expect(Math.abs(look.priceRight / look.width - 206 / 315), note).toBeLessThan(0.02);
  expect(look.radius).toBe("4px");
  expect(look.hasToolbar).toBe(false);
});

test("크게 움직인 줄에도 바탕 띠가 없고 체결량만 600 굵기다", async ({ page, scenario }) => {
  const nets = [10, 12, 14, 16, 18, 20, 22, 24, 26, 60];
  linkStock(scenario, "005930", nets.map((net, index) => point(`09:${String(index).padStart(2, "0")}:00`, net)));
  await openProgramWindow(page);
  await page.mouse.move(2, 2);
  await expect(rowsOf(page)).toHaveCount(10);
  const paints = await rowsOf(page).evaluateAll((rows) => rows.map((row) => {
    const style = getComputedStyle(row);
    const qty = row.querySelector<HTMLElement>(".pg-change em")!;
    const time = row.querySelector<HTMLElement>(".pg-time")!;
    const price = row.querySelector<HTMLElement>(".pg-price");
    return {
      highlighted: row.hasAttribute("data-hl"),
      shadow: style.boxShadow,
      background: style.backgroundColor,
      qtyWeight: getComputedStyle(qty).fontWeight,
      timeWeight: getComputedStyle(time).fontWeight,
      priceWeight: price ? getComputedStyle(price).fontWeight : "400",
    };
  }));
  expect(paints.filter((paint) => paint.highlighted)).toHaveLength(1);
  for (const paint of paints) {
    expect(paint.shadow).toBe("none");
    expect(paint.background).toBe("rgba(0, 0, 0, 0)");
    expect(paint.timeWeight).not.toBe("600");
    expect(paint.priceWeight).not.toBe("600");
    if (paint.highlighted) {
      expect(paint.qtyWeight).toBe("600");
    } else {
      expect(paint.qtyWeight).not.toBe("600");
    }
  }
});

test("맨 아래에 닿으면 이전 프로그램 체결을 커서로 이어 받고 실패하면 다시 시도할 수 있다", async ({ page, scenario }) => {
  const cursor = "20261109::C1";
  const isOlder = (url: URL) => url.pathname === "/api/symbols/005930/program-trades" && url.searchParams.get("cursor") === cursor;
  linkStock(scenario, "005930", []);
  scenario.reply((url) => url.pathname === "/api/symbols/005930/program-trades" && !url.searchParams.has("cursor"), {
    body: { symbol: "005930", points: [point("09:01:00", 20), point("09:02:00", 30)], skippedRows: 0, truncated: true, nextCursor: cursor },
  });
  const failing = scenario.hold(isOlder);
  await openProgramWindow(page);
  await failing.received;
  await expect(page.getByTestId("program-older")).toHaveAttribute("data-state", "loading");
  await expect(rowsOf(page)).toHaveCount(1);

  failing.reply({ status: 500, body: { error: { code: "internal", message: "끊김" } } });
  const older = page.getByTestId("program-older");
  await expect(older).toHaveAttribute("data-state", "failed");
  await expect(page.getByTestId("program-truncated")).toHaveCount(0);

  const retried = scenario.hold(isOlder);
  await older.getByRole("button", { name: "다시 시도" }).click();
  await retried.received;
  retried.reply({ body: { symbol: "005930", points: [point("09:00:00", 8)], skippedRows: 0 } });

  await expect(rowsOf(page)).toHaveCount(3);
  await expect(rowsOf(page).evaluateAll((rows) => rows.map((row) => `${row.querySelector(".pg-time")?.textContent} ${row.querySelector("em")?.textContent}`))).resolves.toEqual([
    "09:02:00 +10",
    "09:01:00 +12",
    "09:00:00 +8",
  ]);
  await expect(page.getByTestId("program-older")).toHaveCount(0);
  await expect(page.getByTestId("program-truncated")).toHaveCount(0);
});

test("이전 프로그램 체결은 목록 끝 근처까지 내려야 받는다", async ({ page, scenario }) => {
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const recent = Array.from({ length: 200 }, (_, i) => point(`09:${pad2(10 + Math.floor(i / 60))}:${pad2(i % 60)}`, (i + 2) * 10));
  const isOlder = (url: URL) => url.pathname === "/api/symbols/005930/program-trades" && url.searchParams.has("cursor");
  linkStock(scenario, "005930", []);
  scenario.reply((url) => url.pathname === "/api/symbols/005930/program-trades" && !url.searchParams.has("cursor"), {
    body: { symbol: "005930", points: recent, skippedRows: 0, truncated: true, nextCursor: "20261109::C1" },
  });
  const olderRequest = scenario.hold(isOlder);
  await openProgramWindow(page);
  await expect(rowsOf(page).first()).toContainText("09:13:19");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(scenario.requests.filter((request) => isOlder(new URL(request.url())))).toHaveLength(0);

  await page.locator(".pg-body").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await olderRequest.received;
  olderRequest.reply({ body: { symbol: "005930", points: [point("09:05:00", 5), point("09:00:00", 1)], skippedRows: 0 } });
  await page.locator(".pg-body").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.getByTestId("program-window").locator(".pg-time", { hasText: "09:00:00" })).toBeVisible();
  await expect(page.getByTestId("program-truncated")).toHaveCount(0);
});
