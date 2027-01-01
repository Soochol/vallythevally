import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page, Request, Route } from "@playwright/test";
import type { Condition } from "../src/api/generated/Condition";
import type { ConditionCode } from "../src/api/generated/ConditionCode";
import type { Screen } from "../src/api/generated/Screen";
import { readyStatus, runError } from "./fixtures/screener";
import { indicatorLibrary, signalledResult } from "./fixtures/screener-custom-indicator";
import { expect, type Scenario, test } from "./screener-harness";
import { openScreener, rows, savedTo } from "./screener-page";
import { conditionAction, editorWindow, expandEditor, screenName, setNumber } from "./sentence-editor";
import { fillCode } from "./code-editor";

type Surge = Extract<Condition, { kind: "surge" }>;

const surge = (times: number): Surge => ({ kind: "surge", period: "D", recentBars: 3, field: "volume", n: 20, times });
const whale: Condition = { kind: "whale_net_buy", days: 5, minMillionWon: 100, maxMillionWon: null };
const screen: Screen = { id: "base", name: "급증 검색", markets: [], exclude: [], conditions: [surge(3), surge(7), whale] };

const sourceFor = (times: number) => `n = param(20, 1, 500, label="평균 봉")\nk = param(${times}, 1, 100, label="배수")\n급증 = volume >= sma(volume, n) * k`;
const codeFor = (times: number): ConditionCode => ({ source: sourceFor(times), output: { from: "variable", name: "급증" } });
const other: Screen = { id: "other", name: "다른 조건식", markets: [], exclude: [], conditions: [surge(3)] };
const EDITED = `${sourceFor(3)} and close > open`;

const code = (page: Page) => page.getByRole("complementary", { name: "지표 코드 판" });
const source = (page: Page) => code(page).getByRole("textbox", { name: "지표 코드" });
const conditionEditor = (page: Page) => page.locator("[data-code-stage]").getByRole("region", { name: "조건 편집 창" });
const editing = (page: Page) => conditionEditor(page).or(editorWindow(page));
const lines = (page: Page) => editing(page).getByRole("list", { name: "조건", exact: true }).getByRole("listitem");
const viewButton = (page: Page, line: number) => page.getByRole("button", { name: `조건 ${line} 코드 보기` });
const replaced = (page: Page) => code(page).getByText("1번 조건을 복사본 ‘거래 급증 1’로 바꿨습니다. 내 지표에 저장됨");
const outgrown = (page: Page) => code(page).getByText("문장의 값이 바뀌어, 고치던 코드로는 조건을 바꾸지 않습니다");
const notSaved = (page: Page) => editing(page).getByText("바뀐 조건식을 아직 저장하지 않았습니다");

interface Seen {
  readonly indicatorWrites: string[];
  readonly screenSaves: string[];
}

function watch(page: Page): Seen {
  const seen: Seen = { indicatorWrites: [], screenSaves: [] };
  page.on("request", (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET") return;
    if (path.startsWith("/api/setup/custom-indicators")) seen.indicatorWrites.push(`${request.method()} ${path}`);
    if (path === "/api/screens") seen.screenSaves.push(request.postData() ?? "");
  });
  return seen;
}

async function shot(page: Page, name: string) {
  const dir = process.env.VALLY_SHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: join(dir, `${name}.png`) });
  await page.setViewportSize(size);
}

const WHALE_CODE: ConditionCode = { source: "순매수 = close > open", output: { from: "variable", name: "순매수" } };

function answerCode(scenario: Scenario) {
  scenario.on("/api/screener/condition-code", (request) => {
    const condition = request.postDataJSON() as Condition;
    return { body: condition.kind === "surge" ? codeFor(condition.times) : WHALE_CODE };
  });
}

async function open(scenario: Scenario, screener: { showStatus(status: ReturnType<typeof readyStatus>): void; showResult(result: ReturnType<typeof signalledResult>): void }, page: Page) {
  const held = indicatorLibrary(scenario);
  answerCode(scenario);
  scenario.documents.saveScreens({ screens: [screen, other], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/chart");
  await openScreener(page);
  await expect(rows(page)).toHaveCount(1);
  await expandEditor(page);
  return held;
}

async function view(page: Page) {
  await viewButton(page, 1).click();
  await expect(source(page)).toContainText("k = param(3");
}

async function replaceFirstLine(page: Page) {
  await view(page);
  await fillCode(source(page), EDITED);
  await expect(replaced(page)).toBeVisible();
}

test("기본 조건의 코드 보기는 저장 없이 코드를 보여 주고 닫으면 조건이 그대로다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  const seen = watch(page);
  await shot(page, "1-before");

  await view(page);
  await expect(code(page).getByText("거래 급증", { exact: true })).toBeVisible();
  await expect(code(page).getByText("기본 조건", { exact: true })).toBeVisible();
  await expect(code(page).getByRole("status").filter({ hasText: "고치면 복사본이 생기고, 이 조건식의 1번 조건만 복사본으로 바뀝니다" })).toBeVisible();
  await expect(viewButton(page, 1)).toHaveAttribute("aria-pressed", "true");
  await shot(page, "2-viewing");

  await code(page).getByRole("button", { name: "닫기", exact: true }).click();
  await expect(code(page)).toHaveCount(0);
  await expect(lines(page)).toHaveCount(3);
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);
  await expect(editing(page).getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  expect(seen).toEqual({ indicatorWrites: [], screenSaves: [] });
  expect(held.size).toBe(0);
});

test("문장의 숫자를 고치면 새 숫자의 코드를 다시 열고 늦게 온 옛 응답은 덮지 않는다", async ({ scenario, screener, page }) => {
  await open(scenario, screener, page);
  await view(page);
  const late: Route[] = [];
  await page.route("**/api/screener/condition-code", async (route) => {
    const { times } = route.request().postDataJSON() as Surge;
    if (times === 4) late.push(route);
    else await route.fulfill({ json: codeFor(times) });
  });

  await setNumber(conditionEditor(page).locator(".sentence-line").first(), "조건 1 배수", "4");
  await expect.poll(() => late.length).toBe(1);
  await setNumber(conditionEditor(page).locator(".sentence-line").first(), "조건 1 배수", "5");
  await expect(source(page)).toContainText("k = param(5");
  await late[0]!.fulfill({ json: codeFor(4) }).catch(() => {});
  await expect(source(page)).toContainText("k = param(5");
});

test("코드를 고치던 중에 문장의 숫자를 고치면 고치던 글자를 남긴다", async ({ scenario, screener, page }) => {
  await open(scenario, screener, page);
  await view(page);
  await fillCode(source(page), "급증 = volume >");

  const asked = page.waitForResponse((response) => response.url().endsWith("/api/screener/condition-code"));
  await setNumber(conditionEditor(page).locator(".sentence-line").first(), "조건 1 배수", "4");
  await asked;
  await expect(source(page)).toHaveText("급증 = volume >");
  await expect(outgrown(page)).toBeVisible();
  await fillCode(source(page), EDITED);
  await expect(outgrown(page)).toBeVisible();
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);

  await code(page).getByRole("button", { name: "바뀐 값의 코드 열기" }).click();
  await expect(source(page)).toContainText("k = param(4");
  await fillCode(source(page), `${sourceFor(4)} and close > open`);
  await expect(replaced(page)).toBeVisible();
});

test("끝나지 않은 코드인 동안에는 조건을 그대로 두고 알린다", async ({ scenario, screener, page }) => {
  await open(scenario, screener, page);
  const seen = watch(page);
  await view(page);

  await fillCode(source(page), "급증 = volume >");
  await expect(code(page).getByText("아직 끝나지 않은 코드입니다. 조건은 그대로 두고 찾습니다")).toBeVisible();
  await fillCode(source(page), "폭 = high - low");
  await expect(code(page).getByText("맞다·아니다 변수가 있어야 조건이 됩니다. 예: 신호 = close > open")).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);
  expect(seen).toEqual({ indicatorWrites: [], screenSaves: [] });
});

test("처음 맞는 코드가 되면 그 줄만 복사본으로 바뀌고 이어 고쳐도 복사본은 하나다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  const seen = watch(page);
  await view(page);
  await fillCode(source(page), EDITED);
  await expect(replaced(page)).toBeVisible();
  await expect(editing(page).locator(".sentence-line[data-copied]")).toHaveCount(1);
  await expect(code(page).getByRole("textbox", { name: "지표 이름" })).toHaveValue("거래 급증 1");
  await expect(lines(page).nth(0)).toContainText("거래 급증에서 복사함");
  await expect(lines(page).nth(1)).not.toContainText("복사함");
  await expect(notSaved(page)).toBeVisible();
  await shot(page, "3-replaced");

  await fillCode(source(page), `${EDITED} and close > 0`);
  await expect.poll(() => [...held.values()].map((document) => document.source)).toEqual([`${EDITED} and close > 0`]);
  await expect(replaced(page)).toBeVisible();
  expect(new Set(seen.indicatorWrites).size).toBe(1);
  expect(seen.screenSaves).toEqual([]);
});

test("복사본을 만든 조건식은 저장해야 백테스트로 열 수 있다", async ({ scenario, screener, page }) => {
  await open(scenario, screener, page);
  await replaceFirstLine(page);
  const menu = page.getByRole("menu", { name: "조건식 고르기" });
  const openInBacktest = menu.getByRole("menuitem", { name: "백테스트로 열기" });

  await page.getByRole("button", { name: "조건식 고르기", exact: true }).click();
  await expect(openInBacktest).toBeDisabled();
  await expect(menu).toContainText("저장한 뒤 열 수 있습니다");
  await page.keyboard.press("Escape");

  const saved = savedTo(page, "/api/screens");
  await editing(page).getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await expect(notSaved(page)).toHaveCount(0);
  await page.getByRole("button", { name: "조건식 고르기", exact: true }).click();
  await expect(openInBacktest).toBeEnabled();
});

test("복사본으로 바뀐 조건식은 저장해 다시 열어도 원래 조건을 안다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  await replaceFirstLine(page);

  const saved = savedTo(page, "/api/screens");
  await editing(page).getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  await expect(notSaved(page)).toHaveCount(0);
  const [first, second] = scenario.documents.screens().screens[0]!.conditions;
  expect(first).toEqual({ kind: "custom_indicator", period: "D", recentBars: 3, indicatorId: [...held.keys()][0], output: { from: "variable", name: "급증" }, test: { kind: "holds" }, copiedFrom: surge(3) });
  expect(second).toEqual(surge(7));
  expect(scenario.documents.screens().screens[1]).toEqual(other);

  await page.reload();
  await openScreener(page);
  await expandEditor(page);
  await expect(lines(page).nth(0)).toContainText("거래 급증에서 복사함");
  await shot(page, "4-reopened");
});

test("기간이 없는 조건은 일봉 최근 1봉의 복사본이 되고, 없어진 변수 대신 마지막 맞다·아니다 변수를 쓴다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  await viewButton(page, 3).click();
  await expect(source(page)).toContainText("순매수 = close > open");
  await fillCode(source(page), "양봉 = close > open");
  await expect(code(page).getByText("3번 조건을 복사본 ‘고래 순매수 1’로 바꿨습니다. 내 지표에 저장됨")).toBeVisible();

  const saved = savedTo(page, "/api/screens");
  await editing(page).getByRole("button", { name: "저장", exact: true }).click();
  await saved;
  expect(scenario.documents.screens().screens[0]!.conditions[2]).toEqual({ kind: "custom_indicator", period: "D", recentBars: 1, indicatorId: [...held.keys()][0], output: { from: "variable", name: "양봉" }, test: { kind: "holds" }, copiedFrom: whale });
});

test("되돌리기는 줄과 코드를 기본 조건으로 돌리고 만든 복사본을 거둔다", async ({ scenario, screener, page }) => {
  await open(scenario, screener, page);
  const seen = watch(page);
  await replaceFirstLine(page);

  await code(page).getByRole("button", { name: "복사본 되돌리기" }).click();
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);
  await expect(source(page)).not.toContainText("close > open");
  await expect(code(page).getByText("기본 조건", { exact: true })).toBeVisible();
  await expect.poll(() => seen.indicatorWrites.filter((write) => write.startsWith("DELETE")).length).toBe(1);
  await expect(editing(page).getByRole("button", { name: "저장", exact: true })).toBeDisabled();
});

test("기본 조건으로는 원래 숫자의 조건과 코드로 돌아가고 복사본은 내 지표에 남는다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  await replaceFirstLine(page);
  await expect.poll(() => held.size).toBe(1);

  await editing(page).getByRole("button", { name: "조건 1 기본 조건으로" }).click();
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);
  await expect(conditionEditor(page).locator(".sentence-line").first()).toContainText("거래 급증");
  await expect(code(page).getByText("기본 조건", { exact: true })).toBeVisible();
  await expect(source(page)).not.toContainText("close > open");
  expect(held.size).toBe(1);
});

test("코드를 받지 못하면 이유를 보이고 다시 시도로 연다", async ({ scenario, screener, page }) => {
  await open(scenario, screener, page);
  let refused = true;
  scenario.on("/api/screener/condition-code", () => (refused ? { status: 400, body: runError("이 조건은 코드로 옮길 수 없습니다") } : { body: codeFor(3) }));

  await viewButton(page, 1).click();
  await expect(code(page).getByRole("alert")).toContainText("이 조건은 코드로 옮길 수 없습니다");
  refused = false;
  await code(page).getByRole("button", { name: "다시 시도" }).click();
  await expect(source(page)).toContainText("k = param(3");
});

test("저장이 실패하면 조건을 그대로 두고 다시 시도하면 복사본 하나로 바꾼다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  let fail = true;
  const ids = new Set<string>();
  await page.route("**/api/setup/custom-indicators/*", async (route) => {
    ids.add(new URL(route.request().url()).pathname);
    if (fail) await route.fulfill({ status: 503, json: runError("저장하지 못했습니다") });
    else await route.fallback();
  });
  await view(page);
  await fillCode(source(page), EDITED);
  await expect(code(page).getByRole("button", { name: "다시 시도" })).toBeVisible();
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);

  fail = false;
  await code(page).getByRole("button", { name: "다시 시도" }).click();
  await expect(replaced(page)).toBeVisible();
  expect(ids.size).toBe(1);
  expect(held.size).toBe(1);
});

test("저장이 끝나기 전에 코드 판을 닫아도 저장이 끝나면 그 줄이 복사본이 된다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  const waiting: Route[] = [];
  await page.route("**/api/setup/custom-indicators/*", (route) => void waiting.push(route));
  await view(page);
  await fillCode(source(page), EDITED);
  await code(page).getByRole("button", { name: "닫기", exact: true }).click();
  await expect.poll(() => waiting.length).toBe(1);
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);

  await waiting[0]!.fallback();
  await expect(lines(page).nth(0)).toContainText("거래 급증에서 복사함");
  expect(held.size).toBe(1);
});

async function save(page: Page) {
  const saved = savedTo(page, "/api/screens");
  await editing(page).getByRole("button", { name: "저장", exact: true }).click();
  await saved;
}

async function openThree(scenario: Scenario, screener: Parameters<typeof open>[1], page: Page) {
  const held = await open(scenario, screener, page);
  scenario.documents.saveScreens({ screens: [{ ...screen, conditions: [surge(3), surge(7), surge(9)] }, other], revision: 2 });
  await page.reload();
  await openScreener(page);
  await expandEditor(page);
  await viewButton(page, 2).click();
  await expect(source(page)).toContainText("k = param(7");
  return held;
}

test("위 줄을 지우고 저장한 뒤 코드를 고쳐도 연 줄이 복사본이 된다", async ({ scenario, screener, page }) => {
  await openThree(scenario, screener, page);
  await conditionAction(editing(page), 1, "조건 지우기");
  await expect(lines(page)).toHaveCount(2);
  await save(page);
  await expect(notSaved(page)).toHaveCount(0);

  await fillCode(source(page), `${sourceFor(7)} and close > open`);
  await expect(replaced(page)).toBeVisible();
  await expect(lines(page).nth(0)).toContainText("거래 급증에서 복사함");
  await expect(lines(page).nth(1)).not.toContainText("복사함");
});

test("저장된 조건식이 쓰는 복사본은 되돌려도 내 지표에 남고, 다시 고치면 새 복사본이 된다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  await replaceFirstLine(page);
  await save(page);
  const [first] = held.keys();

  await code(page).getByRole("button", { name: "복사본 되돌리기" }).click();
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);
  await expect(code(page).getByText("기본 조건", { exact: true })).toBeVisible();
  await expect(source(page)).not.toContainText("close > open");
  await fillCode(source(page), `${sourceFor(3)} and close > 0`);
  await expect(code(page).getByText("1번 조건을 복사본 ‘거래 급증 2’로 바꿨습니다. 내 지표에 저장됨")).toBeVisible();
  expect(held.get(first!)?.source).toBe(EDITED);
  expect(held.size).toBe(2);
});

test("다른 조건식을 보는 동안 되돌려도 저장된 조건식의 지표를 지우지 않고, 돌아오면 기본 조건이 된다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  await replaceFirstLine(page);
  await save(page);
  await screenName(editing(page)).click();
  await page.getByRole("menuitemradio", { name: /다른 조건식/ }).click();
  await expect(lines(page)).toHaveCount(1);

  await code(page).getByRole("button", { name: "복사본 되돌리기" }).click();
  await expect(code(page).getByText("기본 조건", { exact: true })).toBeVisible();
  expect(held.size).toBe(1);

  await screenName(editing(page)).click();
  await page.getByRole("menuitemradio", { name: /급증 검색/ }).click();
  await expect(lines(page)).toHaveCount(3);
  await expect(editing(page).getByText("거래 급증에서 복사함")).toHaveCount(0);
  await expect(code(page).getByText("고치면 복사본이 생기고, 이 조건식의 1번 조건만 복사본으로 바뀝니다")).toBeVisible();
});

test("바뀐 값의 코드를 받지 못한 채 고치면 문장의 값을 지킨다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  await view(page);
  await page.route("**/api/screener/condition-code", (route) => route.fulfill({ status: 503, json: runError("잠시 실패") }));
  await setNumber(conditionEditor(page).locator(".sentence-line").first(), "조건 1 배수", "4");
  await expect(code(page).getByText("조건 코드를 받지 못했습니다", { exact: false })).toBeVisible();

  await fillCode(source(page), EDITED);
  await expect(source(page)).toContainText("close > open");
  await expect(code(page).getByText("조건 코드를 받지 못했습니다", { exact: false })).toBeVisible();
  await expect(lines(page).nth(0)).not.toContainText("복사함");
  await expect(conditionEditor(page).getByRole("button", { name: "조건 1 배수", exact: true })).toHaveText("4");
  expect(held.size).toBe(0);
});

test("복사본을 저장하는 동안 문장의 값을 고치면 그 값을 지키고 복사본은 내 지표에 남긴다", async ({ scenario, screener, page }) => {
  const held = await open(scenario, screener, page);
  const waiting: Route[] = [];
  await page.route("**/api/setup/custom-indicators/*", (route) => void waiting.push(route));
  await view(page);
  await fillCode(source(page), EDITED);
  await expect.poll(() => waiting.length).toBe(1);
  await setNumber(conditionEditor(page).locator(".sentence-line").first(), "조건 1 배수", "4");
  await expect(page.getByText("1번 조건의 값이 바뀌어 조건은 그대로 두고, 복사본은 내 지표에 저장합니다")).toBeVisible();
  await waiting[0]!.fallback();

  await expect.poll(() => held.size).toBe(1);
  await expect(code(page).getByText("저장됨", { exact: false })).toBeVisible();
  await expect(lines(page).nth(0)).not.toContainText("복사함");
  await expect(conditionEditor(page).getByRole("button", { name: "조건 1 배수", exact: true })).toHaveText("4");
});
