import { cell, chartOf, expect, pollSaved, test } from "./harness";
import type { Locator, Page } from "@playwright/test";
import { chartPoint, drawingDock, drawings, expandDock, mirror, open, settledMirror } from "./drawing-probe";

async function chooseMore(page: Page, rail: Locator, name: string) {
  await rail.getByRole("button", { name: "드로잉 도구 더 보기", exact: true }).click();
  await page.getByRole("menu", { name: "드로잉 도구 더 보기", exact: true }).getByRole("menuitemcheckbox", { name, exact: true }).click();
}

test("빠른 측정 모드는 드로잉을 저장하지 않고 측정 뒤 해제된다", async ({ page, scenario }) => {
  await open(page);
  const rail = await expandDock(page);
  const btn = rail.getByRole("button", { name: "빠른 측정", exact: true });
  await btn.click();
  await expect(btn).toHaveAttribute("aria-pressed", "true");
  const a = await chartPoint(page, 0.3, 0.6);
  const b = await chartPoint(page, 0.55, 0.35);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await expect(btn).toHaveAttribute("aria-pressed", "false");
  expect(await drawings(scenario)).toHaveLength(0);
  expect(await mirror(page)).toHaveLength(0);
});

test("즐겨찾기 퀵 바, 1클릭 연장·템플릿 프리셋, 개체 트리가 함께 동작한다", async ({ page, scenario }) => {
  await open(page);
  const rail = await expandDock(page);
  const favBar = page.getByRole("toolbar", { name: "즐겨찾기 빠른 도구", exact: true });
  await expect(favBar).toHaveCount(0);
  await chooseMore(page, rail, "즐겨찾기 퀵 바");
  await expect(favBar).toBeVisible();
  const favBox = (await favBar.boundingBox())!;
  const axisBox = await page.getByRole("combobox", { name: "가격축 방식" }).boundingBox();
  if (axisBox) {
    const overlaps = favBox.x < axisBox.x + axisBox.width && axisBox.x < favBox.x + favBox.width && favBox.y < axisBox.y + axisBox.height && axisBox.y < favBox.y + favBox.height;
    expect(overlaps).toBe(false);
  }
  await rail.getByRole("button", { name: "드로잉 도구 막대 숨기기", exact: true }).click();
  await expect(favBar).toBeVisible();
  await page.getByTestId("chart-drawing-toggle").first().click();

  await rail.getByRole("button", { name: "선 도구 펼치기", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "수직선 막대에 고정", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(favBar.getByRole("button", { name: "수직선 빠른 도구", exact: true })).toBeVisible();

  await favBar.getByRole("button", { name: "추세선 빠른 도구", exact: true }).click();

  const a = await chartPoint(page, 0.25, 0.6);
  const b = await chartPoint(page, 0.55, 0.35);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);

  const bar = page.getByRole("toolbar", { name: "드로잉 스타일", exact: true });
  await bar.getByRole("button", { name: "선 색 선택", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "선 색", exact: true });
  await expect(picker.getByRole("button", { name: "취소", exact: true })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "선택", exact: true })).toHaveCount(0);
  await picker.getByRole("group", { name: "기본 색상", exact: true }).getByRole("button").first().click();
  await expect(picker).toBeVisible();
  await pollSaved(async () => ((await drawings(scenario))[0]?.style as { line?: { color?: string } } | undefined)?.line?.color).not.toBe("$draw");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await pollSaved(async () => ((await drawings(scenario))[0]?.style as { line?: { color?: string } } | undefined)?.line?.color).toBe("$draw");

  await bar.getByRole("button", { name: "오른쪽 연장", exact: true }).click();
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ extend: "right" });

  await bar.getByRole("button", { name: "스타일 템플릿", exact: true }).click();
  const tplDialog = page.getByRole("dialog", { name: "스타일 템플릿", exact: true });
  await tplDialog.getByRole("textbox", { name: "새 템플릿 이름", exact: true }).fill("내 추세 프리셋");
  await tplDialog.getByRole("button", { name: "저장", exact: true }).click();
  await expect(tplDialog).toContainText("내 추세 프리셋");
  await pollSaved(async () => scenario.documents.uiPrefs().drawing.styleTemplates[0]?.color).toBe("$draw");
  await tplDialog.getByRole("textbox", { name: "새 템플릿 이름", exact: true }).fill("내 추세 프리셋");
  await expect(tplDialog.getByRole("button", { name: "덮어쓰기", exact: true })).toBeVisible();
  await tplDialog.getByRole("button", { name: "덮어쓰기", exact: true }).click();
  await pollSaved(async () => scenario.documents.uiPrefs().drawing.styleTemplates.length).toBe(1);
  await page.keyboard.press("Escape");

  await chooseMore(page, rail, "개체 트리");
  const tree = page.getByRole("complementary", { name: "드로잉 개체 트리", exact: true });
  await expect(tree).toBeVisible();
  await expect(tree.getByRole("listitem")).toHaveCount(1);
  await tree.getByRole("button", { name: "숨기기", exact: true }).click();
  await expect.poll(async () => (await mirror(page)).length).toBe(0);
  await expect(bar).toBeHidden();
  await tree.getByRole("button", { name: "보이기", exact: true }).click();
  await expect.poll(async () => (await mirror(page)).length).toBe(1);

  await chooseMore(page, rail, "모든 드로잉 숨기기");
  await expect(tree.getByRole("listitem").first()).toHaveAttribute("data-hidden", "true");
  await chooseMore(page, rail, "모든 드로잉 숨기기");

  await chooseMore(page, rail, "모든 드로잉 잠그기");
  await expect(drawingDock(page).getByRole("button", { name: "드로잉 도구 더 보기", exact: true })).toHaveAttribute("data-tone", "warn");
  await cell(page).focus();
});

test("멀티 선택 배지·개체 트리 Ctrl 다중 선택·템플릿 일괄 적용·Ctrl 드래그 복제가 동작한다", async ({ page, scenario }) => {
  await open(page);
  await cell(page).focus();
  await page.keyboard.press("G");
  const p1 = await chartPoint(page, 0.25, 0.55);
  const p2 = await chartPoint(page, 0.45, 0.35);
  await page.keyboard.press("T");
  await page.mouse.move(p1.x, p1.y);
  await page.mouse.down();
  await page.mouse.move(p2.x, p2.y, { steps: 8 });
  await page.mouse.up();
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);

  const hSpot = await chartPoint(page, 0.55, 0.48);
  await cell(page).focus();
  await page.keyboard.press("H");
  await page.mouse.click(hSpot.x, hSpot.y);
  await pollSaved(async () => (await drawings(scenario)).length).toBe(2);

  const r = (await chartOf(cell(page)).boundingBox())!;
  await cell(page).focus();
  await page.keyboard.down("Control");
  await page.mouse.move(r.x + r.width * 0.2, r.y + r.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * 0.65, r.y + r.height * 0.65, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Control");

  const bar = page.getByRole("toolbar", { name: "드로잉 스타일", exact: true });
  await expect(bar).toContainText("2개 선택");
  await bar.getByRole("button", { name: "스타일 템플릿", exact: true }).click();
  await page.getByRole("dialog", { name: "스타일 템플릿", exact: true }).getByRole("button", { name: /주봉 저항선/ }).click();
  await pollSaved(async () => (await drawings(scenario)).every((d) => (d.style as { line?: { color?: string; width?: number } }).line?.color === "$up" && (d.style as { line?: { width?: number } }).line?.width === 3)).toBe(true);

  const rail = await expandDock(page);
  await chooseMore(page, rail, "개체 트리");
  const tree = page.getByRole("complementary", { name: "드로잉 개체 트리", exact: true });
  const rows = tree.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await rows.first().locator(".draw-tree-name").click();
  await expect(bar).not.toContainText("2개 선택");
  await page.keyboard.down("Control");
  await rows.nth(1).locator(".draw-tree-name").click();
  await page.keyboard.up("Control");
  await expect(bar).toContainText("2개 선택");
  await chooseMore(page, rail, "개체 트리");

  const items = await settledMirror(page);
  const after = (await chartOf(cell(page)).boundingBox())!;
  const trend = items.find((item) => item.tool === "trendline")!;
  const midX = after.x + (trend.points[0]!.x + trend.points[1]!.x) / 2;
  const midY = after.y + (trend.points[0]!.y + trend.points[1]!.y) / 2;
  await page.keyboard.down("Control");
  await page.mouse.move(midX, midY);
  await page.mouse.down();
  await page.mouse.move(midX + 20, midY + 25, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Control");
  await pollSaved(async () => (await drawings(scenario)).length).toBe(4);
});
