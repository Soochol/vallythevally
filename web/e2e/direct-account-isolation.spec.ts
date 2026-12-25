import type { BrowserContext, Page, Route } from "@playwright/test";
import { APP_ORIGIN, CODE, marketLayout, PUBLIC_SESSION, seedVaultKeys, showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { ScreenAccountGuard } from "./fixtures/screen-account";
import { VAULT_ORIGIN } from "./fixtures/vault";
import { ENGINE_VERSION, KEY_ONE, mountVault, post, typed } from "./fixtures/vault-engine";
import { cell, expect, expectSaved, fixedWait, openShellAlert, shellAlert } from "./harness";
import { accountMenuButton, newAccountButton, openSystemSettings } from "./system-menu";

const ACCOUNT_A = "AAAAAAAAAAAAAAAAAAAAAA";
const ACCOUNT_B = "BBBBBBBBBBBBBBBBBBBBBB";

async function routeSessionAccount(
  context: BrowserContext,
  current: (origin: string | undefined) => { readonly status: number; readonly account: string | null },
): Promise<void> {
  await context.route(`${APP_ORIGIN}/v1/session`, (route: Route) => {
    const origin = route.request().headers().origin;
    const cors: Record<string, string> = origin === VAULT_ORIGIN ? { "access-control-allow-origin": VAULT_ORIGIN, "access-control-allow-credentials": "true", vary: "Origin" } : {};
    const decision = current(origin);
    if (decision.account === null) {
      return route.fulfill({
        status: decision.status,
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify({ error: { code: "signed_out", message: "로그인이 필요합니다", reason: null, retryAt: null, manualActionRequired: false } }),
      });
    }
    return route.fulfill({
      status: decision.status,
      contentType: "application/json",
      headers: cors,
      body: JSON.stringify({ account: decision.account, provider: "google", createdAt: PUBLIC_SESSION.createdAt, deviceKeyBound: true }),
    });
  });
}

async function logoutViaMenu(page: Page): Promise<void> {
  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "로그아웃" }).click();
  const confirm = page.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "로그아웃" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expect(page.getByRole("button", { name: "로그인", exact: true })).toBeVisible();
}

test("계정 A가 저장한 키는 로그아웃 뒤 로그인한 계정 B에서 보이지 않고 요청도 없으며, A로 돌아오면 다시 연결된다", async ({ page, context, scenario, kiwoom, owners, audits }, testInfo) => {
  await showDirectMeta(context);
  let activeAccount: string | null = ACCOUNT_A;
  await routeSessionAccount(context, () => ({ status: activeAccount === null ? 401 : 200, account: activeAccount }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect.poll(() => owners.of("claim").length).toBe(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);

  await logoutViaMenu(page);
  activeAccount = null;

  activeAccount = ACCOUNT_B;
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await fixedWait(page, 600, "계정 B 로그인 뒤 A의 키로 토큰·소켓·키 주인·주문 요청이 나가지 않음을 확인하려면 잠시 지켜봐야 한다");

  expect(owners.of("claim").length).toBe(1);
  expect(kiwoom.tokenRequests.length).toBe(1);
  expect(kiwoom.liveSockets().length).toBe(0);
  expect(audits.of("intent").length).toBe(0);

  await openSystemSettings(page);
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settings).toBeVisible();
  const tab = settings.getByRole("tab", { name: /^증권사 · 계좌/ });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await expect(page.getByTestId("direct-key-row")).toHaveCount(0);
  await expect(newAccountButton(settings)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("account-b-broker-settings.png") });
  await settings.getByRole("button", { name: "닫기" }).click();

  await logoutViaMenu(page);
  activeAccount = ACCOUNT_A;
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect.poll(() => owners.of("claim").length).toBe(2);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(2);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);
  await openSystemSettings(page);
  const tabAfter = page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("tab", { name: /^증권사 · 계좌/ });
  if ((await tabAfter.getAttribute("aria-selected")) !== "true") await tabAfter.click();
  await expect(page.getByTestId("direct-key-row")).toHaveCount(1);
  await expect(page.getByTestId("direct-key-state")).toHaveText("연결됨");
});

test("옛 비격리 금고 키는 첫 로그인 계정 A로 옮겨지고 계정 B에는 보이지 않으며 A로 돌아오면 그대로 연결된다", async ({ page, context, scenario, kiwoom, owners, audits }) => {
  await showDirectMeta(context);
  let activeAccount: string | null = ACCOUNT_A;
  await routeSessionAccount(context, () => ({ status: activeAccount === null ? 401 : 200, account: activeAccount }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

  await seedVaultKeys(page, [KEY_ONE]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect.poll(() => owners.of("claim").length).toBe(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);

  await logoutViaMenu(page);
  activeAccount = ACCOUNT_B;
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await fixedWait(page, 600, "마이그레이션 뒤 계정 B에서 A의 키로 요청이 나가지 않음을 확인하려면 잠시 지켜봐야 한다");

  expect(owners.of("claim").length).toBe(1);
  expect(kiwoom.tokenRequests.length).toBe(1);
  expect(kiwoom.liveSockets().length).toBe(0);
  expect(audits.of("intent").length).toBe(0);

  await logoutViaMenu(page);
  activeAccount = ACCOUNT_A;
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect.poll(() => owners.of("claim").length).toBe(2);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(2);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);
});

test("금고의 /v1/session 조회가 실패하면 키를 노출·사용·마이그레이션하지 않고 세션 복구 뒤 정상 연결된다", async ({ page, context, scenario, kiwoom, owners }) => {
  await showDirectMeta(context);
  let failVaultSession = true;
  await routeSessionAccount(context, (origin) => {
    if (origin === VAULT_ORIGIN && failVaultSession) return { status: 503, account: null };
    return { status: 200, account: ACCOUNT_A };
  });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

  await seedVaultKeys(page, [KEY_ONE]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await fixedWait(page, 600, "금고 세션 조회 실패 시 토큰·소켓·키 주인 요청이 0건인지 확인하려면 잠시 지켜봐야 한다");

  expect(owners.of("claim").length).toBe(0);
  expect(kiwoom.tokenRequests.length).toBe(0);
  expect(kiwoom.liveSockets().length).toBe(0);

  await mountVault(page);
  await post(page, { type: "engine_hello", id: 91, version: ENGINE_VERSION });
  await expect.poll(async () => (await typed(page, "engine_unavailable")).map((reply) => reply.reason)).toEqual(["session_unavailable"]);

  failVaultSession = false;
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect.poll(() => owners.of("claim").length).toBe(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);
});

test("다른 탭에서 계정이 바뀐 뒤 키를 쓰지 않기로 바꾸면 새 계정의 키 소유 기록은 그대로이고 탭이 다시 열려 알린다", async ({ page, context, scenario, kiwoom, owners }) => {
  await showDirectMeta(context);
  let activeAccount = ACCOUNT_A;
  scenario.publicMode.enable({ ...PUBLIC_SESSION, account: activeAccount });
  await routeSessionAccount(context, () => ({ status: 200, account: activeAccount }));
  const guard = await ScreenAccountGuard.install(context, scenario);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);
  await openSystemSettings(page);
  const keySwitch = page.getByRole("switch", { name: `${KEY_ONE.label} 이 기기에서 쓰기` });
  await expect(keySwitch).toBeVisible();
  await expectSaved(page);
  const before = owners.calls.length;

  activeAccount = ACCOUNT_B;
  scenario.publicMode.enable({ ...PUBLIC_SESSION, account: activeAccount });
  await keySwitch.click();
  await expect.poll(() => guard.refusedPaths()).toContain("/v1/key-owners/release");

  await expect(shellAlert(page).filter({ hasText: "계정 바뀜" })).toBeVisible();
  await expect(await openShellAlert(page)).toContainText("다른 계정으로 로그인했습니다");
  expect(owners.calls).toHaveLength(before);
  expect(guard.acceptedFromOtherScreens()).toEqual([]);
});
