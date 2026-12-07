import type { BrowserContext, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { SUNSET_TITLE } from "../src/features/sunset/copy";
import { APP_ORIGIN, KeyOwnerDesk, OrderAuditDesk, PUBLIC_SESSION, showDirectMeta } from "./fixtures/direct-app";
import { FakeGateway, showGatewayMeta } from "./fixtures/gateway";
import { SyntheticKisBridge } from "./fixtures/kis-bridge";
import { SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { BROKER_BROWSER_ARGS, mountVault, vault } from "./fixtures/vault-engine";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, test as base, type Scenario } from "./harness";
import { BASE, cellAt, openOrderWindow, pinQuote, SETTINGS, status, win } from "./order-window";
import { openSystemSettings } from "./system-menu";

const KIS_ACCOUNT = "50112233-01";
const KIS_KEY = {
  label: "한투 계좌",
  appKey: "SYNTH-KIS-APPKEY-01",
  appSecret: "SYNTH-KIS-SECRET-01",
  accountNo: KIS_ACCOUNT,
  htsId: "synthuser01",
};

const test = base.extend<{
  kisBridge: SyntheticKisBridge;
  vaultGateway: SyntheticGateway;
  audits: OrderAuditDesk;
  owners: KeyOwnerDesk;
  orderGateway: FakeGateway;
}>({
  kisBridge: async ({ context }, use) => {
    const bridge = await SyntheticKisBridge.start(VAULT_ORIGIN);
    await context.route(`http://127.0.0.1:${bridge.port}/**`, (route) => route.continue());
    await use(bridge);
    await bridge.stop();
  },
  audits: async ({ context }, use) => {
    const desk = await OrderAuditDesk.install(context, VAULT_ORIGIN);
    await use(desk);
    await desk.stop();
  },
  owners: async ({ context, audits }, use) => {
    const desk = await KeyOwnerDesk.install(context);
    desk.orderVersion = () => audits.version;
    await use(desk);
  },
  vaultGateway: async ({ context, audits, owners }, use) => {
    void owners;
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.direct = true;
    gateway.brokerEndpoints = {
      restUrl: "https://rest.synthetic.invalid",
      wsUrl: "wss://ws.synthetic.invalid",
      connectSources: "https://rest.synthetic.invalid wss://ws.synthetic.invalid",
      auditUrl: audits.url,
    };
    await use(gateway);
  },
  orderGateway: async ({ context }, use) => {
    const fake = await FakeGateway.start();
    fake.rejectNoKeys = true;
    await showGatewayMeta(context, fake.url);
    await use(fake);
    await fake.close();
  },
});

test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

async function installDesktopShell(context: BrowserContext, bridge: SyntheticKisBridge): Promise<void> {
  await context.addInitScript(
    ({ port, ticket }) => {
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        value: {
          invoke: async (command: string) => {
            if (command === "shell_info") {
              return { version: "0.1.0", kisBridgePort: port, kisBridgeTicket: ticket };
            }
            throw new Error(`unexpected command: ${command}`);
          },
        },
        configurable: true,
        writable: true,
      });
    },
    { port: bridge.port, ticket: bridge.ticket },
  );
}

async function storeKisKey(page: Page): Promise<void> {
  await mountVault(page);
  const frame = vault(page);
  await frame.getByLabel("증권사").selectOption("kis");
  await frame.getByRole("textbox", { name: "키 이름" }).fill(KIS_KEY.label);
  await frame.getByRole("textbox", { name: "앱키" }).fill(KIS_KEY.appKey);
  await frame.getByLabel("시크릿").fill(KIS_KEY.appSecret);
  await frame.getByRole("textbox", { name: "계좌번호" }).fill(KIS_KEY.accountNo);
  await frame.getByRole("textbox", { name: "HTS ID" }).fill(KIS_KEY.htsId);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText(`한국투자 · ${KIS_KEY.label}`)).toBeVisible();
  await page.evaluate(() => document.querySelector('iframe[title="엔진 시험 금고"]')?.remove());
}

async function enableOrders(page: Page, tail: string): Promise<void> {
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

function portfolioLayout(scenario: Scenario): void {
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "pf", link: null, kind: "portfolio" },
  ];
  scenario.documents.saveLayout({ ...saved, windows, placement: {}, revision: saved.revision + 1 });
  pinQuote(scenario, "005930", 71_000);
}

test("앱 안에서는 한투 키만 있어도 잠금 띠와 웹 안내창 없이 주문창이 열리고 합성 한투 다리로 조회·주문이 origin=app으로 나간다", async ({
  page,
  context,
  scenario,
  kisBridge,
  vaultGateway,
  audits,
  owners,
  orderGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await installDesktopShell(context, kisBridge);
  await showDirectMeta(context, vaultGateway);

  let intentsWhenOrdered = -1;
  let marksWhenOrdered = -1;
  kisBridge.restAnswer = (record) => {
    if (record.path !== "/uapi/domestic-stock/v1/trading/order-cash") return undefined;
    intentsWhenOrdered = audits.of("intent").length;
    marksWhenOrdered = audits.of("send-started").length;
    return undefined;
  };

  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
  await storeKisKey(page);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect.poll(() => kisBridge.restRequests.some((req) => req.path === "/oauth2/tokenP")).toBe(true);
  await expect.poll(() => kisBridge.sockets.some((sock) => sock.received.length > 0)).toBe(true);
  await expect(page.getByRole("alertdialog", { name: SUNSET_TITLE })).toHaveCount(0);

  await enableOrders(page, KIS_ACCOUNT.slice(-2));
  await activateWindow(page, "호가주문");
  await expect(win(page)).toBeVisible();
  await expect(page.getByTestId("order-lock-band")).toHaveCount(0);
  await expect(win(page)).toContainText("****-**01");
  await expect(win(page)).toHaveAttribute("data-writable", "");

  await expect
    .poll(() => [...new Set(kisBridge.restRequests.map((req) => req.path))])
    .toEqual(
      expect.arrayContaining([
        "/uapi/domestic-stock/v1/trading/inquire-balance",
        "/uapi/domestic-stock/v1/trading/inquire-psbl-rvsecncl",
        "/uapi/domestic-stock/v1/trading/inquire-psbl-order",
      ]),
    );

  await cellAt(page, "buy", BASE).dblclick();
  await expect(status(page)).toContainText("접수 · 매수 10 · 70,000원");

  const orderCalls = kisBridge.restRequests.filter((req) => req.path === "/uapi/domestic-stock/v1/trading/order-cash");
  expect(orderCalls).toHaveLength(1);
  expect(orderCalls[0]?.ticket).toBe(kisBridge.ticket);
  expect(orderCalls[0]?.trId).toMatch(/^TTTC/);
  expect(intentsWhenOrdered).toBe(1);
  expect(marksWhenOrdered).toBe(1);

  await expect.poll(() => audits.of("result").length).toBe(1);
  expect((audits.of("intent")[0]?.body as { origin?: string }).origin).toBe("app");
  expect(owners.of("claim").some((call) => call.body.place === "app")).toBe(true);
  expect(orderGateway.seen).toEqual([]);
  expect(orderGateway.issued).toEqual([]);
  expect(vaultGateway.gatewayRequests).toEqual([]);
});

test("앱 안 계좌 모아보기에서는 한투 계좌의 잔고·예수금·보유 종목을 합성 다리로 읽고 앱 전용 안내를 띄우지 않는다", async ({
  page,
  context,
  scenario,
  kisBridge,
  vaultGateway,
}) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await installDesktopShell(context, kisBridge);
  await showDirectMeta(context, vaultGateway);
  portfolioLayout(scenario);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeKisKey(page);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect(page.getByRole("alertdialog", { name: SUNSET_TITLE })).toHaveCount(0);
  await activateWindow(page, "계좌 모아보기");
  const accountRow = page.getByTestId("portfolio-account").filter({ hasText: KIS_KEY.label });
  await expect(accountRow).toHaveCount(1);
  await expect(accountRow.getByTestId("portfolio-app-only")).toHaveCount(0);
  await expect(accountRow.getByTestId("portfolio-evaluation")).toHaveText("710,000원");
  await expect(page.getByTestId("portfolio-total-deposit")).toHaveText("10,000,000원");
  await expect(page.locator('[data-testid="portfolio-holding"][data-code="005930"]')).toContainText("10");
});
