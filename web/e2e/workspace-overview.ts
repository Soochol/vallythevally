import type { Page } from "@playwright/test";
import { expect } from "./harness";

export const layoutTrigger = (page: Page) => page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^레이아웃:/ });
export const overview = (page: Page) => page.getByRole("dialog", { name: "작업 화면 펼쳐 보기" });
export const pickedLayoutName = (page: Page) => overview(page).locator("[data-layout-card][data-picked] .ov-name");
export const windowPicker = (page: Page) => page.getByRole("dialog", { name: "종목 검색", exact: true });
export const windowKind = (page: Page, name: string | RegExp) => windowPicker(page).getByRole("option", { name: new RegExp(typeof name === "string" ? `^${name} 창 더하기` : name.source.replace(/\$$/, " 창 더하기")) });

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
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "종목·창·지표·명령 찾기", exact: true }).click();
  await windowPicker(page).getByRole("group", { name: "시장 필터" }).getByRole("button", { name: "창", exact: true }).click();
}

export async function addWindow(page: Page, name: string | RegExp) {
  await openWindowPicker(page);
  await windowKind(page, name).click();
  await expect(windowPicker(page)).toBeHidden();
}

export const layoutCards = (page: Page) => overview(page).locator("[data-layout-card]");
export const layoutCard = (page: Page, name: string) => layoutCards(page).filter({ has: page.getByText(name, { exact: true }) });

export async function openLayoutCard(page: Page, name: string) {
  await openOverview(page);
  await layoutCard(page, name).getByRole("button", { name, exact: true }).click();
}

export async function chooseLayout(page: Page, name: string) {
  await openLayoutCard(page, name);
  await expect(layoutTrigger(page)).toHaveAccessibleName(`레이아웃: ${name}`);
  await workspaceSettled(page);
}

export async function createLayout(page: Page) {
  await openOverview(page);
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
