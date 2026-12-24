import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

const CODES = Array.from({ length: 80 }, (_, i) => String(950_000 + i * 10));
const LAST = CODES.at(-1)!;
const nameOf = (code: string) => `합성${code}`;
const panel = (page: Page) => page.getByRole("complementary", { name: "관심종목" });
const row = (page: Page, code: string) => panel(page).locator(`li[data-code="${code}"]`);

test("공개 모드에서 이름 조회가 IP 한도(429)에 걸려도 스크롤한 관심종목이 클릭 없이 이름으로 바뀐다", async ({ page, scenario }) => {
  scenario.publicMode.enable({ provider: "google", createdAt: Math.floor(scenario.now / 1000) });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: CODES }] });
  const askedAt: number[] = [];
  const limitEndsAt = () => Math.ceil((askedAt[0]! + 20) / 1000) * 1000;
  scenario.on(
    (url) => /^\/api\/symbols\/95\d{4}$/.test(url.pathname),
    (request) => {
      const code = new URL(request.url()).pathname.slice("/api/symbols/".length);
      if (code === LAST) askedAt.push(Date.now());
      if (code === LAST && Date.now() < limitEndsAt()) {
        return { status: 429, headers: { "retry-after": "1", date: new Date().toUTCString() }, body: { code: "rate_limited", message: "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.", retryAt: limitEndsAt() / 1000 } };
      }
      return { body: { code, name: nameOf(code), kind: "common", market: "kospi", nxtEnabled: false } };
    },
  );
  await page.goto("/chart");
  await expect(row(page, CODES[0]!)).toContainText(nameOf(CODES[0]!));
  expect(askedAt).toEqual([]);

  await row(page, CODES[0]!).hover();
  await page.mouse.wheel(0, 10_000);
  await expect(row(page, LAST)).toBeVisible();
  await expect(row(page, LAST)).toContainText(nameOf(LAST));
  expect(askedAt.length).toBeGreaterThan(1);
  expect(askedAt.at(-1)! - askedAt[0]!).toBeLessThan(5_000);
});
