import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import { cell, DEFAULT_LAYOUT_ID, expect, reloadChart, test, type Scenario } from "./harness";
import { addDialog, closeAdd, openAdd, openGearDetail, switchOn } from "./indicator-ui";
import { fillCode } from "./code-editor";

const stored = (id: string, name: string, source: string): CustomIndicator => ({ id, name, source, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 });
const GAP = stored("gap", "이격", 'n = param(20, 2, 200, label="기간")\nplot(close - sma(close, n), "이격")');
const MEAN = stored("mean", "내 평균선", 'plot(sma(close, 10), "평균")');
const SESSION = { provider: "google" as const, createdAt: 1 };

const chartSettings = (panels: { id: string; stretch: number }[], indicatorId: string, panel: string) => ({
  v: 2, style: "candle", scale: "normal", compare: [], panels,
  indicators: [{ id: "c1", spec: { kind: "custom", indicatorId, params: {} }, panel, visible: true, style: { colors: [], width: 1, plots: {} } }],
});

function library(scenario: Scenario, ...initial: CustomIndicator[]): Map<string, CustomIndicator> {
  const held = new Map(initial.map((document) => [document.id, document]));
  scenario.on((url) => url.pathname === "/api/setup/custom-indicators", () => ({ body: [...held.values()] }));
  scenario.on((url) => url.pathname.startsWith("/api/setup/custom-indicators/"), (request) => {
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/").at(-1)!);
    if (request.method() === "DELETE") {
      held.delete(id);
      return { status: 204 };
    }
    const document = { ...request.postDataJSON(), updatedAt: 1 } as CustomIndicator;
    held.set(id, document);
    return { body: document };
  });
  return held;
}

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const panel = (page: Page) => page.getByRole("complementary", { name: "지표 코드 판" });
const code = (page: Page) => panel(page).getByRole("textbox", { name: "지표 코드" });
const legend = (page: Page, n = 1) => cell(page, n).locator("[data-indicator-row]");
const dictionary = (page: Page) => panel(page).getByRole("region", { name: "함수 사전" });
const separator = (page: Page, name: string) => page.getByRole("separator", { name });
const openDictionary = (page: Page) => panel(page).getByRole("button", { name: "함수 사전" }).click();
const pickMore = async (page: Page, name: string) => {
  await panel(page).getByRole("button", { name: "더 보기" }).click();
  await page.getByRole("menuitem", { name }).click();
};
const names = (held: Map<string, CustomIndicator>) => () => [...held.values()].map((document) => document.name);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

async function open(page: Page, width = 1600): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const nameField = (page: Page) => panel(page).getByRole("textbox", { name: "지표 이름" });
const status = (page: Page) => panel(page).locator(".ci-saved");
const loadList = (page: Page) => page.getByRole("dialog", { name: "지표 불러오기" });
const close = (page: Page) => panel(page).getByRole("button", { name: "닫기", exact: true }).click();

async function startNew(page: Page): Promise<void> {
  await openAdd(page);
  await addDialog(page).getByRole("button", { name: "새로 만들기" }).click();
  await expect(nameField(page)).toHaveValue("새 지표");
}

async function dragBy(page: Page, handle: Locator, dx: number): Promise<void> {
  const box = await boxOf(handle);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
}

test("코드 판은 상단 바 아래에서 옆 막대를 뺀 화면을 차트와 반씩 채우고 작업 영역의 배치는 바꾸지 않는다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  const workspace = page.getByRole("main", { name: "작업 영역" });
  const before = await boxOf(workspace);
  await startNew(page);

  for (const [width, height] of [[1600, 900], [1280, 720]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => {
      const [stage, sheet] = [await boxOf(page.locator("[data-code-stage]")), await boxOf(panel(page))];
      return { stage: stage.x, gap: sheet.x - (stage.x + stage.width), half: Math.abs(stage.width - sheet.width) <= 1, right: sheet.x + sheet.width, top: sheet.y === stage.y && sheet.y > 30 };
    }).toEqual({ stage: 8, gap: 8, half: true, right: width - 56, top: true });
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => await boxOf(workspace)).toEqual(before);
});

for (const width of [768, 800, 1024]) {
  test(`${width}px에서 코드 판을 열어도 고치는 차트의 왼쪽 끝이 화면 안에 있고 판과 겹치지 않는다`, async ({ page, scenario }) => {
    library(scenario);
    await open(page, width);
    await startNew(page);
    await expect.poll(async () => {
      const [stage, sheet] = [await boxOf(page.locator("[data-code-stage]")), await boxOf(panel(page))];
      return { left: stage.x, apart: sheet.x - (stage.x + stage.width), right: sheet.x + sheet.width };
    }).toEqual({ left: 8, apart: 8, right: width - 56 });
  });
}

test("1440px에서는 차트와 코드 판이 반씩 서고 함수 사전이 코드 오른쪽에 처음 폭으로 열린다", async ({ page, scenario }) => {
  library(scenario);
  await open(page, 1440);
  await startNew(page);
  await expect(separator(page, "코드와 함수 사전 경계")).toBeVisible();
  const [stage, sheet] = [await boxOf(page.locator("[data-code-stage]")), await boxOf(panel(page))];
  expect(Math.abs(stage.width - sheet.width)).toBeLessThanOrEqual(1);
  const [field, list] = [await boxOf(code(page)), await boxOf(dictionary(page))];
  expect(Math.round(list.width)).toBe(264);
  expect(list.x).toBeGreaterThanOrEqual(field.x + field.width);
});

test("좁은 창에서는 함수 사전을 접은 채 열고, 켜면 코드 아래에 놓여 코드 한 줄을 읽고 쓸 수 있다", async ({ page, scenario }) => {
  library(scenario);
  await open(page, 768);
  await startNew(page);
  await expect(code(page)).toBeVisible();
  await expect(dictionary(page)).toHaveCount(0);

  await openDictionary(page);
  await expect(dictionary(page)).toBeVisible();
  await expect(separator(page, "코드와 함수 사전 경계")).toHaveCount(0);
  const line = 'plot(sma(close, 20), "평균")';
  await fillCode(code(page), line);
  await expect(code(page)).toHaveText(line);
  const written = panel(page).locator(".cm-line").first();
  await expect.poll(async () => (await boxOf(written)).height).toBeLessThanOrEqual(48);
  const [field, list, sheet] = [await boxOf(code(page)), await boxOf(dictionary(page)), await boxOf(panel(page))];
  expect(field.width).toBeGreaterThanOrEqual(200);
  expect(list.y).toBeGreaterThanOrEqual(field.y + field.height);
  console.log(`768px 판 ${sheet.width}px, 코드 칸 ${field.width}px`);
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "code-panel-768-dictionary.png") });

  await openDictionary(page);
  await expect(dictionary(page)).toHaveCount(0);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "code-panel-768.png") });

  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(dictionary(page)).toBeVisible();
  await expect(separator(page, "코드와 함수 사전 경계")).toBeVisible();
});

test("차트와 코드, 코드와 사전 사이의 경계를 끌면 폭이 바뀌고 다시 열어도 남으며, 두 번 누르면 처음 폭이다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);
  const chartEdge = separator(page, "차트와 코드 경계");
  const dictionaryEdge = separator(page, "코드와 함수 사전 경계");
  const widths = async () => ({ chart: Math.round((await boxOf(cell(page))).width), panel: Math.round((await boxOf(panel(page))).width), dictionary: Math.round((await boxOf(dictionary(page))).width) });
  const first = await widths();

  await dragBy(page, chartEdge, -200);
  await expect.poll(widths).toEqual({ ...first, chart: first.chart - 200, panel: first.panel + 200 });
  await dragBy(page, dictionaryEdge, -100);
  const moved = { chart: first.chart - 200, panel: first.panel + 200, dictionary: first.dictionary + 100 };
  await expect.poll(widths).toEqual(moved);

  await close(page);
  await startNew(page);
  await expect.poll(widths).toEqual(moved);

  await dragBy(page, chartEdge, -1500);
  await expect.poll(async () => (await widths()).chart).toBeGreaterThanOrEqual(340);
  await dragBy(page, chartEdge, 1500);
  await expect.poll(async () => (await widths()).panel).toBe(440);

  await chartEdge.dblclick();
  await dictionaryEdge.dblclick();
  await expect.poll(widths).toEqual(first);
  await chartEdge.press("ArrowRight");
  await expect.poll(async () => (await widths()).chart).toBe(first.chart + 24);
});

test("함수 사전은 단추로 켜고 끄며, 끄면 코드가 그 자리까지 넓어진다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);
  await expect(dictionary(page)).toBeVisible();
  const narrow = (await boxOf(code(page))).width;
  await openDictionary(page);
  await expect(dictionary(page)).toHaveCount(0);
  await expect(separator(page, "코드와 함수 사전 경계")).toHaveCount(0);
  await expect.poll(async () => (await boxOf(code(page))).width).toBeGreaterThan(narrow + 100);
  await close(page);
  await startNew(page);
  await expect(dictionary(page)).toHaveCount(0);
});

test("줄을 옮겨도 코드가 밀리지 않고, 줄의 그래프를 눌러 고른 색이 차트와 그래프에 바로 나온다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  await startNew(page);
  await openDictionary(page);
  await fillCode(code(page), 'plot(sma(close, 5), "빠름")\nplot(sma(close, 20), "느림")\nplot(sma(close, 60), "아주 느림")');
  const line = (index: number) => code(page).locator(".cm-line").nth(index);
  const lookButton = (name: string) => panel(page).getByRole("button", { name: `${name} 색과 모양`, exact: true });
  const dialog = page.getByRole("dialog", { name: "느림 색과 모양", exact: true });
  const tops = async () => Promise.all([0, 1, 2].map(async (index) => (await boxOf(line(index))).y));

  await line(0).click();
  const before = await tops();
  await line(1).click();
  await expect(panel(page).locator(".ci-help")).not.toBeEmpty();
  expect(await tops()).toEqual(before);

  await lookButton("느림").click();
  await expect(dialog).toBeVisible();
  const box = await boxOf(dialog);
  expect(box.x + box.width).toBeLessThanOrEqual(1600);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  await dialog.getByRole("button", { name: /^강한 파랑 / }).click();
  await expect(panel(page).locator('.ci-value[data-line="2"] path').first()).toHaveAttribute("style", /pal-blue-strong/);
  await dialog.getByRole("button", { name: "점선", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "점선", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => JSON.stringify([...held.values()])).toContain('"dash":"dotted"');
  await dialog.getByRole("switch", { name: "느림 보이기" }).click();
  await expect(dialog.getByRole("switch", { name: "느림 보이기" })).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(panel(page)).toBeVisible();

  await line(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" # 끝");
  await expect(line(2)).toHaveText('plot(sma(close, 60), "아주 느림") # 끝');
});

test("Esc는 열린 것부터 하나씩 닫고, 남은 것이 없으면 코드 판을 닫아 처음 화면으로 돌아간다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const before = await boxOf(cell(page));
  await startNew(page);
  await fillCode(code(page), 'plot(sma(close, 5), "빠름")');
  await expect.poll(names(held)).toEqual(["새 지표"]);

  const search = dictionary(page).getByRole("searchbox");
  await search.fill("wma");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(panel(page)).toBeVisible();

  await code(page).press("Control+End");
  await page.keyboard.type("\nsm");
  await expect(page.locator(".cm-tooltip-autocomplete")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-tooltip-autocomplete")).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");

  await panel(page).getByRole("button", { name: "빠름 색과 모양" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "빠름 색과 모양" })).toHaveCount(0);
  await expect(panel(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => boxOf(cell(page))).toEqual(before);
  await expect(legend(page).filter({ hasText: "새 지표" })).toBeVisible();
  expect(held.size).toBe(1);
});

test("함수 사전 찾기 칸의 지우기는 x 둘레를 눌러도 지운다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);
  const search = dictionary(page).getByRole("searchbox");
  const { width, height } = await boxOf(search);
  for (const [fromRight, y] of [[8, height / 2], [28, height / 2], [18, 3], [18, height - 3]] as const) {
    await search.fill("wma");
    await search.click({ position: { x: width - fromRight, y } });
    await expect(search, `오른쪽에서 ${fromRight}px, 위에서 ${y}px`).toHaveValue("");
  }
});

test("함수 사전의 세 탭은 넓으면 두 열로 맞고 좁아도 잘리지 않으며, 올리면 넣기가 나온다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);
  const rows = dictionary(page).locator(".fd-row");
  const cut = () => rows.evaluateAll((all) => all.filter((row) => row.scrollWidth > row.clientWidth).length);
  const expectNothingCut = async () => {
    for (const tab of ["예시", "함수", "재료"]) {
      await dictionary(page).getByRole("button", { name: tab, exact: true }).click();
      expect(await cut()).toBe(0);
    }
  };
  await expectNothingCut();
  await dragBy(page, separator(page, "차트와 코드 경계"), -400);
  await dragBy(page, separator(page, "코드와 함수 사전 경계"), -300);
  await expect.poll(async () => (await boxOf(dictionary(page))).width).toBeGreaterThan(400);
  await expectNothingCut();
  const starts = await rows.locator("code").evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().x)));
  expect(new Set(starts).size).toBe(1);
  await dictionary(page).getByRole("searchbox").fill("wma");
  const row = dictionary(page).getByRole("group", { name: "가중 이동평균" });
  const put = row.getByRole("button", { name: "가중 이동평균 넣기" });
  await page.mouse.move(0, 0);
  await expect(put).toHaveCSS("opacity", "0");
  await row.hover();
  await expect(put).toHaveCSS("opacity", "1");
  await put.click();
  await expect(code(page)).toContainText("wma(close, 20)");
});

test("새 지표를 열고 아무것도 적지 않고 닫으면 차트의 선도 저장한 지표도 남지 않는다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const before = await legend(page).count();
  await startNew(page);
  await expect(status(page)).toHaveText("코드를 넣으면 저장됨");

  await close(page);
  await expect(panel(page)).toHaveCount(0);
  await expect(legend(page)).toHaveCount(before);
  expect(held.size).toBe(0);
});

test("예시를 고르면 코드와 이름과 설명이 채워지고 계정에 저장됐다고 보인다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  await startNew(page);

  await dictionary(page).getByRole("button", { name: "20일 평균선 그리기 넣기" }).click();
  await expect(nameField(page)).toHaveValue("20일 평균선 그리기");
  await expect(panel(page).getByRole("textbox", { name: "지표 설명" })).not.toHaveValue("");
  await expect(status(page)).toHaveText("저장됨");
  await expect(legend(page).filter({ hasText: "20일 평균" })).toHaveCount(1);
  await expect.poll(names(held)).toEqual(["20일 평균선 그리기"]);
});

test("코드를 고치면 선과 조절 막대가 따라오고, 틀린 코드는 줄과 이유를 보이며 차트는 마지막 그림을 둔다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  await startNew(page);

  await fillCode(code(page), 'k = param(2, 1, 5, label="배수")\nplot(close * k, "곱")');
  const row = legend(page).filter({ hasText: "곱" });
  await expect(row).toContainText(/곱 [\d,]+/);
  const doubled = await row.innerText();
  await code(page).locator(".cm-line").first().click();
  await panel(page).getByRole("slider", { name: "배수" }).press("ArrowRight");
  await expect(row).not.toHaveText(doubled, { useInnerText: true });
  const tripled = await row.innerText();
  await expect.poll(names(held)).toEqual(["새 지표"]);

  await fillCode(code(page), 'plot(clos, "곱")');
  await expect(status(page)).toHaveText("저장 안 됨");
  await expect(panel(page).getByRole("button", { name: /^1줄: / })).toBeVisible();
  await expect(row).toHaveText(tripled, { useInnerText: true });
});

test("함수 사전에서 눌러서, 키보드로, 코드에 끌어서, 차트에 끌어서 넣는다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);

  await dictionary(page).getByRole("button", { name: "20일 평균선 그리기 넣기" }).click();
  await expect(code(page)).toContainText('plot(sma(close, 20), "20일 평균")');

  const search = dictionary(page).getByRole("searchbox", { name: "함수 사전에서 찾기" });
  await search.fill("이격도");
  await search.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(code(page)).toContainText('"이격도"');

  await search.fill("");
  const recipe = (name: RegExp) => dictionary(page).getByRole("group", { name }).first();
  await recipe(/^.*하루에 보통 몇 퍼센트/).dragTo(code(page));
  await expect(code(page)).toContainText("atr(14)");

  await recipe(/^.*고점에서 얼마나/).dragTo(cell(page));
  await expect(code(page)).toContainText("highest(high, 60)");
  await expect(legend(page).filter({ hasText: "고점 대비" })).toHaveCount(1);
});

test("기본 지표의 코드는 고치기 전에는 아무것도 바꾸지 않고, 고치면 복사본이 그 자리를 대신하며 되돌릴 수 있다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const builtin = cell(page).getByRole("button", { name: "이동평균 5 설정 열기" });
  await expect(builtin).toHaveCount(1);
  const openCode = async () => {
    await (await openGearDetail(page, "이동평균")).getByRole("button", { name: "코드 열기" }).click();
    await expect(status(page)).toHaveText("고치면 복사본이 생김");
    await expect(code(page)).toContainText("plot(sma(close, 5)");
  };

  await openCode();
  await close(page);
  await expect(panel(page)).toHaveCount(0);
  await expect(builtin).toHaveCount(1);
  await expect(cell(page)).not.toContainText("이동평균 2");
  expect(held.size).toBe(0);

  await openCode();
  await dragBy(page, code(page).locator(".ci-num").first(), 60);
  await expect(builtin).toHaveCount(0);
  await expect(code(page)).not.toContainText("plot(sma(close, 5)");
  await expect(status(page)).toHaveText("고치면 복사본이 생김");
  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(builtin).toHaveCount(1);
  expect(held.size).toBe(0);

  await fillCode(code(page), 'plot(sma(close, 7), "7")');
  await expect(cell(page)).toContainText("이동평균 2");
  await expect(builtin).toHaveCount(0);
  await expect.poll(names(held)).toEqual(["이동평균 2"]);

  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(cell(page)).not.toContainText("이동평균 2");
  await expect(builtin).toHaveCount(1);
  await expect.poll(names(held)).toEqual([]);
});

test("복사본은 판을 닫았다 열어도 처음 코드로 되돌릴 수 있다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  await (await openGearDetail(page, "이동평균")).getByRole("button", { name: "코드 열기" }).click();
  await pickMore(page, "복사본 만들기");
  await expect(status(page)).toContainText("복사본을 만들었습니다");
  await expect.poll(names(held)).toEqual(["이동평균 2"]);
  await fillCode(code(page), 'plot(sma(close, 7), "7")');
  await expect.poll(() => [...held.values()][0]!.source).toContain('plot(sma(close, 7), "7")');
  await close(page);

  const detail = await openGearDetail(page, "이동평균 2");
  await detail.getByRole("button", { name: "코드 열기" }).click();
  await pickMore(page, "처음 코드로");
  await expect(code(page)).toContainText("plot(sma(close, 5)");
  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(code(page)).toContainText("plot(sma(close, 7)");
});

test("불러오기에서 차트에 없던 지표를 열고, 내 지표를 복사하고 지우고 되돌린다", async ({ page, scenario }) => {
  const held = library(scenario, MEAN);
  await open(page);
  await startNew(page);
  const openLoad = () => panel(page).getByRole("button", { name: "불러오기" }).click();

  await openLoad();
  await loadList(page).getByRole("textbox", { name: "불러올 지표 찾기" }).fill("rsi");
  await page.keyboard.press("Enter");
  await expect(code(page)).toContainText("rsi(close, 14)");
  await expect(cell(page).getByRole("button", { name: /^RSI( .*)? 설정 열기$/ })).toHaveCount(1);

  await openLoad();
  await loadList(page).getByRole("button", { name: /^내 평균선/ }).first().hover();
  await loadList(page).getByRole("button", { name: "내 평균선 복사" }).click();
  await expect.poll(names(held)).toEqual(["내 평균선", "내 평균선 복사본"]);

  await loadList(page).getByRole("button", { name: /^내 평균선 복사본/ }).first().hover();
  await loadList(page).getByRole("button", { name: "내 평균선 복사본 지우기" }).click();
  await expect.poll(names(held)).toEqual(["내 평균선"]);
  await loadList(page).getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect.poll(() => names(held)().sort()).toEqual(["내 평균선", "내 평균선 복사본"]);

  await loadList(page).getByRole("button", { name: /^내 평균선 (차트|\d)/ }).click();
  await expect(nameField(page)).toHaveValue("내 평균선");
  await openLoad();
  await loadList(page).getByRole("button", { name: /^내 평균선 (차트|\d)/ }).hover();
  await loadList(page).getByRole("button", { name: "내 평균선 지우기", exact: true }).click();
  await expect(nameField(page)).toHaveValue("새 지표");
  await expect.poll(names(held)).toEqual(["내 평균선 복사본"]);
  await loadList(page).getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect.poll(() => names(held)().sort()).toEqual(["내 평균선", "내 평균선 복사본"]);
});

test("더 보기에서 지금 연 내 지표를 지우고 판에 뜬 되돌리기로 살린다", async ({ page, scenario }) => {
  const held = library(scenario, MEAN);
  await open(page);
  await switchOn(page, "내 평균선");
  await closeAdd(page);
  await (await openGearDetail(page, "내 평균선")).getByRole("button", { name: "코드 열기" }).click();
  const row = legend(page).filter({ hasText: "내 평균선" });
  await expect(row).toHaveCount(1);

  await pickMore(page, "지우기");
  await expect(status(page)).toHaveText("‘내 평균선’ 지움");
  await expect(row).toHaveCount(0);
  await expect.poll(names(held)).toEqual([]);
  await panel(page).getByRole("button", { name: "지운 지표 되돌리기" }).click();
  await expect(nameField(page)).toHaveValue("내 평균선");
  await expect(row).toHaveCount(1);
  await expect.poll(names(held)).toEqual(["내 평균선"]);
});

test("판이 좁아도 머리의 이름과 단추가 겹치거나 넘치지 않고, 코드가 틀려도 코드 자리가 밀리지 않는다", async ({ page, scenario }) => {
  library(scenario, { ...MEAN, description: "열 봉의 평균" });
  await open(page, 1280);
  await switchOn(page, "내 평균선");
  await closeAdd(page);
  await (await openGearDetail(page, "내 평균선")).getByRole("button", { name: "코드 열기" }).click();
  await dragBy(page, separator(page, "차트와 코드 경계"), 1000);
  await expect.poll(async () => (await boxOf(panel(page))).width).toBe(440);

  const actions = await boxOf(panel(page).locator(".ci-head-actions"));
  const title = await boxOf(nameField(page));
  expect(title.x + title.width).toBeLessThanOrEqual(actions.x);
  expect(title.width).toBeGreaterThan(70);
  const about = panel(page).getByRole("textbox", { name: "지표 설명" });
  expect((await boxOf(about)).y).toBeGreaterThanOrEqual(actions.y + actions.height);
  const codeTop = (await boxOf(code(page))).y;
  await fillCode(code(page), "plot(clos");
  await expect(status(page)).toHaveText("저장 안 됨");
  expect((await boxOf(code(page))).y).toBe(codeTop);
  expect(await panel(page).locator(".ci-head-line").evaluate((line) => line.scrollWidth <= line.clientWidth)).toBe(true);
});

test("기본 지표를 고친 뒤 봉 주기를 바꾸고 되돌려도 고친 봉 주기의 기본 지표가 돌아온다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const builtin = cell(page).getByRole("button", { name: "이동평균 5 설정 열기" });
  await (await openGearDetail(page, "이동평균")).getByRole("button", { name: "코드 열기" }).click();
  await fillCode(code(page), 'plot(sma(close, 7), "7")');
  await expect.poll(names(held)).toEqual(["이동평균 2"]);

  const periods = page.locator("[data-code-stage]").getByRole("group", { name: "봉 주기", exact: true });
  await status(page).click();
  await page.keyboard.press("BracketRight");
  await expect(periods.getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect.poll(names(held)).toEqual([]);
  await status(page).click();
  await page.keyboard.press("BracketLeft");
  await expect(periods.getByRole("button", { name: "일", exact: true })).toHaveAttribute("aria-pressed", "true");

  await expect(builtin).toHaveCount(1);
  await expect(cell(page)).not.toContainText("이동평균 2");
});

test("새 지표를 만들고 아무것도 적지 않은 채 새로 고치면 저장한 지표도 차트의 선도 남지 않는다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  const before = await legend(page).count();
  await startNew(page);
  await expect(legend(page)).toHaveCount(before);
  await reloadChart(page);

  await expect(legend(page)).toHaveCount(before);
  expect(JSON.stringify(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows)).not.toContain('"custom"');
  await expect(panel(page)).toHaveCount(0);
  expect(held.size).toBe(0);
});

test("숫자를 바꾸면 그 차트만, 코드를 바꾸면 그 지표를 쓰는 차트 모두가 바뀐다", async ({ page, scenario }) => {
  library(scenario, GAP);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const settings = chartSettings([{ id: "p1", stretch: 1 }], "gap", "p1");
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    placement: {},
    windows: ["005930", "000660"].map((symbol, index) => ({ id: `cell-${index}`, link: null, kind: "chart", symbol, venue: "combined", period: "D", chartSettings: settings })),
  });
  await open(page);
  await expect(legend(page, 2).filter({ hasText: "이격 20" })).toHaveCount(1);

  const detail = await openGearDetail(page, "이격");
  await detail.getByRole("textbox", { name: "기간" }).fill("5");
  await detail.getByRole("textbox", { name: "기간" }).press("Enter");
  await expect(legend(page, 1).filter({ hasText: "이격 5" })).toHaveCount(1);
  await expect(legend(page, 2).filter({ hasText: "이격 20" })).toHaveCount(1);

  await detail.getByRole("button", { name: "코드 열기" }).click();
  await fillCode(code(page), `${GAP.source}\nplot(close, "종가")`);
  for (const chart of [1, 2]) await expect(legend(page, chart).filter({ hasText: "이격" })).toContainText("종가");
});

test("로그인 전에도 만들어 그리고, 저장을 누르면 로그인을 안내하며, 로그인한 뒤에도 고치던 코드가 남는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  scenario.publicMode.visitorAccess = "charts";
  scenario.publicMode.documents.omitLayouts();
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/trades$/.test(url.pathname), () => ({ body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } }));
  scenario.on((url) => /^\/api\/symbols\/[^/]+\/program-trades$/.test(url.pathname), () => ({ body: { symbol: "005930", points: [], skippedRows: 0 } }));
  await open(page);
  await startNew(page);
  await fillCode(code(page), 'plot(close * 2, "두 배")');
  await expect(legend(page).filter({ hasText: "두 배" })).toHaveCount(1);
  await fillCode(code(page), 'plot(close * 2, "두 배")\nplot(clos, "틀림")');

  await panel(page).getByRole("button", { name: "로그인하고 저장" }).click();
  const dialog = page.getByRole("dialog", { name: "로그인" });
  await dialog.getByRole("button", { name: "Google로 로그인" }).click();
  await page.waitForURL(/\/v1\/session\/google\/start/);
  scenario.publicMode.session = SESSION;
  await page.goto("/");

  await expect(code(page)).toContainText('plot(clos, "틀림")');
  await expect(legend(page).filter({ hasText: "두 배" })).toHaveCount(1);
  await expect.poll(() => scenario.publicMode.documents.ids("custom_indicators").length).toBe(1);
});

test("내 지표를 지우면 차트에서 빠지고 바로 되돌릴 수 있다", async ({ page, scenario }) => {
  const held = library(scenario, MEAN);
  await open(page);
  await switchOn(page, "내 평균선");
  const row = legend(page).filter({ hasText: "평균" }).filter({ hasText: "내 평균선" });
  await expect(row).toHaveCount(1);

  await closeAdd(page);
  const detail = await openGearDetail(page, "내 평균선");
  await detail.getByRole("button", { name: "지우기", exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect.poll(names(held)).toEqual([]);
  await expect(page.getByRole("status").filter({ hasText: "‘내 평균선’ 지표를 지웠습니다" })).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(row).toHaveCount(1);
  await expect.poll(names(held)).toEqual(["내 평균선"]);
});

test("없는 내 지표를 가리키는 레이아웃도 오류 없이 열린다", async ({ page, scenario }) => {
  library(scenario);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    placement: {},
    windows: [{
      id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D",
      chartSettings: chartSettings([], "gone", "price"),
    }],
  });
  await open(page);
  await openAdd(page);
  await expect(addDialog(page).getByRole("button", { name: "새로 만들기" })).toBeVisible();
  await expect(legend(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("프로그램 수급과 기준점 VWAP도 코드로 열리고, 고치면 복사본이 차트가 받은 자료로 그린다", async ({ page, scenario }) => {
  const held = library(scenario);
  const sample = scenario.market.page({ symbol: "005930", period: "1m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/program-series$/.test(url.pathname),
    () => ({
      body: {
        symbol: "005930", period: "1m", state: "ready",
        points: bars.map((bar, i) => ({ t: bar.t, netBuyAmountMillionWon: Math.round(9_000 * Math.sin(i / 25)), netBuyQty: 3_000 + i, buyAmountMillionWon: 500, sellAmountMillionWon: 260, programSharePct: 18 + (i % 9) })),
      },
    }),
  );
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = {
    v: 2, style: "candle", scale: "normal", compare: [], panels: [{ id: "flow", stretch: 0.6 }],
    indicators: [
      { id: "vwap", spec: { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: "open", anchorTime: null }, panel: "price", visible: true, style: { colors: [], width: 1 } },
      { id: "program", spec: { kind: "programFlow", view: "lineOscillator", displayMode: "both", aggregation: "cumulative", unit: "eok", showShare: true }, panel: "flow", visible: true, style: { colors: [], width: 1 } },
    ],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    placement: {},
    windows: [{ id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "1m", chartSettings }],
  });
  await open(page);

  const openFrom = async (id: string) => {
    await page.locator(`[data-indicator-row="${id}"] [data-indicator-edit]`).click();
    await page.locator("[data-legend-pop]").getByRole("button", { name: "코드 열기" }).click();
  };
  await openFrom("program");
  await expect(code(page)).toContainText('plot(program_net, "순매수", own_scale=True)');
  await expect(code(page)).toContainText('plot(program_day, "누적")');
  await fillCode(code(page), 'plot(program_net, "순매수", own_scale=True)\nplot(program_day, "당일 누적")\nplot(program_share, "비중", own_scale=True)');
  const copy = legend(page).filter({ hasText: "프로그램 수급 2" });
  await expect(copy).toContainText(/당일 누적 [−\d]/);
  await expect(copy).toContainText(/비중 [\d.]+/);
  await expect(page.locator('[data-indicator-row="program"]')).toHaveCount(0);
  await expect(panel(page).locator('.ci-value[data-line="2"] path').first()).toHaveAttribute("style", /up|down|text/);

  await close(page);
  await openFrom("vwap");
  await expect(code(page)).toContainText("vwap = cum(price * volume) / cum(volume)");
  await code(page).press("Control+End");
  await page.keyboard.type('\nplot(vwap + sd * 3, "+3σ")');
  await expect(legend(page).filter({ hasText: "기준점 VWAP 2" })).toContainText(/\+3σ [\d,]+/);
  await expect.poll(names(held)).toEqual(["프로그램 수급 2", "기준점 VWAP 2"]);
});

test("옮긴 적 없는 채팅 창은 코드 판이 열리면 판 왼쪽으로 비킨다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
  const chatWindow = page.getByTestId("chat-window");
  await expect(chatWindow).toBeVisible();

  await startNew(page);
  await expect(panel(page)).toBeVisible();
  await expect.poll(async () => {
    const chat = await boxOf(chatWindow);
    return chat.x + chat.width <= (await boxOf(panel(page))).x + 1;
  }).toBe(true);
  await chatWindow.getByRole("button", { name: /닫기/ }).click();
  await expect(chatWindow).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
});

const SHORT_NOTATION = [
  "fast, slow = sma(close, 5), sma(close, 20)",
  "if close > open:",
  "    base = close",
  "else:",
  "    base = open",
  "위, 가운데, 아래 = bb(close, 20, 2)",
  "score = 0",
  "score += 1 if close > close[1] else 0",
  "plot(fast)",
  'plot(base, "몸통")',
  "plot(가운데)",
  'plot(supertrend(10, 3), "추세")',
  'plot(psar(0.02, 0.02, 0.2), "반전")',
  "plot(score, own_scale=True)",
].join("\n");

const lookButton = (page: Page, name: string) => panel(page).getByRole("button", { name: `${name} 색과 모양`, exact: true });
const codeText = (page: Page) => () => code(page).evaluate((element) => Array.from(element.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n").replaceAll("조건검색에서 사용 중", ""));

test("짧은 표기로 적은 지표가 선을 그리고, 이름을 뺀 선은 변수 이름으로 다루며, 한 줄의 값 셋을 옆에 적는다", async ({ page, scenario }) => {
  const held = library(scenario);
  await open(page);
  await startNew(page);

  await fillCode(code(page), SHORT_NOTATION);
  for (const name of ["fast", "몸통", "가운데", "추세", "반전", "score"]) await expect(legend(page).filter({ hasText: name }), name).toHaveCount(1);
  await expect(panel(page).getByRole("button", { name: /^\d+줄: / })).toHaveCount(0);
  await expect.poll(names(held)).toEqual(["새 지표"]);
  for (const name of ["fast", "몸통", "가운데", "추세", "반전", "score"]) await expect(lookButton(page, name), name).toBeEnabled();
  const three = panel(page).locator('.ci-value[data-line="6"] span');
  await expect(three).toHaveText(/^[\d,.]+ · [\d,.]+\n[\d,.]+$/, { useInnerText: true });
  await expect(dictionary(page)).toBeVisible();
  await expect.poll(() => three.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(panel(page).locator('.ci-value[data-line="9"] path').first()).toHaveAttribute("d", /^M/);

  await lookButton(page, "fast").click();
  await page.getByRole("button", { name: "fast 선 지우기" }).click();
  await expect(legend(page).filter({ hasText: "fast" })).toHaveCount(0);
  await expect.poll(codeText(page)).not.toContain("plot(fast)");
  await expect.poll(codeText(page)).toContain("plot(가운데)");
});

test("짧은 표기의 틀린 코드는 맞는 줄과 자리에 이유를 보인다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);
  const problem = panel(page).getByRole("button", { name: /^\d+줄: / });
  const marked = code(page).locator(".cm-lintRange-error");

  await fillCode(code(page), 'fast = close\nif close > open:\n    plot(fast)\nplot(fast)');
  await expect(problem).toHaveAccessibleName(/^3줄: /);
  await fillCode(code(page), "line, signal = macd(close)\nplot(line)");
  await expect(problem).toHaveAccessibleName(/^1줄: /);
  await fillCode(code(page), "x = close[-1]\nplot(x)");
  await expect(problem).toHaveAccessibleName(/^1줄: /);
  await expect(marked).toHaveText("-1");
});

test("새 이름은 자동 완성과 함수 사전으로 넣고, 같은 이름을 변수로 쓰면 내장으로 색칠하지 않는다", async ({ page, scenario }) => {
  library(scenario);
  await page.clock.install();
  await open(page);
  await startNew(page);

  await code(page).pressSequentially("x = close[1] + supert");
  const list = page.getByRole("listbox", { name: "자동 완성" });
  await expect(list.getByRole("option")).toHaveText([/^supertrendsupertrend\(n=10, k=3\)/, /^supertrend_upsupertrend_up\(n=10, k=3\)/]);
  await page.clock.runFor(80);
  await page.keyboard.press("Enter");
  await expect.poll(codeText(page)).toBe("x = close[1] + supertrend(");

  await fillCode(code(page), "");
  const search = dictionary(page).getByRole("searchbox");
  await search.fill("볼린저 밴드 세 선");
  await dictionary(page).getByRole("button", { name: "볼린저 밴드 세 선 넣기" }).click();
  await expect.poll(codeText(page)).toContain("위, 가운데, 아래 = bb(close, 20, 2)");
  for (const name of ["위", "가운데", "아래"]) await expect(legend(page).filter({ hasText: name }), name).toHaveCount(1);
  await search.fill("지난 봉의 값");
  await dictionary(page).getByRole("button", { name: "지난 봉의 값 넣기" }).click();
  await expect.poll(codeText(page)).toContain('plot(close[1], "1봉 전 종가")');

  const builtins = code(page).locator(".bt-tok-builtin");
  await fillCode(code(page), "plot(hl2)");
  await expect(builtins).toHaveText(["hl2"]);
  await fillCode(code(page), "hl2 = close\nplot(hl2)");
  await expect(builtins).toHaveText(["close"]);
});

test("다른 종목·긴 분봉·칠하기 함수를 자동 완성과 함수 사전이 안다", async ({ page, scenario }) => {
  library(scenario);
  await page.clock.install();
  await open(page);
  await startNew(page);

  const list = page.getByRole("listbox", { name: "자동 완성" });
  for (const [typed, name] of [["symb", "symbol"], ["backg", "background"], ["bar_c", "bar_color"], ["numb", "number"]] as const) {
    await fillCode(code(page), "");
    await code(page).pressSequentially(typed);
    await expect(list.getByRole("option", { name: new RegExp(`^${name}`) }), name).toBeVisible();
  }
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "custom-indicator-autocomplete.png") });
  await fillCode(code(page), "");
  const search = dictionary(page).getByRole("searchbox");
  for (const name of ["symbol", "background", "bar_color", "number"]) {
    await search.fill(name);
    await expect(dictionary(page).getByRole("group").filter({ hasText: `${name}(` }).first(), name).toBeVisible();
  }
  await search.fill("symbol");
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "custom-indicator-dictionary.png") });
});

const SUPERTREND = `가운데 = (high + low) / 2
폭 = 3 * atr(10)
아래, 위, 오름 = na, na, False

for bar in bars:
    if defined(폭):
        처음 = not defined(아래)
        if 처음 or 가운데 - 폭 > 아래 or close[1] < 아래:
            아래 = 가운데 - 폭
        if 처음 or 가운데 + 폭 < 위 or close[1] > 위:
            위 = 가운데 + 폭
        오름 = not 처음 and (close >= 아래 if 오름 else close > 위)

추세선 = 아래 if 오름 else 위
plot(추세선, "추세")`;

test("앞 봉의 결과를 잇는 반복은 색과 한국어 요약이 있고 선을 그리며, 묶음 안의 틀린 줄은 그 줄에 이유를 보인다", async ({ page, scenario }) => {
  library(scenario);
  await open(page);
  await startNew(page);
  const problem = panel(page).getByRole("button", { name: /^\d+줄: / });

  await fillCode(code(page), SUPERTREND);
  await expect(legend(page).filter({ hasText: "추세" })).toContainText(/추세 [\d,]+/);
  await expect(panel(page).locator('.ci-value[data-line="15"] path').first()).toHaveAttribute("d", /^M/);
  await expect(problem).toHaveCount(0);
  for (const word of ["for", "in", "bars", "na"]) await expect(code(page).locator(".bt-tok-keyword").getByText(word, { exact: true }).first(), word).toBeVisible();
  await code(page).locator(".cm-line").nth(13).click();
  await expect(panel(page).locator(".ci-help")).toContainText("봉마다 이어 계산한 값");
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "bar-loop-editor-supertrend.png") });

  await fillCode(code(page), SUPERTREND.replace("            위 = 가운데 + 폭", "            위 = sma(아래, 3)"));
  await expect(problem).toHaveAccessibleName(/^11줄: `?sma/);
  await expect(code(page).locator(".cm-line.bt-line-error")).toHaveText(/위 = sma\(아래, 3\)/);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "bar-loop-editor-loop-error.png") });
});

test("반복은 함수 사전과 자동 완성으로 넣고, 콜론 뒤 새 줄은 들여 쓴다", async ({ page, scenario }) => {
  library(scenario);
  await page.clock.install();
  await open(page);
  await startNew(page);

  const search = dictionary(page).getByRole("searchbox");
  await search.fill("앞 봉에서 이어 계산하기");
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "bar-loop-dictionary-loop.png") });
  await dictionary(page).getByRole("button", { name: "앞 봉에서 이어 계산하기 넣기" }).click();
  await expect.poll(codeText(page)).toBe('평균 = close\nfor bar in bars:\n    평균 += (close - 평균) * 2 / 21\nplot(평균, "이어 계산한 평균")');
  await search.fill("슈퍼트렌드를 코드로");
  await page.screenshot({ path: path.join(EVIDENCE_DIR, "bar-loop-dictionary-supertrend.png") });

  await fillCode(code(page), "");
  await code(page).pressSequentially("s = 0");
  await page.keyboard.press("Enter");
  await code(page).pressSequentially("for");
  const loop = page.getByRole("option", { name: /^for bar in bars:/ });
  await expect(loop).toBeVisible();
  await page.clock.runFor(80);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await code(page).pressSequentially("s = s + 1");
  await page.keyboard.press("Escape");
  await expect.poll(codeText(page)).toBe("s = 0\nfor bar in bars:\n    s = s + 1");
});
