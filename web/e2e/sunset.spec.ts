import { BROKERS } from "../src/features/system-settings/brokers";
import { PUBLIC_SESSION, showDirectMeta } from "./fixtures/direct-app";
import { FakeGateway, showGatewayMeta } from "./fixtures/gateway";
import { cell, expect, fixedWait, test as base } from "./harness";

const KIS_TARGET = { broker: "kis", brokerAccount: "5011223344" } as const;
const SEEN_KEY = "tikk.sunset.appOnlyOrders";
const NOTICE = "이제 이 계좌의 주문은 데스크톱 앱에서 할 수 있습니다";
const FORBIDDEN = /키움|한투|한국투자|8005|8050|1904|점검|장애/;
const ALIAS = "앱주문계좌";

const test = base.extend<{ gateway: FakeGateway }>({
  gateway: async ({ context, scenario }, use) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    const gateway = await FakeGateway.start();
    gateway.accountTarget = KIS_TARGET;
    gateway.accountLabel = ALIAS;
    gateway.capabilities = BROKERS.kis.trading;
    await showGatewayMeta(context, gateway.url);
    await gateway.routeApi(context);
    await use(gateway);
    await gateway.close();
  },
});

async function openApp(page: import("@playwright/test").Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

test("앱 전용 계좌가 있는 첫 접속에 알림이 한 번 뜨고 확인하면 새로고침 뒤에도 뜨지 않는다", async ({ page, context, gateway }) => {
  void gateway;
  await showDirectMeta(context);
  await openApp(page);
  const notice = page.getByTestId("sunset-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(ALIAS);
  await expect(notice).toContainText(NOTICE);
  expect((await notice.innerText()).replace(ALIAS, "")).not.toMatch(FORBIDDEN);
  await page.getByRole("button", { name: "확인" }).click();
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), SEEN_KEY)).not.toBeNull();
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => gateway.calls("accounts").length).toBeGreaterThan(1);
  await expect(page.getByTestId("sunset-notice")).toHaveCount(0);
});

test("직결 표시가 없으면 앱 전용 계좌가 있어도 알림이 뜨지 않는다", async ({ page, gateway }) => {
  await openApp(page);
  await fixedWait(page, 1_500, "알림이 나타나지 않음을 보려면 나타날 시간을 줘야 한다");
  await expect(page.getByTestId("sunset-notice")).toHaveCount(0);
  expect(gateway.calls("accounts")).toHaveLength(0);
});
