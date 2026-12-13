import type { Page } from "@playwright/test";
import { APP_ORIGIN, showDirectMeta } from "./fixtures/direct-app";
import { clickVaultButton, SyntheticGateway, waitVaultFrame } from "./fixtures/vault";
import { cell, expect, test as base } from "./harness";
import { openSystemSettings } from "./system-menu";

const APP_KEY = "SYNTH-APPKEY-paste-e2e";
const SECRET = "SYNTH-SECRET-paste-e2e";
const BLOCKED = "붙여넣기가 막혀 있습니다. 칸을 누르고 Ctrl+V(⌘V)로 붙여 넣으세요.";

const test = base.extend<{ gateway: SyntheticGateway }>({
  gateway: async ({ context, scenario }, use) => {
    scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 });
    scenario.on("/v1/orders/ledger", () => ({ body: { version: 0, open: [], claimed: [], results: [] } }));
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    await showDirectMeta(context, gateway);
    await use(gateway);
  },
});

const vault = (page: Page) => page.frameLocator('iframe[title="증권사 키 금고"]');

async function openKeyStep(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await page.getByRole("button", { name: "계좌 연결" }).click();
  const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
  await wizard.getByRole("button", { name: /^키움증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
  await wizard.getByRole("button", { name: "다음" }).click();
  const frame = await waitVaultFrame(page, "keys");
  await expect(frame.locator("#vault")).toHaveAttribute("data-view", "keys");
  return wizard;
}

test("마법사 금고 칸의 붙여넣기 버튼은 클립보드 값을 앞뒤 공백 없이 넣는다", async ({ page, context, gateway }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openKeyStep(page);
  const frame = vault(page);

  await page.evaluate((text) => navigator.clipboard.writeText(text), `  ${APP_KEY}\n`);
  await clickVaultButton(page, "keys", "붙여넣기", { pick: "first" });
  await expect(frame.getByRole("textbox", { name: "앱키" })).toHaveValue(APP_KEY);
  await page.evaluate((text) => navigator.clipboard.writeText(text), SECRET);
  await clickVaultButton(page, "keys", "붙여넣기", { pick: "last" });
  await expect(frame.getByLabel("시크릿")).toHaveValue(SECRET);
  await expect(frame.getByText(BLOCKED)).toHaveCount(0);
  expect(gateway.received).toEqual([]);
});

test("클립보드 읽기가 거부되면 칸 아래에 직접 붙여 넣으라는 안내가 뜨고 칸에 초점이 가며, 입력하면 사라진다", async ({ page, gateway }) => {
  await openKeyStep(page);
  const frame = vault(page);
  const appKey = frame.getByRole("textbox", { name: "앱키" });
  await appKey.evaluate(() => {
    navigator.clipboard.readText = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
  });

  await clickVaultButton(page, "keys", "붙여넣기", { pick: "first" });
  await expect(frame.getByRole("alert")).toHaveText(BLOCKED);
  await expect(appKey).toBeFocused();
  await expect(appKey).toHaveValue("");
  await appKey.fill(APP_KEY);
  await expect(frame.getByText(BLOCKED)).toHaveCount(0);
  expect(gateway.received).toEqual([]);
});
