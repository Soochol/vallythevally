import type { Locator, Page } from "@playwright/test";
import { ACK_OK, NXT_UNORDERABLE, OPEN_PAGE, OPEN_ROW } from "./fixtures/kiwoom-direct/synthetic";
import { sendTo, showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { ACCOUNT, KEY_ONE, SPLIT_TAIL_ACCOUNT, userTail } from "./fixtures/vault-engine";
import { activateWindow, cell, expect } from "./harness";
import { BASE, cellAt, openOrderWindow, status, win } from "./order-window";
import { openSystemSettings } from "./system-menu";
import { orderDialog, orderSwitch, submitOrderTail, turnOrdersOn } from "./order-switch";



const BIG_POWER = JSON.stringify({ aplc_rt: "100.00", min_ord_alow_amt: "100000000", min_ord_alowq: "1000", entr: "100000000", uncla: "0", return_code: 0, return_msg: "정상" });

async function openSwitchPanel(page: Page) {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const tab = dialog.getByRole("tab", { name: /^증권사 · 계좌/ });
  await expect(tab.or(page.getByTestId("key-connect")).first()).toBeVisible();
  if ((await tab.count()) > 0 && (await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  return dialog;
}

async function enableOrders(page: Page, tail: string) {
  const dialog = await openSwitchPanel(page);
  await turnOrdersOn(page, tail);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

async function openWithStoredKey(page: Page, scenario: Parameters<typeof openOrderWindow>[1], kiwoom: { accounts: Record<string, string> }, account: string) {
  kiwoom.accounts = { [KEY_ONE.appKey]: account };
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function openWithKey(page: Page, scenario: Parameters<typeof openOrderWindow>[1], kiwoom: { accounts: Record<string, string> }) {
  await openWithStoredKey(page, scenario, kiwoom, ACCOUNT);
  await enableOrders(page, userTail(ACCOUNT));
  await activateWindow(page, "호가주문");
  await expect(win(page)).toBeVisible();
}

test("직결 계좌가 주문창 계좌 목록에 나오고 잔고·주문 가능 수량을 엔진 조회로 채우며 게이트웨이로 가는 요청이 0건이다", async ({ page, context, scenario, kiwoom, gateway, orderGateway, owners }) => {
  void owners;
  await showDirectMeta(context, gateway);
  await openWithKey(page, scenario, kiwoom);
  await expect(win(page)).toContainText(`****-**${userTail(ACCOUNT)}`);
  await expect.poll(() => kiwoom.apiRequests.some((request) => request.apiId === "kt00018")).toBe(true);
  await expect.poll(() => kiwoom.apiRequests.some((request) => request.apiId === "ka10075")).toBe(true);
  await expect.poll(() => kiwoom.apiRequests.some((request) => request.apiId === "kt00011")).toBe(true);
  expect(orderGateway.seen).toEqual([]);
  expect(orderGateway.issued).toEqual([]);
  expect(gateway.gatewayRequests).toEqual([]);
});

type Kiwoom = Parameters<typeof sendTo>[0];
type Answer = Kiwoom["apiAnswer"];

const answering = (kiwoom: Kiwoom, answer: Answer): void => {
  kiwoom.apiAnswer = (request) => answer(request) ?? (request.apiId === "kt00011" ? { body: BIG_POWER } : undefined);
};

test.beforeEach(({ kiwoom }) => answering(kiwoom, () => undefined));

const placedOrders = (kiwoom: { apiRequests: { apiId: string }[] }) => kiwoom.apiRequests.filter((request) => request.apiId === "kt10000");

async function readyWith(page: Page, scenario: Parameters<typeof openOrderWindow>[1], context: Parameters<typeof showDirectMeta>[0], kiwoom: Kiwoom) {
  await showDirectMeta(context);
  await openWithKey(page, scenario, kiwoom);
}

test("주문은 의도 감사를 먼저 남긴 뒤 한 번만 나가고 결과 감사가 이어지며 접수로 보인다", async ({ page, context, scenario, kiwoom, audits, orderGateway }) => {
  let intentsWhenOrdered = -1;
  let marksWhenOrdered = -1;
  answering(kiwoom, (request) => {
    if (request.apiId !== "kt10000") return undefined;
    intentsWhenOrdered = audits.of("intent").length;
    marksWhenOrdered = audits.of("send-started").length;
    return { body: ACK_OK("0000999") };
  });
  await readyWith(page, scenario, context, kiwoom);
  expect(audits.of("switch")).toHaveLength(1);
  await cellAt(page, "buy", BASE).dblclick();
  await expect(status(page)).toContainText("접수 · 매수 10 · 70,000원");
  expect(placedOrders(kiwoom)).toHaveLength(1);
  expect(intentsWhenOrdered).toBe(1);
  expect(marksWhenOrdered).toBe(1);
  await expect.poll(() => audits.of("result").length).toBe(1);
  expect(audits.sequence.filter((path) => path !== "ledger")).toEqual(["switch", "intent", "send-started", "result"]);
  expect(audits.of("send-started")[0]?.body).toEqual({ idempotencyKey: (audits.of("intent")[0]?.body as { order: { idempotencyKey: string } }).order.idempotencyKey });
  expect(orderGateway.seen).toEqual([]);
  expect(orderGateway.issued).toEqual([]);
});

test("서버가 의도를 받지 않으면 증권사로 주문이 나가지 않고 거절로 보인다", async ({ page, context, scenario, kiwoom, audits, orderGateway }) => {
  void orderGateway;
  answering(kiwoom, () => undefined);
  audits.overrides.intent = { status: 409, body: { code: "unknown_pending", message: "결과를 모르는 주문이 있습니다" } };
  await readyWith(page, scenario, context, kiwoom);
  await cellAt(page, "buy", BASE).dblclick();
  await expect(status(page)).toContainText("거절");
  expect(placedOrders(kiwoom)).toHaveLength(0);
  expect(audits.of("intent")).toHaveLength(1);
});

test("증권사가 주문 불가 종목으로 거절하면 중립 문구만 보이고 원문과 번호는 화면에 없다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  void orderGateway;
  answering(kiwoom, (request) => (request.apiId === "kt10000" ? { body: NXT_UNORDERABLE } : undefined));
  await readyWith(page, scenario, context, kiwoom);
  await cellAt(page, "buy", BASE).dblclick();
  await expect(status(page)).toContainText("이 종목은 선택한 시장에서 주문할 수 없습니다");
  const screen = (await page.locator("body").innerText()) + (await status(page).innerText());
  expect(screen).not.toContain("1904");
  expect(screen).not.toContain("NXT 주문 불가 종목입니다");
  expect(screen).not.toContain("종목코드=");
});

test("주문 응답이 끊겨 결과를 모르면 확인하지 못했다고 보이고, 미체결 조회에 그 주문이 나타나면 확인된다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  void orderGateway;
  answering(kiwoom, (request) => (request.apiId === "kt10000" ? "reset" : undefined));
  await readyWith(page, scenario, context, kiwoom);
  await cellAt(page, "buy", BASE).dblclick();
  await expect(status(page)).toContainText("결과를 확인하는 주문이 있어 새 주문을 잠시 막았습니다");
  answering(kiwoom, (request) => (request.apiId === "ka10075" ? { body: OPEN_PAGE([OPEN_ROW("0000555", 10, 10)]) } : undefined));
  await expect(page.getByTestId("order-chip")).toHaveCount(1, { timeout: 30_000 });
});

test("계좌 소켓의 체결 통지가 오면 주문창이 기다리지 않고 잔고와 미체결을 다시 읽는다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  void orderGateway;
  await readyWith(page, scenario, context, kiwoom);
  await expect.poll(() => kiwoom.apiRequests.some((request) => request.apiId === "ka10075")).toBe(true);
  const reads = () => kiwoom.apiRequests.filter((request) => request.apiId === "ka10075").length;
  await expect.poll(reads).toBeGreaterThan(0);
  const before = reads();
  answering(kiwoom, (request) => (request.apiId === "ka10075" ? { body: OPEN_PAGE([OPEN_ROW("0000777", 5, 5)]) } : undefined));
  sendTo(kiwoom, KEY_ONE.appKey, JSON.stringify({ trnm: "REAL", data: [{ type: "00", item: "", values: { "9201": ACCOUNT, "9203": "0000777", "913": "접수", "915": "+0" } }] }));
  await expect.poll(reads, { timeout: 3_000 }).toBeGreaterThan(before);
  await expect(page.getByTestId("order-chip")).toHaveCount(1);
});

const borderWidthOf = (target: Locator) => target.evaluate((element) => Number.parseFloat(getComputedStyle(element).borderTopWidth));

test("주문 켜기는 8자리 계좌번호의 끝 2자리를 받고 상품 구분 2자리는 받지 않는다", async ({ page, context, scenario, kiwoom, audits, orderGateway }) => {
  void orderGateway;
  await showDirectMeta(context);
  await openWithStoredKey(page, scenario, kiwoom, SPLIT_TAIL_ACCOUNT);
  await openSwitchPanel(page);
  await orderSwitch(page).click();
  await expect(orderDialog(page)).toContainText("실제 체결됩니다");
  await expect(orderDialog(page)).toContainText("****-**56");
  expect(await borderWidthOf(orderDialog(page).getByRole("textbox"))).toBeGreaterThan(0);
  await submitOrderTail(page, "11");
  await expect(orderDialog(page).getByRole("alert")).toContainText("계좌번호 끝자리가 맞지 않습니다");
  expect(audits.of("switch")).toHaveLength(0);
  await submitOrderTail(page, "56");
  await expect(orderDialog(page)).toHaveCount(0);
  await expect(orderSwitch(page)).toBeChecked();
  expect(audits.of("switch")).toHaveLength(1);
});

test("주문 켜기를 감사가 거절하면 내부 코드 없는 중립 문구가 보인다", async ({ page, context, scenario, kiwoom, audits, orderGateway }) => {
  void orderGateway;
  audits.overrides.switch = { status: 409, body: { code: "bad_signature", message: "거절" } };
  await showDirectMeta(context);
  await openWithStoredKey(page, scenario, kiwoom, SPLIT_TAIL_ACCOUNT);
  await openSwitchPanel(page);
  await orderSwitch(page).click();
  await submitOrderTail(page, "56");
  await expect(orderDialog(page).getByRole("alert")).toHaveText("요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요");
  await expect(orderSwitch(page)).not.toBeChecked();
  expect(audits.of("switch")).toHaveLength(1);
});

test("확인 창을 닫으면 설정 창은 남고 감사 호출 없이 꺼진 채다", async ({ page, context, scenario, kiwoom, audits, orderGateway }) => {
  void orderGateway;
  await showDirectMeta(context);
  await openWithStoredKey(page, scenario, kiwoom, SPLIT_TAIL_ACCOUNT);
  const settings = await openSwitchPanel(page);
  await orderSwitch(page).click();
  await expect(orderDialog(page).getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(orderDialog(page)).toHaveCount(0);
  await expect(settings).toBeVisible();
  await expect(orderSwitch(page)).not.toBeChecked();
  expect(audits.of("switch")).toHaveLength(0);
});

test("휴대폰 폭에서도 스위치와 확인 창 단추가 44px 이상이고 가로로 넘치지 않는다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  void orderGateway;
  await showDirectMeta(context);
  await openWithStoredKey(page, scenario, kiwoom, SPLIT_TAIL_ACCOUNT);
  await openSwitchPanel(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const heightOf = async (target: Locator) => (await target.boundingBox())!.height;
  expect(await heightOf(orderSwitch(page))).toBeGreaterThanOrEqual(44);
  await orderSwitch(page).click();
  const confirm = orderDialog(page);
  for (const target of [confirm.getByRole("textbox"), confirm.getByRole("button", { name: "취소" }), confirm.getByRole("button", { name: "실전 주문 켜기" })]) {
    expect(await heightOf(target)).toBeGreaterThanOrEqual(44);
  }
  expect(await confirm.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});
