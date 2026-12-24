import type { BrowserContext, Page } from "@playwright/test";
import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import { toBase64url } from "../src/vault/bytes";
import { sealKeys } from "../src/vault/sync";
import { KeyOwnerDesk, showDirectMeta } from "./fixtures/direct-app";
import type { PublicSession } from "./fixtures/public-mode-data";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { clickVaultButton, SyntheticGateway, waitVaultFrame } from "./fixtures/vault";
import { cell, expect, test, type Scenario } from "./harness";
import { openPhoneMoreItem, PHONE } from "./phone";
import { accountMenuButton, newAccountButton, openKeyStartFromMenu, openSystemSettings } from "./system-menu";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: "20261109100000" });

const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000, nickname: "하늘", email: "sky@example.test" };
const NO_KEY: KiwoomLinkStatus = { ...CONNECTED_KIWOOM, keySource: "none", appKeyTail: null, state: "noKey", message: "", realtimeRegistered: null, symbolCount: null };
const SYNC_ACCOUNT = toBase64url(new Uint8Array(16).fill(1));
const DESKTOP_SIZE = { width: 1280, height: 800 };

const shot = (page: Page, name: string): Promise<Buffer> => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled", caret: "hide" });
const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });

async function installVault(context: BrowserContext, scenario: Scenario): Promise<SyntheticGateway> {
  scenario.on("/v1/orders/ledger", () => ({ status: 200, body: { version: 1, open: [], claimed: [], results: [] } }));
  await KeyOwnerDesk.install(context);
  const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
  await showDirectMeta(context, gateway);
  return gateway;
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
    await page.goto("/chart?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openSystemSettings(page);
    await captureSettingsTabs(page, `s01-${theme}`);
  });
}

test("s02 키 없음 설정 @measure", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = NO_KEY;
  await page.goto("/chart?symbol=005930");
  await expect(page.getByRole("region", { name: "시세 연결 안내" }).first()).toBeVisible();
  await shot(page, "s02-no-key");
  await openSystemSettings(page);
  await expect(settingsDialog(page)).toBeVisible();
  await shot(page, "s02-no-key-settings");
});

test("s03 공개 모드 계정 메뉴와 시스템 설정 @measure", async ({ page, context, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await installVault(context, scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await accountMenuButton(page).click();
  await expect(page.getByRole("menu", { name: "계정 메뉴" })).toBeVisible();
  await shot(page, "s03-account-menu");
  await page.keyboard.press("Escape");
  await openSystemSettings(page);
  await captureSettingsTabs(page, "s03-public");
});

for (const broker of [
  { id: "kiwoom", name: /^키움증권/, save: "키움 키 저장" },
  { id: "kis", name: /^한국투자증권/, save: "한국투자 키 저장" },
] as const) {
  test(`s04 증권사 · 계좌에서 계좌 연결 ${broker.id} @measure`, async ({ page, context, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await installVault(context, scenario);
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const settings = await openKeyStartFromMenu(page);
    await expect(newAccountButton(settings, broker.name)).toBeVisible();
    await shot(page, `s04-${broker.id}-0-settings`);
    await newAccountButton(settings, broker.name).click();
    const frame = await waitVaultFrame(settings, "add");
    await expect(frame.getByRole("textbox", { name: "앱키" })).toBeVisible();
    await shot(page, `s04-${broker.id}-1-add`);
    await frame.getByRole("textbox", { name: "앱키" }).fill("SYNTH-GALLERY-APPKEY-01");
    await frame.getByLabel("시크릿").fill("SYNTH-GALLERY-SECRET-01");
    if (broker.id === "kis") {
      await frame.getByLabel("HTS ID").fill("synthhts01");
      await frame.getByLabel("계좌번호").fill("12345678-01");
    }
    await clickVaultButton(settings, "add", broker.save);
    await expect(page.getByTestId("direct-key-row")).toHaveCount(1);
    await shot(page, `s04-${broker.id}-2-saved`);
  });
}

test("s05 저장해 둔 키 불러오기 @measure", async ({ page, context, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const gateway = await installVault(context, scenario);
  gateway.blob = {
    blob: await sealKeys([{ broker: "kiwoom", label: "주계좌", appKey: "SYNTH-GALLERY-APPKEY-01", appSecret: "SYNTH-GALLERY-SECRET-01" }], "합성-갤러리-비밀번호-구름", SYNC_ACCOUNT, 1),
    updatedAtMs: Date.parse("2026-11-08T09:00:00+09:00"),
  };
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const settings = await openKeyStartFromMenu(page);
  await expect(settings.getByTestId("saved-keys")).toBeVisible();
  await shot(page, "s05-saved-keys");
  await settings.getByRole("button", { name: "불러오기" }).click();
  await waitVaultFrame(settings, "sync");
  await shot(page, "s05-restore");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "s05-phone-restore");
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("s05 휴대폰 폭 증권사 · 계좌 @measure", async ({ page, context, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await installVault(context, scenario);
    await page.goto("/chart");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await openPhoneMoreItem(page, "증권사 · 계좌");
    await expect(newAccountButton(settingsDialog(page))).toBeVisible();
    await shot(page, "s05-phone-settings");
    await newAccountButton(settingsDialog(page)).click();
    await waitVaultFrame(settingsDialog(page), "add");
    await shot(page, "s05-phone-add");
  });
});

test.describe("데스크톱 앱", () => {
  test.use({ viewport: DESKTOP_SIZE });

  test("s06 데스크톱 로그인 @measure", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await stubDesktopShell(page);
    await page.goto("/chart");
    await shot(page, "s06-desktop-landing");
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "로그인" })).toBeVisible();
    await shot(page, "s06-desktop-login");
  });

  test("s07 데스크톱 증권사 설정 @measure", async ({ page, context, scenario }) => {
    scenario.publicMode.enable(SESSION);
    await stubDesktopShell(page);
    await installVault(context, scenario);
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openSystemSettings(page);
    await settingsDialog(page).getByRole("tab", { name: /^증권사 · 계좌/ }).click();
    await shot(page, "s07-desktop-settings");
  });
});

test("s08 소개와 로그인 @measure", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/chart");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await shot(page, "s08-landing");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "로그인" })).toBeVisible();
  await shot(page, "s08-login");
});
