import type { Locator, Page } from "@playwright/test";
import { expect } from "./harness";

export const layoutTrigger = (page: Page) => page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^레이아웃:/ });
export const overview = (page: Page) => page.getByRole("dialog", { name: "작업 화면 펼쳐 보기" });
export const overviewSearch = (page: Page) => overview(page).getByRole("textbox", { name: "창 찾기·더하기" });
export const windowPicker = (page: Page) => overview(page).getByRole("menu", { name: "창 더하기" });
export const windowKind = (page: Page, name: string | RegExp) => windowPicker(page).getByRole("menuitem", typeof name === "string" ? { name, exact: true } : { name });

export async function openOverview(page: Page) {
  if ((await layoutTrigger(page).getAttribute("aria-expanded")) !== "true") await layoutTrigger(page).click();
  await expect(overview(page)).toBeVisible();
}

export async function workspaceSettled(page: Page) {
  await expect(overview(page)).toBeHidden();
  await expect(page.locator(".workspace-stage")).not.toHaveAttribute("data-moving");
}

export async function closeOverview(page: Page) {
  await layoutTrigger(page).click();
  await workspaceSettled(page);
}

export async function openWindowPicker(page: Page) {
  await openOverview(page);
  await overview(page).getByRole("button", { name: "창 더하기", exact: true }).click();
  await expect(windowPicker(page)).toBeVisible();
}

export async function addWindow(page: Page, name: string | RegExp) {
  await openWindowPicker(page);
  await windowKind(page, name).click();
  await expect(windowPicker(page)).toBeHidden();
  await closeOverview(page);
}

export const layoutCards = (page: Page) => overview(page).locator("[data-layout-card]");
export const layoutCard = (page: Page, name: string) => layoutCards(page).filter({ has: page.getByText(name, { exact: true }) });

async function browseTo(page: Page, target: Locator) {
  const steps = await target.evaluate((element) => {
    const cards = [...element.parentElement!.children];
    return cards.indexOf(element) - cards.findIndex((card) => card.hasAttribute("data-centered"));
  });
  for (let step = 0; step < Math.abs(steps); step++) await page.keyboard.press(steps > 0 ? "ArrowRight" : "ArrowLeft");
  await expect(target).toHaveAttribute("data-centered", "");
}

export async function openLayoutCard(page: Page, name: string) {
  await openOverview(page);
  await expect(overviewSearch(page)).toBeFocused();
  await browseTo(page, layoutCard(page, name));
  await layoutCard(page, name).getByRole("button", { name: "열기", exact: true }).click();
}

export async function chooseLayout(page: Page, name: string) {
  await openLayoutCard(page, name);
  await expect(layoutTrigger(page)).toHaveAccessibleName(`레이아웃: ${name}`);
  await workspaceSettled(page);
}

export async function createLayout(page: Page) {
  await openOverview(page);
  await browseTo(page, overview(page).locator("[data-layout-presets]"));
  await overview(page).getByRole("button", { name: "새 레이아웃 만들기", exact: true }).click();
  await workspaceSettled(page);
}

export async function layoutAction(page: Page, name: "이름 바꾸기" | "다른 이름으로 저장" | "지우기" | "저장" | "다시 저장" | "되돌리기") {
  await openOverview(page);
  await overview(page).getByRole("button", { name, exact: true }).click();
}

export async function saveLayoutAs(page: Page, name: string) {
  await layoutAction(page, "다른 이름으로 저장");
  await overview(page).getByRole("textbox", { name: "레이아웃 이름" }).fill(name);
  await overview(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(layoutTrigger(page)).toHaveAccessibleName(`레이아웃: ${name}`);
  await workspaceSettled(page);
}
