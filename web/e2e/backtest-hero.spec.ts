import type { Locator, Page, Request } from "@playwright/test";
import type { BacktestRequest } from "../src/api/generated/BacktestRequest";
import type { BacktestResponse } from "../src/api/generated/BacktestResponse";
import { EIGHT_WITH_OR, FOUR_CONDITIONS, ONE_CONDITION, WITH_LOOP } from "../src/features/backtest-page/report/fixtures/complexStrategies";
import { answer, serveBacktest } from "./fixtures/backtest-data";
import { expect, test, type Scenario } from "./harness";
import { useLook } from "./ui-audit-data";

const SHOTS = process.env.VALLY_HERO_SHOTS;

const strategyBar = (page: Page) => page.getByRole("group", { name: "전략", exact: true });
const codeToggle = (page: Page) => strategyBar(page).getByRole("button", { name: "전략 코드" });
const undo = (page: Page) => strategyBar(page).getByRole("button", { name: "되돌리기" });
const editor = (page: Page) => page.getByRole("textbox", { name: "전략 코드" });
const readCode = (page: Page) => editor(page).evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));
const expectCode = (page: Page) => expect.poll(() => readCode(page));
const buy = (page: Page) => page.getByRole("region", { name: "사는 조건" });
const sell = (page: Page) => page.getByRole("region", { name: "파는 조건" });
const line = (page: Page, name: string) => page.getByRole("slider", { name });

async function openCode(page: Page) {
  if ((await codeToggle(page).getAttribute("aria-pressed")) !== "true") await codeToggle(page).click();
  await expect(editor(page)).toBeVisible();
}

async function writeCode(page: Page, text: string) {
  await openCode(page);
  await editor(page).focus();
  await page.keyboard.press("Control+a");
  await editor(page).evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

function spread(response: BacktestResponse): BacktestResponse {
  if (response.kind !== "done") return response;
  const count = 240;
  const reason = Array.from({ length: count }, (_, i) => [2, 1, 1, 0, 0, 4][i % 6]!);
  const returnPct = reason.map((kind, i) => Math.round((kind === 2 ? 20 + (i % 3) : kind === 1 ? -8 - (i % 4) / 2 : kind === 4 ? Math.sin(i) * 7 : Math.sin(i * 1.7) * 9) * 100) / 100);
  const barsHeld = reason.map((kind, i) => (kind === 4 ? 40 : 1 + ((i * 7) % (kind === 1 ? 18 : 36))));
  return { ...response, result: { ...response.result, columns: { ...response.result.columns, reason, returnPct, barsHeld } } };
}

function serveSpread(scenario: Scenario): string[] {
  const seen = serveBacktest(scenario);
  scenario.on("/api/backtest/run", (request: Request) => {
    const { source } = request.postDataJSON() as BacktestRequest;
    seen.push(source);
    return { body: spread(answer(source)) };
  });
  return seen;
}

async function open(page: Page, scenario: Scenario, width = 1440) {
  const seen = serveSpread(scenario);
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/backtest");
  await expect(line(page, "손절 선")).toBeVisible();
  return seen;
}

test("숫자 칩, 빼기, 선 끌기와 방향키는 코드를 고쳐 다시 계산하고 한 번에 되돌아온다", async ({ page, scenario }) => {
  const seen = await open(page, scenario);
  await openCode(page);
  const start = await readCode(page);

  await page.getByRole("button", { name: "손절 8 바꾸기" }).click();
  const number = page.getByRole("dialog", { name: "손절" }).getByRole("spinbutton");
  await number.fill("5");
  await number.press("Enter");
  await page.keyboard.press("Escape");
  await expectCode(page).toContain("stop_loss(5)");
  await expect.poll(() => seen.at(-1)).toContain("stop_loss(5)");
  await undo(page).click();
  await expectCode(page).toBe(start);

  const busy = buy(page).locator(".bt-condition").filter({ hasText: "거래대금" });
  await busy.hover();
  await busy.getByRole("button", { name: / 빼기$/ }).click();
  await expectCode(page).toContain("buy(when=breakout(n) and trend,");
  await expect.poll(() => seen.at(-1)).toContain("buy(when=breakout(n) and trend,");
  await expect(buy(page).locator(".bt-condition").filter({ hasText: "거래대금" })).toHaveCount(0);
  await undo(page).click();
  await expectCode(page).toBe(start);

  await expect(line(page, "손절 선")).not.toHaveAttribute("aria-disabled", "true");
  await line(page, "손절 선").focus();
  await page.keyboard.press("ArrowUp");
  await expectCode(page).toContain("stop_loss(8.5)");
  await expect.poll(() => seen.at(-1)).toContain("stop_loss(8.5)");
  await undo(page).click();
  await expectCode(page).toBe(start);

  await expect(line(page, "손절 선")).not.toHaveAttribute("aria-disabled", "true");
  const grip = (await line(page, "손절 선").boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 3, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 3, grip.y + grip.height / 2 + 20, { steps: 4 });
  await page.mouse.move(grip.x + grip.width / 3, grip.y + grip.height / 2 + 40, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Number(/stop_loss\(([\d.]+)\)/.exec(await readCode(page))![1])).toBeGreaterThan(10);
  const dragged = await readCode(page);
  await expect.poll(() => seen.at(-1)).toBe(dragged);
  await undo(page).click();
  await expectCode(page).toBe(start);

  await expect(line(page, "손절 선")).not.toHaveAttribute("aria-disabled", "true");
  const hold = (await line(page, "최대 보유 선").boundingBox())!;
  await page.mouse.move(hold.x + hold.width / 2, hold.y + 12);
  await page.mouse.down();
  await page.mouse.move(hold.x + hold.width / 2 - 60, hold.y + 12, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Number(/time_stop\((\d+)\)/.exec(await readCode(page))![1])).toBeLessThan(40);
});

test("거절된 값이 섞인 끌기는 되돌리기 한 번에 풀리고 앞의 편집은 남는다", async ({ page, scenario }) => {
  await open(page, scenario);
  await writeCode(page, "hold = param(40, 1, 250, step=0.1)\nbuy(when=close > open)\nstop_loss(8)\ntime_stop(hold)\n");
  await expect(line(page, "최대 보유 선")).toHaveAttribute("aria-valuenow", "40");
  await expect(line(page, "손절 선")).not.toHaveAttribute("aria-disabled", "true");
  await line(page, "손절 선").focus();
  await page.keyboard.press("ArrowUp");
  await expectCode(page).toContain("stop_loss(8.5)");
  const edited = await readCode(page);
  await expect(line(page, "최대 보유 선")).not.toHaveAttribute("aria-disabled", "true");
  const grip = (await line(page, "최대 보유 선").boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 12);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 120, grip.y + 12, { steps: 120 });
  await page.mouse.up();
  await expect.poll(() => readCode(page)).not.toBe(edited);
  await undo(page).click();
  await expectCode(page).toBe(edited);
});

test("조건을 빼거나 청산을 넣으면 처음 값을 그때 코드로 다시 잡는다", async ({ page, scenario }) => {
  await open(page, scenario);
  await writeCode(page, "buy(when=volume > sma(volume, 20) * 2 and volume > sma(volume, 60) * 3 and close > open)\n");
  await expect(buy(page).locator(".bt-condition")).toHaveCount(3);
  const first = buy(page).locator(".bt-condition").first();
  await first.hover();
  await first.getByRole("button", { name: / 빼기$/ }).click();
  await expect(buy(page).locator(".bt-condition")).toHaveCount(2);
  await buy(page).getByRole("button", { name: "기간 60 바꾸기" }).click();
  const reset = page.getByRole("dialog", { name: "기간" }).getByRole("button", { name: "처음 값(60)으로 되돌리기" });
  await expect(reset).toBeDisabled();
  await page.keyboard.press("Escape");
  await sell(page).getByRole("button", { name: "손절 넣기" }).click();
  await expectCode(page).toContain("stop_loss(8)");
  await buy(page).getByRole("button", { name: "기간 60 바꾸기" }).click();
  await expect(reset).toBeDisabled();
});

const columnsOfBoard = (page: Page) => [page.locator(".bt-outcome"), buy(page), sell(page)];

async function expectNothingOverlapsOrSpills(page: Page) {
  const boxes = await Promise.all(columnsOfBoard(page).map(async (column) => (await column.boundingBox())!));
  const apart = (a: (typeof boxes)[number], b: (typeof boxes)[number]) => a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5;
  expect(apart(boxes[0]!, boxes[1]!), "결과와 살 때").toBe(true);
  expect(apart(boxes[0]!, boxes[2]!), "결과와 팔 때").toBe(true);
  expect(apart(boxes[1]!, boxes[2]!), "살 때와 팔 때").toBe(true);
  const spilled = await page.locator(".bt-rules").evaluate((root) => {
    const found: string[] = [];
    for (const column of root.querySelectorAll(".bt-outcome, .bt-buy-side, .bt-sell")) {
      const edge = column.getBoundingClientRect();
      for (const part of column.querySelectorAll("h2, h3, p, dd, button, .bt-condition-text, .bt-exit-note, .bt-mark")) {
        const box = part.getBoundingClientRect();
        if (box.width === 0) continue;
        const cut = !part.matches(".bt-code-condition") && part.clientWidth > 0 && part.scrollWidth > part.clientWidth + 1;
        if (box.left < edge.left - 1 || box.right > edge.right + 1 || cut) found.push(`${part.className} ${part.textContent}`);
      }
    }
    const notes = [...root.querySelectorAll(".bt-exit-note")].map((note) => note.getBoundingClientRect());
    notes.forEach((a, i) => notes.slice(i + 1).forEach((b) => a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5 && found.push("청산 이름표가 겹침")));
    return found;
  });
  expect(spilled).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}

const shot = async (page: Page, name: string, area?: Locator) => {
  if (!SHOTS) return;
  await page.mouse.move(0, 0);
  await (area ?? page).screenshot({ path: `${SHOTS}/${name}.png` });
};

const CASES = [
  { name: "one", source: ONE_CONDITION, shown: 1 },
  { name: "four", source: FOUR_CONDITIONS, shown: 4 },
  { name: "eight", source: EIGHT_WITH_OR, shown: 4 },
  { name: "loop", source: WITH_LOOP, shown: 2 },
] as const;

for (const theme of ["editorial-dark", "editorial-light"] as const) {
  test(`${theme}: 네 가지 전략은 코드 판을 열거나 닫아도 겹치거나 잘리지 않는다`, async ({ page, scenario }) => {
    await useLook(page, theme);
    const seen = await open(page, scenario);
    await expectNothingOverlapsOrSpills(page);
    await shot(page, `${theme}-default`);
    for (const { name, source, shown } of CASES) {
      await writeCode(page, source);
      await expect.poll(() => seen.at(-1)).toBe(source);
      await expect(buy(page).locator(".bt-condition")).toHaveCount(shown);
      await expectNothingOverlapsOrSpills(page);
      await shot(page, `${theme}-${name}-code-open`);
      await codeToggle(page).click();
      await expect(editor(page)).toHaveCount(0);
      await expectNothingOverlapsOrSpills(page);
      await shot(page, `${theme}-${name}`);
    }
    await writeCode(page, EIGHT_WITH_OR);
    await buy(page).getByRole("button", { name: "5개 더 보기" }).click();
    await expect(buy(page).locator(".bt-condition")).toHaveCount(9);
    await expectNothingOverlapsOrSpills(page);
    await shot(page, `${theme}-eight-more-code-open`);
    await buy(page).getByRole("button", { name: "open / close[1] < 1.05", exact: true }).click();
    const explained = page.getByRole("dialog", { name: "조건 코드" });
    await expect(explained).toContainText("gap = open / close[1] < 1.05");
    await shot(page, `${theme}-code-condition`);
    await codeToggle(page).click();
    await buy(page).getByRole("button", { name: "open / close[1] < 1.05", exact: true }).click();
    await explained.getByRole("button", { name: "전략 코드에서 고치기" }).click();
    await expect(editor(page)).toBeVisible();
  });
}

for (const width of [2560, 1920, 1100]) {
  test(`${width}px에서 첫 화면의 세 칸은 겹치거나 잘리지 않는다`, async ({ page, scenario }) => {
    await open(page, scenario, width);
    await expectNothingOverlapsOrSpills(page);
    await shot(page, `width-${width}`);
    await openCode(page);
    await expectNothingOverlapsOrSpills(page);
    await shot(page, `width-${width}-code-open`);
  });
}
