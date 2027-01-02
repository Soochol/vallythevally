import type { Page, Request } from "@playwright/test";
import type { BacktestCandidates } from "../src/api/generated/BacktestCandidates";
import type { BacktestRequest } from "../src/api/generated/BacktestRequest";
import type { BacktestResponse } from "../src/api/generated/BacktestResponse";
import type { BacktestResult } from "../src/api/generated/BacktestResult";
import type { BacktestTraceRequest } from "../src/api/generated/BacktestTraceRequest";
import { cell, expect, fixedWait, test, withFirstChart, type Scenario, navigateUntilResponse, expectMenuOpened } from "./harness";
import { eventStream, serveAssist, statusOf, usageOf } from "./fixtures/assist";
import { untraded, tradesOf, columnsOf, traceOf, answer, verdictAnswer, SETTINGS, sweepMetrics, serveVerdict, serveBacktest } from "./fixtures/backtest-data";
import { selectOption } from "./select-option";

const code = (page: Page) => page.getByRole("textbox", { name: "전략 코드" });
const strategyBar = (page: Page) => page.getByRole("group", { name: "전략", exact: true });
const codeToggle = (page: Page) => strategyBar(page).getByRole("button", { name: "전략 코드" });
async function openCode(page: Page) {
  const toggle = codeToggle(page);
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(code(page)).toBeVisible();
}
const readCode = async (page: Page) => {
  await openCode(page);
  return code(page).evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));
};
async function writeCode(page: Page, text: string) {
  await openCode(page);
  const editor = code(page);
  await editor.focus();
  await page.keyboard.press("Control+a");
  await editor.evaluate((el, value) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
}
const expectCode = (page: Page) => expect.poll(() => readCode(page));
const headline = (page: Page) => page.locator(".bt-headline-title");
const reading = (page: Page) => page.locator(".bt-headline").innerText();
const changes = (page: Page) => page.getByLabel("조절 전보다");
const stopLine = (page: Page) => page.getByRole("slider", { name: "손절 선" });
const lossStops = (page: Page, text: string) => expect(stopLine(page)).toHaveAttribute("aria-valuetext", text);
const signals = (page: Page) => page.getByRole("list", { name: "판정 신호" });
const tradeTable = (page: Page) => page.getByRole("region", { name: "거래 내역" });
const openTable = (page: Page) => page.getByRole("button", { name: "표로 보기" }).click();
const chip = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name} [-\\d.,]+ 바꾸기$`) }).first();
async function paramControl(page: Page, name: string) {
  const popover = page.getByRole("dialog", { name, exact: true });
  if (!(await popover.isVisible())) await chip(page, name).click();
  return popover;
}
async function openConditions(page: Page) {
  const popover = page.getByRole("dialog", { name: "계산 조건" });
  if (!(await popover.isVisible())) await page.getByRole("button", { name: "계산 조건" }).click();
  return popover;
}
async function chooseRunMode(page: Page, mode: "자동" | "수동") {
  await (await openConditions(page)).getByRole("button", { name: mode }).click();
  await page.keyboard.press("Escape");
}
const curveReadout = (page: Page) => page.locator('.tip-drop[role="status"]');
const openCurveView = (page: Page) => page.getByRole("button", { name: "보기", exact: true }).click();
const newStrategy = async (page: Page) => {
  await page.getByRole("button", { name: "새 전략", exact: true }).click();
  return page.getByRole("dialog", { name: "새 전략" });
};
async function formatCode(page: Page) {
  await page.getByRole("complementary", { name: "전략 코드 판" }).getByRole("button", { name: "더 보기" }).click();
  await page.getByRole("menuitem", { name: /^서식 맞추기/ }).click();
}

test("코드 글자를 고치면 다시 계산해 결과가 바뀌고 주기 단추가 코드의 period를 고친다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();
  await expect(headline(page)).toHaveText(/^[+−][\d.,]+%$/);
  await expect(page.getByRole("region", { name: "전략 코드 편집" })).toHaveCount(0);
  const before = await reading(page);
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(9)"));
  await expect.poll(() => seen.at(-1)).toContain("stop_loss(9)");
  await expect.poll(() => reading(page)).not.toBe(before);
  await expect(page.getByRole("img", { name: "수익곡선" })).toHaveAttribute("data-points", "120");

  await expect(page.getByRole("group", { name: "봉 주기" }).getByRole("button")).toHaveText(["일", "주", "월"]);
  await page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "주", exact: true }).click();
  await expectCode(page).toMatch(/period="1W"/);
  await expect.poll(() => seen.at(-1)).toContain('period="1W"');
  await expect(page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("코드에 오류가 있으면 오류 줄이 표시되고 마지막으로 통과한 결과가 남는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const passed = await headline(page).innerText();
  const fixed = await readCode(page);
  await writeCode(page, `import os\n${fixed}`);
  const errors = page.getByRole("list", { name: "코드 오류" });
  await expect(errors.getByRole("listitem")).toHaveCount(1);
  await expect(errors.getByRole("listitem")).toHaveAttribute("data-line", "1");
  await expect(errors).toContainText("import는 쓸 수 없습니다");
  await expect(page.locator(".cm-line[data-error]")).toHaveCount(1);
  await expect(page.locator(".cm-line").first()).toHaveAttribute("data-error", "");
  await expect(page.getByRole("note")).toContainText("코드에 고칠 곳이 있습니다. 1번째 줄:");
  await expect(page.getByRole("note")).toContainText("아래는 고치기 전 결과입니다.");
  await expect(page.getByText("고치기 전 결과", { exact: true })).toBeVisible();
  await expect(headline(page)).toHaveText(passed);
  await codeToggle(page).click();
  await page.getByRole("button", { name: "고치러 가기" }).click();
  await expect(code(page)).toBeVisible();

  await writeCode(page, fixed);
  await expect(errors).toHaveCount(0);
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("조건 줄의 숫자를 눌러 조절하면 코드의 param() 기본값 글자가 바뀌고 그 코드로 다시 계산한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await lossStops(page, "8%");
  const length = await paramControl(page, "신고가 봉 수");
  const slider = length.getByRole("slider");
  await expect(slider).toHaveValue("60");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("65");
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("70");
  await expect.poll(() => seen.at(-1)).toContain("param(70, 10, 180");
  await page.keyboard.press("Escape");
  await expect(length).toHaveCount(0);
  const multiplier = (await paramControl(page, "거래대금 배수")).getByRole("slider");
  await multiplier.focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => seen.at(-1)).toContain("mult = param(1.5, 1.0, 5.0");
  await page.keyboard.press("Escape");
  await expectCode(page).toMatch(/n = param\(70, 10, 180/);
});

for (const width of [2560, 1920, 1440, 1100, 1024, 390]) {
  test(`${width}px에서 백테스트 페이지가 가로로 넘치지 않는다`, async ({ page, scenario }) => {
    serveBacktest(scenario);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/backtest");
    await expect(width < 1024 ? page.getByTestId("phone-bt-kpis") : headline(page)).toBeVisible();
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(".bt-report")].map((el) => el.scrollWidth - el.clientWidth));
    expect(Math.max(...overflow)).toBeLessThanOrEqual(1);
  });
}

test("결과는 번 돈, 믿어도 되나, 무엇이 벌었나 순서로 한 번에 읽고, 코드는 단추나 Ctrl+\\로 결과 오른쪽의 코드 판에 연다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  const trust = page.getByRole("region", { name: "믿어도 되나" });
  const trades = page.getByRole("region", { name: "매매", exact: true });
  const top = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!.y;
  expect(await top(headline(page))).toBeLessThan(await top(trust));
  expect(await top(trust)).toBeLessThan(await top(trades));
  expect(await top(trades)).toBeLessThan(await top(page.getByRole("region", { name: "월별 수익률" })));
  await trust.locator("summary").click();
  await expect(trust.getByRole("region", { name: "신뢰도 점검" }).locator('li[data-check="survivors"]')).toContainText("빠진 2개만");
  await expect(trust.getByRole("region", { name: "구간별 수익률" }).locator("li[data-window]")).toHaveCount(5);
  await page.locator("body").press("Control+Backslash");
  const editor = page.getByRole("region", { name: "전략 코드 편집" });
  await expect(editor).toBeVisible();
  const panel = (await page.getByRole("complementary", { name: "전략 코드 판" }).boundingBox())!;
  const results = (await page.getByRole("region", { name: "백테스트 결과" }).boundingBox())!;
  const rail = (await page.getByRole("navigation", { name: "옆 막대" }).boundingBox())!;
  expect(results.x + results.width).toBeLessThanOrEqual(panel.x);
  expect(rail.x - (panel.x + panel.width)).toBeLessThanOrEqual(8);
  expect(rail.x - (panel.x + panel.width)).toBeGreaterThanOrEqual(0);
  await code(page).focus();
  await page.keyboard.press("Control+Backslash");
  await expect(editor).toHaveCount(0);
});

test("편집기 상태 줄은 오류를 바로 알리고 읽은 대로 펼치기·접기를 전환한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await openCode(page);
  const statusLine = page.locator(".bt-code-status");
  await expect(statusLine).toContainText("오류 없음");
  const readBackToggle = page.getByRole("button", { name: "읽은 대로" });
  await readBackToggle.click();
  await expect(readBackToggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("region", { name: "읽은 대로" })).toBeVisible();
  await writeCode(page, `import os\n${await readCode(page)}`);
  await expect(statusLine).toContainText("오류 1건");
  await expect(page.getByRole("list", { name: "코드 오류" })).toBeVisible();
  await expect(page.getByRole("region", { name: "읽은 대로" })).toHaveCount(0);
  await writeCode(page, (await readCode(page)).replace("import os\n", ""));
  await expect(statusLine).toContainText("오류 없음");
  await expect(page.getByRole("region", { name: "읽은 대로" })).toBeVisible();
  await readBackToggle.click();
  await expect(page.getByRole("region", { name: "읽은 대로" })).toHaveCount(0);
});

test("첫 화면은 승률·거래 수를 포지션 기준으로 말하고, 전체 지표 창은 수익·위험·포지션·체결·운용으로 묶은 지표 전체를 연다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByLabel("핵심 지표").locator("div")).toHaveText([/^한 해/, /^최대 낙폭/, "승률44%", "매매300번"]);
  await page.getByRole("button", { name: "전체 지표" }).click();
  const metricsDialog = page.getByRole("dialog", { name: "전체 지표" });
  const sheet = metricsDialog.getByRole("region", { name: "지표 전체" });
  await expect(sheet.locator("[data-group] h3")).toHaveText(["수익", "위험 · 무위험 수익률 0%", "거래 · 포지션 기준", "체결 기준", "운용", "벤치마크 · 코스피"]);
  const risk = sheet.getByRole("region", { name: "위험 · 무위험 수익률 0%" });
  await expect(risk.locator('[data-metric="sharpe"]')).toHaveText("샤프1.10");
  await expect(risk.locator('[data-metric="recovery"]')).toHaveText("MDD 회복 기간21봉");
  await expect(sheet.getByRole("region", { name: "거래 · 포지션 기준" }).locator('[data-metric="expectancy"]')).toHaveText("기대값12,345원");
  const fills = sheet.getByRole("region", { name: "체결 기준" });
  await expect(fills.locator('[data-metric="fills"]')).toHaveText("체결 수321");
  await expect(fills.locator('[data-metric="fillWin"]')).toHaveText("체결 승률48.0%");
  await expect(sheet.getByRole("region", { name: "운용" }).locator('[data-metric="turnover"]')).toHaveText("회전율(연)5.5회");
  await metricsDialog.getByRole("button", { name: "닫기" }).click();
  await expect(metricsDialog).toHaveCount(0);
});

test("결과에 실린 벤치마크를 수익곡선에 겹치고 총수익률 아래에 지수 대비를, 전체 지표 창에 벤치마크 묶음을 보인다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.locator(".bt-headline-lead")).toHaveText(/코스피보다 [+−]\d+\.\d%p$/);
  await expect(page.locator(".bt-equity-bench")).not.toHaveCount(0);
  await page.getByRole("button", { name: "전체 지표" }).click();
  const group = page.getByRole("dialog", { name: "전체 지표" }).getByRole("region", { name: "벤치마크 · 코스피" });
  await expect(group.locator('[data-metric="indexTotal"]')).toHaveText("코스피 수익률5.0%");
  await expect(group.locator('[data-metric="excess"]')).toHaveText(/^초과 수익[+−]\d+\.\d%p$/);
  await expect(group.locator('[data-metric="alpha"]')).toHaveText("알파(연)3.1%");
  await expect(group.locator('[data-metric="beta"]')).toHaveText("베타0.82");
  await expect(group.locator('[data-metric="downCapture"]')).toHaveText("하락장 포착률70.0%");
});

test("읽은 대로 요약이 코드 문장을 따라 바뀐다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await openCode(page);
  await page.getByRole("button", { name: "읽은 대로" }).click();
  const readBack = page.getByRole("region", { name: "읽은 대로" });
  await expect(readBack.locator('li[data-line="15"]')).toHaveText("15줄손절: 평균 단가보다 8% 내리면 판다.");
  await expect(readBack).toContainText("「60일 신고가 돌파」 일봉 전략, 시작 자산 1억 원.");
  await expect(readBack).toContainText("매도(5일선 이탈): 종가가 종가의 5봉 평균을 아래로 뚫음이면 다음 봉 시가에 판다.");
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(12)"));
  await expect(readBack.locator('li[data-line="15"]')).toHaveText("15줄손절: 평균 단가보다 12% 내리면 판다.");
  const slider = (await paramControl(page, "신고가 봉 수")).getByRole("slider");
  await expect(slider).toBeEnabled();
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(readBack).toContainText("전 봉 65봉 고가 최고값");
});

test("서버 답을 기다리지 않고 편집기 안에서 오류 줄을 바로 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await navigateUntilResponse(page, "/api/backtest/run", () => page.goto("/backtest"));
  await expect(headline(page)).toBeVisible();
  const held = scenario.hold("/api/backtest/run");
  await writeCode(page, `${await readCode(page)}x = smaa(close, 5)\n`);
  const errors = page.getByRole("list", { name: "코드 오류" });
  await expect(errors.getByRole("listitem")).toHaveCount(1);
  await expect(errors.getByRole("listitem")).toHaveAttribute("data-line", "18");
  await expect(errors).toContainText("smaa라는 이름이 없습니다. sma를 뜻했나요?");
  await expect(page.locator('.cm-line[data-error]')).toHaveCount(1);
  await expect(page.getByRole("region", { name: "읽은 대로" })).toHaveCount(0);
  held.reply({ body: answer(await readCode(page)) });
});

test("이름을 치면 자동 완성이 뜨고 Enter로 넣으며 설명 말풍선이 따라온다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.clock.install();
  await navigateUntilResponse(page, "/api/backtest/run", () => page.goto("/backtest"));
  await openCode(page);
  await expect(page.locator(".bt-code-status")).toContainText("오류 없음");
  const editor = code(page);
  await editor.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("fast = cross_");
  const list = page.getByRole("listbox", { name: "자동 완성" });
  await expect(list.getByRole("option")).toHaveText([/^cross_upcross_up\(a, b\)$/, /^cross_downcross_down\(a, b\)$/]);
  await expect(list.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-completionInfo")).toContainText("직전 봉에 a ≤ b였고 이번 봉에 a > b.");
  await page.clock.runFor(80);
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".cm-completionInfo")).toContainText("cross_down(a, b)");
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expectCode(page).toMatch(/fast = cross_down\($/);
  await page.keyboard.type("close, sma(close, 5))");
  await expectCode(page).toMatch(/fast = cross_down\(close, sma\(close, 5\)\)$/);
  await expect(list).toHaveCount(0);
  await page.keyboard.type("\nb = bre");
  await expect(list.getByRole("option")).toHaveText([/^breakoutbreakout\(length\)$/]);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await page.locator(".bt-tok-builtin", { hasText: "highest" }).first().hover();
  await expect(page.locator(".bt-cm-tip")).toContainText("highest(");
});

test("서식 맞추기는 코드를 정해진 모양으로 다시 쓴다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await writeCode(page, 'x=sma( close,20 )\nbuy( when = close>x , max_positions=5 )\n');
  await formatCode(page);
  await expectCode(page).toBe("x = sma(close, 20)\nbuy(when=close > x, max_positions=5)\n");
  await expect.poll(() => seen.at(-1)).toBe("x = sma(close, 20)\nbuy(when=close > x, max_positions=5)\n");
});

test("월별 수익률 표와 쪽으로 나눈 거래 내역을 보인다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const months = page.getByRole("region", { name: "월별 수익률" });
  await expect(months.locator("tbody tr")).toHaveCount(2);
  await expect(months.locator('tr[data-year="2026"] td.bt-month:not([data-empty])')).toHaveCount(3);
  await expect(months.locator('tr[data-year="2025"] td.bt-month[data-value]')).toHaveCount(13);
  await openTable(page);
  const trades = tradeTable(page);
  await expect(trades).toContainText("최근 120건 / 전체 324건");
  await expect(trades.locator("tbody tr")).toHaveCount(50);
  const pager = page.getByRole("navigation", { name: "거래 내역 쪽" });
  await expect(pager).toContainText("1 / 3쪽");
  await pager.getByRole("button", { name: "다음" }).click();
  await pager.getByRole("button", { name: "다음" }).click();
  await expect(pager).toContainText("3 / 3쪽");
  await expect(trades.locator("tbody tr")).toHaveCount(20);
  await expect(pager.getByRole("button", { name: "다음" })).toBeDisabled();
});

test("거래 줄을 누르면 타점과 plot 선이 그려지고 마지막 선택 연동 그룹 차트의 종목이 바뀐다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout();
  const second = { id: "cell-1", link: "b", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [...withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined" }), second] });
  const traced: string[] = [];
  serveBacktest(scenario, traced);
  await page.goto("/chart");
  await cell(page, 2).click();
  await page.goto("/backtest");
  await expect(page.getByRole("button", { name: /^보낼 연동 그룹/ })).toHaveCount(0);
  await openTable(page);
  const row = page.getByRole("region", { name: "거래 내역" }).locator('tbody tr[data-code="000660"]').first();
  await row.click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => traced.at(-1)).toBe("000660");
  const chart = page.getByRole("img", { name: "SK하이닉스 타점 차트" });
  await expect(chart).toHaveAttribute("data-plots", "60일선");
  await expect(chart).toHaveAttribute("data-bars", "320");
  await expect(chart.locator("canvas").first()).toBeVisible();
  await expect(chart).not.toHaveAttribute("data-marks", "0");
  await expect(page.getByRole("region", { name: "타점 차트" }).locator(".bt-trace-legend")).toHaveText("60일선");
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: SK하이닉스/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
});

test("차트에서 열기는 작업 영역의 연동 그룹 차트로 간다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await openTable(page);
  await page.getByRole("region", { name: "거래 내역" }).locator('tbody tr[data-code="000660"]').first().press("Enter");
  await page.getByRole("button", { name: "차트에서 열기" }).click();
  await expect(page).toHaveURL(/\/chart$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

test("예시 문장을 누르면 새 전략 코드를 만들고 바뀐 줄과 읽은 것을 보이며 되돌릴 수 있다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  const before = await readCode(page);
  await page.getByRole("group", { name: "예시 문장" }).getByRole("button", { name: "손절 10%로 바꿔줘" }).click();
  await expectCode(page).toBe(before.replace("stop_loss(8)", "stop_loss(10)"));
  await expect(page.getByRole("list", { name: "읽은 것" }).getByRole("listitem")).toHaveText(["손절 10%"]);
  await expect(page.getByRole("list", { name: "바뀐 줄" }).locator('li[data-kind="add"]').first()).toBeVisible();
  await expect(page.getByRole("list", { name: "코드 오류" })).toHaveCount(0);
  await expect.poll(() => seen.at(-1)).toContain("stop_loss(10)");
  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
  await expect(strategyBar(page).getByRole("button", { name: "되돌리기" })).toBeDisabled();
});

test("고치기 문장은 그 줄만 바꾸고, 못 읽은 말은 알리기만 하고 코드를 그대로 둔다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const before = await readCode(page);
  const say = page.getByRole("textbox", { name: "말로 고치기" });
  await say.fill("손절 10%로 바꿔줘");
  await page.getByRole("button", { name: "고치기", exact: true }).click();
  await expect(page.getByRole("list", { name: "바뀐 줄" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(10)"]);
  await expectCode(page).toBe(before.replace("stop_loss(8)", "stop_loss(10)"));
  const edited = await readCode(page);
  await say.fill("손절 12%로 하고 보름달이 뜨면");
  await say.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "못 읽은 부분이 있어 코드를 바꾸지 않았습니다" })).toContainText("보름달이, 뜨면");
  await expectCode(page).toBe(edited);
  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
});

test("못 읽은 말은 AI에게 물어 컴파일을 통과한 코드를 미리보기에서 적용하고 사용량을 보이며 되돌릴 수 있다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  let spent = 0;
  const asked = serveAssist(
    scenario,
    () => ({ body: statusOf({ usage: usageOf(spent) }) }),
    (body) => {
      spent = 2;
      return eventStream({ kind: "done", source: body.source.replace("stop_loss(8)", "stop_loss(12)"), attempts: 2, usage: usageOf(2) });
    },
  );
  await page.goto("/backtest");
  await expect(page.getByLabel("AI 사용량")).toHaveText("AI 보조 · 오늘 30/30회 남음");
  const before = await readCode(page);
  const say = page.getByRole("textbox", { name: "말로 고치기" });
  await say.fill("손절 12%로 하고 보름달이 뜨면");
  await say.press("Enter");
  const preview = page.getByRole("region", { name: "AI 답 미리보기" });
  await expect(preview.getByRole("list", { name: "바뀐 줄" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(12)"]);
  await expectCode(page).toBe(before);
  await preview.getByRole("button", { name: "적용" }).click();
  expect(asked).toEqual([{ source: before, sentence: "손절 12%로 하고 보름달이 뜨면", mode: "edit" }]);
  await expect(page.getByRole("status", { name: "AI", exact: true })).toHaveText("AI가 고쳤습니다(2번째 답이 컴파일 검사를 통과)");
  await expectCode(page).toBe(before.replace("stop_loss(8)", "stop_loss(12)"));
  await expect(page.getByLabel("AI 사용량")).toHaveText("AI 보조 · 오늘 28/30회 남음");
  await expect(page.getByRole("alert").filter({ hasText: "못 읽은 부분" })).toHaveCount(0);
  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
});

test("0층이 다 읽은 말은 AI에게 보내지 않고, AI가 고치지 못하면 코드를 그대로 둔다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const asked = serveAssist(
    scenario,
    () => ({ body: statusOf() }),
    () => eventStream({ kind: "failed", reason: "AI가 3번 쓴 코드가 모두 컴파일 검사에서 떨어져 적용하지 않았습니다", attempts: 3, diagnostics: [], usage: usageOf(3) }),
  );
  await page.goto("/backtest");
  await expect(page.getByLabel("AI 사용량")).toBeVisible();
  const say = page.getByRole("textbox", { name: "말로 고치기" });
  await say.fill("손절 10%로 바꿔줘");
  await say.press("Enter");
  await expect(page.getByRole("list", { name: "바뀐 줄" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(10)"]);
  const edited = await readCode(page);
  await say.fill("보름달이 뜨면 사줘");
  await say.press("Enter");
  await expect(page.getByRole("status", { name: "AI", exact: true })).toHaveText(/^AI가 고치지 못해 코드를 바꾸지 않았습니다: AI가 3번 쓴 코드가/);
  await expect(page.getByLabel("AI 사용량")).toHaveText("AI 보조 · 오늘 27/30회 남음");
  await expectCode(page).toBe(edited);
  expect(asked.map((a) => a.sentence)).toEqual(["보름달이 뜨면 사줘"]);
});

interface StoredStrategy {
  id: string;
  name: string;
  source: string;
  lastRun: unknown;
  revision: number;
  updatedAt: number;
}

function serveStrategies(scenario: Scenario) {
  const store = new Map<string, StoredStrategy>();
  const puts: StoredStrategy[] = [];
  let clock = 1_794_152_000;
  scenario.on((url) => url.pathname === "/api/strategies" || url.pathname.startsWith("/api/strategies/"), (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/strategies") {
      const summaries = [...store.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)).map(({ source, ...rest }) => ({ ...rest, compiles: !source.includes("smaa") }));
      return { body: summaries };
    }
    const id = decodeURIComponent(path.slice("/api/strategies/".length));
    const method = request.method();
    if (method === "GET") {
      const found = store.get(id);
      return found ? { body: found } : { status: 404, body: { error: { code: "not_found", message: "전략이 없습니다" } } };
    }
    if (method === "DELETE") {
      store.delete(id);
      return { status: 204 };
    }
    const input = request.postDataJSON() as Omit<StoredStrategy, "updatedAt">;
    const stored = store.get(id);
    if (stored && input.revision <= stored.revision) return { status: 409, body: { error: { code: "stale_revision", message: `더 새 편집(revision ${stored.revision})이 이미 저장돼 있습니다` } } };
    clock += 60;
    const saved = { ...input, updatedAt: clock };
    store.set(id, saved);
    puts.push(saved);
    return { body: saved };
  });
  return { store, puts };
}

const saveState = (page: Page) => page.getByLabel("저장 상태", { exact: true });
const savedList = (page: Page) => page.getByRole("list", { name: "저장한 전략" });
async function openMine(page: Page) {
  await strategyBar(page).getByRole("button", { name: /^내 전략/ }).click();
  return page.getByRole("dialog", { name: "내 전략" });
}

test("Ctrl+S로 지금 코드와 마지막 실행 요약을 저장하고, 고치면 저장한 뒤 바뀐 것을 알리며 다시 저장하면 같은 전략의 새 판이 된다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { puts } = serveStrategies(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("textbox", { name: "전략 이름" })).toHaveValue("60일 신고가 돌파");
  await expect(saveState(page)).toHaveText("저장하지 않은 전략");
  await expect(headline(page)).toBeVisible();
  await openCode(page);
  await code(page).click();
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status").filter({ hasText: "「60일 신고가 돌파」를 저장했습니다" })).toBeVisible();
  await expect(saveState(page)).toHaveText("저장됨");
  await expect(strategyBar(page).getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ name: "60일 신고가 돌파", source: await readCode(page) });
  expect(puts[0]!.lastRun).toMatchObject({ trades: expect.any(Number), generation: expect.any(Number) });
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(9)"));
  await expect(saveState(page)).toHaveText("저장한 뒤 바뀐 곳이 있음");
  await strategyBar(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(saveState(page)).toHaveText("저장됨");
  expect(puts.map((p) => p.id)).toEqual([puts[0]!.id, puts[0]!.id]);
  expect(puts[1]!.revision).toBeGreaterThan(puts[0]!.revision);
  expect(puts[1]!.source).toContain("stop_loss(9)");
  await page.reload();
  await expect(saveState(page)).toHaveText("저장됨");
});

test("전략 이름을 고치면 코드의 strategy 이름이 바뀌고 긴 이름도 화면을 넘기지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const name = page.getByRole("textbox", { name: "전략 이름" });
  const long = "아주긴전략이름".repeat(8);
  await name.fill(long);
  await name.press("Enter");
  const kept = await name.inputValue();
  expect(long.startsWith(kept)).toBe(true);
  await expectCode(page).toContain(`strategy("${kept}"`);
  const overflow = await page.locator(".bt-report").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("내 전략은 오류 표시와 실행 요약을 보이고, 열기·복제·두 번 눌러 지우기를 하며 연 전략은 되돌릴 수 있고 닫으면 초점이 돌아온다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { store } = serveStrategies(scenario);
  store.set("A", { id: "A", name: "골든크로스", source: 'strategy("골든크로스")\nbuy(when=cross_up(sma(close, 5), sma(close, 20)))\n', lastRun: { cagr: 0.1234, maxDrawdown: 0.205, sharpe: 1.2, trades: 1234, generation: 3, ranAt: 1_794_100_000 }, revision: 5, updatedAt: 1_794_100_000 });
  store.set("B", { id: "B", name: "작성 중", source: "buy(when=smaa(close, 5) > close)\n", lastRun: null, revision: 6, updatedAt: 1_794_100_100 });
  await page.goto("/backtest");
  const before = await readCode(page);
  const mine = await openMine(page);
  await expect(savedList(page).locator("li")).toHaveCount(2);
  await expect(savedList(page).locator("li").nth(0)).toContainText("코드에 고칠 곳이 있습니다");
  await expect(savedList(page).locator('li[data-id="A"]')).toContainText("한 해 12.3% · 가장 크게 준 폭 −20.5% · 1,234번 매매");
  await savedList(page).getByRole("button", { name: "골든크로스 복제" }).click();
  await expect(savedList(page).locator("li")).toHaveCount(3);
  await expect(savedList(page).locator("li").nth(0)).toContainText("골든크로스 사본");
  await expect.poll(() => [...store.values()].filter((s) => s.name === "골든크로스 사본").map((s) => s.source)).toEqual([store.get("A")!.source]);
  await mine.getByRole("button", { name: "닫기" }).click();
  await expect(strategyBar(page).getByRole("button", { name: /^내 전략/ })).toBeFocused();
  await openMine(page);
  await savedList(page).getByRole("button", { name: "골든크로스 열기" }).click();
  await expectCode(page).toBe(store.get("A")!.source);
  await expect(saveState(page)).toHaveText("저장됨");
  await expect(mine).toHaveCount(0);
  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
  await openMine(page);
  await savedList(page).getByRole("button", { name: "작성 중 지우기" }).click();
  await expect(savedList(page).locator("li")).toHaveCount(3);
  await savedList(page).getByRole("button", { name: "작성 중 정말 지우기" }).click();
  await expect(savedList(page).locator("li")).toHaveCount(2);
  expect(store.has("B")).toBe(false);
  await savedList(page).getByRole("button", { name: "골든크로스 지우기" }).click();
  await savedList(page).getByRole("button", { name: "골든크로스 정말 지우기" }).click();
  await expect(saveState(page)).toHaveText("저장하지 않은 전략");
});

test("더 새 판이 이미 저장돼 있으면 저장을 거절한 이유를 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  serveStrategies(scenario);
  scenario.on((url, request) => url.pathname.startsWith("/api/strategies/") && request.method() === "PUT", () => ({ status: 409, body: { error: { code: "stale_revision", message: "더 새 편집(revision 99)이 이미 저장돼 있습니다" } } }));
  await page.goto("/backtest");
  await strategyBar(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("더 새 편집(revision 99)이 이미 저장돼 있습니다");
  await expect(saveState(page)).toHaveText("저장하지 않은 전략");
});

const compareRow = (page: Page, key: string) => page.getByRole("table", { name: "Run Diff 지표" }).locator(`tr[data-metric="${key}"] td`);

test("지금 곡선을 남겨 두면 코드를 고친 뒤 Run Diff(지표·파라미터·코드 차이·겹친 곡선)를 보이고 풀 수 있다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  await page.getByRole("button", { name: "지금 곡선 남겨 두기" }).click();
  const panel = page.getByRole("region", { name: "Run Diff" });
  await expect(panel.getByRole("columnheader")).toHaveText(["지표", "A 60일 신고가 돌파", "B 지금", "B − A"]);
  const before = { total: await compareRow(page, "total").nth(0).innerText(), trades: await compareRow(page, "trades").nth(0).innerText() };
  await expect(compareRow(page, "total")).toHaveText([before.total, before.total, "±0.0%p"]);
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(12)"));
  await expect.poll(() => seen.at(-1)).toContain("stop_loss(12)");
  await expect(compareRow(page, "total").nth(1)).not.toHaveText(before.total);
  const after = await compareRow(page, "total").nth(1).innerText();
  await expect(compareRow(page, "total").nth(0)).toHaveText(before.total);
  const pct = (text: string) => Number(text.replace("%", "").replace("−", "-"));
  const delta = pct(after) - pct(before.total);
  await expect(compareRow(page, "total").nth(2)).toHaveText(`${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(1)}%p`);
  await expect(compareRow(page, "total").nth(2)).toHaveAttribute("data-verdict", delta > 0 ? "better" : "worse");
  await expect(compareRow(page, "trades").nth(0)).toHaveText(before.trades);
  await expect(panel.getByRole("list", { name: "코드 차이" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(12)"]);
  await openCurveView(page);
  await expect(page.getByLabel("곡선 범례")).toHaveText("B 지금A 60일 신고가 돌파비용이 없다면코스피");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("img", { name: "수익곡선" })).toHaveAttribute("data-pinned", /^[1-9]\d*$/);
  await expect(page.locator(".bt-equity-pin")).not.toHaveCount(0);
  await page.getByRole("button", { name: "겹친 곡선 풀기" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".bt-equity-pin")).toHaveCount(0);
});

test("저장한 전략을 내 전략에서 겹쳐 보면 그 코드를 따로 돌려 비교하고 지금 실행은 그대로 둔다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const runs: BacktestRequest[] = [];
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    runs.push(body);
    return { body: answer(body.source) };
  });
  const { store } = serveStrategies(scenario);
  const saved = 'strategy("골든크로스")\nbuy(when=cross_up(sma(close, 5), sma(close, 20)))\n';
  store.set("A", { id: "A", name: "골든크로스", source: saved, lastRun: null, revision: 5, updatedAt: 1_794_100_000 });
  store.set("B", { id: "B", name: "작성 중", source: "buy(when=smaa(close, 5) > close)\n", lastRun: null, revision: 6, updatedAt: 1_794_100_100 });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const current = await readCode(page);
  const mine = runs.at(-1)!.session;
  await openMine(page);
  await expect(savedList(page).getByRole("button", { name: "작성 중 겹쳐 보기" })).toBeDisabled();
  await savedList(page).getByRole("button", { name: "골든크로스 겹쳐 보기" }).click();
  await expect(page.getByRole("status").filter({ hasText: "「골든크로스」를 겹쳤습니다" })).toBeVisible();
  const pinRun = runs.find((r) => r.source === saved)!;
  expect(pinRun.session).not.toBe(mine);
  await expect(page.getByRole("region", { name: "Run Diff" }).getByRole("columnheader").nth(1)).toHaveText("A 골든크로스");
  const pinned = answer(saved) as Extract<BacktestResponse, { kind: "done" }>;
  await expect(compareRow(page, "total").nth(0)).toHaveText(`${(pinned.result.metrics.totalReturn * 100).toFixed(1)}%`);
  await expectCode(page).toBe(current);
});

function sweepReply(lines: unknown[]): { body: Uint8Array; headers: Record<string, string> } {
  return { body: new TextEncoder().encode(lines.map((line) => JSON.stringify(line)).join("\n") + "\n"), headers: { "content-type": "application/x-ndjson" } };
}

const sweepGrid = (page: Page) => page.getByRole("region", { name: "감도 지도" });

test("감도 지도는 두 param 축의 칸을 흘려 받아 칠하고 둘레가 고른지 말하며, 칸을 누르면 코드의 두 param 값이 바뀐다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  const asked: Array<{ x: number; y: number | null; source: string; segment?: string }> = [];
  const xs = [50, 60, 70];
  const ys = [1.5, 2, 2.5];
  const cagr = [[0.02, 0.03, 0.02], [0.03, 0.25, 0.03], [0.02, 0.03, 0.04]];
  scenario.on("/api/backtest/sweep", (request: Request) => {
    asked.push(request.postDataJSON() as { x: number; y: number | null; source: string; segment?: string });
    const cells = [];
    for (const y of [0, 2, 1]) for (const x of [0, 2, 1]) cells.push({ kind: "cell", x, y, metrics: sweepMetrics(cagr[y]![x]!), error: null });
    return sweepReply([{ kind: "started", x: { id: 0, label: "신고가 봉 수", values: xs }, y: { id: 1, label: "거래대금 배수", values: ys }, cells: 9, generation: 1 }, ...cells, { kind: "done", cells: 9, elapsedMs: 1234 }]);
  });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const panel = sweepGrid(page);
  await expect(panel.getByLabel("가로 축")).toHaveAttribute("data-value", "0");
  await expect(panel.getByLabel("세로 축")).toHaveAttribute("data-value", "1");
  await expect(panel.getByRole("button", { name: "전체 지도 계산" })).toBeEnabled();
  expect(asked).toEqual([]);
  await panel.getByRole("button", { name: "전체 지도 계산" }).click();
  await expect(panel.getByRole("status", { name: "계산 상태" })).toHaveText("9칸을 1.2초에 계산했습니다");
  expect(asked).toEqual([expect.objectContaining({ x: 0, y: 1, segment: "in_sample", source: await readCode(page) })]);
  await expect(panel.getByRole("progressbar", { name: "계산 진행" })).toHaveText("9/9칸");
  const table = panel.getByRole("table", { name: "거래대금 배수 × 신고가 봉 수 감도" });
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(table.getByRole("button", { name: "신고가 봉 수 60, 거래대금 배수 2: +25%" })).toBeVisible();
  await expect(table.locator("td[data-best]")).toHaveText("+25%");
  await expect(panel.getByLabel("감도 판정")).toHaveText("가장 좋은 칸(신고가 봉 수 60 · 거래대금 배수 2)만 두드러지고 둘레는 떨어집니다. 지난 자료에만 맞춘 값일 수 있습니다.");
  await expect(signals(page).locator('li[data-signal="terrain"]')).toHaveAttribute("data-tone", "bad");
  await selectOption(panel.getByLabel("지표"), "sharpe");
  await expect(table.locator("td[data-best]")).toHaveText("2.50");
  await table.getByRole("button", { name: "신고가 봉 수 70, 거래대금 배수 2.5: 0.40" }).click();
  await expectCode(page).toMatch(/n = param\(70, 10, 180, step=5, label="신고가 봉 수"\)\nmult = param\(2\.5, 1\.0, 5\.0, step=0\.5, label="거래대금 배수"\)/);
  await expect.poll(() => seen.at(-1)).toContain("param(2.5, 1.0, 5.0");
  await expect(chip(page, "신고가 봉 수")).toHaveText("70일");
  await expect(chip(page, "거래대금 배수")).toHaveText("2.5배");
});

test("스윕 중에 취소하면 요청을 끊고 계산한 칸까지만 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const held = scenario.hold("/api/backtest/sweep");
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const panel = sweepGrid(page);
  await panel.getByRole("button", { name: "전체 지도 계산" }).click();
  await held.received;
  await panel.getByRole("button", { name: "취소" }).click();
  await expect(panel.getByRole("status", { name: "계산 상태" })).toHaveText("취소했습니다. 0칸까지 계산했습니다");
  await expect(panel.getByRole("button", { name: "전체 지도 계산" })).toBeEnabled();
});

test("수익곡선에 비용·체결 제약을 끈 환상 곡선을 겹치고 그 차이를 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  await openCurveView(page);
  await expect(page.getByLabel("곡선 범례")).toHaveText("내 전략비용이 없다면코스피");
  await expect(page.locator(".bt-equity-ghost")).not.toHaveCount(0);
  await expect(page.getByLabel("비용이 없을 때와의 차이")).toHaveText(/^비용과 체결 제약이 없다고 본 곡선보다 \d+\.\d%p 낮습니다$/);
});

test("상태 줄은 판에 오른 상장폐지 종목 수와 그 전분이 빠졌음을 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const conditions = await openConditions(page);
  await expect(conditions.locator(".bt-survivors")).toHaveText(" · 상장폐지 2종목 포함(보존 뒤분만)");
  await expect(conditions).toContainText("그 전 상장폐지분은 아직 없어");
});

test("결과의 계열 배지를 상태 줄 아래에 종류와 설명으로 보인다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("group", { name: "실행 설정" })).toContainText("일부 자료는 어림값이거나 최근 것만 있습니다");
  const badges = (await openConditions(page)).getByRole("list", { name: "계열 배지" }).getByRole("listitem");
  await expect(badges).toHaveText([/^근사 /, /^범위 .*자료가 시작된 2025-06-02부터/]);
});

function minuteBars(code: string, request: Request) {
  const url = new URL(request.url());
  const now = Math.floor(Date.now() / 1000);
  const start = now - 40 * 86_400;
  const t0 = start - (start % 86_400) - 9 * 3600 + 9 * 3600;
  const bars = Array.from({ length: 40 * 7 }, (_, i) => {
    const day = Math.floor(i / 7);
    const t = t0 + day * 86_400 + (i % 7) * 3600;
    const base = code === "005930" ? 70_000 : 150_000;
    const c = Math.round(base * (1 + 0.03 * Math.sin(i / 6)));
    return { t, o: c - 100, h: c + 200, l: c - 200, c, v: 10_000 };
  });
  return { symbol: code, venue: url.searchParams.get("venue"), period: url.searchParams.get("period"), bars, current: null, nextBefore: null, seq: null };
}

test("분봉 전략은 종목·기간 한도를 이유와 함께 막고, 분봉을 받아 브라우저에서 돌린다", async ({ page, scenario }) => {
  const runs = serveBacktest(scenario);
  const asked: string[] = [];
  scenario.on((url) => url.pathname === "/api/bars" && (url.searchParams.get("period") ?? "").endsWith("m"), (request: Request) => {
    const symbol = new URL(request.url()).searchParams.get("symbol")!;
    asked.push(`${symbol} ${new URL(request.url()).searchParams.get("period")}`);
    return { body: minuteBars(symbol, request) };
  });
  scenario.on("/api/backtest/vi", (request: Request) => {
    const code = new URL(request.url()).searchParams.get("code")!;
    return { body: { code, covered: code === "005930" ? ["2026-11-20", "2026-11-23"] : [], days: [] } };
  });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const before = runs.length;
  await writeCode(page, 'strategy("분 돌파", period="60m", capital=10000000)\nbuy(when=cross_up(sma(close, 5), sma(close, 20)), max_positions=2)\nsell(when=cross_down(sma(close, 5), sma(close, 20)))\nfills(volume_share=100, price_limits=False)\n');
  const panel = page.getByRole("region", { name: "분봉 받기" });
  await expect(panel).toBeVisible();
  const codes = panel.getByRole("textbox", { name: "종목코드(쉼표나 빈칸으로 구분)" });
  await codes.fill(Array.from({ length: 21 }, (_, i) => String(100_000 + i)).join(","));
  await expect(panel.getByRole("alert", { name: "분봉 받기를 막은 이유" })).toHaveText("종목은 20개까지입니다. 지금 21개입니다.");
  await expect(panel.getByRole("button", { name: "분봉 받기" })).toBeDisabled();
  await codes.fill("005930, 000660");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByLabel("분봉 받기 범위")).toContainText("2종목 · 예상 조회 약 4번(종목당 2번)");
  await panel.getByRole("button", { name: "분봉 받기" }).click();
  const rows = panel.getByRole("list", { name: "종목별 진행률" }).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("005930");
  await expect(rows.nth(0)).toContainText("다 받음 · 1쪽 · 280봉 · VI 기록 2일");
  await expect(rows.nth(1)).toContainText("다 받음 · 1쪽 · 280봉 · VI 기록 0일");
  await expect(panel.getByLabel("분봉 체결 규칙")).toContainText("VI 단일가 구간 봉에서는 체결하지 않고");
  await expect((await openConditions(page)).getByTestId("run-conditions")).toContainText("2종목 · 60분봉");
  await page.keyboard.press("Escape");
  await expect(headline(page)).toBeVisible();
  expect(asked).toEqual(["005930 60m", "000660 60m"]);
  expect(runs.length).toBe(before);
});

test("개요는 수익곡선과 Underwater가 십자선을 나누고 로그·곡선 끄기·끌어 고르기를 하며, 월 칸은 수익곡선을 그 달로 좁히고 거래를 거른다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const chart = page.getByRole("img", { name: "수익곡선" });
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  const plot = page.getByRole("group", { name: /^곡선 읽기/ });
  await plot.focus();
  await page.keyboard.press("ArrowRight");
  const readout = curveReadout(page);
  await expect(readout).toBeVisible();
  await expect(readout).toContainText("2025-01-01");
  await expect(readout).toContainText("내 전략 100.0");
  await expect(readout).toContainText("낙폭");
  await expect(plot.locator(".bt-crosshair")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(readout).toHaveCount(0);
  const edge = (await chart.boundingBox())!;
  await page.mouse.move(edge.x + edge.width - 1, edge.y + edge.height / 2);
  await expect(readout).toContainText("2025-12-10");
  await page.mouse.move(edge.x + 1, edge.y + edge.height / 2);
  await expect(readout).toContainText("2025-01-01");
  await page.mouse.move(0, 0);

  await openCurveView(page);
  await page.getByLabel("곡선 범례").getByRole("checkbox", { name: "코스피" }).uncheck();
  await expect(page.locator(".bt-equity-bench")).toHaveCount(0);
  await expect(page.getByLabel("곡선 범례")).toHaveText("내 전략비용이 없다면코스피");
  await page.getByRole("button", { name: "로그 눈금", exact: true }).click();
  await expect(chart).toHaveAttribute("data-scale", "log");
  await page.keyboard.press("Escape");

  const box = (await chart.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 5 });
  await page.mouse.up();
  await expect(chart).toHaveAttribute("data-from", /^2025-0[34]-/);
  await expect(chart).toHaveAttribute("data-to", /^2025-0[67]-/);
  await page.getByRole("button", { name: "전체 보기" }).click();
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await openCurveView(page);
  await expect(page.getByRole("list", { name: "깊은 낙폭" }).getByRole("listitem").first()).toContainText(/^1−2\.0% · \d+일 · 회복 전/);
  await page.keyboard.press("Escape");

  await openTable(page);
  await tradeTable(page).locator("tbody tr").first().click();
  await expect(page.getByRole("region", { name: "타점 차트" })).toBeVisible();
  const months = page.getByRole("region", { name: "월별 수익률" });
  await expect(months.locator("tfoot th")).toHaveText("평균");
  const march = months.getByRole("button", { name: /^2025-03 / });
  await march.click();
  await expect(march).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("data-from", "2025-02-10");
  await expect(chart).toHaveAttribute("data-to", "2025-03-10");
  await expect(page.getByRole("figure", { name: "수익곡선과 낙폭" })).toContainText("2025-03만 보는 중");
  const trades = tradeTable(page);
  await expect(trades).toContainText("불러온 최근 120건 가운데 2025-03에 진입하거나 청산한 거래 14건");
  await expect(trades.locator("tbody tr")).toHaveCount(14);
  await expect(trades.locator('tbody tr[aria-selected="true"]')).toHaveCount(0);
  await trades.getByRole("button", { name: "2025-03 거르기 풀기" }).click();
  await expect(trades.locator("tbody tr")).toHaveCount(50);
  await expect(page.getByRole("region", { name: "타점 차트" })).toBeVisible();
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await expect(march).toHaveAttribute("aria-pressed", "false");
});

test("고른 달이 새 결과에 없으면 달 거르기와 구간 좁히기를 풀어 새 결과를 거르지 않는다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    const done = answer(body.source);
    if (done.kind !== "done" || !body.source.includes("later")) return { body: done };
    return { body: { ...done, result: { ...done.result, monthly: done.result.monthly.map((m) => ({ ...m, year: m.year + 2 })) } } };
  });
  await page.goto("/backtest");
  const chart = page.getByRole("img", { name: "수익곡선" });
  await page.getByRole("region", { name: "월별 수익률" }).getByRole("button", { name: /^2025-03 / }).click();
  await expect(chart).toHaveAttribute("data-from", "2025-02-10");
  await writeCode(page, `${await readCode(page)}\nlater = 1\n`);
  await expect(page.getByRole("region", { name: "월별 수익률" }).locator('tr[data-year="2027"]')).toHaveCount(1);
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await expect(page.getByRole("button", { name: "전체 보기" })).toHaveCount(0);
  await writeCode(page, (await readCode(page)).replace("\nlater = 1\n", ""));
  await expect(page.getByRole("region", { name: "월별 수익률" }).locator('tr[data-year="2025"]')).toHaveCount(1);
  await expect(page.getByRole("region", { name: "월별 수익률" }).getByRole("button", { name: /^2025-03 / })).toHaveAttribute("aria-pressed", "false");
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await openTable(page);
  await expect(tradeTable(page).locator("tbody tr")).toHaveCount(50);
});

test("A를 고정한 뒤 B의 봉이 성기게 바뀌어도 B 곡선과 Underwater를 A 전용 날짜를 건너 이어 그린다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const served: string[] = [];
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    served.push(body.source);
    const done = answer(body.source);
    if (done.kind !== "done" || !body.source.includes("sparse")) return { body: done };
    const keep = <T,>(points: T[]) => points.filter((_, i) => i % 2 === 0);
    return { body: { ...done, result: { ...done.result, equity: keep(done.result.equity), ghost: keep(done.result.ghost), benchmark: done.result.benchmark && { ...done.result.benchmark, equity: keep(done.result.benchmark.equity) } } } };
  });
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toHaveAttribute("data-points", "120");
  await page.getByRole("button", { name: "지금 곡선 남겨 두기" }).click();
  await writeCode(page, `${await readCode(page)}\nsparse = 1\n`);
  const chart = page.getByRole("img", { name: "수익곡선" });
  await expect(chart).toHaveAttribute("data-points", "60");
  for (const line of [".bt-equity-line", ".bt-equity-pin", ".bt-equity-ghost", ".bt-equity-bench"]) await expect(page.locator(line)).toHaveCount(1);
  await expect(page.locator(".bt-drawdown-area")).toHaveCount(1);
  const plot = page.getByRole("group", { name: /^곡선 읽기/ });
  await plot.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const readout = curveReadout(page);
  await expect(readout).toBeVisible();
  await expect(readout).toContainText("2025-01-02");
  await expect(readout).toContainText("B 지금 —");
  await expect(readout).toContainText("낙폭 —");
  await page.keyboard.press("Escape");

  const box = (await chart.boundingBox())!;
  const at = (i: number) => box.x + (box.width * i) / 119;
  await page.mouse.move(at(1), box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(at(3), box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(chart).toHaveAttribute("data-from", "2025-01-02");
  await expect(chart).toHaveAttribute("data-to", "2025-01-04");
  await writeCode(page, `${await readCode(page)}\nagain = 1\n`);
  await expect.poll(() => served.at(-1)).toContain("again = 1");
  await expect(page.getByRole("button", { name: "겹친 곡선 풀기" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "전체 보기" })).toBeVisible();
  await expect(chart).toHaveAttribute("data-from", "2025-01-02");
  await page.getByRole("button", { name: "겹친 곡선 풀기" }).click();
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
  await page.getByRole("button", { name: "지금 곡선 남겨 두기" }).click();
  await expect(page.locator(".bt-equity-pin")).toHaveCount(1);
  await expect(chart).toHaveAttribute("data-from", "2025-01-01");
});

test("매매 표는 타점 차트를 아래에 두고, 사유 칩으로 거르고 열 머리로 정렬하며, 화살표로 고른 거래를 옮기고 쪽이 고른 거래를 따라간다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/backtest");
  await openTable(page);
  const trades = tradeTable(page);
  const chips = trades.getByRole("group", { name: "청산 사유로 거르기" });
  await expect(chips.getByRole("button")).toHaveText(["전체 120", "신호 80", "손절 39", "보유 중 1"]);
  await chips.getByRole("button", { name: /^손절/ }).click();
  await expect(chips.getByRole("button", { name: /^손절/ })).toHaveAttribute("aria-pressed", "true");
  await expect(trades.locator("tbody tr")).toHaveCount(39);
  await expect(trades.getByRole("navigation", { name: "거래 내역 쪽" })).toHaveCount(0);
  for (const reason of await trades.locator("tbody tr td:nth-child(7)").allTextContents()) expect(reason).toBe("손절");

  const header = trades.getByRole("columnheader", { name: /수익률/ });
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "descending");
  const returns = (await trades.locator("tbody tr td:nth-child(6)").allTextContents()).map((text) => Number.parseFloat(text));
  expect(returns).toEqual([...returns].sort((a, b) => b - a));
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "ascending");

  const first = trades.locator("tbody tr").first();
  await first.click();
  const trace = page.getByRole("region", { name: "타점 차트" });
  await expect(trace).toBeVisible();
  await expect(trace.getByRole("img")).toHaveAttribute("data-lines", "진입가|청산가");
  await expect(trace.locator(".bt-trace-summary")).toContainText("손절");
  await page.keyboard.press("ArrowDown");
  const second = trades.locator("tbody tr").nth(1);
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(second).toBeFocused();
  const chosen = await second.getAttribute("data-code");

  await chips.getByRole("button", { name: /^전체/ }).click();
  await expect(trades.locator("tbody tr")).toHaveCount(50);
  const selected = trades.locator('tbody tr[aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAttribute("data-code", chosen!);
  await chips.getByRole("button", { name: /^보유 중/ }).click();
  await expect(trades.locator("tbody tr")).toHaveCount(1);
  await expect(selected).toHaveCount(0);
  await page.getByRole("region", { name: "월별 수익률" }).getByRole("button", { name: /^2025-03 / }).click();
  await expect(chips.getByRole("button", { name: /^전체/ })).toHaveAttribute("aria-pressed", "true");
  await expect(trades.locator("tbody tr")).toHaveCount(14);
});

test("매매 캔들은 한 건을 고르면 상세와 타점 차트를 보이고, 늘어놓는 기준을 바꾸며, 화살표와 J/K로 옮긴다", async ({ page, scenario }) => {
  const traced: string[] = [];
  serveBacktest(scenario, traced);
  await page.goto("/backtest");
  const section = page.getByRole("region", { name: "매매", exact: true });
  const wall = section.getByRole("group", { name: /^매매 캔들/ });
  await expect(wall).toHaveAttribute("data-candles", /^[1-9]\d*$/);
  await expect(section.getByRole("heading").first()).toContainText("가장 많이");
  const picked = page.getByTestId("wall-selection");
  const first = await picked.innerText();
  await section.getByTestId("wall-selection").scrollIntoViewIfNeeded();
  await expect(section.getByRole("region", { name: "타점 차트" })).toBeVisible();
  await wall.focus();
  await page.keyboard.press("ArrowRight");
  await expect(picked).not.toHaveText(first);
  await page.keyboard.press("ArrowLeft");
  await expect(picked).toHaveText(first);
  await page.locator("body").press("j");
  await expect(picked).not.toHaveText(first);
  await page.locator("body").press("k");
  await expect(picked).toHaveText(first);
  const grouping = section.getByRole("group", { name: "늘어놓기" });
  await expect(grouping.getByRole("button")).toHaveText(["판 이유", "산 때", "보유 기간"]);
  await grouping.getByRole("button", { name: "산 때" }).click();
  await expect(grouping.getByRole("button", { name: "산 때" })).toHaveAttribute("aria-pressed", "true");
  await expect(wall).toHaveAttribute("data-candles", /^[1-9]\d*$/);
});

test("?를 누르면 단축키 판이 조건검색과 백테스트 묶음에서 열린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await page.locator("body").press("?");
  const sheet = page.getByRole("dialog", { name: "단축키", exact: true });
  const keys = sheet.getByRole("region", { name: "조건검색과 백테스트", exact: true });
  await expect(keys).toContainText("지금 바로 계산");
  await expect(keys.getByText("전략 코드 열고 닫기")).toBeInViewport();
  await expect(sheet.getByRole("navigation", { name: "단축키 묶음" }).getByRole("button", { name: "조건검색과 백테스트" })).toHaveAttribute("aria-current", "true");
  await sheet.getByRole("button", { name: "단축키 판 닫기" }).click();
  await expect(sheet).toHaveCount(0);
});

test("새 전략은 예시 24종과 Phase 2 예고를 계산 없이 보이고, 고르면 코드를 바꾸며 되돌릴 수 있다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const before = await readCode(page);
  const runs = seen.length;
  const dialog = await newStrategy(page);
  const examples = dialog.getByRole("region", { name: "예시에서 고르기" });
  await expect(examples.locator(".bt-template-group")).toHaveCount(8);
  await expect(examples.getByRole("button", { name: /템플릿 쓰기$/ })).toHaveCount(24);
  await expect(examples).toContainText("아직 쓸 수 없는 예시: ");
  await expect(examples.locator('[data-template="program-turn"]')).toContainText("프로그램");
  expect(seen).toHaveLength(runs);
  await dialog.getByRole("button", { name: "이동평균 골든크로스 템플릿 쓰기" }).click();
  await expect(dialog).toHaveCount(0);
  await expectCode(page).toMatch(/^strategy\("이동평균 골든크로스"/);
  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expectCode(page).toBe(before);
});

test("새 전략은 적는 대로 읽은 것을 미리 보이고, 그 전략이나 짧은 코드로 시작하며, 닫으면 초점이 돌아온다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const before = await readCode(page);
  const open = page.getByRole("button", { name: "새 전략", exact: true });
  let dialog = await newStrategy(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  dialog = await newStrategy(page);
  await dialog.getByRole("textbox", { name: "새 전략을 말로 쓰기" }).fill("60일 신고가를 거래대금 2배로 돌파하면 매수, 손절 8%");
  await expect(dialog.getByRole("list", { name: "이렇게 읽었습니다" })).toContainText("8%");
  await expectCode(page).toBe(before);
  await dialog.getByRole("button", { name: "이 전략으로 시작" }).click();
  await expectCode(page).toMatch(/c2 = value > sma\(value, 20\) \* 2/);
  dialog = await newStrategy(page);
  await dialog.getByRole("button", { name: "짧은 코드에서 시작" }).click();
  await expect(code(page)).toBeVisible();
  await expectCode(page).not.toBe(before);
  await expect(page.getByRole("list", { name: "코드 오류" })).toHaveCount(0);
});

test("믿어도 되나는 서버 판정 실제 값(holdout·비용 2배·둘레 8칸)을 근사 없이 보이고, holdout 변경과 최근 진입 후보 조회가 동작한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const candidateCalls: BacktestRequest[] = [];
  let emptyCandidates = false;
  scenario.on("/api/backtest/candidates", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    candidateCalls.push(body);
    const reply: BacktestCandidates = emptyCandidates
      ? { day: "2025-12-10", generation: 7, candidates: [] }
      : {
          day: "2025-12-10",
          generation: 7,
          candidates: [
            { code: "005930", name: "삼성전자", rank: 12.34 },
            { code: "000660", name: "SK하이닉스", rank: null },
          ],
        };
    return { body: reply };
  });
  await page.goto("/backtest");
  const trust = page.getByRole("region", { name: "믿어도 되나" });
  await expect(signals(page).locator("li[data-signal]")).toHaveCount(6);
  await expect(signals(page).locator('li[data-signal="oos"]')).toContainText("2025년 9월 1일부터 떼어 둔 구간");
  await expect(trust).not.toContainText("어림한 값");
  await expect(signals(page).locator('li[data-signal="cost"]')).toContainText("수수료와 밀림을 두 배로 하면");
  await expect(signals(page).locator('li[data-signal="terrain"]')).toContainText("88%");
  await expect(signals(page).locator(".bt-neighbor-cell")).toHaveCount(9);
  const tones = await signals(page).locator("li[data-signal]").evaluateAll((items) => items.map((item) => item.getAttribute("data-tone")!));
  const order = ["bad", "warn", "pending", "ok"];
  expect(tones).toEqual([...tones].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  await trust.locator("summary").click();
  const panel = trust.getByRole("region", { name: "신뢰도 점검" });
  const survivors = panel.locator('li[data-check="survivors"]');
  await expect(survivors).toContainText("결과가 기우는 쪽: 실제보다 좋게");
  await expect(survivors).toContainText("줄이려면: 최근 구간으로");
  await expect(panel.locator('li[data-check="badge-market_cap"]')).toContainText("불확실");

  const nextSteps = page.getByRole("region", { name: "다음 걸음" });
  await nextSteps.getByRole("button", { name: "최근 진입 후보 보기" }).click();
  const candidates = page.getByRole("region", { name: "최근 진입 후보", exact: true });
  await expect(candidates).toContainText("2025-12-10 기준 · 2종목 · 읽기 전용");
  const table = candidates.getByRole("table", { name: "최근 진입 후보 목록" });
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator('tr[data-code="005930"]')).toContainText("삼성전자");
  await expect(table.locator('tr[data-code="000660"]')).toContainText("—");
  expect(candidateCalls).toHaveLength(1);

  await writeCode(page, `${await readCode(page)}\nholdout(from="2025-06-02")\n`);
  await expect(signals(page).locator('li[data-signal="oos"]')).toContainText("2025년 6월 2일부터 떼어 둔 구간");
  await expect(candidates).toHaveCount(0);

  emptyCandidates = true;
  await nextSteps.getByRole("button", { name: "최근 진입 후보 보기" }).click();
  await expect(candidates).toContainText("2025-12-10 마지막 봉에서 진입 신호가 뜬 종목이 없습니다.");
});

test("단축키로 코드 열기·지금 계산·말로 고치기·곡선 남기기·서식 맞추기·J/K 거래 옮기기를 한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  const body = page.locator("body");
  const runs = seen.length;
  await body.press("Control+Enter");
  await expect.poll(() => seen.length).toBe(runs + 1);
  await body.press("Control+Shift+KeyA");
  await expect(page.getByRole("region", { name: "Run Diff" })).toBeVisible();
  await body.press("Control+KeyK");
  await expect(page.getByRole("textbox", { name: "말로 고치기" })).toBeFocused();
  await writeCode(page, "x=sma( close,20 )\nbuy( when = close>x , max_positions=5 )\n");
  await code(page).press("Control+Shift+KeyF");
  await expectCode(page).toBe("x = sma(close, 20)\nbuy(when=close > x, max_positions=5)\n");
  await expect.poll(() => seen.at(-1)).toBe("x = sma(close, 20)\nbuy(when=close > x, max_positions=5)\n");
  await expect(page.getByRole("group", { name: "실행", exact: true }).getByRole("status")).toHaveText("완료 · 412ms");
  await openTable(page);
  const rows = tradeTable(page).locator("tbody tr");
  await rows.nth(0).click();
  await page.keyboard.press("j");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("k");
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
});

test("판정 계산이 다른 요청에 밀려 409로 취소되면 한 번 다시 요청해 판정 신호를 채운다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const verdictCalls: BacktestRequest[] = [];
  scenario.on("/api/backtest/verdict", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    verdictCalls.push(body);
    if (verdictCalls.length === 1) {
      return { status: 409, body: { error: { code: "conflict", message: "새 실행이 들어와 이 실행을 멈췄습니다", reason: null, retryAt: null, manualActionRequired: false } } };
    }
    return { body: verdictAnswer(body.source) };
  });
  scenario.on("/api/backtest/run", (request: Request) => ({ body: answer((request.postDataJSON() as BacktestRequest).source) }));
  await page.goto("/backtest");
  await expect(signals(page).locator("li[data-signal]")).toHaveCount(6);
  await expect(signals(page).locator('li[data-signal="oos"]')).not.toHaveAttribute("data-tone", "pending");
  expect(verdictCalls.length).toBe(2);
});

test("자동 완성 목록이 열린 채 Ctrl+Enter를 누르면 코드는 그대로 두고 바로 계산만 한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await openCode(page);
  const editor = code(page);
  await editor.click();
  await editor.press("Control+End");
  await page.keyboard.type("\nx = sm");
  await expect(page.getByRole("listbox")).toBeVisible();
  const before = await readCode(page);
  await editor.press("Control+Enter");
  await expect.poll(() => seen.at(-1)).toBe(before);
  await expectCode(page).toBe(before);
});

test("대화상자가 열려 있으면 단축키가 배경을 건드리지 않고, 본문에 초점이 있어도 Ctrl+S로 저장한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { puts } = serveStrategies(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await page.getByRole("button", { name: "전체 지표" }).click();
  const sheet = page.getByRole("dialog", { name: "전체 지표" });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Control+KeyS");
  await page.keyboard.press("Control+Backslash");
  await expect(page.getByRole("region", { name: "전략 코드 편집" })).toHaveCount(0);
  expect(puts).toEqual([]);
  await sheet.getByRole("button", { name: "닫기" }).click();
  await page.locator(".bt-report").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Control+KeyS");
  await expect.poll(() => puts.length).toBe(1);
});

test("자동 완성 목록이 열린 채 서식을 맞추면 목록을 닫아 다음 Enter가 예전 항목을 넣지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const editor = code(page);
  await writeCode(page, "x=sma( close,20 )\nbuy( when = close>x )\n");
  await editor.press("Control+End");
  await page.keyboard.type("y = sm");
  await expect(page.getByRole("listbox")).toBeVisible();
  await editor.press("Control+Shift+KeyF");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  const formatted = await readCode(page);
  expect(formatted.startsWith("x = sma(close, 20)\n")).toBe(true);
  await editor.press("Enter");
  await expectCode(page).not.toMatch(/sma\(\s*$/);
});

test("J로 화면 아래 거래까지 내려가면 고른 줄이 보이게 스크롤된다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto("/backtest");
  await openTable(page);
  const rows = tradeTable(page).locator("tbody tr");
  await expect(rows).toHaveCount(50);
  await rows.nth(0).click();
  for (let i = 0; i < 29; i++) await page.keyboard.press("j");
  await expect(rows.nth(29)).toHaveAttribute("aria-selected", "true");
  await expect(rows.nth(29)).toBeInViewport();
});

test("풍선 도움말이 떠 있어도 Ctrl+S로 저장하고 브라우저 저장 창을 띄우지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { puts } = serveStrategies(scenario);
  await page.goto("/backtest");
  await expect(page.getByRole("img", { name: "수익곡선" })).toBeVisible();
  await page.locator('button[title^="종목 검색"]').first().focus();
  await expect(page.locator("[popover]:popover-open")).not.toHaveCount(0);
  await page.keyboard.press("Control+KeyS");
  await expect.poll(() => puts.length).toBe(1);
});

test("실행 알약은 대기·계산·완료를 보이고, 1초 넘게 걸리면 진행 막대와 취소를 낸다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  let release: (() => void) | null = null;
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("slow = 1")) await new Promise<void>((resolve) => (release = resolve));
    return { body: answer(body.source) };
  });
  await page.goto("/backtest");
  const pill = page.getByRole("group", { name: "실행", exact: true }).getByRole("status");
  await expect(pill).toHaveText("완료 · 412ms");
  await writeCode(page, `${await readCode(page)}\nslow = 1\n`);
  await expect(pill).toHaveAttribute("data-state", "running");
  await expect(page.locator(".bt-run-bar")).toBeVisible({ timeout: 3_000 });
  await page.getByRole("group", { name: "실행", exact: true }).getByRole("button", { name: "취소" }).click();
  await expect(pill).toHaveText("취소함 · Ctrl+Enter로 다시");
  (release as (() => void) | null)?.();
  await page.getByRole("group", { name: "실행", exact: true }).getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
});

test("수동 실행에서는 고쳐도 계산하지 않고 Ctrl+Enter나 계산 단추로만 돌리며, 방식을 기억한다", async ({ page, scenario }) => {
  const seen = serveBacktest(scenario);
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행", exact: true });
  await expect(run.getByRole("status")).toHaveText("완료 · 412ms");
  await chooseRunMode(page, "수동");
  const runs = seen.length;
  await writeCode(page, `${await readCode(page)}\nmanual = 1\n`);
  await expect(run.getByRole("status")).toHaveText("고친 코드 계산 전");
  await fixedWait(page, 600, "수동 실행에서 고친 뒤 디바운스(350ms)가 지나도 요청이 나가지 않는지 본다");
  expect(seen.length).toBe(runs);
  await run.getByRole("button", { name: "계산" }).click();
  await expect.poll(() => seen.at(-1)).toContain("manual = 1");
  await expect(run.getByRole("status")).toHaveText("완료 · 412ms");
  await page.reload();
  await expect((await openConditions(page)).getByRole("button", { name: "수동" })).toHaveAttribute("aria-pressed", "true");
});

test("기간 고르기는 strategy의 start를 고치고 전체는 지우며, 직접을 고르면 시작일을 넣을 수 있다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const span = page.getByRole("group", { name: "기간", exact: true });
  const select = span.getByRole("combobox", { name: "기간 고르기" });
  await expect(select).toHaveAttribute("data-value", "전체");
  await expect(span.getByLabel("시작일 직접")).toHaveCount(0);
  await selectOption(select, "5년");
  await expectCode(page).toMatch(/^strategy\("60일 신고가 돌파", period="1D", capital=100_000_000, start="\d{4}-\d{2}-\d{2}"\)/);
  await expect(select).toHaveAttribute("data-value", "5년");
  await selectOption(select, "custom");
  await span.getByLabel("시작일 직접").fill("2021-03-02");
  await expectCode(page).toMatch(/start="2021-03-02"\)/);
  await expect(select).toHaveAttribute("data-value", "custom");
  await selectOption(select, "전체");
  await expectCode(page).toMatch(/^strategy\("60일 신고가 돌파", period="1D", capital=100_000_000\)\n/);
  await expect(span.getByLabel("시작일 직접")).toHaveCount(0);
});

test("값은 직접 쳐서 넣고 처음 값으로 되돌릴 수 있으며, 조절 뒤 바뀐 양을 첫 문장 아래에 띄운다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const popover = await paramControl(page, "신고가 봉 수");
  const field = popover.getByRole("spinbutton", { name: "신고가 봉 수 값" });
  await field.fill("95");
  await field.press("Enter");
  await expect(chip(page, "신고가 봉 수")).toHaveText("95일");
  await expect(changes(page)).toContainText(/[▲▼] /);
  await popover.getByRole("button", { name: "처음 값(60)으로 되돌리기" }).click();
  await expect(chip(page, "신고가 봉 수")).toHaveText("60일");
  await field.fill("999");
  await field.press("Enter");
  await expect(field).toHaveValue("180");
  await page.keyboard.press("Escape");
  await expectCode(page).toMatch(/n = param\(180, 10, 180/);
  await writeCode(page, `${await readCode(page)}\ntyped = 1\n`);
  await expect(changes(page)).toHaveCount(0);
});

test("계산 중에 수동으로 바꾸면 그 계산은 끝까지 하고, 수동에서 계산 중에 고치면 알약이 풀리며, 자동으로 돌리면 고친 코드를 한 번만 계산한다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const held: Array<() => void> = [];
  const seen: string[] = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    seen.push(body.source);
    if (body.source.includes("slow = 1")) await new Promise<void>((resolve) => held.push(resolve));
    return { body: answer(body.source) };
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행", exact: true });
  const pill = run.getByRole("status");
  await expect(pill).toHaveText("완료 · 412ms");
  await writeCode(page, `${await readCode(page)}\nslow = 1\n`);
  await expect(pill).toHaveAttribute("data-state", "running");
  const runs = seen.length;
  await chooseRunMode(page, "수동");
  await expect(pill).toHaveAttribute("data-state", "running");
  held.shift()!();
  await expect(pill).toHaveText("완료 · 412ms");
  expect(seen.length).toBe(runs);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
  await openCode(page);
  await code(page).press("End");
  await code(page).type("x");
  await expect(pill).toHaveText("고친 코드 계산 전");
  await expect(run.getByRole("button", { name: "계산" })).toBeVisible();
  const before = seen.length;
  await writeCode(page, (await readCode(page)).replace("slow = 1", "fast = 1"));
  await chooseRunMode(page, "자동");
  await expect(pill).toHaveText("완료 · 412ms");
  expect(seen.slice(before)).toHaveLength(1);
  for (const release of held) release();
});

test("수동 실행에서 오류를 고치면 오류 알약과 이전 결과 안내가 풀리고, 취소 뒤 고치면 취소함이 풀리며", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const held: Array<() => void> = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("slow = 1")) await new Promise<void>((resolve) => held.push(resolve));
    return { body: answer(body.source) };
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("vally.backtest.run", "manual");
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행", exact: true });
  const pill = run.getByRole("status");
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveText("완료 · 412ms");
  const good = await readCode(page);
  await writeCode(page, `import os\n${good}`);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveText("코드 오류");
  await expect(page.getByRole("note").filter({ hasText: "고치기 전 결과" })).toBeVisible();
  await writeCode(page, good);
  await expect(pill).toHaveText("고친 코드 계산 전");
  await expect(page.getByRole("note").filter({ hasText: "고치기 전 결과" })).toHaveCount(0);
  await writeCode(page, `${good}slow = 1\n`);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
  await expect(run.getByRole("button", { name: "취소" })).toBeVisible({ timeout: 3_000 });
  await run.getByRole("button", { name: "취소" }).click();
  await expect(pill).toHaveText("취소함 · Ctrl+Enter로 다시");
  await writeCode(page, `${good}edited = 1\n`);
  await expect(pill).toHaveText("고친 코드 계산 전");
  for (const release of held) release();
});

test("값 칸은 바꾸지 않고 떠나거나 Esc를 누르면 코드를 고치지 않고, 예시를 바꾸면 처음 값과 기간 직접 고르기가 풀린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const source = await readCode(page);
  const popover = await paramControl(page, "거래대금 배수");
  const multiplier = popover.getByRole("spinbutton", { name: "거래대금 배수 값" });
  await multiplier.focus();
  await multiplier.blur();
  await expectCode(page).toBe(source);
  await multiplier.fill("3");
  await multiplier.press("Escape");
  await expect(popover).toHaveCount(0);
  await expectCode(page).toBe(source);
  const span = page.getByRole("group", { name: "기간", exact: true });
  await selectOption(span.getByRole("combobox", { name: "기간 고르기" }), "custom");
  await expect(span.getByLabel("시작일 직접")).toBeVisible();
  await (await newStrategy(page)).getByRole("button", { name: "이동평균 골든크로스 템플릿 쓰기" }).click();
  await expect(span.getByLabel("시작일 직접")).toHaveCount(0);
  await expect(span.getByRole("combobox", { name: "기간 고르기" })).toHaveAttribute("data-value", "전체");
  const fast = await paramControl(page, "짧은 선");
  await fast.getByRole("spinbutton", { name: "짧은 선 값" }).fill("9");
  await fast.getByRole("spinbutton", { name: "짧은 선 값" }).press("Enter");
  await expect(chip(page, "짧은 선")).toHaveText("9일선");
  await fast.getByRole("button", { name: "처음 값(5)으로 되돌리기" }).click();
  await expect(chip(page, "짧은 선")).toHaveText("5일선");
});

test("되돌리기는 바뀐 양 표시를 지운다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  await writeCode(page, `${await readCode(page)}zz=1\n`);
  await code(page).press("Control+Shift+KeyF");
  await expectCode(page).toMatch(/zz = 1\n$/);
  const field = (await paramControl(page, "신고가 봉 수")).getByRole("spinbutton", { name: "신고가 봉 수 값" });
  await field.fill("120");
  await field.press("Enter");
  await expect(changes(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(changes(page)).toHaveCount(0);
});

test("매매 표의 거래 진단은 MFE/MAE 산점도·문장·수익률 분포·2D 기여도를 보이고, 점을 누르면 그 거래의 타점을 연다", async ({ page, scenario }) => {
  const traced: string[] = [];
  serveBacktest(scenario, traced);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/backtest");
  await openTable(page);
  const diag = page.getByRole("region", { name: "거래 진단" });
  const scatter = diag.getByRole("img", { name: /MFE\/MAE 산점도/ });
  const columns = columnsOf(tradesOf(120));
  await expect(scatter).toHaveAttribute("data-points", String(columns.closed));
  await expect(diag.locator('[data-finding="stop"]')).toContainText("손절선(−8.0%)의 80% 넘게 밀렸다가 수익으로 끝난 거래");
  await expect(diag.locator('[data-finding="giveback"]')).toContainText("절반 넘게 돌려준 거래");
  await expect(diag.getByRole("img", { name: "수익률 분포" })).toBeVisible();
  await expect(diag.locator('[data-say="top"]')).toContainText("수익 상위 5%(5건)를 빼면 총손익");
  await expect(diag.getByRole("table", { name: "보유 기간 × 청산 사유" }).locator("thead th")).toHaveText(["보유", "신호", "손절"]);
  await expect(diag.getByRole("table", { name: "연도 × 장세" }).locator("thead th")).toHaveText(["연도", "지수 120일선 위", "지수 120일선 아래"]);

  const index = columns.returnPct.indexOf(Math.max(...columns.returnPct));
  const xLo = Math.min(-1, ...columns.maePct, -8 * 1.1);
  const yLo = Math.min(-1, ...columns.returnPct);
  const yHi = Math.max(1, ...columns.returnPct);
  await scatter.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await scatter.boundingBox())!;
  const px = 36 + ((columns.maePct[index]! - xLo) / (0 - xLo)) * (640 - 54);
  const py = 320 - 36 - ((columns.returnPct[index]! - yLo) / (yHi - yLo)) * (320 - 54);
  await page.mouse.click(box.x + (px / 640) * box.width, box.y + (py / 320) * box.height);
  const selected = page.getByRole("region", { name: "거래 내역" }).locator('tbody tr[aria-selected="true"]');
  await expect(selected).toHaveAttribute("data-code", columns.codes[columns.code[index]!]!);
  await expect(page.getByRole("region", { name: "타점 차트" }).locator(".bt-trace-summary")).toContainText(`${columns.returnPct[index]!.toFixed(2)}%`);
});

const withOutsider = (columns: BacktestResult["columns"]): BacktestResult["columns"] => ({
  ...columns,
  codes: [...columns.codes, "035720"],
  code: columns.code.map((c, i) => (i === 0 ? columns.codes.length : c)),
  returnPct: columns.returnPct.map((r, i) => (i === 0 ? 30 : r)),
  maePct: columns.maePct.map((m, i) => (i === 0 ? -20 : m)),
});

test("매매 표에 사유 거르기나 달 거르기가 켜져 있어도 산점도 점을 누르면 그 거래를 보이고, 표 밖 거래 안내는 새 결과에서 사라진다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/trace", (request: Request) => ({ body: traceOf((request.postDataJSON() as BacktestTraceRequest).code) }));
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    const done = answer(body.source);
    if (done.kind !== "done" || !body.source.includes("outside = 1")) return { body: done };
    return { body: { ...done, result: { ...done.result, columns: withOutsider(done.result.columns) } } };
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/backtest");
  await openTable(page);
  await page.getByRole("group", { name: "청산 사유로 거르기" }).getByRole("button", { name: /^손절/ }).click();
  const diag = page.getByRole("region", { name: "거래 진단" });
  const scatter = diag.getByRole("img", { name: /MFE\/MAE 산점도/ });
  const columns = columnsOf(tradesOf(120));
  const clickDot = async (columns: BacktestResult["columns"], index: number) => {
    const xLo = Math.min(-1, ...columns.maePct, -8 * 1.1);
    const yLo = Math.min(-1, ...columns.returnPct);
    const yHi = Math.max(1, ...columns.returnPct);
    await scatter.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const box = (await scatter.boundingBox())!;
    const px = 36 + ((columns.maePct[index]! - xLo) / (0 - xLo)) * (640 - 54);
    const py = 320 - 36 - ((columns.returnPct[index]! - yLo) / (yHi - yLo)) * (320 - 54);
    await page.mouse.click(box.x + (px / 640) * box.width, box.y + (py / 320) * box.height);
  };
  const best = columns.returnPct.indexOf(Math.max(...columns.returnPct));
  await clickDot(columns, best);
  await expect(page.getByRole("region", { name: "거래 내역" }).locator('tbody tr[aria-selected="true"]')).toHaveCount(1);
  await expect(page.getByRole("region", { name: "타점 차트" })).toBeVisible();

  const before = await reading(page);
  await writeCode(page, `${await readCode(page)}\noutside = 1\n`);
  await expect.poll(() => reading(page)).not.toBe(before);
  await clickDot(withOutsider(columns), 0);
  const note = page.getByRole("region", { name: "매매", exact: true }).locator("p").filter({ hasText: "최근 120건 밖" });
  await expect(page.getByLabel("고른 매매")).toContainText("035720");
  await writeCode(page, (await readCode(page)).replace("\noutside = 1\n", "\nother = 1\n"));
  await expect(note).toHaveCount(0);
});

test("코드·진입일만 같고 수익률·사유·보유가 다른 점을 누르면 엉뚱한 거래를 열지 않고 표 밖이라고 알린다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const shifted = (columns: BacktestResult["columns"]): BacktestResult["columns"] => ({ ...columns, returnPct: columns.returnPct.map((r, i) => (i === 0 ? 30 : r)), maePct: columns.maePct.map((m, i) => (i === 0 ? -20 : m)) });
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    const done = answer(body.source);
    return { body: done.kind === "done" ? { ...done, result: { ...done.result, columns: shifted(done.result.columns) } } : done };
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/backtest");
  await openTable(page);
  const scatter = page.getByRole("region", { name: "거래 진단" }).getByRole("img", { name: /MFE\/MAE 산점도/ });
  const columns = shifted(columnsOf(tradesOf(120)));
  const xLo = Math.min(-1, ...columns.maePct, -8 * 1.1);
  const yLo = Math.min(-1, ...columns.returnPct);
  const yHi = Math.max(1, ...columns.returnPct);
  await scatter.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await scatter.boundingBox())!;
  const px = 36 + ((columns.maePct[0]! - xLo) / (0 - xLo)) * (640 - 54);
  const py = 320 - 36 - ((columns.returnPct[0]! - yLo) / (yHi - yLo)) * (320 - 54);
  await page.mouse.click(box.x + (px / 640) * box.width, box.y + (py / 320) * box.height);
  await expect(page.getByRole("region", { name: "매매", exact: true }).locator("p").filter({ hasText: "최근 120건 밖" })).toBeVisible();
});

test("수동 실행이 서버 오류로 실패한 뒤 코드를 고치면 빨간 오류 안내가 사라진다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("boom = 1")) return { status: 500, body: { error: { code: "internal", message: "계산 서버 오류", reason: null, retryAt: null, manualActionRequired: false } } };
    return { body: answer(body.source) };
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("vally.backtest.run", "manual");
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행", exact: true });
  const good = await readCode(page);
  await writeCode(page, `${good}boom = 1\n`);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(page.locator(".bt-banner-danger")).toBeVisible();
  await writeCode(page, `${good}calm = 1\n`);
  await expect(run.getByRole("status")).toHaveText("고친 코드 계산 전");
  await expect(page.locator(".bt-banner-danger")).toHaveCount(0);
});

test("응답 전에 코드에서 param 기본값을 고쳐도 처음 값으로 되돌리기는 고친 값으로 가고, 첫 화면에 없는 숫자도 모두 조절할 수 있다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const held: Array<() => void> = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("param(120, 10, 180") && !holding) {
      holding = true;
      await new Promise<void>((resolve) => held.push(resolve));
    }
    return { body: answer(body.source) };
  });
  let holding = false;
  await page.goto("/backtest");
  await expect(chip(page, "신고가 봉 수")).toHaveText("60일");
  await writeCode(page, (await readCode(page)).replace("param(60, 10, 180", "param(120, 10, 180"));
  await expect.poll(() => held.length).toBe(1);
  held.shift()!();
  await expect(chip(page, "신고가 봉 수")).toHaveText("120일");
  const popover = await paramControl(page, "신고가 봉 수");
  const slider = popover.getByRole("slider");
  await expect(slider).toBeEnabled();
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expectCode(page).toMatch(/param\(125, 10, 180/);
  await expect(slider).toBeEnabled();
  await popover.getByRole("button", { name: "처음 값(120)으로 되돌리기" }).click();
  await expect(slider).toHaveValue("120");
  await page.keyboard.press("Escape");
  await expectCode(page).toMatch(/param\(120, 10, 180/);
  const extra = ["a", "b", "c", "d"].map((name, i) => `${name} = param(${i + 1}, 0, 10, label="추가 ${name}")`).join("\n");
  await writeCode(page, `${await readCode(page)}\n${extra}\n`);
  const rules = page.locator(".bt-rules");
  await expect(rules.getByRole("button", { name: /바꾸기$/ })).toHaveCount(17);
  for (const name of ["a", "b", "c", "d"]) await expect(chip(page, `추가 ${name}`)).toBeVisible();
  await expect(rules).toContainText("그 밖의 숫자");
});

test("분봉을 받기 전에 조절기를 건드려도, 받은 뒤 조절하면 KPI 변화 표시가 나온다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  scenario.on((url) => url.pathname === "/api/bars" && (url.searchParams.get("period") ?? "").endsWith("m"), (request: Request) => {
    const symbol = new URL(request.url()).searchParams.get("symbol")!;
    return { body: minuteBars(symbol, request) };
  });
  scenario.on("/api/backtest/vi", (request: Request) => ({ body: { code: new URL(request.url()).searchParams.get("code")!, covered: [], days: [] } }));
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  await writeCode(page, 'strategy("분 돌파", period="60m", capital=10000000)\nn = param(5, 2, 15, label="짧은 선")\nbuy(when=cross_up(sma(close, n), sma(close, 20)), max_positions=2)\nsell(when=cross_down(sma(close, n), sma(close, 20)))\nfills(volume_share=100, price_limits=False)\n');
  const slider = (await paramControl(page, "짧은 선")).getByRole("slider");
  await expect(slider).toBeEnabled();
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expectCode(page).toMatch(/param\(6, 2, 15/);
  await page.keyboard.press("Escape");
  const panel = page.getByRole("region", { name: "분봉 받기" });
  await panel.getByRole("textbox", { name: "종목코드(쉼표나 빈칸으로 구분)" }).fill("005930, 000660");
  await panel.getByRole("button", { name: "분봉 받기" }).click();
  await expect(headline(page)).toBeVisible();
  const before = await reading(page);
  const again = (await paramControl(page, "짧은 선")).getByRole("slider");
  await again.focus();
  for (const _ of [1, 2, 3, 4, 5, 6]) await page.keyboard.press("ArrowRight");
  await expectCode(page).toMatch(/param\(12, 2, 15/);
  await expect.poll(() => reading(page)).not.toBe(before);
  await expect(changes(page)).toBeVisible();
});

test("서버 오류로 끝난 코드를 다시 계산하다 취소하면 알약이 취소함을 보인다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  let calls = 0;
  const held: Array<() => void> = [];
  scenario.on("/api/backtest/run", async (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("boom = 1")) {
      calls += 1;
      if (calls === 1) return { status: 500, body: { error: { code: "internal", message: "계산 서버 오류", reason: null, retryAt: null, manualActionRequired: false } } };
      await new Promise<void>((resolve) => held.push(resolve));
    }
    return { body: answer(body.source) };
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("vally.backtest.run", "manual");
  });
  await page.goto("/backtest");
  const run = page.getByRole("group", { name: "실행", exact: true });
  const pill = run.getByRole("status");
  await writeCode(page, `${await readCode(page)}boom = 1\n`);
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "failed");
  await run.getByRole("button", { name: "계산" }).click();
  await expect(pill).toHaveAttribute("data-state", "running");
  await run.getByRole("button", { name: "취소" }).click();
  await expect(pill).toHaveText("취소함 · Ctrl+Enter로 다시");
  for (const release of held) release();
});

test("실험 기록은 브라우저 IndexedDB에 요약을 남기고 새로고침 뒤에도 유지되며, Run Diff와 세대 변경 안내가 동작한다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  let generation = 7;
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    const done = answer(body.source);
    return { body: done.kind === "done" ? { ...done, result: { ...done.result, generation } } : done };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const history = page.getByRole("region", { name: "실험 기록" });
  const openHistory = () => page.getByRole("button", { name: /^실험 기록 \d+개$/ }).click();
  await openHistory();
  await expect(history).toContainText("기록 안 됨");
  await history.getByRole("button", { name: "지금 상태 기록" }).click();
  await expect(history).toContainText("기록됨 #1");
  await history.getByRole("button", { name: "#1 메모" }).click();
  await history.getByRole("textbox", { name: "#1 메모 입력" }).fill("기준선");
  await history.getByRole("button", { name: "저장" }).click();
  await expect(history).toContainText("#1 기준선");

  await page.reload();
  await expect(headline(page)).toBeVisible();
  await openHistory();
  await expect(history).toContainText("#1 기준선");

  await writeCode(page, (await readCode(page)).replace("param(60, 10, 180", "param(90, 10, 180").replace("stop_loss(8)", "stop_loss(11)"));
  await expect(history).toContainText("기록 안 됨");
  await history.getByRole("button", { name: "#1 A로 비교" }).click();
  const diff = page.getByRole("region", { name: "Run Diff" });
  await expect(diff).toBeVisible();
  await expect(diff.getByLabel("파라미터 차이")).toContainText("신고가 봉 수 60→90");
  await expect(diff.getByRole("list", { name: "코드 차이" })).toContainText("- stop_loss(8)");
  await expect(diff.getByRole("list", { name: "코드 차이" })).toContainText("+ stop_loss(11)");
  await expect(page.locator(".bt-equity-pin")).toHaveCount(1);

  generation = 8;
  await history.getByRole("button", { name: "#1 열기" }).click();
  await expectCode(page).toMatch(/param\(60, 10, 180/);
  await expect(page.getByRole("status").filter({ hasText: "자료가 바뀌어 다시 계산했습니다" })).toBeVisible();
});

const refusalBody = (code: string, message: string, retryAt: number) => ({ error: { code, message, reason: "rate_limited", retryAt, manualActionRequired: false } });

test("실행 한도(429)에 걸리면 서버 문장에 남은 초를 붙여 알리고 한도가 풀리면 다시 계산한다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  let refused = true;
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (refused) return { status: 429, headers: { "retry-after": "20" }, body: refusalBody("kiwoom_unavailable", "백테스트 실행이 너무 잦습니다. 잠시 뒤 다시 실행하세요", Math.floor(Date.now() / 1000) + 20) };
    return { body: answer(body.source) };
  });
  await page.goto("/backtest");
  await expect(page.getByRole("alert").filter({ hasText: "백테스트 실행이 너무 잦습니다" })).toContainText(/\d+초 뒤 가능/);
  refused = false;
  await writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(9)"));
  await expect(headline(page)).toBeVisible();
});

test("계산 대기열이 가득 차 503이 오면 대기열 문장과 남은 초를 알린다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", () => ({ status: 503, body: refusalBody("kiwoom_unavailable", "백테스트 대기열이 가득 찼습니다. 잠시 뒤 다시 실행하세요", Math.floor(Date.now() / 1000) + 5) }));
  await page.goto("/backtest");
  await expect(page.getByRole("alert").filter({ hasText: "백테스트 대기열이 가득 찼습니다" })).toContainText(/\d+초 뒤 가능/);
});

test("살 조건이 한 번도 맞지 않으면 사고판 것처럼 보이는 것을 내지 않는다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", (request: Request) => ({ body: untraded(answer((request.postDataJSON() as BacktestRequest).source)) }));
  await page.goto("/backtest");
  await expect(headline(page)).toHaveText("살 조건이 한 번도 맞지 않았습니다");
  await expect(page.locator(".bt-headline-lead")).toHaveText("조건을 하나씩 빼거나 숫자를 느슨하게 바꿔 보세요.");
  await expect(page.getByLabel("핵심 지표")).toHaveCount(0);
  await expect(page.getByRole("list", { name: "곡선별 수익률" }).getByRole("listitem")).toHaveText([/^코스피 /]);
  await expect(page.locator(".bt-holdout-label")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "월별 수익률" })).toHaveCount(0);
  const trades = page.getByRole("region", { name: "매매", exact: true });
  await expect(trades.getByRole("heading")).toHaveText("아직 판 거래가 없습니다");
  await expect(trades.getByRole("button")).toHaveCount(0);
});

const staleTag = (page: Page) => page.getByText("고치기 전 결과", { exact: true });
const rules = (page: Page) => page.locator(".bt-rules");
const lowerStop = async (page: Page) => writeCode(page, (await readCode(page)).replace("stop_loss(8)", "stop_loss(3)"));

test("수동 실행에서 고친 코드는 조건과 파는 선이 바로 따라가고, 남은 결과에는 고치기 전이라고 적는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await lossStops(page, "8%");
  await chooseRunMode(page, "수동");
  await lowerStop(page);
  await lossStops(page, "3%");
  await expect(staleTag(page)).toBeVisible();
  await page.keyboard.press("Control+Enter");
  await expect(staleTag(page)).toHaveCount(0);
});

test("고친 코드의 실행이 한도에 걸리면 조건과 파는 선은 고친 코드를 말하고 결과에는 고치기 전이라고 적는다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", (request: Request) => {
    const body = request.postDataJSON() as BacktestRequest;
    if (body.source.includes("stop_loss(3)")) return { status: 429, headers: { "retry-after": "20" }, body: { error: { code: "kiwoom_unavailable", message: "실행이 너무 잦습니다", reason: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 20, manualActionRequired: false } } };
    return { body: answer(body.source) };
  });
  await page.goto("/backtest");
  await lossStops(page, "8%");
  await lowerStop(page);
  await expect(page.getByRole("alert").filter({ hasText: "잦습니다" })).toBeVisible();
  await lossStops(page, "3%");
  await expect(staleTag(page)).toBeVisible();
});

test("자동 실행의 답이 늦으면 고치기 전 결과라고 적었다가 답이 오면 지운다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/backtest/run", async (route) => {
    if ((route.request().postDataJSON() as BacktestRequest).source.includes("stop_loss(3)")) await gate;
    await route.fallback();
  });
  await page.goto("/backtest");
  await lossStops(page, "8%");
  await lowerStop(page);
  await expect(staleTag(page)).toBeVisible();
  release();
  await expect(staleTag(page)).toHaveCount(0);
});

test("결과가 고치기 전 것이면 둘레 값은 그 결과의 param 값을 이름으로 두고 누를 수 없다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  const cells = page.getByRole("group", { name: "바로 둘레 값" }).getByRole("button");
  await expect(cells.first()).toBeVisible();
  const labels = () => cells.evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
  const before = await labels();
  await chooseRunMode(page, "수동");
  const slider = (await paramControl(page, "신고가 봉 수")).getByRole("slider");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(staleTag(page)).toBeVisible();
  expect(await labels()).toEqual(before);
  for (const cell of await cells.all()) await expect(cell).toBeDisabled();
  await expect(sweepGrid(page)).toContainText("고치기 전 결과의 둘레 값입니다.");
});

test("다른 전략으로 바꾸면 앞 전략의 전체 지도는 내려가서 그 값이 다른 param에 적히지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  scenario.on("/api/backtest/sweep", () => {
    const cells = [];
    for (const y of [0, 1, 2]) for (const x of [0, 1, 2]) cells.push({ kind: "cell", x, y, metrics: sweepMetrics(0.1), error: null });
    return sweepReply([{ kind: "started", x: { id: 0, label: "신고가 봉 수", values: [50, 60, 70] }, y: { id: 1, label: "거래대금 배수", values: [1.5, 2, 2.5] }, cells: 9, generation: 1 }, ...cells, { kind: "done", cells: 9, elapsedMs: 12 }]);
  });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const panel = sweepGrid(page);
  await panel.getByRole("button", { name: "전체 지도 계산" }).click();
  await expect(panel.getByRole("progressbar")).toHaveText("9/9칸");
  await panel.getByRole("table").getByRole("button").last().click();
  await expect(panel.getByRole("table")).toBeVisible();
  await writeCode(page, 'strategy("다른 전략")\nshort = param(5, 2, 10, label="짧은 선")\nlong = param(20, 15, 40, label="긴 선")\nbuy(when=cross_up(sma(close, short), sma(close, long)))\n');
  await expect(chip(page, "짧은 선")).toBeVisible();
  await expect(panel.getByRole("table")).toHaveCount(0);
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
});

test("저장한 전략을 연 뒤 새로 시작한 전략은 새 전략으로 저장하고, 되돌리면 다시 연 전략에 저장한다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const { store, puts } = serveStrategies(scenario);
  const kept = 'strategy("소중한 전략")\nbuy(when=cross_up(sma(close, 5), sma(close, 20)))\n';
  store.set("A", { id: "A", name: "소중한 전략", source: kept, lastRun: null, revision: 5, updatedAt: 1_794_100_000 });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  await openMine(page);
  await savedList(page).getByRole("button", { name: "소중한 전략 열기" }).click();
  await expect(saveState(page)).toHaveText("저장됨");
  const starts = [
    async () => (await newStrategy(page)).getByRole("button", { name: /템플릿 쓰기$/ }).first().click(),
    async () => (await newStrategy(page)).getByRole("button", { name: "짧은 코드에서 시작" }).click(),
    async () => {
      const dialog = await newStrategy(page);
      await dialog.getByRole("group", { name: "새 전략 예시 문장" }).getByRole("button").first().click();
      await dialog.getByRole("button", { name: "이 전략으로 시작" }).click();
    },
  ];
  for (const [index, start] of starts.entries()) {
    await start();
    await expect(saveState(page)).not.toHaveText("저장됨");
    await page.keyboard.press("Control+s");
    await expect.poll(() => puts.length).toBe(index * 2 + 1);
    expect(puts.at(-1)!.id).not.toBe("A");
    expect(store.get("A")!.source).toBe(kept);
    await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
    await expect(saveState(page)).toHaveText("저장됨");
    await page.keyboard.press("Control+s");
    await expect.poll(() => puts.length).toBe(index * 2 + 2);
    expect(puts.at(-1)!.id).toBe("A");
  }
});

test("첫 화면에서 고친 값은 하나씩 되돌리고, 정수만 받는 칸은 정수로 고친다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const undo = strategyBar(page).getByRole("button", { name: "되돌리기" });
  await (await newStrategy(page)).locator('li[data-template="golden-cross"] button').click();
  await lossStops(page, "7%");
  const picked = await readCode(page);
  await rules(page).getByRole("button", { name: "트레일링 스톱 넣기" }).click();
  await expectCode(page).toContain("trailing_stop(12)");
  const added = await readCode(page);
  await chip(page, "손절").click();
  const stop = page.getByRole("dialog", { name: "손절" }).getByRole("spinbutton");
  await stop.fill("3");
  await stop.press("Enter");
  await page.keyboard.press("Escape");
  await expectCode(page).toContain("stop_loss(3)");
  await undo.click();
  await expectCode(page).toBe(added);
  await undo.click();
  await expectCode(page).toBe(picked);
  await writeCode(page, `${picked}time_stop(40)\n`);
  const before = await readCode(page);
  await chip(page, "최대 보유").click();
  const hold = page.getByRole("dialog", { name: "최대 보유" }).getByRole("spinbutton");
  await hold.fill("2.5");
  await hold.press("Enter");
  await page.keyboard.press("Escape");
  await expectCode(page).toContain("time_stop(3)");
  const held = await readCode(page);
  const shortLine = await paramControl(page, "짧은 선");
  await expectMenuOpened(shortLine);
  const slider = shortLine.getByRole("slider");
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await expect.poll(() => readCode(page)).not.toBe(held);
  await undo.click();
  await expectCode(page).toBe(held);
  await undo.click();
  await expectCode(page).toBe(before);
});

test("읽을 수 없는 다른 코드로 바꾸면 남은 전략 화면에 고치기 전이라고 적는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await lossStops(page, "8%");
  await writeCode(page, "buy(when=close < open)\nstop_loss(2)\nimport os\n");
  await expect(page.getByText("고치기 전 전략", { exact: true })).toBeVisible();
});

test("한 달로 좁힌 곡선의 낙폭은 그 달의 시작부터 센다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", (request: Request) => {
    const reply = answer((request.postDataJSON() as BacktestRequest).source);
    if (reply.kind !== "done") return { body: reply };
    const equity = Array.from({ length: 60 }, (_, i) => ({ date: `2025-0${1 + Math.floor(i / 20)}-${String(1 + (i % 20)).padStart(2, "0")}`, equity: 1e8 * (i < 20 ? 1.4 - i * 0.022 : 1 + (i - 20) * 0.001), drawdown: i < 20 ? (i * 0.022) / 1.4 : (1.4 - (1 + (i - 20) * 0.001)) / 1.4 }));
    const monthly = [1, 2, 3].map((month) => ({ year: 2025, month, value: month === 1 ? -0.27 : 0.02 }));
    return { body: { ...reply, result: { ...reply.result, equity, ghost: equity, monthly, benchmark: null, firstDay: equity[0]!.date, lastDay: equity.at(-1)!.date } } };
  });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const curve = page.getByRole("figure", { name: "수익곡선과 낙폭" });
  await expect(curve.locator(".bt-deepest")).toContainText("가장 크게 줄 때");
  await page.getByRole("region", { name: "월별 수익률" }).getByRole("button", { name: /2025.*2월|2025-02/ }).click();
  await expect(curve).toContainText("2025-02만 보는 중");
  await expect(curve.locator(".bt-deepest")).toHaveCount(0);
});

test("매매가 한 번도 없으면 전체 지표에도 전략 수익률과 초과 수익을 내지 않는다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  scenario.on("/api/backtest/run", (request: Request) => ({ body: untraded(answer((request.postDataJSON() as BacktestRequest).source)) }));
  await page.goto("/backtest");
  await expect(headline(page)).toHaveText("살 조건이 한 번도 맞지 않았습니다");
  await page.getByRole("button", { name: "전체 지표" }).click();
  const sheet = page.getByRole("dialog", { name: "전체 지표" }).getByRole("region", { name: "지표 전체" });
  await expect(sheet.locator("[data-metric]")).toHaveCount(2);
  await expect(sheet.locator('[data-metric="indexTotal"]')).toContainText("코스피 수익률");
  await expect(sheet).not.toContainText("초과 수익");
});

test("겹쳐 보기가 늦게 끝나도 그 사이에 연 새 전략 대화상자와 적던 글은 남는다", async ({ page, scenario }) => {
  serveVerdict(scenario);
  const { store } = serveStrategies(scenario);
  const saved = 'strategy("골든크로스")\nbuy(when=cross_up(sma(close, 5), sma(close, 20)))\n';
  store.set("A", { id: "A", name: "골든크로스", source: saved, lastRun: null, revision: 5, updatedAt: 1_794_100_000 });
  scenario.on("/api/backtest/run", (request: Request) => ({ body: answer((request.postDataJSON() as BacktestRequest).source) }));
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/backtest/run", async (route) => {
    if ((route.request().postDataJSON() as BacktestRequest).source === saved) await gate;
    await route.fallback();
  });
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  const mine = await openMine(page);
  await savedList(page).getByRole("button", { name: "골든크로스 겹쳐 보기" }).click();
  await mine.getByRole("button", { name: "닫기" }).click();
  const fresh = await newStrategy(page);
  const sentence = fresh.getByLabel("새 전략을 말로 쓰기");
  await sentence.fill("적던 문장");
  release();
  await expect(page.getByRole("button", { name: "겹친 곡선 풀기" })).toHaveCount(1);
  await expect(sentence).toHaveValue("적던 문장");
});

test("짧은 표기의 전략은 서식을 맞추고, 새 이름을 자동 완성하며, 틀린 곳의 줄을 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.clock.install();
  await navigateUntilResponse(page, "/api/backtest/run", () => page.goto("/backtest"));
  await openCode(page);
  await expect(page.locator(".bt-code-status")).toContainText("오류 없음");
  const errors = page.getByRole("list", { name: "코드 오류" });

  await writeCode(page, "fast,slow=sma( close,5 ),sma(close,20)\nscore=0\nscore+=1 if close>close[ 1 ] else 0\nif fast>slow:\n  entry=score\nelse:\n  entry=0\nbuy( when = entry>0 and supertrend_up(10,3) )\n");
  await formatCode(page);
  await expectCode(page).toBe("fast, slow = sma(close, 5), sma(close, 20)\nscore = 0\nscore += 1 if close > close[1] else 0\nif fast > slow:\n    entry = score\nelse:\n    entry = 0\nbuy(when=entry > 0 and supertrend_up(10, 3))\n");
  await expect(errors).toHaveCount(0);
  await expect(page.locator(".bt-tok-builtin", { hasText: "supertrend_up" })).toHaveCount(1);

  await code(page).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("x = close[1] + psa");
  const list = page.getByRole("listbox", { name: "자동 완성" });
  await expect(list.getByRole("option")).toHaveText([/^psarpsar\(start=0\.02, step=0\.02, limit=0\.2\)/]);
  await page.clock.runFor(80);
  await page.keyboard.press("Enter");
  await expectCode(page).toMatch(/x = close\[1\] \+ psar\($/);

  await writeCode(page, "a, b = macd(close)\nbuy(when=a > b)\n");
  await expect(errors.getByRole("listitem")).toHaveAttribute("data-line", "1");
  await expect(page.locator(".cm-line").first()).toHaveAttribute("data-error", "");
});

test("매매 가격 차트가 뜬 뒤에도 세로로 구르는 칸은 결과 하나다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  await page.goto("/backtest");
  await expect(headline(page)).toBeVisible();
  await page.getByRole("button", { name: "표로 보기" }).scrollIntoViewIfNeeded();
  await expect(page.locator(".bt-trace-summary")).toBeAttached();
  const spilled = await page.getByRole("main", { name: "백테스트", exact: true }).evaluate((stage) => stage.scrollHeight - stage.clientHeight);
  expect(spilled).toBe(0);
});
