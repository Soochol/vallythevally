import type { BrowserContext, Page, Route } from "@playwright/test";
import type { SignedAccumulateRule } from "../src/api/generated/contract/SignedAccumulateRule";
import type { StoredDocument } from "../src/api/generated/contract/StoredDocument";
import { ACCOUNT_NUMBER, APP_ORIGIN, CODE, marketLayout, PUBLIC_SESSION, showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { OPEN_PAGE, OPEN_ROW } from "./fixtures/kiwoom-direct/synthetic";
import { VAULT_ORIGIN } from "./fixtures/vault";
import { KEY_ONE, KEY_TWO } from "./fixtures/vault-engine";
import { cell, expect } from "./harness";
import { expectNoHorizontalScroll, PHONE } from "./phone";
import { accountMenuButton, openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100000" });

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

async function openLogoutConfirm(page: Page) {
  await accountMenuButton(page).click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "로그아웃" }).click();
  const confirm = page.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
  await expect(confirm).toBeVisible();
  return confirm;
}

function accumulateDoc(id: string, expiresAtMs: number): StoredDocument {
  const signed: SignedAccumulateRule = {
    rule: {
      id,
      target: { broker: "kiwoom", brokerAccount: ACCOUNT_NUMBER },
      symbol: CODE,
      basis: { kind: "amount", won: 100_000 },
      cycle: { kind: "daily" },
      atMinute: 570,
      orderKind: "market",
      priceCapWon: null,
      expiresAtMs,
    },
    deviceKey: "D".repeat(43),
    signedAtMs: Date.parse("2026-11-09T09:00:00+09:00"),
    signature: "S".repeat(64),
  };
  return {
    kind: "accumulate_rules",
    id,
    version: 1,
    deleted: false,
    body: signed,
    updatedAtMs: Date.parse("2026-11-09T09:00:00+09:00"),
  };
}

test("키 유무에 따라 키 삭제 토글이 숨겨지거나 꺼짐으로 보이고, 꺼 둔 채 로그아웃 후 재로그인하면 키가 남아 다시 연결된다", async ({ page, context, scenario, kiwoom, owners }, testInfo) => {
  await showDirectMeta(context);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT_NUMBER };
  await routeSessionAccount(context, () => ({ status: 200, account: ACCOUNT_A }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const withoutKey = await openLogoutConfirm(page);
  await expect(withoutKey.getByRole("switch", { name: "이 기기에서 키도 지우기" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("logout-confirm-no-key.png") });
  await withoutKey.getByRole("button", { name: "취소" }).click();
  await page.keyboard.press("Escape");

  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => owners.of("claim").length).toBe(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);

  await openSystemSettings(page);
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await settings.getByRole("tab", { name: "계정" }).click();
  await settings.getByRole("button", { name: "로그아웃", exact: true }).click();
  const settingsConfirm = settings.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
  await expect(settingsConfirm).toBeVisible();
  await expect(settingsConfirm.getByRole("switch", { name: "이 기기에서 키도 지우기" })).toHaveAttribute("aria-checked", "false");
  await settingsConfirm.getByRole("button", { name: "취소" }).click();
  await settings.getByRole("button", { name: "닫기" }).click();

  const withKey = await openLogoutConfirm(page);
  const toggle = withKey.getByRole("switch", { name: "이 기기에서 키도 지우기" });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(withKey).toContainText("이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.");
  expect(await withKey.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath("logout-confirm-with-key.png") });

  await withKey.getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(page.getByTestId("landing")).toBeVisible();

  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => owners.of("claim").length).toBe(2);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(2);
  await expect.poll(() => kiwoom.liveSockets().length).toBe(1);
});

test("키 삭제 토글을 켜고 로그아웃하면 현재 계정 키만 지워지고 다른 계정 키와 서버 동기화 묶음은 남는다", async ({ page, context, scenario, gateway, kiwoom, owners }) => {
  await showDirectMeta(context);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT_NUMBER, [KEY_TWO.appKey]: "5000000200" };
  gateway.blob = {
    blob: { version: 1 },
    updatedAtMs: Date.parse("2026-11-09T09:30:00+09:00"),
  };
  let activeAccount: string | null = ACCOUNT_B;
  await routeSessionAccount(context, () => ({ status: activeAccount === null ? 401 : 200, account: activeAccount }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_TWO);

  activeAccount = ACCOUNT_A;
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => owners.of("claim").length).toBe(1);
  await expect.poll(() => kiwoom.tokenRequests.filter((req) => req.appKey === KEY_ONE.appKey).length).toBe(1);

  const confirm = await openLogoutConfirm(page);
  const toggle = confirm.getByRole("switch", { name: "이 기기에서 키도 지우기" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(confirm).toContainText("다른 계정 키와 서버 동기화 묶음은 남습니다.");

  await confirm.getByRole("button", { name: "키 지우고 로그아웃", exact: true }).click();
  await expect(page.getByTestId("landing")).toBeVisible();
  expect(gateway.blob).not.toBeNull();
  expect(gateway.blobRequests.filter((req) => req.method === "DELETE")).toHaveLength(0);

  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  const settingsA = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const tabA = settingsA.getByRole("tab", { name: /^증권사 · 계좌/ });
  if ((await tabA.getAttribute("aria-selected")) !== "true") await tabA.click();
  await expect(page.getByTestId("direct-key-row")).toHaveCount(0);
  await expect(settingsA.getByRole("button", { name: "계좌 연결" })).toBeVisible();
  await settingsA.getByRole("button", { name: "닫기" }).click();

  const logoutA = await openLogoutConfirm(page);
  await expect(logoutA.getByRole("switch", { name: "이 기기에서 키도 지우기" })).toHaveCount(0);
  await logoutA.getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(page.getByTestId("landing")).toBeVisible();

  activeAccount = ACCOUNT_B;
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => kiwoom.tokenRequests.filter((req) => req.appKey === KEY_TWO.appKey).length).toBe(1);
  await openSystemSettings(page);
  const settingsB = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const tabB = settingsB.getByRole("tab", { name: /^증권사 · 계좌/ });
  if ((await tabB.getAttribute("aria-selected")) !== "true") await tabB.click();
  await expect(page.getByTestId("direct-key-row")).toHaveCount(1);
  expect(gateway.blob).not.toBeNull();
});

test("키 삭제가 실패하면 로그아웃하지 않고 로그인 상태를 유지하며 실패 사유를 알린다", async ({ page, context, scenario, kiwoom, owners }) => {
  await showDirectMeta(context);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT_NUMBER };
  let failVaultSession = false;
  await routeSessionAccount(context, (origin) => {
    if (origin === VAULT_ORIGIN && failVaultSession) return { status: 503, account: null };
    return { status: 200, account: ACCOUNT_A };
  });
  let logoutPosts = 0;
  await context.route(`${APP_ORIGIN}/v1/session/logout`, (route) => {
    logoutPosts += 1;
    return route.fallback();
  });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => owners.of("claim").length).toBe(1);

  const confirm = await openLogoutConfirm(page);
  await confirm.getByRole("switch", { name: "이 기기에서 키도 지우기" }).click();
  failVaultSession = true;
  await confirm.getByRole("button", { name: "키 지우고 로그아웃", exact: true }).click();

  const alert = confirm.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("로그인 상태를 확인하지 못해 이 기기의 키를 지우지 못했습니다.");
  await expect(page.getByTestId("landing")).toHaveCount(0);
  expect(logoutPosts).toBe(0);
});

test("미체결 주문이 있으면 건수와 유지 안내를 보이고 0건이면 숨기며 조회 실패 시 확인 불가 안내를 보인다", async ({ page, context, scenario, kiwoom, owners }) => {
  await showDirectMeta(context);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT_NUMBER };
  let mode: "open" | "empty" | "fail" = "open";
  kiwoom.apiAnswer = (request) => {
    if (request.apiId !== "ka10075") return undefined;
    if (mode === "open") return { body: OPEN_PAGE([OPEN_ROW("0000555", 10, 10), OPEN_ROW("0000556", 5, 5)]) };
    if (mode === "empty") return { body: OPEN_PAGE([]) };
    return { status: 503, body: JSON.stringify({ return_code: 1, return_msg: "일시 오류" }) };
  };
  await routeSessionAccount(context, () => ({ status: 200, account: ACCOUNT_A }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => owners.of("claim").length).toBe(1);
  await expect.poll(() => kiwoom.apiRequests.some((req) => req.apiId === "ka00001")).toBe(true);

  const openConfirm = await openLogoutConfirm(page);
  await expect(openConfirm).toContainText("미체결 주문 2건이 있습니다. 로그아웃해도 주문은 취소되지 않습니다.");
  await openConfirm.getByRole("button", { name: "취소" }).click();
  await page.keyboard.press("Escape");

  mode = "empty";
  const emptyConfirm = await openLogoutConfirm(page);
  await expect(emptyConfirm.getByText(/미체결 주문을 확인하는 중/)).toHaveCount(0);
  await expect(emptyConfirm).not.toContainText("미체결");
  await emptyConfirm.getByRole("button", { name: "취소" }).click();
  await page.keyboard.press("Escape");

  mode = "fail";
  const failConfirm = await openLogoutConfirm(page);
  await expect(failConfirm).toContainText("미체결 주문을 확인하지 못했습니다. 로그아웃해도 이미 낸 주문은 취소되지 않습니다.");
  await expect(failConfirm).not.toContainText("0건");
});

test("데스크톱 앱에서 유효한 모으기 규칙이 있으면 중단 안내를 보이고 규칙이 없으면 숨긴다", async ({ page, context, scenario }) => {
  await showDirectMeta(context);
  await page.addInitScript(() => {
    (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {};
  });
  let rules: StoredDocument[] = [accumulateDoc("rule-live-1", Date.parse("2026-12-31T00:00:00+09:00"))];
  scenario.on((url) => url.pathname === "/v1/documents/accumulate_rules", () => ({ status: 200, body: rules }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const activeConfirm = await openLogoutConfirm(page);
  await expect(activeConfirm).toContainText("로그아웃 동안 모으기가 실행되지 않습니다.");
  await activeConfirm.getByRole("button", { name: "취소" }).click();
  await page.keyboard.press("Escape");

  rules = [];
  const emptyConfirm = await openLogoutConfirm(page);
  await expect.poll(() => emptyConfirm.textContent()).not.toContain("로그아웃 동안 모으기가 실행되지 않습니다.");
});

test.describe("휴대폰 폭", () => {
  test.use(PHONE);

  test("휴대폰 로그아웃 확인에서 토글과 안내가 넘치지 않고 터치 대상이 44px 이상이다", async ({ page, context, scenario, kiwoom, owners }, testInfo) => {
    await showDirectMeta(context);
    kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT_NUMBER };
    kiwoom.apiAnswer = (request) => (request.apiId === "ka10075" ? { body: OPEN_PAGE([OPEN_ROW("0000555", 10, 10)]) } : undefined);
    await routeSessionAccount(context, () => ({ status: 200, account: ACCOUNT_A }));
    marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });

    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    await storeVaultKey(page, KEY_ONE);
    await page.reload();
    await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
    await expect.poll(() => owners.of("claim").length).toBe(1);
    await expect.poll(() => kiwoom.apiRequests.some((req) => req.apiId === "ka00001")).toBe(true);

    await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='me']").click();
    const mePane = page.locator("[data-phone-pane='me']");
    await expect(mePane).toBeVisible();
    await mePane.getByRole("button", { name: "로그아웃", exact: true }).click();

    const confirm = mePane.getByRole("alertdialog", { name: "이 기기에서 로그아웃할까요?" });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("미체결 주문 1건이 있습니다. 로그아웃해도 주문은 취소되지 않습니다.");
    const toggle = confirm.getByRole("switch", { name: "이 기기에서 키도 지우기" });
    await expect(toggle).toBeVisible();

    const toggleBox = (await toggle.boundingBox())!;
    const cancelBox = (await confirm.getByRole("button", { name: "취소" }).boundingBox())!;
    const logoutBox = (await confirm.getByRole("button", { name: "로그아웃", exact: true }).boundingBox())!;
    expect(toggleBox.height).toBeGreaterThanOrEqual(44);
    expect(cancelBox.height).toBeGreaterThanOrEqual(44);
    expect(logoutBox.height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: testInfo.outputPath("logout-confirm-mobile.png") });
  });
});
