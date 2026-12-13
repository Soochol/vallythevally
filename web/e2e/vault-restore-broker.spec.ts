import type { Page } from "@playwright/test";
import { toBase64url } from "../src/vault/bytes";
import { sealKeys } from "../src/vault/sync";
import { showDirectMeta, test } from "./fixtures/direct-app";
import { clickVaultButton, type SyntheticGateway, waitVaultFrame } from "./fixtures/vault";
import { cell, expect } from "./harness";
import { openSystemSettings } from "./system-menu";

const PASSWORD = "합성-동기화-비밀번호-구름";
const ACCOUNT = toBase64url(new Uint8Array(16).fill(1));
const KIS_KEY = { broker: "kis" as const, label: "보조", appKey: "SYNTH-KIS-APPKEY-restore", appSecret: "SYNTH-KIS-SECRET-restore", htsId: "synthhts01", accountNo: "12345678-01" };

async function chooseKiwoomThenRestoreKisVault(page: Page, gateway: SyntheticGateway) {
  gateway.blob = { blob: await sealKeys([KIS_KEY], PASSWORD, ACCOUNT, 1), updatedAtMs: Date.parse("2026-12-01T09:00:00+09:00") };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  const tab = page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("tab", { name: /^증권사 · 계좌/ });
  const open = page.getByRole("button", { name: /^(키 등록 마법사 열기|계좌 연결)$/ });
  await expect(tab.or(open).first()).toBeVisible();
  if ((await open.count()) === 0) await tab.click();
  await open.click();
  const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
  await wizard.getByRole("button", { name: /^키움증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByRole("button", { name: "비밀번호로 되살리기" }).click();
  const frame = await waitVaultFrame(wizard, "keys");
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(PASSWORD);
  await clickVaultButton(wizard, "keys", "풀어서 되살리기", { waitHidden: true });
  return wizard;
}

test("직결에서 키움을 고른 뒤 한투만 든 금고를 되살리면 한투로 완료까지 간다", async ({ page, context, gateway }) => {
  await showDirectMeta(context, gateway);
  const wizard = await chooseKiwoomThenRestoreKisVault(page, gateway);

  await expect(wizard.getByRole("heading", { name: "한국투자에 연결했습니다" })).toBeVisible();
  const sunsetNotice = page.getByRole("alertdialog", { name: "주문은 데스크톱 앱에서" });
  await expect(sunsetNotice).toHaveCount(0);
  await wizard.getByRole("button", { name: "완료" }).click();
  await expect(wizard).toHaveCount(0);
  await sunsetNotice.getByRole("button", { name: "확인" }).click();
  await expect(sunsetNotice).toHaveCount(0);
});
