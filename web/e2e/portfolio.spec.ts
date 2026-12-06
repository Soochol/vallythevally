import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { BROKERS } from "../src/features/system-settings/brokers";
import { sendTo, showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { type SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { ACCOUNT, BROKER_BROWSER_ARGS, KEY_ONE, KEY_TWO } from "./fixtures/vault-engine";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, type Scenario } from "./harness";
import { openOrderWindow, pinQuote, SETTINGS, win } from "./order-window";
import { openSystemSettings } from "./system-menu";

test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

const ACCOUNT_TWO = "5000000207";
const KIS_ACCOUNT = "12345678-01";
const markSunsetSeen = (context: Parameters<typeof showDirectMeta>[0]) => context.addInitScript((ref) => localStorage.setItem("tikk.sunset.appOnlyOrders", JSON.stringify([ref])), `kis:${KIS_ACCOUNT}`);
const FORBIDDEN = /8005|8050|1904|점검|장애/;
const APP_ONLY = "이 계좌는 데스크톱 앱에서 볼 수 있습니다";
const TOKEN_LOST = JSON.stringify({ return_code: 3, return_msg: "인증에 실패했습니다[8005:Token이 유효하지 않습니다]" });

interface Held {
  readonly code: string;
  readonly quantity: number;
  readonly average: number;
  readonly price: number;
}

const HELD_BY_KEY: Readonly<Record<string, readonly Held[]>> = {
  [KEY_ONE.appKey]: [{ code: "005930", quantity: 10, average: 70_000, price: 71_000 }],
  [KEY_TWO.appKey]: [{ code: "005930", quantity: 30, average: 74_000, price: 71_000 }, { code: "000660", quantity: 5, average: 100_000, price: 120_000 }],
};

function balancePage(held: readonly Held[]): string {
  const evaluation = held.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const purchase = held.reduce((sum, item) => sum + item.quantity * item.average, 0);
  return JSON.stringify({
    tot_pur_amt: String(purchase),
    tot_evlt_amt: String(evaluation),
    tot_evlt_pl: String(evaluation - purchase),
    acnt_evlt_remn_indv_tot: held.map((item) => ({ stk_cd: `A${item.code}`, stk_nm: item.code === "005930" ? "삼성전자" : "SK하이닉스", evltv_prft: String((item.price - item.average) * item.quantity), prft_rt: "1.00", pur_pric: String(item.average), rmnd_qty: String(item.quantity), trde_able_qty: String(item.quantity), cur_prc: String(item.price), crd_tp: "00" })),
    return_code: 0,
    return_msg: "정상",
  });
}

type Answer = SyntheticKiwoom["apiAnswer"];
const answering = (kiwoom: SyntheticKiwoom, answer: Answer = () => undefined): void => {
  kiwoom.apiAnswer = (request) => answer(request) ?? (request.apiId === "kt00018" ? { body: balancePage(HELD_BY_KEY[request.appKey] ?? []) } : undefined);
};

const accounts = (page: Page) => page.getByTestId("portfolio-account");
const lineOf = (page: Page, alias: string) => accounts(page).filter({ hasText: alias });
const balanceReads = (kiwoom: SyntheticKiwoom, appKey: string): number => kiwoom.apiRequests.filter((request) => request.apiId === "kt00018" && request.appKey === appKey).length;

async function layoutWith(page: Page, scenario: Scenario, withOrderWindow: boolean): Promise<void> {
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "pf", link: null, kind: "portfolio" },
  ];
  scenario.documents.saveLayout({ ...saved, windows, placement: {}, revision: saved.revision + 1 });
  if (withOrderWindow) return openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
  pinQuote(scenario, "005930", 71_000);
  pinQuote(scenario, "000660", 120_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function openPortfolio(page: Page, scenario: Scenario, kiwoom: SyntheticKiwoom, options: { order?: boolean; keys?: boolean } = {}): Promise<void> {
  const keys = options.keys ?? true;
  if (keys) kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT, [KEY_TWO.appKey]: ACCOUNT_TWO };
  await layoutWith(page, scenario, options.order === true);
  if (keys) {
    await storeVaultKey(page, KEY_ONE);
    await storeVaultKey(page, KEY_TWO);
    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect.poll(() => kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0).length, { timeout: 45_000 }).toBe(2);
  }
  await activateWindow(page, "계좌 모아보기");
}

const withKisGateway = (gateway: { rejectNoKeys: boolean; accountTarget: { broker: "kiwoom" | "kis"; brokerAccount: string }; accountLabel: string; capabilities: typeof BROKERS.kis.trading }): void => {
  gateway.rejectNoKeys = false;
  gateway.accountTarget = { broker: "kis", brokerAccount: KIS_ACCOUNT };
  gateway.accountLabel = "한투 보조";
  gateway.capabilities = BROKERS.kis.trading;
};

async function screenWithoutNames(page: Page): Promise<string> {
  return page.getByTestId("portfolio-window").evaluate((root) => {
    const copy = root.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".pf-name").forEach((node) => node.remove());
    return copy.textContent ?? "";
  });
}

test("직결 계좌 둘과 게이트웨이 앱 전용 계좌 하나가 줄 셋으로 모이고 합계와 종목 합계가 맞는다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  await showDirectMeta(context);
  await markSunsetSeen(context);
  withKisGateway(orderGateway);
  answering(kiwoom);
  await openPortfolio(page, scenario, kiwoom);
  await expect(accounts(page)).toHaveCount(3);
  await expect(lineOf(page, "주계좌").getByTestId("portfolio-evaluation")).toHaveText("710,000원");
  await expect(lineOf(page, "보조계좌").getByTestId("portfolio-evaluation")).toHaveText("2,730,000원");
  await expect(lineOf(page, "주계좌").getByTestId("portfolio-connection")).toHaveText("연결됨");
  await expect(lineOf(page, "한투 보조").getByTestId("portfolio-app-only")).toHaveText(APP_ONLY);
  await expect(page.getByTestId("portfolio-total-evaluation")).toHaveText("3,440,000원");
  await expect(page.getByTestId("portfolio-total-deposit")).toHaveText("426,000원");
  await expect(page.getByTestId("portfolio-holding")).toHaveCount(2);
  await expect(page.locator('[data-testid="portfolio-holding"][data-code="005930"]')).toContainText("40");
  expect(orderGateway.calls("balance")).toEqual([]);
});

test("계좌 사건이 온 계좌만 다시 조회하고 사건이 없으면 조회가 늘지 않는다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  void orderGateway;
  await showDirectMeta(context);
  answering(kiwoom);
  await openPortfolio(page, scenario, kiwoom);
  await expect(accounts(page)).toHaveCount(2);
  await expect(lineOf(page, "보조계좌").getByTestId("portfolio-evaluation")).toHaveText("2,730,000원");
  const before = { one: balanceReads(kiwoom, KEY_ONE.appKey), two: balanceReads(kiwoom, KEY_TWO.appKey) };
  sendTo(kiwoom, KEY_ONE.appKey, JSON.stringify({ trnm: "REAL", data: [{ type: "00", item: "", values: { "9201": ACCOUNT, "9203": "0000777", "913": "접수", "915": "+0" } }] }));
  await expect.poll(() => balanceReads(kiwoom, KEY_ONE.appKey)).toBe(before.one + 1);
  expect(balanceReads(kiwoom, KEY_TWO.appKey)).toBe(before.two);
});

test("같은 종목을 가진 계좌가 둘이면 종목 줄은 하나이고 누르면 계좌를 고른 뒤 호가주문창이 그 계좌로 열린다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  void orderGateway;
  await showDirectMeta(context);
  answering(kiwoom);
  await openPortfolio(page, scenario, kiwoom, { order: true });
  await enableOrders(page);
  await activateWindow(page, "계좌 모아보기");
  await expect(page.locator('[data-testid="portfolio-holding"][data-code="005930"]')).toHaveCount(1);
  await page.locator('[data-testid="portfolio-holding"][data-code="005930"]').getByRole("button").click();
  const items = page.getByTestId("portfolio-pick-item");
  await expect(items).toHaveCount(2);
  await items.filter({ hasText: "보조계좌" }).click();
  await activateWindow(page, "호가주문");
  await expect(win(page)).toBeVisible();
  await expect(page.getByTestId("account-label")).toContainText("보조계좌");
});

test("앱 전용 계좌는 게이트웨이로 조회하지 않고 안내 줄로 보이며 오류 표시가 없다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  await showDirectMeta(context);
  await markSunsetSeen(context);
  withKisGateway(orderGateway);
  answering(kiwoom);
  await openPortfolio(page, scenario, kiwoom);
  const line = lineOf(page, "한투 보조");
  await expect(line.getByTestId("portfolio-app-only")).toHaveText(APP_ONLY);
  await expect(line.getByTestId("portfolio-connection")).toHaveCount(0);
  await expect(page.getByTestId("portfolio-window").getByRole("alert")).toHaveCount(0);
  await expect(lineOf(page, "주계좌").getByTestId("portfolio-connection")).toHaveText("연결됨");
  expect(orderGateway.seen.filter((entry) => entry.call.type !== "accounts" && entry.call.type !== "lease" && entry.call.type !== "detach")).toEqual([]);
});

test("토큰이 거절되면 그 계좌 줄은 다시 연결 필요로 바뀌고 마지막 값은 흐려진 채 남는다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  void orderGateway;
  await showDirectMeta(context);
  answering(kiwoom);
  await openPortfolio(page, scenario, kiwoom);
  await expect(lineOf(page, "주계좌").getByTestId("portfolio-evaluation")).toHaveText("710,000원");
  answering(kiwoom, (request) => (request.apiId === "kt00018" && request.appKey === KEY_ONE.appKey ? { status: 401, body: TOKEN_LOST } : undefined));
  sendTo(kiwoom, KEY_ONE.appKey, JSON.stringify({ trnm: "REAL", data: [{ type: "00", item: "", values: { "9201": ACCOUNT, "9203": "0000778", "913": "접수", "915": "+0" } }] }));
  const line = lineOf(page, "주계좌");
  await expect(line.getByTestId("portfolio-connection")).toHaveText("다시 연결 필요");
  await expect(line).toHaveAttribute("data-dim", "");
  await expect(line.getByTestId("portfolio-evaluation")).toHaveText("710,000원");
  await expect(lineOf(page, "보조계좌").getByTestId("portfolio-connection")).toHaveText("연결됨");
});

test("끊김·다시 연결 필요·앱 전용이 섞인 화면에도 증권사 코드나 점검·장애 표현이 없다", async ({ page, context, scenario, kiwoom, orderGateway }) => {
  await showDirectMeta(context);
  await markSunsetSeen(context);
  withKisGateway(orderGateway);
  answering(kiwoom);
  await openPortfolio(page, scenario, kiwoom);
  await expect(accounts(page)).toHaveCount(3);
  answering(kiwoom, (request) => (request.apiId === "kt00018" && request.appKey === KEY_ONE.appKey ? { status: 401, body: TOKEN_LOST } : undefined));
  sendTo(kiwoom, KEY_ONE.appKey, JSON.stringify({ trnm: "REAL", data: [{ type: "00", item: "", values: { "9201": ACCOUNT, "9203": "0000779", "913": "접수", "915": "+0" } }] }));
  await expect(lineOf(page, "주계좌").getByTestId("portfolio-connection")).toHaveText("다시 연결 필요");
  const text = await screenWithoutNames(page);
  expect(text).not.toMatch(FORBIDDEN);
  expect(text).not.toMatch(/키움|한투|한국투자/);
});

test("직결 meta가 없으면 창은 게이트웨이 계좌만으로 동작하고 직결 줄이 없다", async ({ page, scenario, kiwoom, orderGateway }) => {
  orderGateway.rejectNoKeys = false;
  answering(kiwoom);
  await openPortfolio(page, scenario, kiwoom, { keys: false });
  await expect(accounts(page)).toHaveCount(1);
  await expect(accounts(page).first()).toContainText("키움 합성");
  await expect(page.getByText("주계좌")).toHaveCount(0);
  expect(kiwoom.apiRequests).toEqual([]);
  expect(orderGateway.calls("balance").length).toBeGreaterThan(0);
});

async function enableOrders(page: Page): Promise<void> {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const tab = dialog.getByRole("tab", { name: /^증권사 · 계좌/ });
  await expect(tab.or(page.getByTestId("key-connect")).first()).toBeVisible();
  if ((await tab.count()) > 0 && (await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  const panel = page.getByTestId("gateway-orders");
  await expect(panel.locator("li").first()).toBeVisible();
  const tail = /\*\*\*\*-\*\*(\d\d)/.exec(await panel.locator("li").first().innerText())![1]!;
  await panel.getByRole("textbox").fill(tail);
  await panel.getByRole("button", { name: "주문 켜기" }).click();
  await expect(panel.getByTestId("gateway-orders-state")).toContainText("주문 사용 켜짐");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}
