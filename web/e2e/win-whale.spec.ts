import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { WhaleFlowPage } from "../src/api/generated/WhaleFlowPage";
import type { WhaleLinesPage } from "../src/api/generated/WhaleLinesPage";
import { type SampleWhaleTrade, whaleEventOf, whaleSampleOf, whaleSummaryOf } from "../src/test/whaleSummary";
import { cell, DEFAULT_LAYOUT_ID, expect, expectMenuOpened, openChart, pauseClock, pollSaved, type Scenario, test } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TEN_AM = 1_764_205_200;
const at = (minute: number, signedWon: number): SampleWhaleTrade => ({ at: TEN_AM + minute * 60, signedWon });

const DAY: Readonly<Record<string, readonly SampleWhaleTrade[]>> = {
  "000660": [at(10, 300_000_000), at(20, 60_000_000), at(30, 40_000_000), at(40, -50_000_000)],
  "005930": [at(25, 50_000_000), at(26, 50_000_000), at(27, 50_000_000), at(28, 50_000_000), at(35, -49_999_999), at(45, 20_000_000)],
  "035420": [at(12, -120_000_000), at(22, -60_000_000), at(32, 30_000_000)],
  "005380": [at(50, 20_000_000)],
};

const whaleWindows = (page: Page) => page.getByTestId("whale-window");
const tab = (win: Locator, name: string) => win.getByRole("radiogroup", { name: "보기" }).getByRole("radio", { name, exact: true });
const threshold = (win: Locator) => win.locator("xpath=ancestor::*[@data-canvas-window][1]").getByRole("button", { name: "고래 기준 금액" });
const thresholdMenu = (page: Page) => page.getByRole("menu", { name: "고래 기준" });
async function chooseThreshold(page: Page, win: Locator, label: string) {
  await threshold(win).click();
  await thresholdMenu(page).getByRole("menuitemradio", { name: label, exact: true }).click();
  await expect(thresholdMenu(page)).toHaveCount(0);
}
const rows = (win: Locator) => win.locator("tbody tr[data-symbol]");
const symbols = (win: Locator) => rows(win).evaluateAll((list) => list.map((row) => row.getAttribute("data-symbol")));
const ranks = (win: Locator) => rows(win).evaluateAll((list) => list.map((row) => [".wh-name", "[data-testid=whale-net]", "[data-testid=whale-note]"].map((part) => row.querySelector(part)?.textContent)));
const texts = (win: Locator) => rows(win).evaluateAll((list) => list.map((row) => [...row.querySelectorAll("td:not([aria-hidden], [data-testid=whale-rate])")].map((td) => td.textContent)));

async function openWhales(page: Page, scenario: Scenario, whaleIds: readonly string[] = ["whale"], link: "a" | null = "a") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...whaleIds.map((id) => ({ id, link, kind: "whale" }) as const),
  ];
  const group = (id: string) => ({ kind: "group" as const, id: `group-${id}`, tabs: [id], active: id });
  const root = whaleIds.reduce<object>((first, id) => ({ kind: "split", dir: "row", ratio: 0.5, first, second: group(id) }), group("cell-0"));
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page, "/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(whaleWindows(page)).toHaveCount(whaleIds.length);
}

const emitDay = (scenario: Scenario, day = DAY) => scenario.live.emit({ type: "whale_snapshot", watchedCount: 1_900, ...whaleSampleOf(day) });

test("처음에는 5천만원 순매수 순위이고 기준 금액이 세 탭의 순위·금액·횟수를 모두 정한다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);

  await expect(tab(win, "순매수")).toHaveAttribute("aria-checked", "true");
  await expect(threshold(win)).toHaveText("5천만원 이상");
  await threshold(win).click();
  const menu = thresholdMenu(page);
  await expect(menu.locator(".pop-frame-title")).toHaveText("고래 기준");
  await expect(menu.getByRole("menuitemradio")).toHaveText(["1천만원 이상", "3천만원 이상", "5천만원 이상", "1억 이상", "3억 이상", "5억 이상"]);
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText("5천만원 이상");
  await expect(menu.locator("[data-menu-icon] svg")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect.poll(() => ranks(win)).toEqual([
    ["SK하이닉스", "+3.1억", "3건"],
    ["삼성전자", "+2.0억", "4건"],
  ]);

  await tab(win, "순매도").click();
  await expect.poll(() => ranks(win)).toEqual([["NAVER", "−1.8억", "2건"]]);

  await tab(win, "체결").click();
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930", "005930", "005930", "005930", "035420", "000660", "035420", "000660"]);
  expect((await texts(win))[0]).toEqual(["10:40:00", "SK하이닉스", "−5,000만", "+3.1억"]);

  await chooseThreshold(page, win, "1억 이상");
  await expect.poll(() => texts(win)).toEqual([
    ["10:12:00", "NAVER", "−1.2억", "−1.2억"],
    ["10:10:00", "SK하이닉스", "+3.0억", "+3.0억"],
  ]);
  await tab(win, "순매수").click();
  await expect.poll(() => ranks(win)).toEqual([["SK하이닉스", "+3.0억", "1건"]]);
  await tab(win, "순매도").click();
  await expect.poll(() => ranks(win)).toEqual([["NAVER", "−1.2억", "1건"]]);

  await chooseThreshold(page, win, "1천만원 이상");
  await expect.poll(() => ranks(win)).toEqual([["NAVER", "−1.5억", "3건"]]);
  await tab(win, "순매수").click();
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930", "005380"]);
  await tab(win, "체결").click();
  await expect(rows(win)).toHaveCount(14);
});

test("순위 탭의 열은 종목·7일·오늘·건수·순매수이고 종목 아래 당일 등락률은 실시간 시세를 따른다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect(win.getByRole("columnheader")).toHaveText(["종목", "7일", "오늘", "건수", "순매수"]);
  const rate = win.locator('tr[data-symbol="000660"]').getByTestId("whale-rate");
  await expect(rate).toHaveText(/%$/);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ symbol: "000660", price: 103_210, change: 3_210, changeRate: 3.21, volume: 1_000, t: Math.floor(scenario.now / 1000), source: "realtime", venue: "combined" }] });
  await expect(rate).toHaveText("+3.21%");
  await expect(rate).toHaveClass(/wh-up/);
  await tab(win, "순매도").click();
  await expect(win.getByRole("columnheader")).toHaveText(["종목", "7일", "오늘", "건수", "순매도"]);
  await expect(win.locator('tr[data-symbol="035420"]').getByTestId("whale-rate")).toHaveText(/%$/);
});

test("체결 탭은 종목 옆에 당일 등락률을 보이고 같은 종목의 줄이 실시간 시세를 함께 따른다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await tab(win, "체결").click();
  await expect(win.getByRole("columnheader")).toHaveText(["시각", "종목", "당일 등락률", "체결금액", "당일 순매수"]);
  const rates = win.locator('tr[data-symbol="035420"]').getByTestId("whale-rate");
  await expect(rates).toHaveText([/%$/, /%$/]);
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [{ symbol: "035420", price: 96_790, change: -3_210, changeRate: -3.21, volume: 1_000, t: Math.floor(scenario.now / 1000), source: "realtime", venue: "combined" }] });
  await expect(rates).toHaveText(["−3.21%", "−3.21%"]);
  await expect(rates.first()).toHaveClass(/wh-down/);
});

test("선택한 줄은 창 가장자리에서 4px 들어간 12px 둥근 면 하나이고 칸 사이에 틈이 없으며 글자는 12px에 있다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930"]);
  await rows(win).first().click();
  await expect(rows(win).first()).toHaveAttribute("data-selected", "");
  await page.mouse.move(2, 2);
  const look = await win.evaluate((root) => {
    const box = root.getBoundingClientRect();
    const row = root.querySelector("tbody tr[data-selected]")!;
    const cells = [...row.children].filter((td) => !td.hasAttribute("aria-hidden")) as HTMLElement[];
    const first = cells[0]!.getBoundingClientRect();
    const last = cells.at(-1)!.getBoundingClientRect();
    const shown = [...row.children].filter((td) => td.getBoundingClientRect().width > 0);
    const gaps = shown.slice(1).map((td, index) => td.getBoundingClientRect().left - shown[index]!.getBoundingClientRect().right);
    const style = (td: Element) => getComputedStyle(td);
    const firstText = document.createRange();
    firstText.selectNodeContents(cells[0]!);
    const lastText = document.createRange();
    lastText.selectNodeContents(cells.at(-1)!);
    return {
      left: first.left - box.left,
      right: box.right - last.right,
      gaps,
      backgrounds: new Set(shown.map((td) => style(td).backgroundColor)).size,
      radiusFirst: style(cells[0]!).borderTopLeftRadius,
      radiusLast: style(cells.at(-1)!).borderTopRightRadius,
      textLeft: firstText.getBoundingClientRect().left - box.left,
      textRight: box.right - lastText.getBoundingClientRect().right,
    };
  });
  const note = JSON.stringify(look);
  expect(look.left, note).toBe(4);
  expect(look.right, note).toBe(4);
  expect(look.gaps.every((gap) => gap === 0), note).toBe(true);
  expect(look.backgrounds, note).toBe(1);
  expect(look.radiusFirst).toBe("12px");
  expect(look.radiusLast).toBe("12px");
  expect(Math.round(look.textLeft), note).toBe(12);
  expect(Math.round(look.textRight), note).toBe(12);
});

test("종목명과 순매수 금액은 고른 줄에서도 순위 창과 같은 굵기다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930"]);
  await rows(win).first().click();
  await expect(rows(win).first()).toHaveAttribute("data-selected", "");
  const name = (index: number) => rows(win).nth(index).locator(".wh-name");
  const net = (index: number) => rows(win).nth(index).getByTestId("whale-net");
  for (const part of [name(0), name(1), net(0), net(1)]) await expect(part).toHaveCSS("font-weight", "500");
});

test("건수 열을 누르면 횟수로 순위를 다시 매기고 탭을 바꾸면 금액 순위로 돌아오며 행은 차트를 바꾼다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930"]);

  await win.getByRole("button", { name: "건수" }).click();
  await expect(win.getByRole("columnheader", { name: "건수" })).toHaveAttribute("aria-sort", "descending");
  await expect.poll(async () => (await ranks(win)).map((row) => row[0])).toEqual(["삼성전자", "SK하이닉스"]);
  await win.getByRole("button", { name: "순매수" }).click();
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930"]);

  await win.getByRole("button", { name: "건수" }).click();
  await tab(win, "순매도").click();
  await tab(win, "순매수").click();
  await expect(win.getByRole("columnheader", { name: "순매수" })).toHaveAttribute("aria-sort", "descending");

  await rows(win).first().click();
  await expect(cell(page)).toHaveAccessibleName(/SK하이닉스/);
  await expect(rows(win).first()).toHaveAttribute("data-selected", "");
});

test("순위에 마우스를 올린 동안 값만 바뀌고 마우스를 떼면 다시 세우며 초점은 그 종목에 남는다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930"]);
  const samsung = win.locator('tbody tr[data-symbol="005930"]');
  await samsung.focus();
  await rows(win).first().hover();

  const trade = at(55, 200_000_000);
  scenario.live.emit({
    type: "whale_tick",
    watchedCount: 1_900,
    event: whaleEventOf(100, "005930", trade),
    summary: whaleSummaryOf("005930", [...DAY["005930"]!, trade]),
  });
  await expect(samsung.getByTestId("whale-net")).toHaveText("+4.0억");
  await expect(samsung.getByTestId("whale-note")).toHaveText("5건");
  expect(await symbols(win)).toEqual(["000660", "005930"]);

  await win.getByRole("columnheader", { name: "종목" }).hover();
  await expect.poll(() => symbols(win)).toEqual(["005930", "000660"]);
  await expect(samsung).toBeFocused();
});

test("기준 금액은 열린 모든 고래 창에 함께 적용되고 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  await openWhales(page, scenario, ["whale", "whale-2"]);
  emitDay(scenario);
  const [first, second] = [whaleWindows(page).nth(0), whaleWindows(page).nth(1)];
  await expect(rows(second)).toHaveCount(2);

  await chooseThreshold(page, first, "3억 이상");
  await expect(threshold(second)).toHaveText("3억 이상");
  await expect.poll(() => symbols(second)).toEqual(["000660"]);
  await pollSaved(() => (scenario.documents.uiState() as { whaleMinWon?: number }).whaleMinWon).toBe(300_000_000);

  await page.reload();
  await expect(threshold(first)).toHaveText("3억 이상");
  await expect(threshold(second)).toHaveText("3억 이상");
});

test("검색·모아보기·직접 입력·일시정지·비우기·감시 수·합계·체결가가 없다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  for (const name of ["순매수", "순매도", "체결"]) {
    await tab(win, name).click();
    await expect(rows(win).first()).toBeVisible();
    await expect(win.getByRole("textbox")).toHaveCount(0);
    await expect(win.locator("tbody button")).toHaveCount(0);
    await expect(win).not.toContainText(/일시정지|비우기|감시|합계|체결가/);
  }
});

test("폭 290px부터 480px까지 넘치지 않으며 좁으면 순위의 7일 막대와 체결의 당일 순매수를 숨기고 오늘의 선은 남긴다", async ({ page, scenario }, info) => {
  await openWhales(page, scenario);
  emitDay(scenario, { ...DAY, "000660": [...DAY["000660"]!, ...Array.from({ length: 999 }, (_, index) => at(41, index % 2 === 0 ? 260_000_000 : -60_000_000))] });
  const win = whaleWindows(page);
  for (const width of [480, 420, 360, 340, 320, 298, 290]) {
    await win.evaluate((element, px) => {
      (element as HTMLElement).style.width = `${px}px`;
    }, width);
    await tab(win, "순매수").click();
    await expect(win.locator("tbody .wh-days")).toHaveCount(width >= 360 ? 2 : 0);
    await expect(win.locator("tbody .wh-line")).toHaveCount(2);
    await info.attach(`${width}px`, { body: await win.screenshot(), contentType: "image/png" });
    for (const name of ["순매수", "순매도", "체결"]) {
      await tab(win, name).click();
      await expect(rows(win).first()).toBeVisible();
      if (name === "체결") await expect(win.getByRole("columnheader", { name: "당일 순매수" })).toHaveCount(width >= 420 ? 1 : 0);
      const clipped = await win.evaluate((element) =>
        [element, ...element.querySelectorAll(".win-toolbar, .wh-body, th, td")].filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.className || node.textContent));
      expect(clipped, `${width}px ${name}`).toEqual([]);
      expect((await rows(win).first().locator(".wh-name").boundingBox())!.width).toBeGreaterThanOrEqual(64);
    }
  }
});

test("스크롤한 뒤 탭이나 기준 금액을 바꾸면 맨 위부터 보인다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [String(100_000 + index), [at(index % 50, 50_000_000 + index * 1_000_000)]]));
  emitDay(scenario, many);
  const win = whaleWindows(page);
  const body = win.locator(".wh-body");
  const scrollDown = async () => {
    await body.evaluate((element) => {
      element.scrollTop = 2_400;
    });
    await expect(win.locator("tbody tr").first()).toHaveClass(/wh-spacer-row/);
  };
  const expectTop = async () => {
    await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(0);
    await expect(win.locator("tbody tr").first()).toHaveAttribute("data-symbol", /\d{6}/);
  };
  await expect(rows(win).first()).toBeVisible();
  await scrollDown();
  await tab(win, "체결").click();
  await expectTop();
  await scrollDown();
  await chooseThreshold(page, win, "1억 이상");
  await expectTop();
});

function serveFlow(scenario: Scenario) {
  const flow: WhaleFlowPage = {
    earlierDays: ["2025-11-24", "2025-11-25", "2025-11-26"],
    stocks: [
      { symbol: "000660", earlierNetWon: [-200_000_000, 100_000_000, 400_000_000], hourNetWon: -90_000_000, tenMinutesNetWon: 0 },
      { symbol: "005930", earlierNetWon: [100_000_000, 100_000_000, -100_000_000], hourNetWon: 150_000_000, tenMinutesNetWon: 60_000_000 },
      { symbol: "035420", earlierNetWon: [0, 0, 0], hourNetWon: 250_000_000, tenMinutesNetWon: 0 },
    ],
  };
  const lines: WhaleLinesPage = {
    startMinute: 540,
    endMinute: 660,
    cellMinutes: 60,
    lines: [{ symbol: "000660", netWon: [-100_000_000, 310_000_000] }, { symbol: "005930", netWon: [50_000_000, 200_000_000] }],
  };
  scenario.on((url) => url.pathname === "/api/whales/flow", () => ({ body: flow }));
  scenario.on((url) => url.pathname === "/api/whales/lines", () => ({ body: lines }));
}

test("1시간을 고르면 최근에 산 순서로 서고 하루와 방향이 반대인 종목을 알리며 이어진 종목만 남길 수 있다", async ({ page, scenario }, info) => {
  serveFlow(scenario);
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect.poll(() => ranks(win)).toEqual([["SK하이닉스", "+3.1억", "3일째"], ["삼성전자", "+2.0억", "4건"]]);
  const line = rows(win).first().getByTestId("whale-line");
  await expect.poll(() => line.boundingBox()).toMatchObject({ width: 64, height: 24 });
  await info.attach("rank", { body: await page.screenshot(), contentType: "image/png" });
  await expect(line.locator("[data-tone=down]")).toHaveCount(1);
  await expect(line.locator("[data-tone=up]")).toHaveCount(1);
  await expect(line.locator("[data-faded]")).toHaveCount(0);

  await win.getByRole("radio", { name: "1시간", exact: true }).click();
  await expect.poll(() => ranks(win)).toEqual([["NAVER", "+2.5억", "하루 −1.8억"], ["삼성전자", "+1.5억", "하루 +2.0억"]]);
  await expect(rows(win).first().getByTestId("whale-note")).toHaveClass(/wh-down/);
  await expect(rows(win).nth(1).getByTestId("whale-line").locator("[data-faded]")).toHaveCount(1);
  await expect(win.getByRole("columnheader", { name: "건수" })).toHaveCount(0);

  await win.getByRole("radio", { name: "하루", exact: true }).click();
  await win.getByRole("button", { name: "이어진 종목" }).click();
  await expect.poll(() => symbols(win)).toEqual(["000660"]);
  await tab(win, "순매도").click();
  await expect(win).toContainText("3일 이상 이어진 종목이 없습니다");
  await tab(win, "체결").click();
  await expect(win.getByRole("radio", { name: "1시간", exact: true })).toHaveCount(0);
  await expect(rows(win)).toHaveCount(9);
});

test("오늘의 선과 7일 막대를 가리키면 그때까지의 금액과 그날의 금액을 말한다", async ({ page, scenario }) => {
  serveFlow(scenario);
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect(rows(win).first().getByTestId("whale-line")).toBeVisible();
  const line = (await rows(win).first().getByTestId("whale-line").boundingBox())!;
  await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2);
  await expect(page.locator(".tip-drop")).toHaveText("10:00까지 −1.0억");
  await rows(win).first().getByTestId("whale-days").locator("> span").nth(2).hover();
  await expect(page.locator(".tip-drop")).toHaveText("11월 26일 +4.0억");
  await rows(win).first().getByTestId("whale-note").hover();
  await expect(page.locator(".tip-drop")).toHaveText("매수 2건 · 매도 1건");
});

const KEY_DAY: Readonly<Record<string, readonly SampleWhaleTrade[]>> = {
  "000660": [at(10, 400_000_000)],
  "005930": [at(20, 300_000_000), at(21, 50_000_000)],
  "035420": [at(30, 200_000_000)],
  "005380": [at(40, 100_000_000)],
};
const selected = (win: Locator) => win.locator("tbody tr[data-selected]");

test("방향키는 목록을 스크롤하지 않고 종목을 옮겨 같은 연동 그룹의 차트에 열고 탭을 누른 뒤에도 목록이 받는다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario, KEY_DAY);
  const win = whaleWindows(page);
  await rows(win).first().click();
  await expect(cell(page)).toHaveAccessibleName(/SK하이닉스/);

  await page.keyboard.press("ArrowDown");
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);
  await expect(selected(win)).toHaveAttribute("data-symbol", "005930");
  await expect(selected(win)).toBeFocused();
  await page.keyboard.press("End");
  await expect(cell(page)).toHaveAccessibleName(/현대차/);
  await page.keyboard.press("ArrowUp");
  await expect(cell(page)).toHaveAccessibleName(/NAVER/);
  await page.keyboard.press("Home");
  await expect(cell(page)).toHaveAccessibleName(/SK하이닉스/);

  await tab(win, "순매수").click();
  await page.keyboard.press("ArrowDown");
  await expect(tab(win, "순매수")).toBeChecked();
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);
});

test("방향키를 누르고 있는 동안 선택 줄만 움직이고 떼면 그 종목을 연다", async ({ page, scenario }) => {
  await page.clock.install();
  await openWhales(page, scenario);
  emitDay(scenario, KEY_DAY);
  const win = whaleWindows(page);
  await rows(win).first().click();
  await expect(cell(page)).toHaveAccessibleName(/SK하이닉스/);
  await pauseClock(page);

  await page.keyboard.down("ArrowDown");
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);
  await page.keyboard.down("ArrowDown");
  await page.keyboard.down("ArrowDown");
  await expect(selected(win)).toHaveAttribute("data-symbol", "005380");
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);
  await page.keyboard.up("ArrowDown");
  await expect(cell(page)).toHaveAccessibleName(/현대차/);
});

test("선택 줄이 보이는 동안 목록은 그대로이고 화면 밖으로 나가면 그 줄이 보일 만큼만 움직인다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario, Object.fromEntries(Array.from({ length: 200 }, (_, index) => [String(100_000 + index), [at(index % 50, 500_000_000 - index * 1_000_000)]])));
  const win = whaleWindows(page);
  const place = () => win.locator(".wh-body").evaluate((body) => {
    const room = body.getBoundingClientRect();
    const head = body.querySelector("thead")!.getBoundingClientRect();
    const row = body.querySelector("tbody tr[data-selected]")!.getBoundingClientRect();
    return { scrollTop: body.scrollTop, aboveHead: head.bottom - row.top, belowRoom: row.bottom - room.bottom };
  });
  const expectShown = async () => {
    const { aboveHead, belowRoom } = await place();
    expect(aboveHead).toBeLessThanOrEqual(0.5);
    expect(belowRoom).toBeLessThanOrEqual(0.5);
  };
  await rows(win).first().click();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowDown");
  await expect(selected(win)).toHaveAttribute("data-symbol", "100005");
  expect((await place()).scrollTop).toBe(0);

  await page.keyboard.press("End");
  await expect(selected(win)).toHaveAttribute("data-symbol", "100199");
  await expect(selected(win)).toBeFocused();
  await expectShown();
  const bottom = (await place()).scrollTop;
  await page.keyboard.press("ArrowUp");
  await expect(selected(win)).toHaveAttribute("data-symbol", "100198");
  expect((await place()).scrollTop).toBe(bottom);
  for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowUp");
  await expect(selected(win)).toHaveAttribute("data-symbol", "100138");
  await expectShown();
  expect((await place()).scrollTop).toBeLessThan(bottom);
});

test("체결 탭에서 방향키는 이어진 같은 종목을 건너뛰고 짚은 체결만 진하게 칠한다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario, KEY_DAY);
  const win = whaleWindows(page);
  await tab(win, "체결").click();
  await expect.poll(() => symbols(win)).toEqual(["005380", "035420", "005930", "005930", "000660"]);
  await rows(win).nth(1).click();
  await expect(cell(page)).toHaveAccessibleName(/NAVER/);
  await page.keyboard.press("ArrowDown");
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);
  await expect(rows(win).nth(2)).toHaveAttribute("data-selected", "");
  await expect(rows(win).nth(3)).toHaveAttribute("data-related", "");
  await expect(selected(win)).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(cell(page)).toHaveAccessibleName(/SK하이닉스/);
});

test("연동 그룹이 끔이면 방향키는 선택 줄만 옮기고 차트는 그대로 둔다", async ({ page, scenario }) => {
  await openWhales(page, scenario, ["whale"], null);
  emitDay(scenario, KEY_DAY);
  const win = whaleWindows(page);
  await expect(selected(win)).toHaveCount(0);
  await rows(win).first().click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(selected(win)).toHaveAttribute("data-symbol", "035420");
  await expect(selected(win)).toBeFocused();
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);
});

const rowMenu = (page: Page, name: string) => page.getByRole("menu", { name: `${name} 행 동작`, exact: true });

test("순위 줄의 우클릭 메뉴에서 이 종목 체결만을 가리키면 다른 종목이 흐려지고 누르면 체결 탭에 그 종목만 남는다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930"]);
  await rows(win).nth(1).click({ button: "right" });
  const menu = rowMenu(page, "삼성전자");
  await expectMenuOpened(menu);
  await expect(menu.getByRole("menuitem")).toHaveText([/^이 종목 체결만/, /^관심종목에 넣기/, /^코드 복사005930/]);
  await expect(rows(win).nth(1)).toHaveAttribute("data-menu-open", "");
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);

  await menu.getByRole("menuitem", { name: /^이 종목 체결만/ }).hover();
  await expect(rows(win).first()).toHaveAttribute("data-dimmed", "");
  await expect(rows(win).nth(1)).not.toHaveAttribute("data-dimmed");
  await menu.getByRole("menuitem", { name: /^코드 복사/ }).hover();
  await expect(rows(win).first()).not.toHaveAttribute("data-dimmed");

  await menu.getByRole("menuitem", { name: /^이 종목 체결만/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(tab(win, "체결")).toBeChecked();
  await expect.poll(() => symbols(win)).toEqual(["005930", "005930", "005930", "005930"]);
  await expect(win.getByRole("region", { name: "고래 체결 목록" })).toBeFocused();

  await win.evaluate((element) => { (element as HTMLElement).style.width = "340px"; });
  const toolbar = win.locator(".win-toolbar");
  expect(await toolbar.evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBe(0);

  await rows(win).first().click();
  await page.keyboard.press("ArrowDown");
  await expect(rows(win).nth(1)).toHaveAttribute("data-selected", "");

  await win.getByRole("button", { name: "삼성전자만 보기" }).click();
  await expect(rows(win)).toHaveCount(9);
  await expect(win.getByRole("button", { name: "삼성전자만 보기" })).toHaveCount(0);
});

test("체결 줄에서 고른 종목은 메뉴의 모든 종목 보기와 탭 바꾸기로 풀리고 빈 곳에는 메뉴가 없다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await tab(win, "체결").click();
  const naver = win.locator('tr[data-symbol="035420"]');
  const showOnly = async () => {
    await naver.first().click({ button: "right" });
    await rowMenu(page, "NAVER").getByRole("menuitem", { name: /^이 종목 체결만/ }).click();
    await expect.poll(() => symbols(win)).toEqual(["035420", "035420"]);
  };
  await showOnly();
  await naver.first().focus();
  await page.keyboard.press("Shift+F10");
  await rowMenu(page, "NAVER").getByRole("menuitem", { name: "모든 종목 보기" }).click();
  await expect(rows(win)).toHaveCount(9);

  await showOnly();
  await win.locator(".wh-body").click({ button: "right", position: { x: 80, y: 400 } });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await tab(win, "순매도").click();
  await tab(win, "체결").click();
  await expect(rows(win)).toHaveCount(9);
});

test("메뉴가 열린 동안 순위 순서가 멈추고 닫으면 다시 세운다", async ({ page, scenario }) => {
  await openWhales(page, scenario);
  emitDay(scenario);
  const win = whaleWindows(page);
  await expect.poll(() => symbols(win)).toEqual(["000660", "005930"]);
  await rows(win).nth(1).click({ button: "right" });
  const menu = rowMenu(page, "삼성전자");
  await expectMenuOpened(menu);
  await menu.getByRole("menuitem", { name: /^코드 복사/ }).hover();
  const trade = at(55, 200_000_000);
  scenario.live.emit({ type: "whale_tick", watchedCount: 1_900, event: whaleEventOf(100, "005930", trade), summary: whaleSummaryOf("005930", [...DAY["005930"]!, trade]) });
  await expect(win.locator('tr[data-symbol="005930"]').getByTestId("whale-net")).toHaveText("+4.0억");
  expect(await symbols(win)).toEqual(["000660", "005930"]);
  await page.mouse.move(2, 2);
  await page.keyboard.press("Escape");
  await expect.poll(() => symbols(win)).toEqual(["005930", "000660"]);
});
