import type { Page } from "@playwright/test";
import type { JournalMonth } from "../src/api/generated/contract/JournalMonth";
import { showDirectMeta, test } from "./fixtures/direct-app";
import { kiwoomFillsOf, openDirectJournal } from "./fixtures/journal-direct";
import { createJournalSampleDay, setupOperatorJournalRoutes } from "./fixtures/operator/parity";
import { setVisibility } from "./fixtures/tab-return";
import { expect } from "./harness";

const TRADING_DAY_MORNING = new Date("2026-12-11T10:30:00+09:00");

const PRESSED_TAG = "원칙준수";

const memo = (page: Page) => page.getByTestId("journal-memo-input");
const tag = (page: Page) => page.locator(".jrn-m-tag").first();

async function showPastDay(page: Page): Promise<void> {
  const periods = page.getByRole("group", { name: "기간 단위" });
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await page.getByRole("button", { name: "이전 기간" }).click();
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
}

test("다른 탭에서 고친 복기 메모와 태그가 돌아온 탭에 새로고침 없이 한 번의 요청으로 나온다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const day = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = kiwoomFillsOf(day.fillDays);
  setupOperatorJournalRoutes(scenario, day);
  const documentPath = `/v1/documents/journal/${day.pastMonth}`;
  let reads = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname === documentPath) reads += 1;
  });
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.clock.setSystemTime(TRADING_DAY_MORNING);
    await tab.setViewportSize({ width: 1600, height: 900 });
  }
  const firstRead = page.waitForResponse((res) => new URL(res.url()).pathname === documentPath);
  await openDirectJournal(page, kiwoom);
  await showPastDay(page);
  await (await firstRead).finished();
  await setVisibility(page, "hidden");
  await other.goto("/journal");
  await showPastDay(other);
  const stored = () => (scenario.publicMode.documents.body("journal", day.pastMonth) as JournalMonth | undefined)?.entries[0];
  await memo(other).fill("다른 탭에서 쓴 메모");
  await expect.poll(() => stored()?.memo).toBe("다른 탭에서 쓴 메모");
  await expect(tag(other)).toHaveText(`#${PRESSED_TAG}`);
  await tag(other).click();
  await expect.poll(() => stored()?.tags).toContain(PRESSED_TAG);
  await expect(memo(page)).toHaveValue("");
  const opened = reads;
  await setVisibility(page, "visible");
  await expect(memo(page)).toHaveValue("다른 탭에서 쓴 메모");
  await expect(tag(page)).toHaveAttribute("aria-pressed", "true");
  expect(reads).toBe(opened + 1);
});
