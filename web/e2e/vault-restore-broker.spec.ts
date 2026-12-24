import type { Page } from "@playwright/test";
import { toBase64url } from "../src/vault/bytes";
import { sealKeys } from "../src/vault/sync";
import { showDirectMeta, test } from "./fixtures/direct-app";
import { clickVaultButton, type SyntheticGateway, waitVaultFrame } from "./fixtures/vault";
import { cell, expect } from "./harness";
import { newAccountButton, openKeyStartFromMenu } from "./system-menu";

const PASSWORD = "합성-동기화-비밀번호-구름";
const ACCOUNT = toBase64url(new Uint8Array(16).fill(1));
const KIS_KEY = { broker: "kis" as const, label: "보조", appKey: "SYNTH-KIS-APPKEY-restore", appSecret: "SYNTH-KIS-SECRET-restore", htsId: "synthhts01", accountNo: "12345678-01" };

async function openEmptyDevice(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  return openKeyStartFromMenu(page);
}

async function keepKeysOnServer(gateway: SyntheticGateway) {
  gateway.blob = { blob: await sealKeys([KIS_KEY], PASSWORD, ACCOUNT, 1), updatedAtMs: Date.parse("2026-12-01T09:00:00+09:00") };
}

test("키가 없는 기기는 서버에 저장해 둔 키를 증권사 · 계좌 첫 화면에서 불러오고, 틀린 비밀번호는 다시 넣을 수 있다", async ({ page, context, gateway }) => {
  await showDirectMeta(context, gateway);
  await keepKeysOnServer(gateway);
  const settings = await openEmptyDevice(page);

  const saved = settings.getByTestId("saved-keys");
  await expect(saved).toBeVisible();
  await expect(newAccountButton(settings)).toBeVisible();
  await saved.getByRole("button", { name: "불러오기" }).click();
  await expect(settings.getByRole("heading", { name: "키 불러오기", level: 2 })).toBeVisible();

  const frame = await waitVaultFrame(settings, "sync");
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill("합성-틀린-비밀번호-구름");
  await clickVaultButton(settings, "sync", "풀어서 되살리기", { waitHidden: true });
  await expect(settings.getByRole("alert")).toBeVisible();
  await settings.getByRole("button", { name: "비밀번호 다시 넣기" }).click();
  await waitVaultFrame(settings, "sync");
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(PASSWORD);
  await clickVaultButton(settings, "sync", "풀어서 되살리기", { waitHidden: true });

  const sunsetNotice = page.getByRole("alertdialog", { name: "주문은 데스크톱 앱에서" });
  await sunsetNotice.getByRole("button", { name: "확인" }).click();
  await expect(settings.getByTestId("broker-group-kis")).toContainText(KIS_KEY.label);
  await expect(saved).toHaveCount(0);
});

test("불러오기 화면을 연 사이 다른 기기가 저장을 지워도 초기화가 끝나고 첫 화면으로 돌아온다", async ({ page, context, gateway }) => {
  await showDirectMeta(context, gateway);
  await keepKeysOnServer(gateway);
  const settings = await openEmptyDevice(page);
  await settings.getByTestId("saved-keys").getByRole("button", { name: "불러오기" }).click();
  const frame = await waitVaultFrame(settings, "sync");
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill("합성-틀린-비밀번호-구름");
  await clickVaultButton(settings, "sync", "풀어서 되살리기", { waitHidden: true });
  gateway.blob = null;
  await settings.getByRole("button", { name: "서버 저장 초기화" }).click();
  const confirm = page.getByRole("alertdialog", { name: "서버 저장을 초기화할까요?" });
  await confirm.getByRole("button", { name: "초기화", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(newAccountButton(settings)).toBeVisible();
  await expect(settings.getByTestId("saved-keys")).toHaveCount(0);
});

test("서버에 저장해 둔 키가 없으면 불러오기 단추 없이 증권사 고르기와 다른 기기 안내만 보인다", async ({ page, context, gateway }) => {
  await showDirectMeta(context, gateway);
  const settings = await openEmptyDevice(page);

  await expect(settings.getByRole("group", { name: "증권사", exact: true }).getByRole("button")).toHaveCount(3);
  await expect(settings.getByRole("tabpanel")).toContainText("다른 기기");
  await expect(settings.getByTestId("saved-keys")).toHaveCount(0);
});
