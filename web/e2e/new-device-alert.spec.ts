import type { Page } from "@playwright/test";
import { CODE, marketLayout, seedVaultKeys, showDirectMeta, test } from "./fixtures/direct-app";
import type { SyntheticGateway } from "./fixtures/vault";
import { KEY_ONE } from "./fixtures/vault-engine";
import { cell, expect, openShellAlert, shellAlert } from "./harness";
import { expectNoHorizontalScroll, PHONE } from "./phone";

test.use({ clockStart: "20261109100000" });

const ACCOUNT = "AQEBAQEBAQEBAQEBAQEBAQ";
const SAVED_BLOB = { blob: { version: 1 }, updatedAtMs: 1 };

async function saveThenOtherDownload(page: Page, gateway: SyntheticGateway): Promise<void> {
  gateway.blob = SAVED_BLOB;
  gateway.otherDeviceDownloadAtMs = Date.parse("2026-11-09T01:20:00+09:00");
  await page.addInitScript((account) => {
    const ledger = `tikk.vault-sync.devices.${account}`;
    if (localStorage.getItem(ledger) !== null) return;
    localStorage.setItem(`tikk.vault-sync.version.${account}`, "1");
    localStorage.setItem(ledger, JSON.stringify({ joined: true }));
  }, ACCOUNT);
}

test("다른 기기가 키를 내려받으면 위 막대에서 알리고, 내가 했다고 답하면 새로 열어도 다시 알리지 않는다", async ({ page, context, scenario, gateway }, testInfo) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await saveThenOtherDownload(page, gateway);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect(shellAlert(page)).toContainText("새 기기 확인");
  const panel = await openShellAlert(page);
  await expect(panel).toContainText("새 기기에서 키를 내려받았습니다");
  await expect(panel).toContainText("11월 9일 01:20");
  await expect(panel).toContainText("Windows · Chrome");
  await page.screenshot({ path: testInfo.outputPath("new-device.png") });
  await panel.getByRole("button", { name: "내가 했음" }).click();
  await expect(shellAlert(page)).toHaveCount(0);

  const audited = page.waitForResponse(/\/v1\/audit/);
  await page.reload();
  await audited;
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(shellAlert(page)).toHaveCount(0);
});

test("내가 아니라고 답하면 다른 기기 로그아웃과 서버의 키 지우기를 그 자리에서 하고, 새로 열어도 한 일이 남는다", async ({ page, context, scenario, gateway }, testInfo) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await saveThenOtherDownload(page, gateway);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(shellAlert(page)).toContainText("새 기기 확인");
  let panel = await openShellAlert(page);
  await panel.getByRole("button", { name: "내가 아님" }).click();
  await expect(panel.getByRole("link", { name: "키움 포털 열기" })).toHaveAttribute("href", /^https:\/\//);
  await expect(panel.getByRole("link", { name: "열기", exact: true })).toHaveAttribute("href", "https://myaccount.google.com/security");
  await panel.getByRole("button", { name: "로그아웃" }).click();
  await expect(panel).toContainText("다른 기기를 로그아웃했습니다");
  expect(gateway.otherLogouts).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("new-device-steps.png") });
  await panel.getByRole("button", { name: "지우기" }).click();
  await expect(panel).toContainText("서버의 키를 지웠습니다");
  expect(gateway.blob).toBeNull();

  await page.reload();
  await expect(shellAlert(page)).toContainText("새 기기 확인");
  panel = await openShellAlert(page);
  await expect(panel).toContainText("서버의 키를 지웠습니다");
  await panel.getByRole("button", { name: "모두 했음" }).click();
  await expect(shellAlert(page).filter({ hasText: "새 기기 확인" })).toHaveCount(0);
});

test("두 기기가 기다릴 때 내가 했음을 두 번 눌러도 보인 기기만 확인된다", async ({ page, context, gateway }) => {
  await showDirectMeta(context);
  gateway.otherDeviceKeys = ["THIEF", "MY-PHONE"];
  await saveThenOtherDownload(page, gateway);
  await page.goto("/chart");
  const panel = await openShellAlert(page);
  await panel.getByRole("button", { name: "내가 했음" }).dblclick();
  const confirmed = () => page.evaluate((account) => (JSON.parse(localStorage.getItem(`tikk.vault-sync.devices.${account}`)!) as { confirmed: string[] }).confirmed, ACCOUNT);
  expect(await confirmed()).toEqual(["MY-PHONE"]);
  await expect(shellAlert(page)).toContainText("새 기기 확인");
  await panel.getByRole("button", { name: "내가 했음" }).click();
  expect(await confirmed()).toEqual(["MY-PHONE", "THIEF"]);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("휴대폰에서도 알림과 할 일이 넘치지 않는다", async ({ page, context, gateway }, testInfo) => {
    await showDirectMeta(context);
    await saveThenOtherDownload(page, gateway);
    await page.goto("/chart");
    await expect(shellAlert(page)).toHaveAccessibleName("새 기기 확인");
    const panel = await openShellAlert(page);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: testInfo.outputPath("new-device-phone.png") });
    await panel.getByRole("button", { name: "내가 아님" }).click();
    await expect(panel).toContainText("다른 기기 로그아웃");
    for (const button of await panel.locator(".device-actions, .device-step-actions").locator("a, button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: testInfo.outputPath("new-device-steps-phone.png") });
  });
});
