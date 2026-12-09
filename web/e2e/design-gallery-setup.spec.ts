import type { BrowserContext, Page } from "@playwright/test";
import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import { showGatewayMeta } from "./fixtures/gateway";
import type { PublicSession } from "./fixtures/public-mode-data";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { GATEWAY_ORIGIN, SyntheticGateway } from "./fixtures/vault";
import { cell, expect, test } from "./harness";
import { accountMenuButton, openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: "20261109100000" });

const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000, nickname: "하늘", email: "sky@example.test" };
const NO_KEY: KiwoomLinkStatus = { ...CONNECTED_KIWOOM, keySource: "none", appKeyTail: null, state: "noKey", message: "", realtimeRegistered: null, symbolCount: null };
const DESKTOP_SIZE = { width: 1280, height: 800 };

const shot = (page: Page, name: string): Promise<Buffer> => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled", caret: "hide" });
const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const keyWizard = (page: Page) => page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
const vaultFrame = (page: Page) => page.frameLocator('iframe[title="증권사 키 금고"]');

async function installVault(context: BrowserContext): Promise<void> {
  await SyntheticGateway.install(context, APP_ORIGIN);
  await showGatewayMeta(context, `wss://${new URL(GATEWAY_ORIGIN).host}/v1/gateway`);
  await context.route(`${GATEWAY_ORIGIN}/v1/gateway-egress`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ips: ["203.0.113.24"], assignment: "register_all" }),
      headers: { "access-control-allow-origin": APP_ORIGIN, vary: "Origin" },
    }),
  );
}

async function stubDesktopShell(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke: () => new Promise(() => undefined) };
  });
}

async function captureSettingsTabs(page: Page, prefix: string): Promise<void> {
  const tabs = settingsDialog(page).getByRole("tab", { disabled: false });
  await expect(tabs.first()).toBeVisible();
  const count = await tabs.count();
  for (let index = 0; index < count; index += 1) {
    await tabs.nth(index).click();
    await expect(tabs.nth(index)).toHaveAttribute("aria-selected", "true");
    await shot(page, `${prefix}-${index + 1}`);
  }
}

for (const theme of ["editorial-dark", "editorial-light"] as const) {
  test(`s01 시스템 설정 연결됨 ${theme} @measure`, async ({ page }) => {
    await page.addInitScript((key) => localStorage.setItem("vally.theme", key), theme);
    await page.goto("/?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openSystemSettings(page);
    await captureSettingsTabs(page, `s01-${theme}`);
  });
}

test("s02 키 없음 설정 @measure", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = NO_KEY;
  await page.goto("/?symbol=005930");
  await expect(page.getByRole("region", { name: "시세 연결 안내" }).first()).toBeVisible();
  await shot(page, "s02-no-key");
  await openSystemSettings(page);
  await expect(settingsDialog(page)).toBeVisible();
  await shot(page, "s02-no-key-settings");
});

test("s03 공개 모드 계정 메뉴와 시스템 설정 @measure", async ({ page, context, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await installVault(context);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await accountMenuButton(page).click();
  await expect(page.getByRole("menu", { name: "계정 메뉴" })).toBeVisible();
  await shot(page, "s03-account-menu");
  await page.keyboard.press("Escape");
  await openSystemSettings(page);
  await captureSettingsTabs(page, "s03-public");
});

for (const broker of [{ id: "kiwoom", button: /^키움증권/ }, { id: "kis", button: /^한국투자증권/ }] as const) {
  test(`s04 키 등록 마법사와 금고 칸 ${broker.id} @measure`, async ({ page, context, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await installVault(context);
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openSystemSettings(page);
    await settingsDialog(page).getByRole("tab", { name: /^증권사 · 계좌/ }).click();
    await shot(page, `s04-${broker.id}-0-settings`);
    await settingsDialog(page).getByRole("button", { name: "키 등록 마법사 열기" }).click();
    const wizard = keyWizard(page);
    await wizard.getByRole("button", { name: broker.button }).click();
    await shot(page, `s04-${broker.id}-1-broker`);
    await wizard.getByRole("button", { name: "다음" }).click();
    await expect(wizard.getByRole("link", { name: /포털 열기/ })).toBeVisible();
    await shot(page, `s04-${broker.id}-2-ip`);
    if (broker.id === "kiwoom") await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
    await wizard.getByRole("button", { name: "다음" }).click();
    const frame = vaultFrame(page);
    await expect(frame.getByRole("textbox", { name: "앱키" })).toBeVisible();
    await shot(page, `s04-${broker.id}-3-vault`);
    await frame.getByRole("textbox", { name: "앱키" }).fill("SYNTH-GALLERY-APPKEY-01");
    await frame.getByLabel("시크릿").fill("SYNTH-GALLERY-SECRET-01");
    if (broker.id === "kis") {
      await frame.getByLabel("HTS ID").fill("synthhts01");
      await frame.getByLabel("계좌번호").fill("12345678-01");
    }
    await frame.getByRole("button", { name: "키 저장" }).click();
    await expect(wizard.getByRole("button", { name: "다음" })).toBeEnabled();
    await shot(page, `s04-${broker.id}-4-saved`);
  });
}

test("s05 휴대폰 폭 마법사 @measure", async ({ page, context, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await installVault(context);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await settingsDialog(page).getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  await settingsDialog(page).getByRole("button", { name: "키 등록 마법사 열기" }).click();
  const wizard = keyWizard(page);
  await wizard.getByRole("button", { name: /^키움증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
  await wizard.getByRole("button", { name: "다음" }).click();
  await expect(vaultFrame(page).getByRole("textbox", { name: "앱키" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "s05-phone-vault");
});

test.describe("데스크톱 앱", () => {
  test.use({ viewport: DESKTOP_SIZE });

  test("s06 데스크톱 로그인 @measure", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await stubDesktopShell(page);
    await page.goto("/");
    await shot(page, "s06-desktop-landing");
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "로그인" })).toBeVisible();
    await shot(page, "s06-desktop-login");
  });

  test("s07 데스크톱 증권사 설정과 마법사 @measure", async ({ page, context, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await stubDesktopShell(page);
    await installVault(context);
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openSystemSettings(page);
    await settingsDialog(page).getByRole("tab", { name: /^증권사 · 계좌/ }).click();
    await shot(page, "s07-desktop-settings");
    await settingsDialog(page).getByRole("button", { name: "키 등록 마법사 열기" }).click();
    await expect(keyWizard(page)).toBeVisible();
    await shot(page, "s07-desktop-wizard");
  });
});

test("s08 소개와 로그인 @measure", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/");
  await expect(page.getByTestId("landing")).toBeVisible();
  await shot(page, "s08-landing");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "로그인" })).toBeVisible();
  await shot(page, "s08-login");
});
