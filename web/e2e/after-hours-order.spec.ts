import type { Locator, Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { SymbolKrxClose } from "../src/api/generated/SymbolKrxClose";
import { afterHoursOrder, BASE, CODE, expect, FUNDAMENTAL_FIGURES, krxCloseOn, openNormalOrderRig, openOrder, openOrderWindow, ordersOn, pinQuote, SETTINGS, snapshot, status, test, tradingApi, win, writesTo } from "./order-window";
import { activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect as plainExpect, pollSaved, type Scenario, test as plainTest } from "./harness";

const KRX_CLOSE = 69_500;

function krxClose(scenario: Scenario, price = KRX_CLOSE): void {
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: false } });
  const date = new Date(scenario.now + 9 * 3_600_000).toISOString().slice(0, 10);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/krx-close`, { body: { symbol: CODE, date, price } satisfies SymbolKrxClose });
  krxCloseOn(scenario, price);
}

const typeCell = (win: Locator, type: string): Locator => win.getByTestId(`normal-order-type-${type}`);

async function evidence(name: string, locator: Locator, data: unknown): Promise<void> {
  const dir = process.env["VALLY_E2E_SHOT_DIR"];
  if (!dir) return;
  await locator.screenshot({ path: `${dir}/${name}.png` });
  await writeFile(`${dir}/${name}.json`, JSON.stringify(data, null, 2));
}

const sendOrders = (api: ReturnType<typeof tradingApi>) => api.kiwoomOrders.map((call) => ({ apiId: call.apiId, ...call.body }));

test.describe("일반주문창 시간외 15:45", () => {
  test.use({ clockStart: "20261118154500" });

  test("시간외를 고르면 새 줄 없이 종가가 잠기고 장후 시간외 주문이 나가며 높이가 지정가와 같다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    const form = window.locator(".no-form");
    const seg = window.locator(".no-seg");
    await expect(seg).toHaveAttribute("data-four", "");
    await expect(seg.locator(".no-seg-btn")).toHaveText(["지정가", "시장가", "최유리", "시간외"]);
    await expect(typeCell(window, "after_hours_close")).toBeEnabled();
    await expect(typeCell(window, "after_hours_close")).toHaveAttribute("title", "장후 시간외 종가 주문 · 16:00까지");
    const fieldsBefore = await window.locator(".no-field").count();
    const limitHeight = (await form.boundingBox())!.height;
    const limitRows = await form.evaluate((el) => [...el.children].map((child) => child.getBoundingClientRect().height));

    await typeCell(window, "after_hours_close").click();
    await expect(typeCell(window, "after_hours_close")).toHaveAttribute("aria-pressed", "true");
    await expect(window.locator(".no-field")).toHaveCount(fieldsBefore);
    const afterHoursHeight = (await form.boundingBox())!.height;
    const afterHoursRows = await form.evaluate((el) => [...el.children].map((child) => child.getBoundingClientRect().height));
    expect(afterHoursHeight).toBe(limitHeight);
    expect(afterHoursRows).toEqual(limitRows);
    await expect(window.getByTestId("normal-order-exec-hint")).toHaveText("장후 · 16:00까지");
    await expect(window.getByTestId("normal-order-price-input")).toHaveValue("69,500");
    await expect(window.getByTestId("normal-order-price-input")).toBeDisabled();
    await expect(window.getByTestId("normal-order-price-box").locator("xpath=ancestor::div[contains(@class,'no-field')][1]").locator(".no-field-meta")).toHaveText("당일 종가 · KRX");
    await expect(window.getByRole("button", { name: "한 호가 내리기" })).toBeDisabled();
    await expect(window.getByRole("button", { name: "한 호가 올리기" })).toBeDisabled();
    await expect(window.getByTestId("normal-order-submit")).toHaveText("장후 시간외 매수 10주 · 695,000원");
    await evidence("normal-after-hours", window, { limitHeight, afterHoursHeight, limitRows, afterHoursRows, fieldsBefore });

    await window.getByTestId("normal-order-submit").click();
    await expect.poll(() => api.kiwoomOrders.length).toBe(1);
    expect(sendOrders(api)[0]).toMatchObject({ apiId: "kt10000", trde_tp: "81", ord_uv: "", ord_qty: "10", dmst_stex_tp: "KRX" });
    await expect(window.getByTestId("order-status")).toContainText("장후 시간외 매수 10주 접수 · 당일 종가 69,500원 · SOR 설정이어도 KRX로 보냄");
  });

  test("NXT에서 거래되지 않는 ETF는 지정가 단추가 이유를 보이며 꺼지고 시간외는 켜져 있다", async ({ page, scenario }) => {
    ordersOn(scenario);
    tradingApi(scenario);
    krxClose(scenario);
    scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "KODEX 200", kind: "etf", market: "kospi", nxtEnabled: false } });
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    const submit = window.getByTestId("normal-order-submit");
    await expect(submit).toHaveText("ETF·ETN은 15:30 뒤 거래되지 않습니다");
    await expect(submit).toBeDisabled();
    await typeCell(window, "after_hours_close").click();
    await expect(submit).toBeEnabled();
  });

  test("미체결 탭은 시간외 주문에 꼬리표와 취소만 보이고 정정은 없다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario, [afterHoursOrder("0000301", "sell", "post", 40), openOrder("0000302", "buy", BASE - 100, 5)]);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await expect(window.getByTestId("normal-order-open-count")).toHaveText("2");
    await window.getByTestId("normal-order-tab-open").click();
    const rows = window.getByTestId("normal-order-open-row");
    await expect(rows).toHaveCount(2);
    const tagged = rows.filter({ has: page.locator(".win-tag") });
    await expect(tagged).toHaveCount(1);
    await expect(tagged.locator(".win-tag")).toHaveText("장후 시간외");
    await expect(tagged).toContainText("40주 · 종가");
    await expect(window.getByTestId("normal-order-amend-0000301")).toHaveCount(0);
    await expect(window.getByTestId("normal-order-amend-0000302")).toHaveCount(1);
    await window.getByTestId("normal-order-cancel-0000301").click();
    await expect.poll(() => api.kiwoomOrders.length).toBe(1);
    expect(sendOrders(api)[0]).toMatchObject({ apiId: "kt10003", orig_ord_no: "0000301" });
  });
});

test.describe("일반주문창 시간외 15:35", () => {
  test.use({ clockStart: "20261118153500" });

  test("체결 시작 전에는 15:40 체결 시작을 알린다", async ({ page, scenario }) => {
    ordersOn(scenario);
    tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await typeCell(window, "after_hours_close").click();
    await expect(window.getByTestId("normal-order-exec-hint")).toHaveText("장후 · 15:40 체결 시작");
    await window.getByTestId("normal-order-submit").click();
    await expect(window.getByTestId("order-status")).toContainText("15:40부터 체결");
  });
});

test.describe("일반주문창 시간외 장전", () => {
  test.use({ clockStart: "20261118083500" });

  test("장전에는 전일 종가로 장전 시간외 주문을 보낸다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await typeCell(window, "after_hours_close").click();
    await expect(window.getByTestId("normal-order-exec-hint")).toHaveText("장전 · 08:40까지");
    await expect(window.getByTestId("normal-order-price-box").locator("xpath=ancestor::div[contains(@class,'no-field')][1]").locator(".no-field-meta")).toHaveText("전일 종가 · KRX");
    await expect(window.getByTestId("normal-order-submit")).toContainText("장전 시간외 매수 10주");
    await window.getByTestId("normal-order-submit").click();
    await expect.poll(() => api.kiwoomOrders.length).toBe(1);
    expect(sendOrders(api)[0]).toMatchObject({ apiId: "kt10000", trde_tp: "61", ord_uv: "", dmst_stex_tp: "KRX" });
  });
});

test.describe("일반주문창 시간외 잠금", () => {
  test.use({ clockStart: "20261118100000" });

  test("접수 시간이 아니면 시간외 칸이 잠기고 열리는 시각을 title로 보인다", async ({ page, scenario }) => {
    ordersOn(scenario);
    tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await expect(typeCell(window, "after_hours_close")).toBeDisabled();
    await expect(typeCell(window, "after_hours_close")).toHaveAttribute("title", "장후 시간외는 15:30에 열립니다 (15:30~16:00)");
    await expect(typeCell(window, "limit")).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("일반주문창 시간외 16:00", () => {
  test.use({ clockStart: "20261118160000" });

  test("16:00부터는 닫히고 다음 거래일에 열린다고 알린다", async ({ page, scenario }) => {
    ordersOn(scenario);
    tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await expect(typeCell(window, "after_hours_close")).toBeDisabled();
    await expect(typeCell(window, "after_hours_close")).toHaveAttribute("title", "다음 거래일 08:30 장전 시간외에 열립니다");
  });
});

const CSAT_SERVER_MODE = { mode: "public", marketClosedToday: false, tradingHours: [{ date: "20261119", openMinute: 600, closeMinute: 990 }] };

test.describe("일반주문창 개장 지연일(수능) 15:45", () => {
  test.use({ clockStart: "20261119154500" });

  test("수능일 15:45에는 시간외 칸이 잠기고 16:30 개시를 알린다", async ({ page, scenario }) => {
    scenario.reply("/api/server-mode", { body: CSAT_SERVER_MODE });
    ordersOn(scenario);
    tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await expect(typeCell(window, "after_hours_close")).toBeDisabled();
    await expect(typeCell(window, "after_hours_close")).toHaveAttribute("title", "장후 시간외는 16:30에 열립니다 (16:30~17:00)");
  });
});

test.describe("일반주문창 개장 지연일(수능) 16:45", () => {
  test.use({ clockStart: "20261119164500" });

  test("수능일 16:45에는 시간외 칸이 열리고 17:00 마감으로 장후 시간외 주문을 보낸다", async ({ page, scenario }) => {
    scenario.reply("/api/server-mode", { body: CSAT_SERVER_MODE });
    ordersOn(scenario);
    const api = tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await expect(typeCell(window, "after_hours_close")).toBeEnabled();
    await expect(typeCell(window, "after_hours_close")).toHaveAttribute("title", "장후 시간외 종가 주문 · 17:00까지");
    await typeCell(window, "after_hours_close").click();
    await expect(window.getByTestId("normal-order-exec-hint")).toHaveText("장후 · 17:00까지");
    await window.getByTestId("normal-order-submit").click();
    await expect.poll(() => api.kiwoomOrders.length).toBe(1);
    expect(sendOrders(api)[0]).toMatchObject({ apiId: "kt10000", trde_tp: "81", ord_uv: "", dmst_stex_tp: "KRX" });
  });
});

test.describe("호가주문창 개장 지연일(수능) 장전 09:35", () => {
  test.use({ clockStart: "20261119093500" });

  test("수능일 09:35에는 호가주문창이 장전 시간외 보기로 열리고 장전 시간외 주문을 보낸다", async ({ page, scenario }) => {
    scenario.reply("/api/server-mode", { body: CSAT_SERVER_MODE });
    ordersOn(scenario);
    const api = tradingApi(scenario, []);
    krxClose(scenario);
    await page.clock.setFixedTime(new Date(scenario.now));
    await openOrderWindow(page, scenario, false, "krx");
    const clock = win(page).getByTestId("footer-clock");
    const buy = win(page).getByTestId("order-total-buy");
    await expect(clock).toHaveAttribute("data-view", "after-hours");
    await expect(clock).toHaveText("장전 시간외");
    await expect(buy).toHaveAttribute("data-ah-order", "");
    await expect(buy).toHaveAttribute("title", /장전 시간외 매수 .* 전일 종가/);
    await win(page).getByLabel("수량").fill("5");
    await buy.click();
    await expect.poll(() => api.kiwoomOrders.length).toBe(1);
    expect(sendOrders(api)[0]).toMatchObject({ apiId: "kt10000", trde_tp: "61", ord_uv: "", ord_qty: "5", dmst_stex_tp: "KRX" });
    await expect(status(page)).toContainText("장전 시간외 매수 5주 접수");
  });
});

test.describe("일반주문창 시간외 선택 중 16:00 넘김", () => {
  test.use({ clockStart: "20261118155000" });

  test("시간외를 고른 채 16:00이 지나면 칸은 눌린 채 잠기고 주문 버튼이 잠기며 지정가로 나가지 않는다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await typeCell(window, "after_hours_close").click();
    await expect(typeCell(window, "after_hours_close")).toHaveAttribute("aria-pressed", "true");
    await expect(window.getByTestId("normal-order-submit")).toBeEnabled();

    await page.clock.fastForward(10 * 60_000 + 4_000);
    const reopens = "다음 거래일 08:30 장전 시간외에 열립니다";
    await expect(typeCell(window, "after_hours_close")).toBeDisabled();
    await expect(typeCell(window, "after_hours_close")).toHaveAttribute("aria-pressed", "true");
    await expect(typeCell(window, "after_hours_close")).toHaveAccessibleDescription(reopens);
    await expect(typeCell(window, "limit")).toHaveAttribute("aria-pressed", "false");
    await expect(window.getByTestId("normal-order-price-input")).toBeDisabled();
    await expect(window.getByTestId("normal-order-submit")).toBeDisabled();
    await expect(window.getByTestId("normal-order-submit")).toHaveText(reopens);
    await window.getByTestId("normal-order-submit").click({ force: true });
    expect(api.kiwoomOrders).toHaveLength(0);

    await typeCell(window, "limit").click();
    await expect(typeCell(window, "limit")).toHaveAttribute("aria-pressed", "true");
    await expect(window.getByTestId("normal-order-submit")).toBeEnabled();
  });
});

test.describe("일반주문창 시간외 종가 확정 전 15:30:30", () => {
  test.use({ clockStart: "20261118153001" });

  test("종가를 아직 모르면 주문 버튼이 잠기고 종가를 확인하지 못했다고 알린다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await typeCell(window, "after_hours_close").click();
    await expect(window.getByTestId("normal-order-submit")).toBeDisabled();
    await expect(window.getByTestId("normal-order-submit")).toHaveText("종가를 확인하지 못했습니다");
    expect(api.kiwoomOrders).toHaveLength(0);
  });
});

test.describe("일반주문창 시간외만 걸린 종목", () => {
  test.use({ clockStart: "20261118154500" });

  test("이 종목 일괄 취소가 시간외 접수도 취소한다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario, [afterHoursOrder("0000401", "sell", "post", 40), afterHoursOrder("0000402", "buy", "post", 5)]);
    krxClose(scenario);
    const window = await openNormalOrderRig(page, scenario, false, "a", "a", true);
    await window.getByTestId("normal-order-tab-open").click();
    await window.getByRole("button", { name: "이 종목 일괄 취소" }).click();
    await expect.poll(() => api.kiwoomOrders.length).toBe(2);
    expect(sendOrders(api).map((call) => call.apiId)).toEqual(["kt10003", "kt10003"]);
    expect(sendOrders(api)).toEqual(expect.arrayContaining([expect.objectContaining({ orig_ord_no: "0000401" }), expect.objectContaining({ orig_ord_no: "0000402" })]));
  });
});

test.describe("호가주문창 시간외 칸 15:45", () => {
  test.use({ clockStart: "20261118154500" });

  async function open(page: Page, scenario: Scenario, openOrders = [afterHoursOrder("0000201", "sell", "post", 50), afterHoursOrder("0000202", "buy", "post", 30), afterHoursOrder("0000203", "sell", "post", 7), openOrder("0000204", "sell", BASE + 200, 3)]) {
    ordersOn(scenario);
    const api = tradingApi(scenario, openOrders);
    krxClose(scenario);
    await page.clock.setFixedTime(new Date(scenario.now));
    await openOrderWindow(page, scenario, false, "krx");
    return api;
  }

  const cell = (page: Page, side: "sell" | "buy") => win(page).getByTestId(`order-total-${side}`);

  test("시간외 보기에서 좌우 칸은 시간외 주문 단추이고 접수 건수와 우클릭 목록이 있다", async ({ page, scenario }) => {
    const api = await open(page, scenario);
    await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "after-hours");
    await expect(cell(page, "sell")).toHaveAttribute("data-ah-order", "");
    await expect(cell(page, "buy")).toHaveAttribute("data-ah-order", "");
    await expect(cell(page, "sell")).toHaveText("매도 57 (2)");
    await expect(cell(page, "buy")).toHaveText("매수 30 (1)");
    await expect(cell(page, "sell")).toHaveAttribute("title", /^누르면 장후 시간외 매도 \d+주 · 당일 종가 69,500원 · KRX · 우클릭: 시간외 접수 목록$/);

    await cell(page, "sell").click({ button: "right" });
    const menu = page.getByRole("menu", { name: "매도 장후 시간외 접수 주문" });
    await expect(menu).toContainText("매도 장후 시간외 미체결");
    await expect(menu.getByTestId("order-list-row")).toHaveCount(2);
    await expect(menu.getByTestId("order-list-row").first()).toContainText("종가");
    await menu.getByTestId("order-list-row").first().getByRole("menuitem", { name: /취소/ }).click();
    await pollSaved(() => writesTo(api, "cancel")).toHaveLength(1);
    expect(writesTo(api, "cancel")[0]!.body).toMatchObject({ orderNo: "0000201" });
    await cell(page, "sell").click({ button: "right" });
    await page.getByRole("menuitem", { name: "매도 시간외 모두 취소" }).click();
    await pollSaved(() => writesTo(api, "cancel")).toHaveLength(2);
    expect(writesTo(api, "cancel")[1]!.body).toMatchObject({ orderNo: "0000203" });
  });

  test("누르면 수량 칸의 수량으로 시간외 주문이 나가고 정규장 보기는 정규장 주문만 센다", async ({ page, scenario }) => {
    const api = await open(page, scenario);
    await win(page).getByLabel("수량").fill("12");
    await cell(page, "buy").click();
    await expect.poll(() => api.kiwoomOrders.length).toBe(1);
    expect(sendOrders(api)[0]).toMatchObject({ apiId: "kt10000", trde_tp: "81", ord_uv: "", ord_qty: "12", dmst_stex_tp: "KRX" });
    await expect(status(page)).toContainText("장후 시간외 매수 12주 접수");

    await win(page).getByTestId("footer-clock").click();
    await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "regular");
    await expect(cell(page, "sell")).toHaveText("3 (1)");
    await expect(cell(page, "buy")).toHaveText("0 (0)");
    await expect(win(page).getByTestId("order-chip")).toHaveCount(1);
    await expect(cell(page, "sell")).not.toHaveAttribute("data-ah-order");
  });

  test("금액 프리셋은 시간외 보기에서 종가 기준이고 정규장으로 돌아오면 현재가 기준으로 다시 셈한다", async ({ page, scenario }) => {
    await open(page, scenario, []);
    const row = win(page).getByTestId("order-quantity-row");
    const input = win(page).getByLabel("수량");
    const preset = win(page).getByRole("button", { name: "1,000만" });
    await win(page).getByTestId("footer-clock").click();
    await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "regular");
    await preset.click();
    await expect(input).toHaveValue("142");
    const pickedShadow = await preset.evaluate((el) => getComputedStyle(el).boxShadow);
    await win(page).getByTestId("footer-clock").click();
    await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "after-hours");
    await expect(input).toHaveValue("143");
    await expect(preset).not.toHaveAttribute("data-ref-close");
    await expect(preset).toHaveCSS("box-shadow", pickedShadow);
    await expect(preset).toHaveAttribute("title", /당일 종가 69,500원 기준 143주/);
    await win(page).getByTestId("footer-clock").click();
    await expect(input).toHaveValue("142");
    await expect(preset).not.toHaveAttribute("data-ref-close");
    await expect(preset).toHaveCSS("box-shadow", pickedShadow);

    await win(page).getByTestId("footer-clock").click();
    await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "after-hours");
    await row.getByRole("group", { name: "프리셋 기준" }).getByRole("button", { name: "매수", exact: true }).click();
    const buyPreset = row.getByRole("group", { name: "매수 비율 프리셋" }).getByRole("button", { name: "전량", exact: true });
    await expect(buyPreset).not.toHaveAttribute("data-ref-close");
    await expect(buyPreset).toHaveCSS("box-shadow", "none");
  });
});

test.describe("호가주문창 시간외 칸 매수 비율 15:45", () => {
  test.use({ clockStart: "20261118154500" });

  test("매수 비율은 시간외 버튼을 누를 때 종가로 수량을 정한다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario, []);
    api.orderable = { cashAmount: 10_000_000, cashQuantity: 142, marginAmount: 20_000_000, marginQuantity: 285 };
    krxClose(scenario);
    await page.clock.setFixedTime(new Date(scenario.now));
    await openOrderWindow(page, scenario, false, "krx");
    const row = win(page).getByTestId("order-quantity-row");
    await row.getByRole("group", { name: "프리셋 기준" }).getByRole("button", { name: "매수", exact: true }).click();
    const full = row.getByRole("group", { name: "매수 비율 프리셋" }).getByRole("button", { name: "전량", exact: true });
    await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "after-hours");
    await expect(full).not.toHaveAttribute("data-ref-close");
    await expect(full).toHaveCSS("box-shadow", "none");
    await expect(full).toHaveAttribute("title", /당일 종가 69,500원 기준 143주/);
    await full.click();
    await expect(win(page).getByLabel("수량")).toHaveValue("143");
    await win(page).getByTestId("order-total-buy").click();
    await expect.poll(() => api.kiwoomOrders.length).toBe(1);
    expect(sendOrders(api)[0]).toMatchObject({ apiId: "kt10000", trde_tp: "81", ord_uv: "", ord_qty: "143", dmst_stex_tp: "KRX" });
  });
});

test.describe("호가주문창 시간외 칸 잠금", () => {
  test.use({ clockStart: "20261118100000" });

  test("접수 시간이 아니면 시간외 칸이 잠기고 열리는 시각을 보인다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario, [afterHoursOrder("0000201", "sell", "pre", 50)]);
    krxClose(scenario);
    await page.clock.setFixedTime(new Date(scenario.now));
    await openOrderWindow(page, scenario, false, "krx");
    await win(page).getByTestId("footer-clock").click();
    await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "after-hours");
    const sell = win(page).getByTestId("order-total-sell");
    await expect(sell).toHaveAttribute("data-ah-closed", "");
    await expect(sell).toHaveAttribute("title", /^장후 시간외는 15:30에 열립니다 \(15:30~16:00\)/);
    await sell.click({ force: true });
    await expect(status(page)).toHaveCount(0);
    expect(api.kiwoomOrders).toHaveLength(0);
  });
});

test.describe("호가주문창 시간외 칸 종가 확정 전 15:30:30", () => {
  test.use({ clockStart: "20261118153001" });

  test("종가를 아직 모르면 시간외 칸이 잠기고 이유를 title로 보이며 주문이 나가지 않는다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario, []);
    krxClose(scenario);
    await page.clock.setFixedTime(new Date(scenario.now));
    await openOrderWindow(page, scenario, false, "krx");
    await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "after-hours");
    for (const side of ["sell", "buy"] as const) {
      const cell = win(page).getByTestId(`order-total-${side}`);
      await expect(cell).toHaveAttribute("data-ah-closed", "");
      await expect(cell).toHaveAttribute("title", /^종가를 확인하지 못했습니다/);
      await cell.click({ force: true });
    }
    await expect(status(page)).toHaveCount(0);
    expect(api.kiwoomOrders).toHaveLength(0);
  });
});

const CENTER_TOLERANCE = 0.5;

async function footerCenterOffset(root: Locator): Promise<number> {
  const footer = (await root.locator(".mw-footer").boundingBox())!;
  const clock = (await root.getByTestId("footer-clock").boundingBox())!;
  return clock.x + clock.width / 2 - (footer.x + footer.width / 2);
}

async function expectCentered(name: string, root: Locator): Promise<void> {
  const offset = await footerCenterOffset(root);
  console.log(`FOOTER_CENTER ${name} ${offset.toFixed(3)}px`);
  expect(Math.abs(offset)).toBeLessThanOrEqual(CENTER_TOLERANCE);
  const dir = process.env["VALLY_E2E_SHOT_DIR"];
  if (dir) await writeFile(`${dir}/footer-center-${name.replaceAll(" ", "-")}.json`, JSON.stringify({ name, offsetPx: offset }, null, 2));
}

test.describe("호가주문창 바닥줄 가운데 맞춤", () => {
  test.use({ clockStart: "20261118154500" });

  const lopsided = [afterHoursOrder("0000201", "sell", "post", 50), afterHoursOrder("0000202", "buy", "post", 3), openOrder("0000204", "sell", BASE + 200, 143), openOrder("0000205", "buy", BASE - 200, 1798)];

  for (const width of [null, 900] as const) {
    test(`좌우 칸 폭이 달라도 정규장과 시간외 글자가 바닥줄 가운데에 있다 (${width === null ? "기본 폭" : "넓은 창"})`, async ({ page, scenario }) => {
      ordersOn(scenario);
      tradingApi(scenario, lopsided);
      krxClose(scenario);
      await page.clock.setFixedTime(new Date(scenario.now));
      await openOrderWindow(page, scenario, false, "krx", undefined, false, snapshot(BASE), (windows) => windows, true, width);
      const label = width === null ? "기본 폭" : "넓은 창";
      await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "after-hours");
      await expect(win(page).getByTestId("order-total-sell")).toHaveText("매도 50 (1)");
      await expectCentered(`호가주문창 시간외 보기 ${label}`, win(page));
      await win(page).getByTestId("footer-clock").click();
      await expect(win(page).getByTestId("footer-clock")).toHaveAttribute("data-view", "regular");
      await expect(win(page).getByTestId("order-total-sell")).toHaveText("143 (1)");
      await expect(win(page).getByTestId("order-total-buy")).toHaveText("1,798 (1)");
      await expectCentered(`호가주문창 정규장 보기 ${label}`, win(page));
    });
  }
});

plainTest.describe("10호가창 바닥줄 가운데 맞춤", () => {
  plainTest.use({ clockStart: "20261118100000" });

  plainTest("좌우 총잔량 폭이 달라도 정규장 글자가 바닥줄 가운데에 있다", async ({ page, scenario }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
    const windows: LayoutWindow[] = [chart, ...layout.windows.filter((w) => w.kind !== "chart"), { id: "book", link: null, kind: "book" }];
    scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: { ...snapshot(BASE), totalAskQuantity: 1_798_000, totalBidQuantity: 143 } });
    pinQuote(scenario, CODE, BASE, 1000);
    await page.clock.setFixedTime(new Date(scenario.now));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await plainExpect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, "10호가");
    await canvasWindow(page, "book").evaluate((el) => {
      el.style.left = "960px";
      el.style.width = "380px";
    });
    const book = page.getByTestId("book-window");
    await plainExpect(book.getByTestId("footer-clock")).toBeVisible();
    await expectCentered("10호가창 정규장 보기", book);
  });
});
