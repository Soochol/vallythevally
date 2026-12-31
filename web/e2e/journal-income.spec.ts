import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

test.use({ viewport: { width: 1600, height: 900 } });

async function openIncome(page: Page, now = "2026-12-31T10:00:00+09:00"): Promise<void> {
  await page.clock.setSystemTime(new Date(now));
  await page.goto("/journal");
  await page.getByTestId("journal-enable-demo").click();
  await page.getByTestId("journal-go-analytics").click();
  await expect(page.getByTestId("income-period")).toHaveText(`2026년 ${Number(now.slice(5, 7))}월`);
}

const picker = (page: Page) => page.getByRole("dialog", { name: "기간 고르기" });
const grain = (page: Page, name: string) => page.getByRole("group", { name: "묶는 단위" }).getByRole("button", { name, exact: true });

test("달력에서 최근 기간, 한 달, 끌어 고른 여러 달, 한 해, 시작과 끝을 골라 기간을 바꾼다", async ({ page }) => {
  await openIncome(page);
  const period = page.getByTestId("income-period");
  const month = (name: string) => picker(page).getByRole("button", { name, exact: true });

  await period.click();
  await picker(page).getByRole("button", { name: "최근 3개월" }).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toHaveText("최근 3개월");
  await grain(page, "월간").click();
  await expect(page.getByTestId("income-table").locator("tbody tr")).toHaveCount(3);

  await period.click();
  await month("2026년 8월").click();
  await expect(period).toHaveText("2026년 8월");
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await page.getByRole("button", { name: "이전 기간", exact: true }).click();
  await expect(period).toHaveText("2026년 7월");

  await period.click();
  await month("2026년 6월").hover();
  await page.mouse.down();
  await month("2026년 5월").hover();
  await month("2026년 3월").hover();
  await expect(month("2026년 4월")).toHaveAttribute("data-mark", "inside");
  await page.mouse.up();
  await expect(period).toHaveText("3.1 – 6.30");

  await period.click();
  await picker(page).getByRole("button", { name: "이전 해" }).click();
  await picker(page).getByRole("button", { name: "2025년 전체" }).click();
  await expect(period).toHaveText("2025년");

  await period.click();
  await month("2025년 11월").click();
  await picker(page).getByRole("button", { name: "다음 해" }).click();
  await month("2026년 1월").hover();
  await expect(month("2026년 1월")).toHaveAttribute("data-mark", "end");
  await month("2026년 2월").click();
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toHaveText("2025.11.1 – 2026.2.28");

  await period.click();
  await picker(page).getByRole("textbox", { name: "시작 날짜" }).click();
  await picker(page).getByRole("button", { name: "2025년 11월, 다른 달 고르기" }).click();
  await month("2025년 6월").click();
  await picker(page).getByRole("button", { name: "6월 18일" }).click();
  await picker(page).getByRole("button", { name: "6월 5일" }).hover();
  await expect(picker(page).getByRole("button", { name: "6월 10일" })).toHaveAttribute("data-mark", "inside");
  await picker(page).getByRole("button", { name: "6월 5일" }).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toHaveText("2025.6.5 – 6.18");

  await period.click();
  await picker(page).getByRole("button", { name: "2025년 전체" }).click();
  await period.click();
  await picker(page).getByRole("textbox", { name: "시작 날짜" }).click();
  await picker(page).getByRole("button", { name: "1월 20일" }).click();
  await expect(period).toHaveText("2025.1.20 – 12.31");
  const end = picker(page).getByRole("textbox", { name: "끝 날짜" });
  await expect(end).toBeFocused();
  await page.keyboard.type("25년");
  await page.keyboard.press("Enter");
  await expect(end).toHaveAttribute("aria-invalid", "true");
  await end.fill("250904");
  await page.keyboard.press("Enter");
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toHaveText("2025.1.20 – 9.4");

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
  for (let year = 2026; year > 2019; year -= 1) await picker(page).getByRole("button", { name: "이전 해" }).click();
  await picker(page).getByRole("button", { name: "2019년 5월" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId(periodId)).toHaveText("2019년 5월");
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

test("매매복기에서도 같은 달력으로 기간을 고른다", async ({ page }) => {
  await openIncome(page);
  await page.goto("/journal");
  const period = page.getByTestId("journal-period-label");
  const units = page.getByRole("group", { name: "기간 단위" });
  const unit = (name: string) => units.getByRole("button", { name, exact: true });

  await period.click();
  await picker(page).getByRole("button", { name: "최근 3개월" }).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toHaveText("최근 3개월");
  await expect(units.locator('[aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "다음 기간", exact: true })).toBeDisabled();

  await period.click();
  await picker(page).getByRole("button", { name: "2026년 8월" }).click();
  await expect(unit("월")).toHaveAttribute("aria-pressed", "true");
  await picker(page).getByRole("button", { name: "2026년 10월" }).click();
  await expect(period).toHaveText("8.1 – 10.31");
  await page.getByRole("button", { name: "이전 기간", exact: true }).click();
  await expect(period).toHaveText("5.1 – 7.31");

  await unit("주").click();
  await expect(unit("주")).toHaveAttribute("aria-pressed", "true");
  await expect(period).toHaveText("7월 27일 – 31일");
});

test("오지 않은 달은 눌러도 골라지지 않고, 친 시작 날짜는 끝 날짜로 옮겨 가도 남는다", async ({ page }) => {
  await openIncome(page, "2026-11-20T10:00:00+09:00");
  const period = page.getByTestId("income-period");
  await period.click();
  const before = await period.textContent();
  const ahead = (await picker(page).getByRole("button", { name: "2026년 12월" }).boundingBox())!;
  await page.mouse.click(ahead.x + ahead.width / 2, ahead.y + ahead.height / 2);
  await expect(period).toHaveText(before ?? "");

  const start = picker(page).getByRole("textbox", { name: "시작 날짜" });
  const end = picker(page).getByRole("textbox", { name: "끝 날짜" });
  await start.fill("260105");
  await page.keyboard.press("Tab");
  await expect(end).toBeFocused();
  await end.fill("260210");
  await page.keyboard.press("Enter");
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toHaveText("1.5 – 2.10");

  await period.click();
  await start.fill("26.13.1");
  await end.click();
  await expect(start).toHaveAttribute("aria-invalid", "true");
  await end.fill("260310");
  await page.keyboard.press("Enter");
  await expect(start).toBeFocused();
  await expect(start).toHaveAttribute("aria-invalid", "true");
  await expect(period).toHaveText("1.5 – 3.10");
});

test("손가락으로 끌어도 여러 달을 고른다", async ({ page }) => {
  await openIncome(page);
  const period = page.getByTestId("income-period");
  await period.click();
  const middle = async (name: string) => {
    const box = (await picker(page).getByRole("button", { name, exact: true }).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [await middle("2026년 3월")] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [await middle("2026년 4월")] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [await middle("2026년 8월")] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(picker(page)).toHaveCount(0);
  await expect(period).toHaveText("3.1 – 8.31");
});
