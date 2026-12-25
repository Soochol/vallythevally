import { cell, chartOf, expect, pollSaved, test } from "./harness";
import { chartPoint, drawings, expandDock, mirror, open, settledMirror } from "./drawing-probe";
import { styleBarOf, lineButton, lineDialog, pickLineWidth } from "./drawing-style";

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

test("선 창의 색·템플릿과 드로잉 목록이 함께 동작한다", async ({ page, scenario }) => {
  await open(page);
  const rail = await expandDock(page);
  await rail.getByRole("button", { name: "추세선 고정 도구", exact: true }).click();
  const a = await chartPoint(page, 0.25, 0.6);
  const b = await chartPoint(page, 0.55, 0.35);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);

  const bar = styleBarOf(page);
  const line = lineDialog(page);
  const savedLine = async () => ((await drawings(scenario))[0]?.style as { line?: { color?: string } } | undefined)?.line;
  await lineButton(bar).click();
  await line.getByRole("group", { name: "선 색", exact: true }).getByRole("button").first().click();
  await expect(line).toBeVisible();
  await pollSaved(async () => (await savedLine())?.color).not.toBe("$draw");
  await page.keyboard.press("Escape");
  await expect(line).toBeHidden();
  await pollSaved(async () => (await savedLine())?.color).toBe("$draw");

  await lineButton(bar).click();
  const saveAs = async (submit: string) => {
    await line.getByRole("button", { name: "+ 지금 모양 저장", exact: true }).click();
    await line.getByRole("textbox", { name: "새 템플릿 이름", exact: true }).fill("내 추세 프리셋");
    await line.getByRole("button", { name: submit, exact: true }).click();
  };
  await saveAs("저장");
  await expect(line).toContainText("내 추세 프리셋");
  await pollSaved(async () => scenario.documents.uiPrefs().drawing.styleTemplates[0]?.color).toBe("$draw");
  await saveAs("덮어쓰기");
  await pollSaved(async () => scenario.documents.uiPrefs().drawing.styleTemplates.length).toBe(1);
  await line.getByRole("button", { name: "주봉 저항선", exact: true }).click();
  await pollSaved(savedLine).toMatchObject({ color: "$up", width: 3 });
  await lineButton(bar).click();
  await expect(line).toBeHidden();

  const listButton = rail.getByRole("button", { name: "드로잉 목록", exact: true });
  await listButton.click();
  const list = page.getByRole("complementary", { name: "드로잉 목록", exact: true });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await list.getByRole("listitem").hover();
  await list.getByRole("button", { name: "숨기기", exact: true }).click();
  await expect.poll(async () => (await mirror(page)).length).toBe(0);
  await expect(bar).toBeHidden();
  await list.getByRole("button", { name: "보이기", exact: true }).click();
  await expect.poll(async () => (await mirror(page)).length).toBe(1);

  await list.getByRole("button", { name: "모두 숨기기", exact: true }).click();
  await expect(list.getByRole("listitem").first()).toHaveAttribute("data-hidden", "true");
  await expect(listButton).toHaveAttribute("data-notice", "true");
  await list.getByRole("button", { name: "모두 보이기", exact: true }).click();
  await expect(listButton).not.toHaveAttribute("data-notice", "true");
  await list.getByRole("button", { name: "모두 잠그기", exact: true }).click();
  await expect(listButton).toHaveAttribute("data-notice", "true");
});

test("드로잉 목록에서 줄을 끌어 놓으면 앞뒤 순서가 바뀐다", async ({ page, scenario }) => {
  await open(page);
  for (const fy of [0.35, 0.55]) {
    await cell(page).focus();
    await page.keyboard.press("H");
    const at = await chartPoint(page, 0.5, fy);
    await page.mouse.click(at.x, at.y);
  }
  await pollSaved(async () => (await drawings(scenario)).length).toBe(2);
  const frontId = async () => [...(await drawings(scenario))].sort((x, y) => y.z - x.z)[0]!.id;
  const before = await frontId();
  await (await expandDock(page)).getByRole("button", { name: "드로잉 목록", exact: true }).click();
  const rows = page.getByRole("complementary", { name: "드로잉 목록", exact: true }).getByRole("listitem");
  await rows.nth(1).dragTo(rows.nth(0), { targetPosition: { x: 40, y: 3 } });
  await pollSaved(frontId).not.toBe(before);
});

test("여러 개 선택 표시·드로잉 목록 Ctrl 다중 선택·선 모양 일괄 적용·Ctrl 드래그 복제가 동작한다", async ({ page, scenario }) => {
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
  await expect(bar).toContainText("2개");
  await pickLineWidth(lineButton(bar), "3");
  await pollSaved(async () => (await drawings(scenario)).map((d) => (d.style as { line?: { width?: number } }).line?.width)).toEqual([3, 3]);

  const rail = await expandDock(page);
  await rail.getByRole("button", { name: "드로잉 목록", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "드로잉 목록", exact: true });
  const rows = tree.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await rows.first().locator(".draw-tree-name").click();
  await expect(bar).not.toContainText("2개");
  await page.keyboard.down("Control");
  await rows.nth(1).locator(".draw-tree-name").click();
  await page.keyboard.up("Control");
  await expect(bar).toContainText("2개");
  await rail.getByRole("button", { name: "드로잉 목록", exact: true }).click();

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
