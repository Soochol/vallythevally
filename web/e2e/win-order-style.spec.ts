import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { TradingExecution } from "../src/api/generated/TradingExecution";
import type { TradingHolding } from "../src/api/generated/TradingHolding";
import { sendTo } from "./fixtures/direct-app";
import { tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { KEY_ONE } from "./fixtures/vault-engine";
import { type Scenario, expect, pollSaved } from "./harness";
import { expectLadderCurrentStyle, ladderCurrentTokens } from "./ladder-current-probes";
import { BASE, CODE, cellAt, chipAt, confirmOrdersOn, openOrder, openOrderWindow, ordersOn, otherAccount, snapshot, test, tradingApi, win } from "./order-window";
import { tokenColor, rectsOf } from "./window-probes";

const HOLDING: TradingHolding = { code: CODE, name: "삼성전자", quantity: 120, sellableQuantity: 100, averagePrice: 70_040, currentPrice: BASE, evaluationProfit: -4_800, profitRateCenti: -57 };
const FILL: TradingExecution = { orderNo: "0000010", code: CODE, name: "삼성전자", side: "buy", quantity: 5, price: 70_000, time: "093015", venue: "krx" };
const OPEN_ORDERS = () => [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 70_000, 7), openOrder("0000004", "sell", 70_100, 4)];

const savedOrderSettings = (scenario: Scenario) => (scenario.publicMode.documents.body("settings", "main") as { orderSettings?: Record<string, unknown> } | undefined)?.orderSettings;
const withBook = (windows: LayoutWindow[]): LayoutWindow[] => [...windows, { id: "book", link: null, kind: "book" }];
const labelsOf = (pop: Locator): Promise<string[]> => pop.locator(".pop-group-label").allTextContents();

async function openScene(page: Page, scenario: Scenario, { others = false, book = false }: { others?: boolean; book?: boolean } = {}): Promise<void> {
  ordersOn(scenario, others ? [otherAccount()] : []);
  const api = tradingApi(scenario, OPEN_ORDERS());
  api.holdings = [HOLDING];
  api.executions = [FILL];
  await openOrderWindow(page, scenario, false, "krx", undefined, false, snapshot(BASE), book ? withBook : undefined);
}

const frameTitle = (pop: Locator): Locator => pop.locator(".pop-frame-title");
const frameAside = (pop: Locator): Locator => pop.locator(".pop-frame-aside");

test("호가주문 설정은 체크 상자 없이 스위치 줄이고 제목·곁글·묶음 순서가 A안이다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  await page.getByTestId("order-settings-button").click();
  const pop = page.getByTestId("order-settings");
  await expect(pop.getByRole("checkbox")).toHaveCount(0);
  expect(await pop.locator("input[type=checkbox]").count()).toBe(0);
  await expect(frameTitle(pop)).toHaveText("호가주문 설정");
  await expect(frameAside(pop)).toHaveCount(0);
  const labels = await labelsOf(pop);
  const expected = ["주문", "금액 프리셋 (만원)", "호가", "알림", "큰 체결"];
  expect(expected.map((name) => labels.indexOf(name))).toEqual(expected.map((_, index) => labels.indexOf(expected[0]!) + index));
  for (const name of ["마지막 주문 수량 유지", "등락률 표시", "구분선", "호가 사이 빈 가격 건너뛰기", "평단가 점", "계좌번호 가리기", "주문 소리"]) {
    await expect(pop.getByRole("switch", { name: new RegExp(name) })).toBeVisible();
  }
  await expect(pop.getByRole("group", { name: "큰 체결" }).getByRole("switch", { name: "큰 체결 강조" })).toBeVisible();
  const text = await tokenColor(page, "--text");
  for (const chosen of await pop.locator('.ui-seg-item[aria-pressed="true"]').all()) {
    await expect(chosen).toHaveCSS("color", text);
    await expect(chosen).toHaveCSS("font-weight", "600");
  }
  const spacing = pop.locator(".od-spacing-seg");
  const [group, last] = await Promise.all([rectsOf(spacing), rectsOf(spacing.locator(".ui-seg-item").last())]);
  expect(group.right - last.right).toBeLessThanOrEqual(3);
});

test("호가주문 설정의 스위치는 저장 값 이름을 그대로 바꾼다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  await page.getByTestId("order-settings-button").click();
  const pop = page.getByTestId("order-settings");
  const keys = [["구분선", "divider"], ["평단가 점", "averageDot"], ["계좌번호 가리기", "maskAccount"], ["호가 사이 빈 가격 건너뛰기", "skipSpreadGap"], ["마지막 주문 수량 유지", "keepLastEntry"], ["등락률 표시", "rate"]] as const;
  for (const [name, key] of keys) {
    const toggle = pop.getByRole("switch", { name: new RegExp(name) });
    const before = (await toggle.getAttribute("aria-checked")) === "true";
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", String(!before));
    await pollSaved(() => savedOrderSettings(scenario)?.[key]).toBe(!before);
  }
});

test("10호가 설정은 체크 상자 없이 스위치 줄이고 큰 체결은 공용 필드다", async ({ page, scenario }) => {
  await openScene(page, scenario, { book: true });
  await page.getByTestId("book-settings-button").click();
  const pop = page.getByTestId("book-settings");
  await expect(pop.getByRole("checkbox")).toHaveCount(0);
  expect(await pop.locator("input[type=checkbox]").count()).toBe(0);
  await expect(frameTitle(pop)).toHaveText("10호가 설정");
  await expect(frameAside(pop)).toHaveCount(0);
  expect(await labelsOf(pop)).toEqual(expect.arrayContaining(["호가", "큰 체결"]));
  for (const name of ["구분선", "등락률 표시", "호가 사이 빈 가격 건너뛰기"]) await expect(pop.getByRole("switch", { name })).toBeVisible();
  await expect(pop.getByRole("group", { name: "큰 체결" }).getByRole("switch", { name: "큰 체결 강조" })).toBeVisible();
  const toggle = pop.getByRole("switch", { name: "구분선" });
  const before = (await toggle.getAttribute("aria-checked")) === "true";
  await toggle.click();
  await pollSaved(() => savedOrderSettings(scenario)?.divider).toBe(!before);
});

test("주문 계좌·계좌 자금 popover는 틀 안에 제목과 곁글과 아래 줄이 있다", async ({ page, scenario }) => {
  await openScene(page, scenario, { others: true });
  await page.getByTestId("account-label").click();
  const menu = page.getByTestId("account-menu");
  await expect(frameTitle(menu)).toHaveText("주문 계좌");
  await expect(frameAside(menu)).toHaveText("모든 호가주문창");
  await expect(menu.getByRole("radio")).toHaveCount(2);
  await expect(menu.locator(".pop-item[data-selected]")).toHaveCount(1);
  await expect(menu.locator(".pop-frame-foot")).toContainText("계좌는 시스템 설정에서 관리합니다");
  await expect(menu.getByTestId("account-manage")).toHaveText("열기");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await page.getByTestId("summary-buyable").click();
  const funds = page.getByTestId("funds-panel");
  await expect(frameTitle(funds)).toHaveText("계좌 자금");
  await expect(frameAside(funds)).toContainText("****");
  expect(await labelsOf(funds)).toEqual(expect.arrayContaining(["예수금", "계좌"]));
  await expect(funds.getByTestId("funds-cash")).toHaveClass(/pop-item/);
  await expect(funds.getByTestId("funds-cash")).toHaveAttribute("data-selected", "");
});

test("미체결·보유종목·내 체결 popover는 틀 안에 제목과 곁글이 있고 취소는 취소 글자 단추다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  const panel = page.getByTestId("account-panel");
  await page.getByTestId("account-tab-open").click();
  await expect(frameTitle(panel)).toHaveText("미체결 주문");
  await expect(frameAside(panel)).toHaveText("3건 · 매수 12 · 매도 4");
  const cancels = panel.getByRole("button", { name: "취소" });
  await expect(cancels).toHaveCount(3);
  for (const cancel of await cancels.all()) await expect(cancel).toHaveAttribute("data-tone", "cancel");
  await page.getByTestId("account-tab-holdings").click();
  await expect(frameTitle(panel)).toHaveText("보유종목");
  await expect(frameAside(panel)).toContainText("매입");
  await expect(frameAside(panel)).toContainText("평가");
  await page.getByTestId("account-tab-fills").click();
  await expect(frameTitle(panel)).toHaveText("내 체결");
  await expect(frameAside(panel)).toHaveText("오늘 1건");
});

test("이 가격의 주문·한쪽 주문 전체·모두 취소 메뉴는 틀 안에 제목이 있고 취소는 취소 글자 단추다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const price = page.getByRole("menu", { name: "주문 목록" });
  await expect(frameTitle(price)).toHaveText("매수 70,000원");
  await expect(frameAside(price)).toHaveText("2건 · 12주");
  await expect(price.locator(".pop-frame-foot")).toContainText("끌면 가격 정정");
  await expect(price.getByRole("menuitem", { name: "이 가격 모두 취소" })).toHaveAttribute("data-tone", "danger");
  await page.keyboard.press("Escape");
  await expect(price).toHaveCount(0);

  await page.getByTestId("order-total-buy").click();
  const side = page.getByRole("menu", { name: "매수 접수 주문" });
  await expect(frameTitle(side)).toContainText("매수 미체결");
  await expect(frameAside(side)).toHaveText("2건 · 12주");
  for (const cancel of await side.locator(".od-list-cancel, .win-text-btn[data-tone=cancel]").all()) await expect(cancel).toHaveAttribute("data-tone", "cancel");
  await expect(side.getByRole("menuitem", { name: "매수 모두 취소" })).toHaveAttribute("data-tone", "danger");
  await page.keyboard.press("Escape");
  await expect(side).toHaveCount(0);

  await page.getByTestId("price-ladder").locator(".mw-px").first().click({ button: "right" });
  const all = page.getByRole("menu").last();
  await expect(frameTitle(all)).toHaveText("미체결 모두 취소");
  await expect(all.getByRole("menuitem")).toHaveText([/매수 모두 취소/, /매도 모두 취소/, /전체 모두 취소/]);
});

test("고액 주문 확인은 틀 모양이고 확인 상자는 그대로 있다", async ({ page, scenario }) => {
  confirmOrdersOn(scenario);
  await openScene(page, scenario);
  await page.getByLabel("수량", { exact: true }).fill("1429");
  await cellAt(page, "buy", 70_000).dblclick();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".od-confirm-title")).toHaveText("고액 주문 확인");
  await expect(dialog.getByRole("checkbox")).toHaveCount(1);
  await expect(dialog.locator(".od-confirm-facts")).toContainText("주문 경로");
  await expect(dialog.getByRole("button", { name: "매수 주문 보내기" })).toBeDisabled();
});

test("호가주문창의 매도 가격 칸은 옅은 파랑, 매수 가격 칸은 옅은 빨강이다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  const cells = (side: "ask" | "bid") => win(page).locator(`.mw-lr[data-side=${side}]:not([data-empty], [data-current]) .mw-px`);
  for (const [side, token] of [["ask", "--down-soft"], ["bid", "--up-soft"]] as const) {
    const color = await tokenColor(page, token);
    await expect(cells(side).first()).toHaveCSS("background-color", color);
    await expect(cells(side).last()).toHaveCSS("background-color", color);
  }
});

test("현재가 칸은 같은 쪽 호가 바탕에 방향색 2px 안쪽 테두리이고 주문 칸 띠는 매도 옅은 파랑·매수 옅은 빨강이고 칩은 옅은 채움이다", async ({ page, scenario, kiwoom }) => {
  await openScene(page, scenario);
  await pollSaved(() => kiwoom.liveSockets().some((socket) => kiwoom.registered(socket).includes(`0B:${CODE}_AL`))).toBe(true);
  const tokens = await ladderCurrentTokens(page);

  await expectLadderCurrentStyle(win(page), tokens, { price: 70_000, side: "bid", tone: "flat" });

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 70_100, { "20": "100020", "11": "+100", "13": "1234568" }));
  await expectLadderCurrentStyle(win(page), tokens, { price: 70_100, side: "ask", tone: "up" });

  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(CODE, 69_900, { "20": "100021", "11": "-100", "13": "1234569" }));
  await expectLadderCurrentStyle(win(page), tokens, { price: 69_900, side: "bid", tone: "down" });

  const band = (target: Locator) => target.evaluate((el) => getComputedStyle(el).backgroundImage);
  const tint = (token: string) => page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.backgroundImage = `linear-gradient(color-mix(in srgb, var(${name}) 7%, transparent) 0 0)`;
    document.body.append(probe);
    const image = getComputedStyle(probe).backgroundImage;
    probe.remove();
    return image;
  }, token);
  expect(await band(cellAt(page, "sell", 70_300))).toBe(await tint("--down"));
  expect(await band(cellAt(page, "buy", 69_800))).toBe(await tint("--up"));

  const chip = chipAt(page, "buy", 70_000);
  await expect(chip).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(chip).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("요약 줄의 수량·평단은 값 앞 이름표로 옅은 글자색이고 값은 본문색이다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  const summary = page.getByTestId("order-summary");
  await expect(summary.locator(".win-figure-label")).toHaveText(["수량", "평단"]);
  const colors = await summary.locator(".win-figure:has(.win-figure-label)").evaluateAll((figures) => figures.map((figure) => [getComputedStyle(figure.querySelector(".win-figure-label")!).color, getComputedStyle(figure.querySelector(".win-figure-value")!).color]));
  for (const [label, value] of colors) expect(label).not.toBe(value);
});

test("정보 카드의 거래대금 이름표는 300~420px에서도 잘리지 않는다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  for (const width of [300, 320, 360, 420]) {
    await win(page).evaluate((element, size) => { (element as HTMLElement).style.width = `${size}px`; }, width);
    const cut = await win(page).evaluate((root) => [...root.querySelectorAll<HTMLElement>(".mw-card-row")].flatMap((row) => {
      const label = row.querySelector<HTMLElement>("span");
      const value = row.querySelector<HTMLElement>("b");
      if (label === null || label.getClientRects().length === 0) return [];
      const edge = row.getBoundingClientRect();
      const problems = label.scrollWidth > label.clientWidth ? [`${label.textContent} 이름 잘림`] : [];
      if (value !== null && value.getBoundingClientRect().right > edge.right + 1) problems.push(`${label.textContent} 값 잘림`);
      return problems;
    }));
    expect(cut, `${width}`).toEqual([]);
  }
});

const centerY = (rect: { top: number; bottom: number }): number => (rect.top + rect.bottom) / 2;

test("popover 틀 안의 열 머리는 바탕 없이 본문 좌우 끝과 같은 x에서 시작하고 끝난다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  const panel = page.getByTestId("account-panel");
  for (const tab of ["account-tab-open", "account-tab-holdings", "account-tab-fills"]) {
    await page.getByTestId(tab).click();
    const head = panel.locator(".ui-colhead").first();
    await expect(head).toBeVisible();
    await expect(head).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(head).toHaveCSS("padding-left", "0px");
    await expect(head).toHaveCSS("padding-right", "0px");
    expect(await head.evaluate((el) => getComputedStyle(el).getPropertyValue("--colhead-line").trim())).toBe("transparent");
    const body = panel.locator(".pop-frame-body");
    const [headBox, bodyBox, bodyPad] = await Promise.all([
      rectsOf(head),
      rectsOf(body),
      body.evaluate((el) => ({ left: parseFloat(getComputedStyle(el).paddingLeft), right: parseFloat(getComputedStyle(el).paddingRight), scrollbar: (el as HTMLElement).offsetWidth - el.clientWidth })),
    ]);
    expect(Math.abs(headBox.left - (bodyBox.left + bodyPad.left)), tab).toBeLessThanOrEqual(0.5);
    expect(Math.abs(headBox.right - (bodyBox.right - bodyPad.right - bodyPad.scrollbar)), tab).toBeLessThanOrEqual(0.5);
  }
  await page.getByTestId("account-tab-holdings").click();
  await expect(panel.locator(".od-rows-head").first()).toContainText("종목 · 수량 · 평단");
});

test("미체결 주문과 내 체결 줄은 종목 이름과 시각이 한 줄이고 이름이 먼저다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  const panel = page.getByTestId("account-panel");
  for (const tab of ["account-tab-open", "account-tab-fills"]) {
    await page.getByTestId(tab).click();
    const cells = panel.locator(".od-name-time");
    expect(await cells.count(), tab).toBeGreaterThan(0);
    for (const cell of await cells.all()) {
      const [name, time] = await Promise.all([rectsOf(cell.locator(".od-symbol")), rectsOf(cell.locator(".od-time"))]);
      expect(Math.abs(centerY(name) - centerY(time)), tab).toBeLessThanOrEqual(3);
      expect(time.left, tab).toBeGreaterThanOrEqual(name.right - 0.5);
    }
  }
});

test("계좌 자금은 매수 가능 세 줄, 예수금 세 칸, 계좌 순서로 묶이고 예수금은 바탕 상자가 없다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  await page.getByTestId("summary-buyable").click();
  const funds = page.getByTestId("funds-panel");
  await expect(funds.getByTestId("funds-evaluation")).toBeVisible();
  const labels = await labelsOf(funds);
  expect(labels[0]).toMatch(/^매수 가능 · /);
  expect(labels.slice(1, 3)).toEqual(["예수금", "계좌"]);
  for (const key of ["funds-cash", "funds-cash_margin", "funds-credit"]) {
    const row = funds.getByTestId(key);
    const parts = await Promise.all([".od-funds-card-name", ".od-funds-card-tag", ".od-funds-amount"].map((selector) => rectsOf(row.locator(selector))));
    const lines = parts.map(centerY);
    expect(Math.max(...lines) - Math.min(...lines), key).toBeLessThanOrEqual(3);
    expect(parts[0]!.left, key).toBeLessThan(parts[1]!.left);
    expect(parts[1]!.right, key).toBeLessThanOrEqual(parts[2]!.left);
  }
  const days = await Promise.all(["today", "next", "settled"].map((key) => rectsOf(funds.getByTestId(`funds-deposit-${key}`))));
  expect(new Set(days.map((day) => Math.round(day.top))).size).toBe(1);
  expect(days[0]!.left).toBeLessThan(days[1]!.left);
  expect(days[1]!.left).toBeLessThan(days[2]!.left);
  const grid = funds.getByTestId("funds-deposits");
  await expect(grid).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(grid).toHaveCSS("padding-top", "0px");
  const account = await funds.locator(".od-funds-facts").last().locator("dt").allTextContents();
  const order = ["출금 가능", "추정 자산", "주식 평가금액", "평가손익"];
  expect(account).toEqual(order.filter((name) => account.includes(name)));
  await expect(frameAside(funds)).toContainText("****");
});

test("호가주문의 프리셋 기준은 공용 흰 Segmented이고 수량 칸 안에 주가 있으며 보유 수량은 주로 끝난다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  const row = page.getByTestId("order-quantity-row");
  const mode = row.getByRole("group", { name: "프리셋 기준" });
  await expect(mode).toHaveClass(/ui-seg/);
  await expect(mode).toHaveAttribute("data-variant", "plain");
  await expect(mode.getByRole("button")).toHaveText(["금액", "매수", "매도"]);
  await expect(mode.getByRole("button", { name: "금액", exact: true })).toHaveAttribute("aria-pressed", "true");
  await mode.getByRole("button", { name: "매수", exact: true }).click();
  await expect(mode.getByRole("button", { name: "매수", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(mode.getByRole("button", { name: "매수", exact: true })).toHaveCSS("color", await tokenColor(page, "--up"));
  await mode.getByRole("button", { name: "금액", exact: true }).click();

  const input = row.getByLabel("수량", { exact: true });
  const unit = row.locator(".od-qty-unit");
  await expect(unit).toHaveText("주");
  const [inputBox, unitBox] = await Promise.all([rectsOf(input), rectsOf(unit)]);
  expect(unitBox.left).toBeGreaterThanOrEqual(inputBox.left);
  expect(unitBox.right).toBeLessThanOrEqual(inputBox.right);
  expect(Math.abs(centerY(unitBox) - centerY(inputBox))).toBeLessThanOrEqual(2);
  await expect(page.getByTestId("summary-quantity")).toHaveText("수량120주");
  const settingsBtn = page.getByTestId("order-settings-button");
  await expect(settingsBtn).toHaveText("");
  await expect(settingsBtn.locator("svg")).toBeVisible();
  await expect(page.locator(".od-gear-route")).toHaveCount(0);
});

test("요약 줄의 보유와 수량 입력 칸은 창 왼쪽에서 같은 간격에서 시작한다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  const window = win(page);
  const left = (await rectsOf(window)).left;
  const pad = await window.evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.paddingLeft = "var(--win-pad-x)";
    el.append(probe);
    const px = parseFloat(getComputedStyle(probe).paddingLeft);
    probe.remove();
    return px;
  });
  const label = page.getByTestId("order-summary").locator(".win-figure-label").first();
  const labelX = await label.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().left;
  });
  const inputX = (await rectsOf(page.getByTestId("order-quantity-row").getByLabel("수량", { exact: true }))).left;
  expect(Math.abs(labelX - left - pad)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(inputX - left - pad)).toBeLessThanOrEqual(0.5);
});

test("주문 계좌·이 가격의 주문·한쪽 주문 전체·모두 취소 줄은 왼쪽 이름과 오른쪽 값으로 갈린다", async ({ page, scenario }) => {
  await openScene(page, scenario, { others: true });
  await page.getByTestId("account-label").click();
  const menu = page.getByTestId("account-menu");
  for (const item of await menu.locator(".pop-item").all()) {
    const [box, label, meta] = await Promise.all([rectsOf(item), rectsOf(item.locator(".pop-item-label")), rectsOf(item.locator(".pop-item-meta"))]);
    expect(label.right).toBeLessThanOrEqual(meta.left);
    expect(box.right - meta.right).toBeLessThanOrEqual(12);
  }
  await expect(menu.locator(".pop-frame-foot .od-hint")).toHaveCSS("color", await tokenColor(page, "--text-3"));
  await page.keyboard.press("Escape");

  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const price = page.getByRole("menu", { name: "주문 목록" });
  await expect(price.locator(".pop-item-label")).toHaveText(["5주", "7주"]);
  await expect(price.getByRole("menuitem", { name: "5 취소" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByTestId("order-total-buy").click();
  const side = page.getByRole("menu", { name: "매수 접수 주문" });
  const first = side.locator(".od-list-value").first();
  await expect(first).toHaveText("70,000원");
  const qty = side.locator(".od-list-qty").first();
  await expect(qty).toHaveText("5주");
  const [valueBox, qtyBox, cancelBox] = await Promise.all([rectsOf(first), rectsOf(qty), rectsOf(side.getByRole("menuitem", { name: "70,000원 · 5 취소" }))]);
  expect(valueBox.right).toBeLessThanOrEqual(qtyBox.left);
  expect(qtyBox.right).toBeLessThanOrEqual(cancelBox.left);
  await page.keyboard.press("Escape");

  await page.getByTestId("price-ladder").locator(".mw-px").first().click({ button: "right" });
  const all = page.getByRole("menu").last();
  await expect(all.locator(".od-list-side")).toHaveText(["매수", "매도"]);
  await expect(all.locator(".od-list-side[data-side=buy]")).toHaveCSS("color", await tokenColor(page, "--up"));
  await expect(all.locator(".od-list-side[data-side=sell]")).toHaveCSS("color", await tokenColor(page, "--down"));
});

test("고액 주문 확인은 바탕 상자 없이 줄이 나뉘고 방향은 글자색이며 수량은 주로 끝난다", async ({ page, scenario }) => {
  confirmOrdersOn(scenario);
  await openScene(page, scenario);
  await page.getByLabel("수량", { exact: true }).fill("1429");
  await cellAt(page, "buy", 70_000).dblclick();
  const dialog = page.getByRole("dialog");
  const facts = dialog.locator(".od-confirm-facts");
  await expect(facts).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(facts).toHaveCSS("padding-top", "0px");
  await expect(facts).toContainText("1,429주 · 70,000원");
  await expect(facts).toContainText("주계좌 ****-**01");
  const side = dialog.locator(".od-confirm-side");
  await expect(side).toHaveText("매수");
  await expect(side).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(side).toHaveCSS("color", await tokenColor(page, "--up"));
  await expect(dialog.getByRole("checkbox")).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: "매수 주문 보내기" })).toBeDisabled();
});

const widthOf = (box: { readonly left: number; readonly right: number }): number => box.right - box.left;

async function setHostWidth(window: Locator, width: number): Promise<void> {
  await window.evaluate((el, px) => {
    const host = el.closest<HTMLElement>(".dock-window-host")!;
    host.style.flex = "none";
    host.style.width = `${px}px`;
  }, width);
  await expect.poll(async () => Math.abs(widthOf(await rectsOf(window)) - width)).toBeLessThanOrEqual(4);
}

async function setHeadWidth(head: Locator, width: number): Promise<void> {
  await head.evaluate((element, px) => {
    (element as HTMLElement).style.width = `${px}px`;
  }, width);
  await expect.poll(async () => Math.abs(widthOf(await rectsOf(head)) - width)).toBeLessThanOrEqual(1);
}

test("종목 증거금률 뱃지는 10호가 창 머리의 NXT 뱃지 앞에 같은 높이로 붙고 좁으면 종목 이름에 자리를 내준다", async ({ page, scenario }) => {
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true, marginRate: 40 } });
  await openScene(page, scenario, { book: true });
  const head = page.getByTestId("book-window").locator("xpath=ancestor::*[@data-canvas-window][1]").locator("[data-window-header]");
  const badge = head.getByTestId("window-head-symbol-margin");
  const nxtBadge = head.getByTestId("window-head-symbol-nxt");
  const name = head.getByTestId("window-head-symbol");
  await setHeadWidth(head, 400);
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText("증 40%");
  await expect(badge).toHaveAttribute("title", "종목 증거금률 40%");
  await expect(nxtBadge).toBeVisible();
  await expect(nxtBadge).toHaveText("NXT 지원");
  const [margin, nxt] = await Promise.all([rectsOf(badge), rectsOf(nxtBadge)]);
  expect(nxt.left).toBeGreaterThanOrEqual(margin.right);
  expect([margin.top, margin.bottom]).toEqual([nxt.top, nxt.bottom]);
  await setHeadWidth(head, 200);
  await expect(name).toBeVisible();
  expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("금액 단추는 창을 넓혀도 글자 폭만큼만 차지하고 서로 붙어 있다", async ({ page, scenario }) => {
  await openScene(page, scenario);
  const presets = page.getByTestId("order-quantity-row").locator(".od-preset");
  const widths: number[][] = [];
  for (const width of [440, 600]) {
    await setHostWidth(win(page), width);
    const boxes = await Promise.all((await presets.all()).map(rectsOf));
    expect(boxes).toHaveLength(4);
    for (const [index, box] of boxes.slice(1).entries()) expect(box.left - boxes[index]!.right, `${width}px`).toBeCloseTo(8, 0);
    widths.push(boxes.map((box) => Math.round(widthOf(box))));
  }
  expect(widths[1]).toEqual(widths[0]);
});
