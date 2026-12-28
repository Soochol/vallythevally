import type { Page } from "@playwright/test";
import { expect, test } from "./harness";
import { serveBacktest } from "./fixtures/backtest-data";
import { disabledAssistRefusal, eventStream, isAssistPost, refusalReply, serveAssist, statusOf, usageOf } from "./fixtures/assist";

test.use({ clockStart: "20261201100000" });

const code = (page: Page) => page.getByRole("textbox", { name: "전략 코드" });
const strategyBar = (page: Page) => page.getByRole("group", { name: "전략", exact: true });
async function openCode(page: Page) {
  const toggle = strategyBar(page).getByRole("button", { name: "전략 코드" });
  await expect(toggle.or(page.getByRole("textbox", { name: "전략 코드" }))).not.toHaveCount(0);
  if ((await toggle.count()) > 0 && (await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}
const readCode = async (page: Page) => {
  await openCode(page);
  return code(page).evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));
};
const say = (page: Page) => page.getByRole("textbox", { name: /^말로 (고치기|쓰기)$/ });
const chip = (page: Page) => page.getByLabel("AI 사용량");
const UNREADABLE = "보름달이 뜨면 사줘";

async function ask(page: Page, sentence = UNREADABLE) {
  await say(page).fill(sentence);
  await say(page).press("Enter");
}

const fixed = (body: { source: string }) => eventStream({ kind: "done", source: body.source.replace("stop_loss(8)", "stop_loss(12)"), attempts: 2, usage: usageOf(2) }, [
  { stage: "asking", attempt: 1 },
  { stage: "checking", attempt: 1 },
  { stage: "retrying", attempt: 2, errors: 1 },
  { stage: "checking", attempt: 2 },
]);

test("남은 횟수 칩을 보이고 AI 답은 미리보기에서 적용을 눌러야 코드에 들어가며 되돌릴 수 있다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  serveAssist(scenario, () => ({ body: statusOf() }), () => ({}));
  const held = scenario.hold(isAssistPost);
  await page.goto("/backtest");
  await expect(chip(page)).toHaveText("AI 보조 · 오늘 30/30회 남음");
  await expect(page.getByText("다시 묻는 데 1회 더")).toBeVisible();
  const before = await readCode(page);
  await ask(page);
  await expect(page.getByRole("status", { name: "AI 진행" })).toContainText("AI에게 묻는 중 (1번째)");
  await expect(page.getByRole("status", { name: "AI 진행" })).toContainText("최대 90초");
  await held.received;
  held.reply(fixed({ source: before }));
  const preview = page.getByRole("region", { name: "AI 답 미리보기" });
  await expect(preview).toBeVisible();
  await expect(preview.getByLabel("바뀜 요약")).toHaveText("1줄 추가 · 1줄 삭제");
  await expect(preview.getByRole("list", { name: "바뀐 줄" }).getByRole("listitem")).toHaveText(["- stop_loss(8)", "+ stop_loss(12)"]);
  expect(await readCode(page)).toBe(before);
  await preview.getByRole("button", { name: "적용" }).click();
  await expect(preview).toHaveCount(0);
  await expect.poll(() => readCode(page)).toBe(before.replace("stop_loss(8)", "stop_loss(12)"));
  await expect(page.getByRole("status", { name: "AI" })).toHaveText("AI가 고쳤습니다(2번째 답이 컴파일 검사를 통과)");
  await expect(chip(page)).toHaveText("AI 보조 · 오늘 28/30회 남음");
  await strategyBar(page).getByRole("button", { name: "되돌리기" }).click();
  await expect.poll(() => readCode(page)).toBe(before);
});

test("미리보기를 버리면 코드는 그대로이고, 기다리는 동안 코드가 바뀌면 적용할 수 없다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  serveAssist(scenario, () => ({ body: statusOf() }), fixed);
  await page.goto("/backtest");
  const before = await readCode(page);
  await ask(page);
  const preview = page.getByRole("region", { name: "AI 답 미리보기" });
  await preview.getByRole("button", { name: "버리기" }).click();
  await expect(page.getByRole("status", { name: "AI" })).toHaveText("AI의 답을 버렸습니다. 코드는 그대로입니다");
  expect(await readCode(page)).toBe(before);
  await ask(page);
  await expect(preview).toBeVisible();
  await openCode(page);
  await code(page).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n");
  await expect(preview.getByRole("alert")).toContainText("코드가 바뀌어 적용할 수 없습니다");
  await expect(preview.getByRole("button", { name: "적용" })).toBeDisabled();
});

test("묻는 도중 취소하면 사용량에 들어간다고 알리고 코드를 바꾸지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  serveAssist(scenario, () => ({ body: statusOf() }), () => ({}));
  const held = scenario.hold(isAssistPost);
  await page.goto("/backtest");
  const before = await readCode(page);
  await ask(page);
  await held.received;
  await page.getByRole("status", { name: "AI 진행" }).getByRole("button", { name: "취소" }).click();
  await expect(page.getByRole("status", { name: "AI" })).toHaveText("취소했습니다. 이미 보낸 1회는 사용량에 들어갑니다");
  await expect(page.getByRole("status", { name: "AI 진행" })).toHaveCount(0);
  expect(await readCode(page)).toBe(before);
});

test("개인 한도(429)에 걸리면 다시 채워지는 시각과 직접 고치기를 보이고 더는 묻지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  const asked = serveAssist(scenario, () => ({ body: statusOf() }), () =>
    refusalReply(429, { code: "ai_quota_exceeded", message: "오늘 AI 요청 30회를 다 썼습니다", scope: "dayCalls", retryAt: "2026-12-02T00:00:00+09:00", usage: usageOf(30) }),
  );
  await page.goto("/backtest");
  await ask(page);
  const banner = page.getByLabel("AI 한도 안내");
  await expect(banner).toContainText("오늘 AI 요청 횟수를 다 썼습니다");
  await expect(banner).toContainText("12월 2일 00:00부터 다시 물을 수 있습니다");
  await expect(chip(page)).toHaveText("AI 보조 · 한도 소진");
  await banner.getByRole("button", { name: "코드 직접 고치기" }).click();
  await expect(code(page)).toBeFocused();
  await say(page).fill(UNREADABLE);
  await say(page).press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "못 읽은 부분이 있어 코드를 바꾸지 않았습니다" })).toBeVisible();
  expect(asked).toHaveLength(1);
});

test("전역 예산이 다 차면(503) 내 사용량은 줄지 않았다고 알린다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  serveAssist(scenario, () => ({ body: statusOf() }), () =>
    refusalReply(503, { code: "ai_budget_exhausted", message: "오늘 AI 보조 예산이 다 찼습니다. 내 사용량은 줄지 않았습니다", retryAt: "2026-12-02T00:00:00+09:00" }),
  );
  await page.goto("/backtest");
  await ask(page);
  await expect(page.getByLabel("AI 한도 안내")).toContainText("내 사용량은 줄지 않았습니다");
  await expect(chip(page)).toHaveText("AI 보조 · 오늘 마감");
  await expect(page.getByRole("status", { name: "AI" })).toContainText("내 사용량은 줄지 않았습니다");
});

test("AI 서버가 붐비면(503) 남은 초를 세고 0이 되면 상태를 다시 읽는다", async ({ page, scenario }) => {
  let ready = false;
  const retryAt = "2026-12-01T10:00:30+09:00";
  serveBacktest(scenario);
  serveAssist(scenario, () => ({ body: ready ? statusOf() : statusOf({ availability: "upstreamPaused", retryAt }) }), () => ({}));
  await page.clock.install({ time: new Date("2026-12-01T10:00:00+09:00") });
  await page.goto("/backtest");
  await expect(chip(page)).toHaveText("AI 보조 · 잠시 쉬는 중");
  await expect(page.getByText(/\d+초 뒤에 다시 확인합니다/)).toBeVisible();
  ready = true;
  await page.clock.fastForward(31_000);
  await expect(chip(page)).toHaveText("AI 보조 · 오늘 30/30회 남음");
});

test("키가 없으면 흐린 칩 AI 보조 꺼짐과 한 줄 안내만 보이고 404 문구는 없다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  serveAssist(scenario, () => ({ body: statusOf({ availability: "disabled", usage: null }) }), disabledAssistRefusal);
  await page.goto("/backtest");
  await expect(chip(page)).toHaveText("AI 보조 꺼짐");
  await expect(chip(page)).toHaveAttribute("data-tone", "off");
  await expect(page.getByText("말로 쓰기는 AI 없이 계속 쓸 수 있습니다")).toBeVisible();
  await expect(page.getByText("없는 길입니다")).toHaveCount(0);
  await ask(page);
  await expect(page.getByRole("alert").filter({ hasText: "못 읽은 부분이 있어 코드를 바꾸지 않았습니다" })).toBeVisible();
  await expect(chip(page)).toHaveText("AI 보조 꺼짐");
});

for (const [name, before, shownBefore] of [
  ["꺼졌던 AI 보조를 다시 켜면", statusOf({ availability: "disabled", usage: null }), "AI 보조 꺼짐"],
  ["다 찬 예산을 올리면", statusOf({ availability: "budgetExhausted", retryAt: "2026-12-02T00:00:00+09:00" }), "AI 보조 · 오늘 마감"],
] as const) {
  test(`${name} 열어 둔 화면에서 다음 질문부터 답하고 칩이 돌아온다`, async ({ page, scenario }) => {
    let current = before;
    serveBacktest(scenario);
    const asked = serveAssist(scenario, () => ({ body: current }), fixed);
    await page.goto("/backtest");
    await expect(chip(page)).toHaveText(shownBefore);
    current = statusOf();
    await ask(page);
    await expect(page.getByRole("region", { name: "AI 답 미리보기" })).toBeVisible();
    await expect(chip(page)).toHaveText("AI 보조 · 오늘 30/30회 남음");
    expect(asked).toHaveLength(1);
  });
}

for (const [status, code, message] of [
  [429, "ai_too_soon", "AI 요청은 5초에 한 번입니다"],
  [409, "ai_in_flight", "이미 AI가 답을 쓰는 중입니다. 끝난 뒤 다시 물어 주세요"],
] as const) {
  test(`다시 켠 뒤 첫 질문이 ${code}로 거절되면 이유를 보이고 칩이 돌아온다`, async ({ page, scenario }) => {
    let current = statusOf({ availability: "disabled", usage: null });
    serveBacktest(scenario);
    serveAssist(scenario, () => ({ body: current }), () => refusalReply(status, { code, message }));
    await page.goto("/backtest");
    await expect(chip(page)).toHaveText("AI 보조 꺼짐");
    current = statusOf();
    await ask(page);
    await expect(page.getByRole("status", { name: "AI", exact: true })).toHaveText(`AI에게 묻지 않았습니다: ${message}`);
    await expect(chip(page)).toHaveText("AI 보조 · 오늘 30/30회 남음");
  });
}

test("로그아웃 상태면 로그인 안내를 보이고 상태 조회 실패는 서버 문구를 드러내지 않는다", async ({ page, scenario }) => {
  serveBacktest(scenario);
  serveAssist(scenario, () => ({ status: 401, body: { error: { code: "signed_out", message: "로그인한 뒤 AI에게 물을 수 있습니다", reason: null, retryAt: null, manualActionRequired: false } } }), () => ({}));
  await page.goto("/backtest");
  await expect(chip(page)).toHaveText("AI 보조 꺼짐");
  await expect(page.getByText("로그인하면 AI 보조를 쓸 수 있습니다")).toBeVisible();
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`미리보기를 열어도 ${viewport.width}px 화면에서 가로로 넘치지 않는다`, async ({ page, scenario }) => {
    await page.setViewportSize(viewport);
    serveBacktest(scenario);
    serveAssist(scenario, () => ({ body: statusOf() }), fixed);
    await page.goto("/backtest");
    if (viewport.width < 600) {
      await page.getByTestId("phone-bt-more-trigger").click();
      await expect(page.getByTestId("phone-bt-more-sheet")).toBeVisible();
    }
    await ask(page);
    await expect(page.getByRole("region", { name: "AI 답 미리보기" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
