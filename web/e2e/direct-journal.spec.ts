import { findForbiddenPublicCopy } from "../src/lib/publicCopy";
import { showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { cell, expect } from "./harness";

const deviceNowAsKstStamp = (): string => new Date(Date.now() + 9 * 3_600_000).toISOString().replace(/\D/g, "").slice(0, 14);

test.use({ clockStart: deviceNowAsKstStamp() });

test("직결 일지에서 지난 달은 빈 화면만 두지 않고 지금은 오늘 체결만 받을 수 있다고 알린다", async ({ page, context, kiwoom }) => {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await showDirectMeta(context);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.goto("/journal");
  await expect.poll(() => kiwoom.apiRequests.some((request) => request.apiId === "kt00007")).toBe(true);

  await page.getByRole("button", { name: "이전 기간" }).click();
  const notice = page.getByTestId("journal-past-unavailable");
  await expect(notice).toContainText("지금은 오늘 체결만 새로 받을 수 있습니다");
  await expect(page.getByTestId("journal-sync-status")).toHaveCount(0);
  await expect(page.getByTestId("journal-retry-history")).toHaveCount(0);
  expect(findForbiddenPublicCopy(await notice.innerText())).toBeNull();
});
