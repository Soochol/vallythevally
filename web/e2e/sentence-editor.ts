import type { Locator, Page } from "@playwright/test";
import { expect } from "./harness";

export const sentenceEditor = (page: Page) => page.getByRole("region", { name: "조건식 편집", exact: true });
export const editorWindow = (page: Page) => page.getByRole("dialog", { name: "조건 편집 창", exact: true });
export const numberToken = (scope: Locator, name: string) => scope.getByRole("button", { name, exact: true });

export async function setNumber(scope: Locator, name: string, value: string) {
  await fillNumber(numberToken(scope, name), value);
}

export async function renameScreen(scope: Locator, name: string) {
  const page = scope.page();
  const editing = await editorWindow(page).count() > 0;
  await screenAction(scope, "이름 바꾸기");
  const popup = page.getByRole("dialog", { name: "조건식 이름 바꾸기", exact: true });
  await popup.getByRole("textbox", { name: "조건식 이름", exact: true }).fill(name);
  await popup.getByRole("button", { name: "적용", exact: true }).click();
  await expect(popup).toBeHidden();
  if (editing) await expandEditor(page);
}

export const screenName = (scope: Locator) => scope.or(scope.page().locator("[data-head-slot=title]")).getByRole("button", { name: "조건식 고르기", exact: true });

export async function screenAction(scope: Locator, action: string) {
  await screenName(scope).click();
  await scope.page().getByRole("menu", { name: "조건식 고르기", exact: true }).getByRole("menuitem", { name: action, exact: true }).click();
}

export async function addCondition(scope: Locator, label = "신고가") {
  await scope.getByRole("button", { name: "조건 추가", exact: true }).click();
  const popup = scope.page().getByRole("dialog", { name: "조건 추가", exact: true });
  await popup.getByRole("textbox", { name: "조건 종류 검색", exact: true }).fill(label);
  await popup.getByRole("button").filter({ has: popup.page().locator("span", { hasText: new RegExp(`^${label}$`) }) }).click();
}

export async function conditionAction(scope: Locator, line: number, action: string) {
  await scope.getByRole("button", { name: `조건 ${line} 메뉴`, exact: true }).click();
  await scope.page().getByRole("menu", { name: `조건 ${line} 메뉴`, exact: true }).getByRole("menuitem", { name: action, exact: true }).click();
}

export async function chooseKind(scope: Locator, line: number, choice: string | { label: string }) {
  const label = typeof choice === "string" ? KIND_NAMES[choice] ?? choice : choice.label;
  await scope.getByRole("button", { name: `조건 ${line} 종류`, exact: true }).click();
  const popup = scope.page().getByRole("dialog", { name: `조건 ${line} 종류 바꾸기`, exact: true });
  await popup.getByRole("button").filter({ has: popup.page().locator("span", { hasText: new RegExp(`^${label}$`) }) }).click();
  await expect(popup).toBeHidden();
}

export async function toggleExclude(scope: Locator, name: string) {
  await scope.getByRole("button", { name: "제외 추가", exact: true }).click();
  await scope.page().getByRole("menu", { name: "제외 추가", exact: true }).getByRole("menuitemcheckbox", { name, exact: true }).click();
  await scope.page().keyboard.press("Escape");
}

export async function savedEditor(scope: Locator) {
  const save = scope.getByRole("button", { name: "저장", exact: true });
  const panelHeadOnly = await editorWindow(scope.page()).count() === 0 && await scope.evaluate((el) => el.tagName === "SECTION" && el.getAttribute("aria-label") === "조건식 편집");
  if (panelHeadOnly) await expect(save).toHaveCount(0);
  else await expect(save).toBeDisabled();
}

export async function fillNumber(trigger: Locator, value: string) {
  const label = await trigger.getAttribute("aria-label");
  if (label === null) throw new Error("숫자 값 버튼에 이름이 없습니다");
  await trigger.click();
  const input = trigger.page().getByRole("textbox", { name: label, exact: true });
  await input.fill(value);
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  await expect(trigger.page().getByRole("dialog", { name: `${label} 자주 쓰는 값`, exact: true })).toHaveCount(0);
}

export async function expandEditor(page: Page) {
  const fields = sentenceEditor(page).getByRole("group", { name: "문장형 조건식", exact: true });
  if (await fields.count() === 0) await sentenceEditor(page).getByRole("button", { name: /^조건 \d+개 편집$/ }).click();
  await expect(fields).toBeVisible();
}

export async function closeEditorWindow(page: Page) {
  if (await editorWindow(page).count() === 0) return;
  await editorWindow(page).getByRole("button", { name: "닫기", exact: true }).click();
  await expect(editorWindow(page)).toHaveCount(0);
}

const KIND_NAMES: Readonly<Record<string, string>> = {
  new_high: "신고가", new_low: "신저가", value_range: "값 범위", change: "등락률", near_extreme: "고점·저점 거리", price_compare: "주가 비교",
  volume_range: "기간 내 거래량", traded_value_range: "기간 내 거래대금", volume_high: "신고거래량", traded_value_high: "신고거래대금", surge: "거래 급증", volume_percent: "거래량 %", volume_pivot_breakout: "거래량 기준봉 고가 돌파", ma_position: "이평 위치",
  ma_alignment: "이평 배열", ma_cross: "이평 교차", rsi: "RSI", macd: "MACD", stochastic: "스토캐스틱",
  bollinger: "볼린저 밴드", ichimoku: "일목균형표", market_cap: "시가총액",
  program_net_buy: "프로그램 순매수", whale_net_buy: "고래 순매수", vi_triggered: "VI 발동 이력",
  traded_value_rank: "거래대금 순위", volume_rank: "거래량 순위", gain_rank: "상승률 순위", loss_rank: "하락률 순위",
};

export async function expectKind(scope: Locator, line: number, value: string) {
  await expect(scope.getByRole("button", { name: `조건 ${line} 종류`, exact: true })).toHaveText(KIND_NAMES[value] ?? value);
}

export async function expectSentences(scope: Locator, expected: readonly string[]) {
  const lines = scope.getByRole("list", { name: "조건", exact: true }).getByRole("listitem");
  await expect(lines).toHaveCount(expected.length);
  await expect.poll(() => lines.evaluateAll((items) => items.map((item) => {
    const errors = [...item.querySelectorAll('[role="alert"]')];
    if (errors.length) return errors.map((e) => e.textContent).join("");
    return [...(item.querySelector(".sentence-condition")?.children ?? [])].map((part) => part.textContent?.trim() ?? "").filter(Boolean).join(" ");
  }))).toEqual(expected);
}

export async function expectSentence(scope: Locator, line: number, expected: string) {
  const item = scope.getByRole("list", { name: "조건", exact: true }).getByRole("listitem").nth(line - 1);
  await expect.poll(() => item.evaluate((element) => [...(element.querySelector(".sentence-condition")?.children ?? [])].map((part) => part.textContent?.trim() ?? "").filter(Boolean).join(" "))).toBe(expected);
}
