import type { BrowserContext } from "@playwright/test";
import { SUNSET_TITLE } from "../src/features/sunset/copy";
import { APP_ORIGIN, KeyOwnerDesk, OrderAuditDesk, PUBLIC_SESSION, seedVaultKeys, showDirectMeta } from "./fixtures/direct-app";
import { SyntheticKisBridge } from "./fixtures/kis-bridge";
import { SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { userTail } from "./fixtures/vault-engine";
import { activateWindow, expect, test as base } from "./harness";
import { BASE, cellAt, openOrderWindow, orderConnected, status, win } from "./order-window";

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
});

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

test("앱 안에서는 한투 키만 있어도 잠금 띠와 웹 안내창 없이 주문창이 열리고 합성 한투 다리로 조회·주문이 origin=app으로 나간다", async ({
  page,
  context,
  scenario,
  kisBridge,
  vaultGateway,
  audits,
  owners,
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

  await seedVaultKeys(page, [{ broker: "kis", ...KIS_KEY }]);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);

  await expect.poll(() => kisBridge.restRequests.some((req) => req.path === "/oauth2/tokenP")).toBe(true);
  await expect.poll(() => kisBridge.sockets.some((sock) => sock.received.length > 0)).toBe(true);
  await expect(page.getByRole("alertdialog", { name: SUNSET_TITLE })).toHaveCount(0);

  await activateWindow(page, "호가주문");
  await orderConnected(page);
  await expect(page.getByTestId("order-lock-band")).toHaveCount(0);
  await expect(page.getByTestId("account-label")).toContainText(`****-**${userTail(KIS_ACCOUNT)}`);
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
  expect(vaultGateway.gatewayRequests).toEqual([]);
});

