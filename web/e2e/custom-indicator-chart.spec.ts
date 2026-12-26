import { cell, expect, test } from "./harness";
import { closeGear, legendCard, openGear, openGearDetail, rightPanel } from "./indicator-ui";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";

const stored = (id: string, name: string, source: string): CustomIndicator => ({ id, name, source, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 });

const MINE = [
  stored("gap", "이격", 'n = param(20, 2, 200, label="기간")\nplot(close - sma(close, n), "이격")'),
  stored("mean", "내 평균선", 'plot(sma(close, 10), "평균")'),
];

test("저장한 내 지표를 목록에서 켜면 선과 범례 값이 그려지고, 숫자를 바꾸면 따라오며, 끄면 사라진다", async ({ page, scenario }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  scenario.reply("/api/setup/custom-indicators", { body: MINE });
  scenario.on((url) => url.pathname.startsWith("/api/setup/custom-indicators/"), (request) => (request.method() === "DELETE" ? { status: 204 } : { body: { ...request.postDataJSON(), updatedAt: 1 } }));
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openGear(page);

  const panel = rightPanel(page);
  const row = (name: string) => panel.getByRole("option", { name, exact: true });
  await row("이격").click();
  await row("내 평균선").click();
  await expect(row("내 평균선")).toContainText("차트에 있음");
  await closeGear(page);
  const legend = cell(page).locator("[data-indicator-row]");
  await expect(legend.filter({ hasText: "이격" })).toContainText(/이격 [−-]?[\d,]+/);
  await expect(cell(page)).toContainText(/평균 [\d,]+/);
  const before = await legend.filter({ hasText: "이격" }).innerText();

  await legend.getByRole("button", { name: "이격 20 20 바꾸기" }).click();
  const popover = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "코드 열기" }) }).filter({ hasText: "이격 기간" });
  await expect(popover.getByRole("textbox", { name: "기간" })).toBeFocused();
  await popover.getByRole("button", { name: "설정 닫기" }).click();
  const detail = await openGearDetail(page, "이격");
  await detail.getByRole("textbox", { name: "기간" }).fill("5");
  await expect(legend.filter({ hasText: "이격" })).not.toHaveText(before);
  await detail.getByRole("group", { name: "이격 모양" }).getByRole("button", { name: "막대" }).click();

  await legendCard(page).getByRole("button", { name: "지우기", exact: true }).click();
  await expect(legend.filter({ hasText: "이격" })).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(legend.filter({ hasText: "이격" })).toHaveCount(1);

  await openGearDetail(page, "이격");
  await legendCard(page).getByRole("button", { name: "끄기", exact: true }).click();
  await expect(legend.filter({ hasText: "이격" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("휴대폰 지표 시트에서 내 지표를 켜고 숫자를 바꾸며 코드 단추는 없다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  scenario.reply("/api/setup/custom-indicators", { body: MINE });
  await page.goto("/chart?screen=stock&code=005930");
  await page.getByRole("button", { name: "지표", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "지표 더하기" });

  await sheet.getByRole("button", { name: /^이격/ }).click();
  await expect(sheet.getByRole("button", { name: /^이격/ })).toHaveAttribute("aria-pressed", "true");
  await sheet.getByRole("textbox", { name: "기간" }).fill("7");
  await expect(sheet.getByRole("textbox", { name: "기간" })).toHaveValue("7");
  await expect(sheet.getByRole("button", { name: "코드 열기" })).toHaveCount(0);
  await sheet.getByRole("button", { name: "지표 닫기", exact: true }).click();
  await expect(page.getByRole("button", { name: "지표", exact: true })).toContainText("6");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이격" })).toHaveCount(1);
});
