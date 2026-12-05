import { expect, test } from "./harness";

const MISSING_SYMBOL_TOAST = "주소의 종목 999999를 찾을 수 없습니다";

test("토스트는 남은 시간 막대를 보이고 포인터를 올리면 막대도 멈춘다", async ({ page }) => {
  await page.goto("/?symbol=999999");
  const toast = page.getByRole("status").filter({ hasText: MISSING_SYMBOL_TOAST });
  const timer = toast.locator(".ui-toast-timer");
  await expect(timer).toBeVisible();
  await expect.poll(() => timer.evaluate((node) => getComputedStyle(node).animationPlayState)).toBe("running");
  await toast.hover();
  await expect.poll(() => timer.evaluate((node) => getComputedStyle(node).animationPlayState)).toBe("paused");
});

test("닫기를 누르면 퇴장 뒤에 토스트가 사라진다", async ({ page }) => {
  await page.goto("/?symbol=999999");
  const toast = page.getByRole("status").filter({ hasText: MISSING_SYMBOL_TOAST });
  await toast.getByRole("button", { name: "알림 닫기" }).click();
  await expect(toast).toHaveCount(0);
});

test.describe("움직임 줄이기", () => {
  test.use({ colorScheme: "dark" });

  test("등장은 페이드만 쓰고 높이 전환을 쓰지 않는다", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/?symbol=999999");
    const toast = page.getByRole("status").filter({ hasText: MISSING_SYMBOL_TOAST });
    await expect(toast).toBeVisible();
    await expect.poll(() => toast.evaluate((node) => getComputedStyle(node).animationName)).toBe("ui-toast-fade");
    const slot = page.locator(".ui-toast-slot").filter({ hasText: MISSING_SYMBOL_TOAST });
    expect(await slot.evaluate((node) => getComputedStyle(node).animationName)).toBe("none");
    await toast.getByRole("button", { name: "알림 닫기" }).click();
    await expect(toast).toHaveCount(0);
  });
});
