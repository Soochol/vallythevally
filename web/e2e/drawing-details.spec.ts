import type { Locator, Page } from "@playwright/test";
import { cell, expect, pollSaved, test } from "./harness";
import { chartPoint, drawingDock, drawings, mirror, open } from "./drawing-probe";
import { lineButton, pickLineWidth, unfold } from "./drawing-style";

test.use({ viewport: { width: 1440, height: 900 } });

interface PaintedLabel { color: string; background: [number, number, number, number] }
declare global { interface Window { paintedPriceLabels: PaintedLabel[] } }

function installLabelProbe() {
  window.paintedPriceLabels = [];
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (value, x, y, maxWidth) {
    const box = this.canvas.getBoundingClientRect();
    if (box.width > 0 && box.width <= 120 && /^[\d,.]+$/.test(value)) {
      const transform = this.getTransform();
      const ratio = this.canvas.width / box.width;
      const pixel = this.getImageData(Math.max(0, Math.round(x * transform.a + transform.e - 2 * ratio)), Math.round(y * transform.d + transform.f), 1, 1).data;
      window.paintedPriceLabels.push({ color: String(this.fillStyle), background: [pixel[0]!, pixel[1]!, pixel[2]!, pixel[3]!] });
    }
    return fillText.call(this, value, x, y, maxWidth);
  };
}

const channels = (css: string): [number, number, number] => {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(css.trim());
  if (hex) return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16)];
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css.trim());
  if (!rgb) throw new Error(`색을 읽을 수 없습니다: ${css}`);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
};
const luminance = ([r, g, b]: readonly number[]) => {
  const [lr, lg, lb] = [r!, g!, b!].map((value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
};
const contrast = (a: readonly number[], b: readonly number[]) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
};

const drawColor = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--draw").trim());

async function placeWith(page: Page, key: string, spots: readonly (readonly [number, number])[], drag = false) {
  await cell(page).focus();
  await page.keyboard.press(key);
  const [first, second] = await Promise.all(spots.map(([fx, fy]) => chartPoint(page, fx, fy)));
  await page.mouse.move(first!.x, first!.y, { steps: 4 });
  if (drag) {
    await page.mouse.down();
    await page.mouse.move(second!.x, second!.y, { steps: 10 });
    await page.mouse.up();
    return;
  }
  await page.mouse.click(first!.x, first!.y);
  await page.mouse.move(second!.x, second!.y, { steps: 4 });
  await page.mouse.click(second!.x, second!.y);
}

const detailsDialog = (page: Page, title: string) => page.getByRole("dialog", { name: `${title} 설정`, exact: true });

async function placeFibAndOpenDetails(page: Page) {
  await open(page);
  await placeWith(page, "F", [[0.1, 0.3], [0.22, 0.6]]);
  await expect.poll(async () => (await mirror(page)).some((d) => d.tool === "fib" && d.selected)).toBe(true);
  await page.getByRole("button", { name: "드로잉 설정", exact: true }).click();
  const dialog = detailsDialog(page, "피보나치 되돌림");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("화면에 없는 요소입니다");
  return found;
}

test("피보나치 설정 창은 탭 없이 스타일 막대 옆에 320px로 뜨고 주기 프리셋이 동작한다", async ({ page }) => {
  const dialog = await placeFibAndOpenDetails(page);
  const frame = await box(dialog);
  expect(frame.width).toBeLessThanOrEqual(322);
  const topbar = await box(page.getByRole("toolbar", { name: "차트 도구 막대", exact: true }));
  expect(frame.y).toBeGreaterThanOrEqual(topbar.y + topbar.height);
  const bar = await box(page.getByRole("toolbar", { name: "드로잉 스타일", exact: true }));
  expect(frame.x >= bar.x + bar.width || frame.x + frame.width <= bar.x).toBe(true);
  await expect(dialog.getByRole("tab")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "기본 스타일로", exact: true })).toBeVisible();

  await unfold(dialog, "보이는 봉 주기");
  await expect(dialog.getByRole("checkbox", { name: "일", exact: true })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "주", exact: true })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "1분", exact: true })).not.toBeChecked();
  await dialog.getByRole("button", { name: "분봉만", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: "1분", exact: true })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "일", exact: true })).not.toBeChecked();
});

test("피보나치 수준 줄은 한 줄에 켜기·값·색·지우기를 겹치지 않게 둔다", async ({ page }) => {
  const dialog = await placeFibAndOpenDetails(page);
  const rows = dialog.getByRole("group", { name: /^수준 \d+$/ });
  expect(await rows.count()).toBeGreaterThanOrEqual(5);
  for (const index of [0, 3]) {
    const row = rows.nth(index);
    const name = `수준 ${index + 1}`;
    const rowBox = await box(row);
    expect(rowBox.height).toBeLessThanOrEqual(32);
    await row.hover();
    const boxes = await Promise.all([
      row.getByRole("switch", { name: `${name} 켜기`, exact: true }),
      row.getByLabel(`${name} 값`, { exact: true }),
      row.getByRole("button", { name: `${name} 색 선택`, exact: true }),
      row.getByRole("button", { name: `${name} 지우기`, exact: true }),
    ].map(box));
    const centers = boxes.map((b) => b.y + b.height / 2);
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(2);
    boxes.forEach((b, i) => {
      if (i > 0) expect(b.x).toBeGreaterThanOrEqual(boxes[i - 1]!.x + boxes[i - 1]!.width - 1);
    });
  }
});

test("고른 추세선의 가격 꼬리표는 글자와 바탕의 대비가 4.5:1 이상이다", async ({ page }) => {
  await page.addInitScript(installLabelProbe);
  await open(page);
  await placeWith(page, "T", [[0.3, 0.7], [0.6, 0.3]], true);
  await expect.poll(async () => (await mirror(page)).some((d) => d.tool === "trendline" && d.selected)).toBe(true);
  await page.mouse.move(5, 5);
  const ink = channels(await drawColor(page));
  const inked = async () => (await page.evaluate(() => window.paintedPriceLabels)).filter((label) => label.background[3] === 255 && channels(label.color).every((value, i) => value === ink[i]));
  await expect.poll(async () => (await inked()).length).toBeGreaterThanOrEqual(2);
  const labels = await inked();
  for (const label of labels) expect(contrast(channels(label.color), label.background)).toBeGreaterThanOrEqual(4.5);
});

test("새로 그린 추세선의 색은 강조색이 아니다", async ({ page, scenario }) => {
  await open(page);
  await placeWith(page, "T", [[0.3, 0.7], [0.6, 0.3]], true);
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);
  const saved = (await drawings(scenario))[0]!.style as { line: { color: string } };
  const resolved = await page.evaluate((color) => {
    const rgb = (css: string) => {
      const probe = document.createElement("i");
      probe.style.color = css;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
    return { drawn: rgb(color.startsWith("$") ? token(color.slice(1)) : color), accent: rgb(token("accent")) };
  }, saved.line.color);
  expect(resolved.drawn).not.toBe("rgb(199, 243, 107)");
  expect(resolved.drawn).not.toBe(resolved.accent);
});

test("그룹 버튼을 누르면 마지막 도구가 골라지고 우클릭이나 길게 누르면 그룹 메뉴가 열린다", async ({ page }) => {
  await open(page);
  const dock = drawingDock(page);
  const menu = page.getByRole("menu", { name: "선 도구", exact: true });
  const first = dock.getByRole("button", { name: "반직선", exact: true });
  await first.click({ button: "right" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: /^수직선/ }).click();
  await expect(dock.getByRole("button", { name: "수직선", exact: true })).toHaveAttribute("aria-pressed", "true");
  await dock.getByRole("button", { name: "선택 도구", exact: true }).click();
  const last = dock.getByRole("button", { name: "수직선", exact: true });
  await expect(last).toHaveAttribute("aria-pressed", "false");
  await last.click();
  await expect(last).toHaveAttribute("aria-pressed", "true");
  await expect(menu).toHaveCount(0);

  await last.click({ button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  const spot = await box(last);
  await dock.getByRole("button", { name: "선택 도구", exact: true }).click();
  await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await page.mouse.down();
  await expect(menu).toBeVisible();
  await page.mouse.up();
  await expect(last).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");

  await last.focus();
  await page.keyboard.press("ArrowRight");
  await expect(menu).toBeVisible();
});

test("드로잉 막대의 단축키 단추는 단축키 판을 처음부터 열고 왼쪽 묶음을 누르면 오른쪽 목록이 그 자리로 간다", async ({ page }) => {
  await open(page);
  await drawingDock(page).getByRole("button", { name: "단축키", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "단축키", exact: true });
  await expect(sheet).toBeVisible();
  const drawing = sheet.getByRole("region", { name: "드로잉", exact: true });
  await expect(sheet.getByRole("region", { name: "찾기·이동", exact: true })).toBeInViewport();
  await expect(drawing.getByRole("heading")).not.toBeInViewport();
  const group = sheet.getByRole("navigation", { name: "단축키 묶음" }).getByRole("button", { name: "드로잉", exact: true });
  await group.click();
  await expect(drawing.getByRole("heading")).toBeInViewport();
  await expect(group).toHaveAttribute("aria-current", "true");
  for (const title of ["그리기", "고르기", "옮기기·복제", "지우기"]) await expect(sheet.getByRole("region", { name: `드로잉 ${title}`, exact: true })).toBeAttached();
});

test("설정은 취소·확인 없이 즉시 저장하고 닫기·바깥 클릭은 1회 Undo로 묶으며 Esc만 세션 전체를 되돌린다", async ({ page, scenario }) => {
  await open(page);
  await placeWith(page, "T", [[0.25, 0.7], [0.55, 0.35]], true);
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);
  const initial = (await drawings(scenario))[0]!;

  await page.getByRole("button", { name: "드로잉 설정", exact: true }).click();
  const dialog = detailsDialog(page, "추세선");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "취소", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "확인", exact: true })).toHaveCount(0);

  await pickLineWidth(lineButton(dialog), "4");
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { width: 4 } });

  await unfold(dialog, "좌표");
  const startPrice = dialog.getByLabel("시작 가격", { exact: true });
  await startPrice.fill("");
  expect((await drawings(scenario))[0]!.points[0]!.price).toBe(initial.points[0]!.price);
  const nextPrice = initial.points[0]!.price + 25;
  await startPrice.fill(String(nextPrice));
  await pollSaved(async () => (await drawings(scenario))[0]?.points[0]?.price).toBe(nextPrice);

  await unfold(dialog, "보이는 봉 주기");
  await dialog.getByRole("button", { name: "모두", exact: true }).click();
  await pollSaved(async () => (await drawings(scenario))[0]?.periods).toBeNull();

  await page.mouse.click(10, 10);
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "드로잉 설정", exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "설정 닫기", exact: true }).click();
  await expect(dialog).toBeHidden();

  await cell(page).focus();
  await page.keyboard.press("Control+z");
  await pollSaved(async () => (await drawings(scenario))[0]).toMatchObject({
    style: initial.style,
    points: initial.points,
    periods: initial.periods,
  });

  await page.keyboard.press("Control+y");
  await pollSaved(async () => (await drawings(scenario))[0]).toMatchObject({
    style: { line: { width: 4 } },
    periods: null,
  });
  expect((await drawings(scenario))[0]!.points[0]!.price).toBe(nextPrice);
  const settled = (await drawings(scenario))[0]!;

  await page.getByRole("button", { name: "드로잉 설정", exact: true }).click();
  await expect(dialog).toBeVisible();
  await pickLineWidth(lineButton(dialog), "5");
  await pollSaved(async () => (await drawings(scenario))[0]?.style).toMatchObject({ line: { width: 5 } });
  await dialog.getByRole("textbox", { name: "글자", exact: true }).fill("되돌릴 메모");
  await pollSaved(async () => (await drawings(scenario))[0]?.text).toBe("되돌릴 메모");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await pollSaved(async () => (await drawings(scenario))[0]).toMatchObject({
    style: settled.style,
    text: null,
  });

  await cell(page).focus();
  await page.keyboard.press("Control+z");
  await pollSaved(async () => (await drawings(scenario))[0]).toMatchObject({
    style: initial.style,
    points: initial.points,
    periods: initial.periods,
  });
});

test("설정이 열린 상태에서 모바일 폭으로 전환했다 돌아와도 에디터가 해제되어 단축키와 포인터가 잠기지 않는다", async ({ page, scenario }) => {
  const dialog = await placeFibAndOpenDetails(page);
  await expect(dialog).toBeVisible();

  await page.setViewportSize({ width: 640, height: 900 });
  await expect(dialog).toBeHidden();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(dialog).toBeHidden();

  await placeWith(page, "T", [[0.35, 0.7], [0.65, 0.3]], true);
  await pollSaved(async () => (await drawings(scenario)).filter((d) => d.tool === "trendline").length).toBe(1);
});
