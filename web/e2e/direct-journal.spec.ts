import { findForbiddenPublicCopy } from "../src/lib/publicCopy";
import { showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { cell, expect } from "./harness";

const kstStamp = (atMs: number): string => new Date(atMs + 9 * 3_600_000).toISOString().replace(/\D/g, "").slice(0, 14);
const HISTORY_LIMIT = JSON.stringify({ return_code: 20, return_msg: "[2000](500001:합성 사유)" });

const firstWeekdayFrom = (atMs: number): string => {
  let at = atMs;
  while ([0, 6].includes(new Date(at + 9 * 3_600_000).getUTCDay())) at += 86_400_000;
  return kstStamp(at).slice(0, 8);
};

test.use({ clockStart: kstStamp(Date.now()) });

test("직결 일지는 증권사가 안 주는 지난 날을 빈 화면만 두지 않고 실제 첫 제공일과 함께 알린다", async ({ page, context, kiwoom }) => {
  const oldestServed = firstWeekdayFrom(Date.now() - 10 * 86_400_000);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  kiwoom.apiAnswer = (request) => (request.apiId === "kt00007" && (request.body.ord_dt ?? oldestServed) < oldestServed ? { body: HISTORY_LIMIT } : undefined);
  await showDirectMeta(context);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.goto("/journal");

  const notice = page.getByTestId("journal-past-unavailable");
  await expect(notice).toContainText(`${oldestServed.slice(0, 4)}.${oldestServed.slice(4, 6)}.${oldestServed.slice(6)}보다 앞선 체결은 받을 수 없습니다`);
  await expect(page.getByTestId("journal-sync-status")).toHaveCount(0);
  await expect(page.getByTestId("journal-retry-history")).toHaveCount(0);
  expect(findForbiddenPublicCopy(await notice.innerText())).toBeNull();
});
