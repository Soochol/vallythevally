import { SUNSET_TITLE } from "../src/features/sunset/copy";
import { APP_ORIGIN, KeyOwnerDesk, OrderAuditDesk, PUBLIC_SESSION, showDirectMeta, storeVaultKey } from "./fixtures/direct-app";
import { SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { ACCOUNT, KEY_ONE, userTail } from "./fixtures/vault-engine";
import { activateWindow, cell, expect, test as base } from "./harness";
import { BASE, cellAt, openOrderWindow, win } from "./order-window";

const KIS_KEY = { broker: "kis" as const, label: "한투 계좌", appKey: "SYNTH-KIS-LOCK-01", appSecret: "SYNTH-KIS-SECRET-01", accountNo: "50112233-44" };
const LOCK_TEXT = "이 계좌는 데스크톱 앱에서 주문할 수 있습니다";

const test = base.extend<{ kiwoom: SyntheticKiwoom; vaultGateway: SyntheticGateway; audits: OrderAuditDesk; owners: KeyOwnerDesk }>({
  kiwoom: async ({}, use) => {
    const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
    await use(kiwoom);
    await kiwoom.stop();
  },
  audits: async ({ context }, use) => {
    const desk = await OrderAuditDesk.install(context, VAULT_ORIGIN);
    await use(desk);
    await desk.stop();
  },
  owners: async ({ context }, use) => {
    await use(await KeyOwnerDesk.install(context));
  },
  vaultGateway: async ({ context, kiwoom, audits, owners }, use) => {
    void owners;
    const vault = await SyntheticGateway.install(context, APP_ORIGIN);
    vault.direct = true;
    vault.brokerEndpoints = { restUrl: kiwoom.restUrl, wsUrl: kiwoom.wsUrl, connectSources: kiwoom.connectSources, auditUrl: audits.url };
    await use(vault);
  },
});

test("직결이 켜져 있으면 한투 계좌는 호가를 보이되 안내 띠가 뜨고 게이트웨이 호출 없이 주문이 나가지 않는다", async ({ page, context, scenario, kiwoom, vaultGateway }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await showDirectMeta(context, vaultGateway);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
  await storeVaultKey(page, KEY_ONE);
  await storeVaultKey(page, KIS_KEY);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("alertdialog", { name: SUNSET_TITLE }).getByRole("button", { name: "확인" }).click();

  await activateWindow(page, "호가주문");
  await expect(win(page)).toBeVisible();
  await expect(win(page)).toContainText(`****-**${userTail(ACCOUNT)}`);
  await win(page).getByTestId("account-label").click();
  await page.getByTestId("account-option").filter({ hasText: "한투 계좌" }).click();

  await expect(page.getByTestId("order-lock-band")).toHaveText(LOCK_TEXT);
  await expect(win(page).getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
  await expect(win(page)).not.toHaveAttribute("data-writable", "");
  await expect(win(page).getByTestId("order-gate")).toHaveCount(0);
  await cellAt(page, "buy", BASE).dblclick();
  expect(kiwoom.apiRequests.filter((request) => request.apiId === "kt10000")).toHaveLength(0);
  expect(vaultGateway.gatewayRequests).toEqual([]);
});
