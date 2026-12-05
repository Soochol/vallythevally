import type { FrameLocator, Page } from "@playwright/test";
import { SyntheticGateway } from "./fixtures/vault";
import { cell, expect, test as base } from "./harness";
import { openSystemSettings } from "./system-menu";

const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
const APP_KEY = "SYNTH-APPKEY-picker-e2e";
const SECRET = "SYNTH-SECRET-picker-e2e";
const KIWOOM_PORTAL = "https://openapi.kiwoom.com";
const KIS_PORTAL = "https://apiportal.koreainvestment.com";

const test = base.extend<{ gateway: SyntheticGateway }>({
  gateway: async ({ context, scenario }, use) => {
    scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 });
    await use(await SyntheticGateway.install(context, APP_ORIGIN));
  },
});

const vault = (page: Page): FrameLocator => page.frameLocator('iframe[title="증권사 키 금고"]');

async function openWizard(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  if ((await page.getByTestId("key-connect").count()) === 0) await page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  await page.getByTestId("public-wizard-callout").getByRole("button").click();
  const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
  await expect(wizard).toBeVisible();
  return wizard;
}

test("마법사 첫 단계는 증권사 고르기이고 카드에 지원·주의 칩이 보이며 고르기 전에는 다음이 꺼져 있다", async ({ page, gateway }) => {
  const wizard = await openWizard(page);
  expect(gateway.received).toEqual([]);

  await expect(wizard.getByRole("list", { name: "설정 단계" }).getByRole("listitem")).toHaveCount(5);
  await expect(wizard.getByRole("list", { name: "설정 단계" }).getByRole("listitem").first()).toContainText("1. 증권사 고르기");
  await expect(wizard.getByRole("button", { name: /^키움증권/ })).toContainText("IP 등록 필요");
  await expect(wizard.getByRole("list", { name: "한국투자증권 주의" })).toContainText("연결 중 시크릿 보관");
  await expect(wizard.getByRole("list", { name: "키움증권 지원" })).toContainText("NXT");
  await expect(wizard.getByRole("button", { name: "다음" })).toBeDisabled();

  await wizard.getByRole("button", { name: /^한국투자증권/ }).click();
  await expect(wizard.getByRole("button", { name: /^한국투자증권/ })).toHaveAttribute("aria-pressed", "true");
  await expect(wizard.getByRole("button", { name: "다음" })).toBeEnabled();
});

test("증권사를 고르면 그 증권사의 포털 링크와 단계 제목이 나오고, 바꾸면 IP 확인이 풀린다", async ({ page, gateway }) => {
  expect(gateway.received).toEqual([]);
  const wizard = await openWizard(page);

  await wizard.getByRole("button", { name: /^키움증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await expect(wizard.getByRole("heading", { name: "키움 포털에서 키를 받고 IP를 등록합니다" })).toBeVisible();
  await expect(wizard.getByRole("link", { name: /포털 열기/ })).toHaveAttribute("href", KIWOOM_PORTAL);
  await expect(wizard.getByRole("button", { name: "다음" })).toBeDisabled();
  await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
  await expect(wizard.getByRole("button", { name: "다음" })).toBeEnabled();

  await wizard.getByRole("button", { name: "이전" }).click();
  await wizard.getByRole("button", { name: /^한국투자증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await expect(wizard.getByRole("heading", { name: "한국투자 포털에서 키를 받고 IP를 확인합니다" })).toBeVisible();
  await expect(wizard.getByRole("link", { name: /포털 열기/ })).toHaveAttribute("href", KIS_PORTAL);
  await expect(wizard.getByLabel("포털에 이 IP를 등록했습니다")).not.toBeChecked();
});

test("한국투자를 고르면 금고가 HTS ID·계좌번호 칸을 그리고 키움을 고르면 그 칸이 없다", async ({ page, gateway }) => {
  const wizard = await openWizard(page);
  const frame = vault(page);

  await wizard.getByRole("button", { name: /^한국투자증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await expect(frame.locator("#vault")).toHaveAttribute("data-view", "keys");
  await expect(frame.getByText("한국투자증권 키를 넣습니다.")).toBeVisible();
  await expect(frame.getByLabel("HTS ID")).toBeVisible();
  await expect(frame.getByLabel("계좌번호")).toBeVisible();
  await expect(frame.getByRole("textbox", { name: "키 이름" })).toHaveAttribute("placeholder", "한투 1 (비우면 자동 지정)");

  await frame.getByRole("textbox", { name: "앱키" }).fill(APP_KEY);
  await frame.getByLabel("시크릿").fill(SECRET);
  await frame.getByLabel("HTS ID").fill("synthhts01");
  await frame.getByLabel("계좌번호").fill("12345678-01");
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText("한국투자 · 한투 1")).toBeVisible();

  await wizard.getByRole("button", { name: "이전" }).click();
  await wizard.getByRole("button", { name: "이전" }).click();
  await wizard.getByRole("button", { name: /^키움증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
  await wizard.getByRole("button", { name: "다음" }).click();
  await expect(frame.getByText("키움증권 키를 넣습니다.")).toBeVisible();
  await expect(frame.getByLabel("HTS ID")).toBeHidden();
  await expect(frame.getByLabel("계좌번호")).toBeHidden();
  expect(gateway.received).toEqual([]);
});
