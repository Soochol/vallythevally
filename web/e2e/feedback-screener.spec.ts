import { expect, test } from "./screener-harness";
import { openScreener, panel } from "./screener-page";

test("창 안의 스크리너는 보이는 제목을 창 머리 하나만 둔다", async ({ page }) => {
  await page.goto("/chart");
  await openScreener(page);
  await expect(panel(page).getByText("저장한 조건식이 없습니다")).toBeVisible();
  const title = panel(page).getByRole("heading", { name: "스크리너" });
  await expect(title).toHaveCount(1);
  await expect(title).toHaveClass(/sr-only/);
});
