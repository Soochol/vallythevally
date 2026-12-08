import type { Page } from "@playwright/test";
import { OPEN_PAGE, OPEN_ROW, type SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { VAULT_ORIGIN } from "./fixtures/vault";
import { ACCOUNT, KEY_ONE, userTail } from "./fixtures/vault-engine";
import { activateWindow, cell, expect, fixedWait } from "./harness";
import { BASE, cellAt, chipAt, openOrderWindow, win } from "./order-window";
import { openSystemSettings } from "./system-menu";

const BIG_POWER = JSON.stringify({ aplc_rt: "100.00", min_ord_alow_amt: "100000000", min_ord_alowq: "1000", entr: "100000000", uncla: "0", return_code: 0, return_msg: "정상" });
const BAND = "결과를 확인하는 주문이 있어 새 주문을 잠시 막았습니다. 취소는 할 수 있습니다";
const OUTSIDE_NOTE = "다른 기기에서 낸 주문입니다. 증권사 앱에서 접수 여부를 확인한 뒤 눌러 주세요.";
const AMEND_CANCEL_NOTE = "정정·취소 결과를 확인하지 못했습니다. 미체결 목록을 다시 불러왔습니다.";
const FORBIDDEN = /키움|한투|한국투자|8005|8050|1904|점검|장애|게이트웨이/;

type Kiwoom = SyntheticKiwoom;

const nowTm = (): string => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(11, 19).replaceAll(":", "");
const rowsNow = (...numbers: string[]) => OPEN_PAGE(numbers.map((orderNo) => OPEN_ROW(orderNo, 10, 10, "1", nowTm())));
const count = (kiwoom: Kiwoom, apiId: string): number => kiwoom.apiRequests.filter((request) => request.apiId === apiId).length;
const rows = (page: Page) => page.getByTestId("unresolved-order-row");

type Answer = Kiwoom["apiAnswer"];
function answering(kiwoom: Kiwoom, answer: Answer): void {
  kiwoom.apiAnswer = (request) => answer(request) ?? (request.apiId === "kt00011" ? { body: BIG_POWER } : undefined);
}

async function enableOrders(page: Page, tail: string) {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const tab = dialog.getByRole("tab", { name: /^증권사 · 계좌/ });
  await expect(tab.or(page.getByTestId("key-connect")).first()).toBeVisible();
  if ((await tab.count()) > 0 && (await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  const panel = page.getByTestId("gateway-orders");
  await expect(panel).toContainText(`****-**${tail}`);
  await panel.getByRole("textbox").fill(tail);
  await panel.getByRole("button", { name: "주문 켜기" }).click();
  await expect(panel.getByTestId("gateway-orders-state")).toContainText("주문 사용 켜짐");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

async function ready(page: Page, scenario: Parameters<typeof openOrderWindow>[1], context: Parameters<typeof showDirectMeta>[0], kiwoom: Kiwoom) {
  await showDirectMeta(context);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await enableOrders(page, userTail(ACCOUNT));
  await activateWindow(page, "호가주문");
  await expect(win(page)).toBeVisible();
}

const LOST = { status: 502, body: "{}" };
const lostOrder = (apiId: string) => (apiId === "kt10000" ? LOST : undefined);
const bandOf = (page: Page) => page.getByTestId("order-status").filter({ hasText: BAND });

test.beforeEach(({ kiwoom }) => answering(kiwoom, () => undefined));

const LEFT_OVER_MS = 25_000;

test("주문 응답이 끊기면 확인 중 줄과 울타리 띠가 뜨고, 대조에서 주문번호가 나오면 저절로 주문됨이 되며 다시 보내지 않는다", async ({ page, context, scenario, kiwoom, orderGateway, owners }) => {
  void orderGateway;
  void owners;
  answering(kiwoom, (request) => (request.apiId === "kt10000" ? LOST : request.apiId === "ka10075" ? "reset" : undefined));
  await ready(page, scenario, context, kiwoom);
  const ladder = win(page).locator(".od-ladder-wrap");
  const footer = win(page).locator(".od-footer");
  await expect(cellAt(page, "buy", BASE)).toBeVisible();
  const before = { ladder: await ladder.boundingBox(), footer: await footer.boundingBox() };
  await cellAt(page, "buy", BASE).dblclick();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByTestId("unresolved-checking")).toHaveText("결과 확인 중");
  await expect(ladder.getByTestId("unresolved-order-row")).toBeVisible();
  expect(await ladder.boundingBox()).toEqual(before.ladder);
  expect(await footer.boundingBox()).toEqual(before.footer);
  await expect(bandOf(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "조회로 확인" })).toHaveCount(0);

  answering(kiwoom, (request) => (request.apiId === "kt10000" ? LOST : request.apiId === "ka10075" ? { body: rowsNow("0000555") } : undefined));
  await expect(rows(page).getByTestId("unresolved-result")).toHaveText("주문됨 · 0000555", { timeout: 20_000 });
  await expect(bandOf(page)).toHaveCount(0);
  expect(count(kiwoom, "kt10000")).toBe(1);
});

test("미체결과 체결에 후보가 없으면 두 번 확인한 뒤 주문되지 않음으로 확정되고 울타리가 풀린다", async ({ page, context, scenario, kiwoom, orderGateway, owners }) => {
  void orderGateway;
  void owners;
  answering(kiwoom, (request) => lostOrder(request.apiId));
  await ready(page, scenario, context, kiwoom);
  await cellAt(page, "buy", BASE).dblclick();
  await expect(rows(page).getByTestId("unresolved-result")).toHaveText("주문되지 않음", { timeout: 20_000 });
  await expect(bandOf(page)).toHaveCount(0);
  expect(count(kiwoom, "kt10000")).toBe(1);
});

test("후보가 둘이면 수동 줄이 되고 사용자가 후보를 골라 확정하면 해소 서명이 감사에 실리고 사용자가 확정함으로 보인다", async ({ page, context, scenario, kiwoom, orderGateway, owners, audits }) => {
  void orderGateway;
  void owners;
  answering(kiwoom, (request) => (request.apiId === "kt10000" ? LOST : request.apiId === "ka10075" ? { body: rowsNow("0000701", "0000702") } : undefined));
  await ready(page, scenario, context, kiwoom);
  await cellAt(page, "buy", BASE).dblclick();
  await expect(rows(page).getByTestId("unresolved-manual-note")).toHaveText("결과를 확인하지 못했습니다. 미체결·체결 내역을 보고 정해 주세요", { timeout: 20_000 });
  await expect(bandOf(page)).toHaveCount(1);
  expect((await rows(page).innerText()) + (await page.getByTestId("order-status").innerText())).not.toMatch(FORBIDDEN);

  await rows(page).getByTestId("unresolved-confirm-placed").click();
  const options = rows(page).getByTestId("unresolved-candidate");
  await expect(options).toHaveCount(2);
  await expect.poll(() => audits.of("diagnostic").map((call) => (call.body as { diagnostic: { cause: { type: string } } }).diagnostic.cause.type)).toEqual(["broker_fault", "many_candidates"]);
  expect(JSON.stringify(audits.of("diagnostic").map((call) => call.body))).not.toContain(ACCOUNT);
  await options.filter({ hasText: "0000702" }).click();
  await expect(rows(page).getByTestId("unresolved-result")).toHaveText("주문됨 · 0000702 · 사용자가 확정함");
  await expect(bandOf(page)).toHaveCount(0);
  await expect.poll(() => audits.of("result").length).toBeGreaterThan(0);
  const resolved = audits.of("result").map((call) => call.body as { idempotencyKey: string; result: { result: string; orderNo?: string; by?: string }; resolution?: { orderNo?: string; idempotencyKey: string; signature: string; deviceKey: string } }).find((body) => body.result.result === "resolved");
  expect(resolved?.result).toEqual({ result: "resolved", orderNo: "0000702", by: "user" });
  expect(resolved?.resolution).toMatchObject({ orderNo: "0000702", idempotencyKey: resolved?.idempotencyKey });
  expect(resolved?.resolution?.signature.length).toBeGreaterThan(40);
  expect(resolved?.resolution?.deviceKey.length).toBeGreaterThan(40);
  expect(count(kiwoom, "kt10000")).toBe(1);
});

test("수동 줄의 주문 안 됨 확정은 한 번 더 눌러야 나가고 번호 없이 서명되어 주문되지 않음이 된다", async ({ page, context, scenario, kiwoom, orderGateway, owners, audits }) => {
  void orderGateway;
  void owners;
  answering(kiwoom, (request) => (request.apiId === "kt10000" ? LOST : request.apiId === "ka10075" ? { body: rowsNow("0000701", "0000702") } : undefined));
  await ready(page, scenario, context, kiwoom);
  await cellAt(page, "buy", BASE).dblclick();
  const absent = rows(page).getByTestId("unresolved-confirm-absent");
  await expect(absent).toBeVisible({ timeout: 20_000 });
  await absent.click();
  await expect(absent).toHaveText("한 번 더 눌러 확정");
  expect(audits.of("result").filter((call) => (call.body as { resolution?: unknown }).resolution !== undefined)).toHaveLength(0);
  await absent.click();
  await expect(rows(page).getByTestId("unresolved-result")).toHaveText("주문되지 않음 · 사용자가 확정함");
  await expect.poll(() => audits.of("result").some((call) => (call.body as { resolution?: { orderNo?: string } }).resolution !== undefined)).toBe(true);
  const signed = audits.of("result").map((call) => call.body as { resolution?: { orderNo?: string } }).find((body) => body.resolution !== undefined);
  expect(signed?.resolution).not.toHaveProperty("orderNo");
});

test("울타리 중에도 같은 계좌의 취소는 증권사로 나가고 새 주문은 증권사로 나가지 않고 띠가 보인다", async ({ page, context, scenario, kiwoom, orderGateway, owners }) => {
  void orderGateway;
  void owners;
  answering(kiwoom, (request) => (request.apiId === "kt10000" ? LOST : request.apiId === "ka10075" ? { body: rowsNow("0000701", "0000702") } : undefined));
  await ready(page, scenario, context, kiwoom);
  await cellAt(page, "buy", BASE).dblclick();
  await expect(rows(page).getByTestId("unresolved-manual-note")).toBeVisible({ timeout: 20_000 });
  const cancelsBefore = kiwoom.apiRequests.filter((request) => request.apiId === "kt10003").length;
  await chipAt(page, "buy", BASE).click({ button: "right" });
  await page.getByRole("menu", { name: "주문 목록" }).getByRole("menuitem", { name: /^10 취소/ }).first().click();
  await expect.poll(() => kiwoom.apiRequests.filter((request) => request.apiId === "kt10003").length).toBe(cancelsBefore + 1);
  await cellAt(page, "buy", BASE - 100).dblclick();
  await expect(bandOf(page)).toHaveCount(1);
  expect(count(kiwoom, "kt10000")).toBe(1);
});

test("불변식 d: 서버 장부에만 열려 있는 보냄 시작 표시가 있는 주문도 다시 열면 줄이 생기고 엔진 대조로 확정된다", async ({ page, context, scenario, kiwoom, orderGateway, owners, audits }) => {
  void orderGateway;
  void owners;
  audits.open("order-key-0000000777", { type: "place", target: { broker: "kiwoom", brokerAccount: ACCOUNT }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: BASE }, quantity: 10 } as never, "web", Date.now() - LEFT_OVER_MS, true);
  answering(kiwoom, (request) => (request.apiId === "ka10075" ? "reset" : undefined));
  await ready(page, scenario, context, kiwoom);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByTestId("unresolved-checking")).toHaveText("결과 확인 중");
  await expect(bandOf(page)).toHaveCount(1);
  answering(kiwoom, (request) => (request.apiId === "ka10075" ? { body: rowsNow("0000555") } : undefined));
  await expect(rows(page).getByTestId("unresolved-result")).toHaveText("주문됨 · 0000555", { timeout: 20_000 });
  await expect(bandOf(page)).toHaveCount(0);
  expect(audits.rows.get("order-key-0000000777")?.result).toEqual({ result: "resolved", orderNo: "0000555", by: "probe" });
  expect(count(kiwoom, "kt10000")).toBe(0);
});

test("Q251 보냄 시작 표시가 없는 서버 장부의 주문은 같은 종목·수량·가격의 미체결이 있어도 번호를 붙이지 않고 수동 확인으로 둔다", async ({ page, context, scenario, kiwoom, orderGateway, owners, audits }) => {
  void orderGateway;
  void owners;
  audits.open("order-key-0000000778", { type: "place", target: { broker: "kiwoom", brokerAccount: ACCOUNT }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: BASE }, quantity: 10 } as never, "web", Date.now() - LEFT_OVER_MS);
  answering(kiwoom, (request) => (request.apiId === "ka10075" ? { body: rowsNow("0000556") } : undefined));
  await ready(page, scenario, context, kiwoom);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByTestId("unresolved-manual-note")).toBeVisible({ timeout: 20_000 });
  await expect(bandOf(page)).toHaveCount(1);
  await fixedWait(page, 3_000, "표시 없는 행에 자동 대조 결과가 붙지 않는 것을 보려면 실제 시간이 지나야 한다");
  expect(audits.rows.get("order-key-0000000778")?.result).toBeNull();
  expect(audits.of("send-started")).toHaveLength(0);
  expect(count(kiwoom, "kt10000")).toBe(0);
});

test("확인 중·수동·확정 화면 전체의 글에는 증권사 이름·코드·점검·장애·게이트웨이 표현이 없다", async ({ page, context, scenario, kiwoom, orderGateway, owners }) => {
  void orderGateway;
  void owners;
  answering(kiwoom, (request) => (request.apiId === "kt10000" ? LOST : request.apiId === "ka10075" ? { body: rowsNow("0000701", "0000702") } : undefined));
  await ready(page, scenario, context, kiwoom);
  await cellAt(page, "buy", BASE).dblclick();
  await expect(rows(page).getByTestId("unresolved-manual-note")).toBeVisible({ timeout: 20_000 });
  await rows(page).getByTestId("unresolved-confirm-placed").click();
  await expect(rows(page).getByTestId("unresolved-candidate")).toHaveCount(2);
  const shown = await rows(page).innerText();
  expect(shown).not.toMatch(FORBIDDEN);
  expect(await page.getByTestId("order-status").innerText()).not.toMatch(FORBIDDEN);
});

test("F70·Q2 다른 기기의 열린 Place는 409 응답 스냅샷만으로 줄이 되고, [확인했어요]는 탭이 한 번 직접 보내 확인함으로 닫히며 새 주문이 나간다", async ({ page, context, scenario, kiwoom, orderGateway, owners, audits }) => {
  void orderGateway;
  void owners;
  const otherKey = "order-key-other-device-01";
  await ready(page, scenario, context, kiwoom);
  audits.open(otherKey, { type: "place", target: { broker: "kiwoom", brokerAccount: ACCOUNT }, symbol: "005930", side: "buy", venue: "krx", price: { kind: "limit", price: BASE }, quantity: 10 } as never, "app", Date.now() - LEFT_OVER_MS);
  const workerReads = () => audits.of("ledger").filter((call) => call.origin === VAULT_ORIGIN).length;
  const readsBefore = workerReads();

  await cellAt(page, "buy", BASE).dblclick();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByTestId("unresolved-outside-note")).toHaveText(OUTSIDE_NOTE);
  await expect(bandOf(page)).toHaveCount(1);
  expect(workerReads()).toBe(readsBefore);
  expect(count(kiwoom, "kt10000")).toBe(0);
  expect(await rows(page).innerText()).not.toMatch(FORBIDDEN);

  await rows(page).getByTestId("unresolved-confirm-outside").click();
  await expect(rows(page).getByTestId("unresolved-result")).toHaveText("확인함");
  await expect(bandOf(page)).toHaveCount(0);

  expect(audits.of("result").filter((call) => (call.body as { idempotencyKey: string }).idempotencyKey === otherKey)).toHaveLength(1);
  expect(audits.of("result").find((call) => (call.body as { idempotencyKey: string }).idempotencyKey === otherKey)?.origin).not.toBe(VAULT_ORIGIN);
  const resolved = audits
    .of("result")
    .map((call) => call.body as { idempotencyKey: string; result: { result: string; by?: string }; resolution?: { idempotencyKey: string; signature: string; deviceKey: string; orderNo?: string } })
    .find((body) => body.idempotencyKey === otherKey && body.result.result === "resolved");
  expect(resolved?.result).toEqual({ result: "resolved", by: "user" });
  expect(resolved?.resolution?.idempotencyKey).toBe(otherKey);
  expect(resolved?.resolution).not.toHaveProperty("orderNo");
  expect(resolved?.resolution?.signature.length).toBeGreaterThan(40);
  expect(resolved?.resolution?.deviceKey.length).toBeGreaterThan(40);

  await cellAt(page, "buy", BASE).dblclick();
  await expect.poll(() => count(kiwoom, "kt10000")).toBe(1);
});

test("앞 주문의 결과 기록이 끝나지 않은 진행 중에는 같은 계좌의 다음 새 주문이 바로 증권사로 나가고 띠가 없다", async ({ page, context, scenario, kiwoom, orderGateway, owners, audits }) => {
  void orderGateway;
  void owners;
  await ready(page, scenario, context, kiwoom);
  audits.overrides.result = { status: 503 };
  await cellAt(page, "buy", BASE).dblclick();
  await expect.poll(() => count(kiwoom, "kt10000")).toBe(1);
  await expect(page.getByTestId("order-status")).toContainText("접수");
  await cellAt(page, "buy", BASE - 100).dblclick();
  await expect.poll(() => count(kiwoom, "kt10000")).toBe(2);
  expect([...audits.rows.values()].map((row) => row.result)).toEqual([null, null]);
  await expect(bandOf(page)).toHaveCount(0);
});

test("취소 결과 모름은 미해결 목록에 넣지 않고 안내 뒤 새 주문이 통과한다", async ({ page, context, scenario, kiwoom, orderGateway, owners }) => {
  void orderGateway;
  void owners;
  answering(kiwoom, (request) => (request.apiId === "ka10075" ? { body: rowsNow("0000701") } : request.apiId === "kt10003" ? LOST : undefined));
  await ready(page, scenario, context, kiwoom);
  await expect(chipAt(page, "buy", BASE)).toBeVisible();
  const opensBefore = count(kiwoom, "ka10075");

  await chipAt(page, "buy", BASE).click({ button: "right" });
  await page.getByRole("menu", { name: "주문 목록" }).getByRole("menuitem", { name: /^10 취소/ }).first().click();
  await expect(page.getByTestId("order-status")).toContainText(AMEND_CANCEL_NOTE);
  await expect(rows(page)).toHaveCount(0);
  await expect(bandOf(page)).toHaveCount(0);
  await expect.poll(() => count(kiwoom, "ka10075")).toBeGreaterThan(opensBefore);

  await cellAt(page, "buy", BASE - 100).dblclick();
  await expect.poll(() => count(kiwoom, "kt10000")).toBe(1);
});
