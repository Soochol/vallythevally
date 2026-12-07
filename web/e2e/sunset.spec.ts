import { BROKER_BROWSER_ARGS, showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { cell, expect, fixedWait } from "./harness";

test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

const SEEN_KEY = "tikk.sunset.appOnlyOrders";
const NOTICE = "이제 이 계좌의 주문은 데스크톱 앱에서 할 수 있습니다";
const FORBIDDEN = /키움|한투|한국투자|8005|8050|1904|점검|장애/;
const ALIAS = "앱주문계좌";
const KIS_KEY = { broker: "kis" as const, label: ALIAS, appKey: "SYNTH-KIS-SUNSET-01", appSecret: "SYNTH-KIS-SECRET-01", accountNo: "5011223344" };

async function openApp(page: import("@playwright/test").Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

test("앱 전용 계좌가 있는 첫 접속에 알림이 한 번 뜨고 확인하면 새로고침 뒤에도 뜨지 않는다", async ({ page, context, orderGateway }) => {
  await showDirectMeta(context);
  await openApp(page);
  await storeVaultKey(page, KIS_KEY);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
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
  await fixedWait(page, 1_000, "재접속 뒤 금고 키가 다시 올라와도 이미 본 알림이 뜨지 않음을 확인한다");
  await expect(page.getByTestId("sunset-notice")).toHaveCount(0);
  expect(orderGateway.seen).toEqual([]);
  expect(orderGateway.issued).toEqual([]);
});

test("직결 표시가 없으면 앱 전용 계좌가 있어도 알림이 뜨지 않는다", async ({ page, orderGateway }) => {
  await openApp(page);
  await storeVaultKey(page, KIS_KEY);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await fixedWait(page, 1_500, "알림이 나타나지 않음을 보려면 나타날 시간을 줘야 한다");
  await expect(page.getByTestId("sunset-notice")).toHaveCount(0);
  expect(orderGateway.calls("accounts")).toHaveLength(0);
});
