import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

test.use({ viewport: { width: 1600, height: 900 } });

async function openIncome(page: Page): Promise<void> {
  await page.clock.setSystemTime(new Date("2026-12-31T10:00:00+09:00"));
  await page.goto("/journal");
  await page.getByTestId("journal-enable-demo").click();
  await page.getByTestId("journal-go-analytics").click();
  await expect(page.getByTestId("income-period")).toHaveText("2026년 12월");
}

const picker = (page: Page) => page.getByRole("dialog", { name: "기간 고르기" });
const grain = (page: Page, name: string) => page.getByRole("group", { name: "묶는 단위" }).getByRole("button", { name, exact: true });

test("달력에서 최근 기간, 한 달 전체, 시작과 끝을 골라 기간을 바꾼다", async ({ page }) => {
  await openIncome(page);
  const period = page.getByTestId("income-period");

  await period.click();
  await picker(page).getByRole("button", { name: "최근 3개월" }).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toHaveText("10.1 – 12.31");
  await grain(page, "월간").click();
  await expect(page.getByTestId("income-table").locator("tbody tr")).toHaveCount(3);

  await period.click();
  await picker(page).getByRole("button", { name: "2026년 8월" }).click();
  await picker(page).getByRole("button", { name: "8월 전체" }).click();
  await expect(period).toHaveText("8.1 – 8.31");
  await page.getByRole("button", { name: "이전 기간", exact: true }).click();
  await expect(period).toHaveText("7.1 – 7.31");

  await period.click();
  await picker(page).getByRole("button", { name: "7월 20일" }).click();
  await expect(picker(page)).toContainText("7.20부터 · 끝나는 날을 누르세요");
  await picker(page).getByRole("button", { name: "2026년 9월" }).click();
  await picker(page).getByRole("button", { name: "9월 4일" }).click();
  await expect(period).toHaveText("7.20 – 9.4");

  await period.click();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toBeFocused();
});

test("그래프와 표는 같은 기간을 함께 짚고 그래프를 눌러도 안으로 들어간다", async ({ page }) => {
  await openIncome(page);
  await grain(page, "월간").click();
  const chart = page.getByTestId("income-chart");
  const box = (await chart.boundingBox())!;
  const june = { x: ((box.width - 84) / 12) * 5.5, y: 60 };
  await chart.hover({ position: june });
  await expect(page.getByTestId("income-tip")).toContainText("6월");
  await expect(page.getByTestId("income-row-2026-06-01")).toHaveAttribute("data-on", "");

  await page.getByTestId("income-row-2026-04-01").hover();
  await expect(page.getByTestId("income-tip")).toContainText("4월");

  await chart.click({ position: june });
  await expect(page.getByTestId("income-period")).toHaveText("2026년 6월");
});

async function pickMonthOf2019(page: Page, periodId: string): Promise<void> {
  await page.getByTestId(periodId).click();
  const turn = picker(page).getByRole("button", { name: "더 이전 연도" });
  await turn.click();
  await turn.click();
  await picker(page).getByRole("button", { name: "2019", exact: true }).click();
  await picker(page).getByRole("button", { name: "2019년 5월" }).click();
  await picker(page).getByRole("button", { name: "5월 전체" }).click();
  await expect(page.getByTestId(periodId)).toHaveText("2019.5.1 – 5.31");
}

test("자료보다 앞선 해도 고를 수 있고, 자료가 없으면 0원 대신 없다고 보인다", async ({ page }) => {
  await openIncome(page);
  await pickMonthOf2019(page, "income-period");
  await expect(page.getByTestId("income-total")).toHaveText("—");
  await expect(page.getByTestId("income-view")).toContainText("이 기간의 매매 자료가 없습니다");

  await page.getByTestId("journal-go-review").click();
  await pickMonthOf2019(page, "rules-period");
  await expect(page.getByTestId("journal-review")).toContainText("이 기간의 체결은 받을 수 없습니다");
});
