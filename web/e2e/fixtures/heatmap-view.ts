import { expect, type Page } from "@playwright/test";

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const viewDialog = (page: Page) => page.getByRole("dialog", { name: "보기 설정", exact: true });

export async function valueGroup(page: Page, name: string) {
  const inline = main(page).getByRole("group", { name, exact: true });
  const opener = main(page).getByRole("button", { name: "보기", exact: true, disabled: false });
  await expect(inline.or(opener).first()).toBeVisible();
  if (await inline.isVisible()) return inline;
  const dialog = viewDialog(page);
  if (!(await dialog.isVisible())) await opener.click();
  return dialog.getByRole("group", { name, exact: true });
}

export async function expectChosen(page: Page, name: string, choice: string) {
  await expect((await valueGroup(page, name)).getByRole("button", { name: choice, exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(viewDialog(page)).toHaveCount(0);
}

export const readout = (page: Page) => main(page).getByRole("group", { name: "가리킨 종목" });

export const themeItem = (page: Page, name: string) =>
  main(page).getByRole("list", { name: "테마", exact: true }).getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });

export async function openTheme(page: Page, name: string) {
  await themeItem(page, name).getByRole("button").click();
  const detail = main(page).getByRole("region", { name: `${name} 목록`, exact: true });
  await expect(detail).toBeVisible();
  return detail;
}

export const floatBarSettled = (page: Page) =>
  main(page).locator(".page-float-bar").evaluate(async (bar) => { await Promise.all(bar.getAnimations().map((animation) => animation.finished)); });
