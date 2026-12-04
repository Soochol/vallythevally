import type { Request } from "@playwright/test";
import type { BacktestFromScreen } from "../src/api/generated/BacktestFromScreen";
import type { BacktestResponse } from "../src/api/generated/BacktestResponse";
import type { Screen } from "../src/api/generated/Screen";
import { expect, test } from "./screener-harness";
import { openScreener } from "./screener-page";
import { screenAction, sentenceEditor } from "./sentence-editor";

const SCREEN: Screen = { id: "s1", name: "신고가 돌파", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 20, recentBars: 1 }, { kind: "market_cap", min: 1e11, max: null }] };
const CONVERTED: BacktestFromScreen = {
  source: 'strategy("신고가 돌파", period="1D")\n\nc1 = close == highest(close, 20)\n\nbuy(when=c1)\ntime_stop(20)\n',
  conditions: 1,
  unsupported: ["시가총액 조건은 그 계열을 저장소에 더하기 전(PR 16)에는 전략 코드로 옮길 수 없습니다"],
};
const NOT_READY: BacktestResponse = { kind: "invalid", diagnostics: [] };

test("조건식 메뉴의 백테스트로 열기는 변환 코드를 백테스트 페이지에 열고 옮기지 못한 조건을 알리며 되돌릴 수 있다", async ({ scenario, page }) => {
  scenario.documents.saveScreens({ revision: 1, screens: [SCREEN] });
  const sent: Screen[] = [];
  scenario.on("/api/backtest/from-screen", (request: Request) => {
    sent.push(request.postDataJSON() as Screen);
    return { body: CONVERTED };
  });
  scenario.on("/api/backtest/run", () => ({ body: NOT_READY }));
  await page.goto("/");
  await openScreener(page);
  await screenAction(sentenceEditor(page), "백테스트로 열기");
  await expect(page).toHaveURL(/\/backtest$/);
  expect(sent[0]).toMatchObject({ name: "신고가 돌파", conditions: SCREEN.conditions });
  const code = page.getByRole("textbox", { name: "전략 코드" });
  const readCode = () => code.evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));
  await expect.poll(readCode).toBe(CONVERTED.source);
  await expect(page.getByRole("status").filter({ hasText: "조건식 「신고가 돌파」에서 열었습니다." })).toContainText("시가총액 조건은");
  await page.getByRole("button", { name: "되돌리기" }).click();
  await expect.poll(readCode).toMatch(/^strategy\("60일 신고가 돌파"/);
});
