import { findForbiddenPublicCopy } from "../src/lib/publicCopy";
import { showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { cell, expect } from "./harness";

const kstStamp = (atMs: number): string => new Date(atMs + 9 * 3_600_000).toISOString().replace(/\D/g, "").slice(0, 14);
const HISTORY_LIMIT = JSON.stringify({ return_code: 20, return_msg: "[2000](500001:합성 사유)" });

test.use({ clockStart: kstStamp(Date.now()) });

test("직결 일지는 증권사가 안 주는 지난 날을 빈 화면만 두지 않고 경계 날짜와 함께 알린다", async ({ page, context, kiwoom }) => {
  const today = kstStamp(Date.now()).slice(0, 8);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  kiwoom.apiAnswer = (request) => (request.apiId === "kt00007" && (request.body.ord_dt ?? today) < today ? { body: HISTORY_LIMIT } : undefined);
  await showDirectMeta(context);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await storeVaultKey(page, KEY_ONE);
  await page.goto("/journal");

  const notice = page.getByTestId("journal-past-unavailable");
  await expect(notice).toContainText("보다 앞선 체결은 받을 수 없습니다");
  await expect(page.getByTestId("journal-sync-status")).toHaveCount(0);
  await expect(page.getByTestId("journal-retry-history")).toHaveCount(0);
  expect(findForbiddenPublicCopy(await notice.innerText())).toBeNull();
});
