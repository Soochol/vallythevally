import type { Page, Request } from "@playwright/test";
import type { BacktestFromScreen } from "../src/api/generated/BacktestFromScreen";
import type { Screen } from "../src/api/generated/Screen";
import type { StrategyInput } from "../src/api/generated/StrategyInput";
import { setVisibility } from "./fixtures/tab-return";
import { serveBacktest } from "./fixtures/backtest-data";
import { openScreener, panel, screenChooser } from "./screener-page";
import { expect, pollSaved, test, type Scenario } from "./screener-harness";
import { editorWindow } from "./sentence-editor";

test.use({ viewport: { width: 1440, height: 900 } });

const HIGH: Screen = { id: "high", name: "60일 신고가 조건", markets: ["kospi"], exclude: ["etf"], conditions: [{ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 }] };

const windowOf = (screen: Screen) => (screen.conditions[0]?.kind === "new_high" ? screen.conditions[0].n : 5);

const importedSource = (screen: Screen) =>
  `strategy("${screen.name}", period="1D")\n\nuniverse(markets="${screen.markets.join(",")}", exclude="${screen.exclude.join(",")}")\n\nc1 = high == highest(high, ${windowOf(screen)})\n\nbuy(when=c1)\ntime_stop(20)\n`;

type Convert = (screen: Screen) => BacktestFromScreen;

const converted: Convert = (screen) => ({ kind: "converted", source: importedSource(screen), fingerprint: JSON.stringify([screen.markets, screen.exclude, screen.conditions]), leftOut: [] });

const LEFT_OUT = [{ condition: 2, reason: "프로그램 순매수는 지난 자료가 없어 뺐습니다" }, { condition: null, reason: "지수 편입 제외는 옮기지 않았습니다" }];

const partly: Convert = (screen) => ({ ...converted(screen), leftOut: LEFT_OUT }) as BacktestFromScreen;

const nothing: Convert = () => ({ kind: "nothing", leftOut: [{ condition: 1, reason: "호가 잔량은 백테스트에서 볼 수 없습니다" }] });

function serve(scenario: Scenario, screens: Screen[] = [HIGH], first: Convert = converted) {
  scenario.documents.saveScreens({ screens, revision: 1 });
  const runs = serveBacktest(scenario);
  const asked: Screen[] = [];
  const server = { convert: first };
  scenario.on("/api/backtest/from-screen", (request: Request) => {
    const screen = request.postDataJSON() as Screen;
    asked.push(screen);
    return { body: server.convert(screen) };
  });
  return { runs, asked, server };
}

function serveStrategies(scenario: Scenario) {
  const store = new Map<string, StrategyInput>();
  scenario.on((url) => url.pathname === "/api/strategies" || url.pathname.startsWith("/api/strategies/"), (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/strategies") return { body: [...store.values()].map(({ source: _, ...rest }) => ({ ...rest, updatedAt: 1_794_152_000, compiles: true })) };
    const id = decodeURIComponent(path.slice("/api/strategies/".length));
    if (request.method() === "GET") return { body: { ...store.get(id)!, updatedAt: 1_794_152_000 } };
    const input = request.postDataJSON() as StrategyInput;
    store.set(id, input);
    return { body: { ...input, updatedAt: 1_794_152_000 } };
  });
  return store;
}

const strategyBar = (page: Page) => page.getByRole("group", { name: "전략", exact: true });
const strategyName = (page: Page) => strategyBar(page).getByRole("textbox", { name: "전략 이름" });
const undo = (page: Page) => strategyBar(page).getByRole("button", { name: "되돌리기" });
const saveState = (page: Page) => strategyBar(page).getByLabel("저장 상태");
const editor = (page: Page) => page.getByRole("textbox", { name: "전략 코드" });
const buy = (page: Page) => page.getByRole("region", { name: "사는 조건" });
const origin = (page: Page) => page.getByRole("group", { name: "출처 조건식" });
const sellNote = (page: Page) => page.getByText("조건식에는 파는 때가 없어 20일 뒤에 파는 것으로 새로 넣었습니다");
const openMenuItem = (page: Page) => page.getByRole("menu", { name: "조건식 고르기" }).getByRole("menuitem", { name: "백테스트로 열기" });
const newStrategyDialog = (page: Page) => page.getByRole("dialog", { name: "새 전략" });
const picker = (page: Page) => newStrategyDialog(page).getByRole("region", { name: "조건검색에서 고르기" });

const readCode = (page: Page) => editor(page).evaluate((el) => Array.from(el.querySelectorAll(".cm-line"), (line) => line.textContent ?? "").join("\n"));

async function openCode(page: Page) {
  const toggle = strategyBar(page).getByRole("button", { name: "전략 코드" });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(editor(page)).toBeVisible();
}

const expectCode = async (page: Page) => {
  await openCode(page);
  return expect.poll(() => readCode(page));
};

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

async function openScreen(page: Page) {
  await page.goto("/chart?symbol=005930");
  await openScreener(page);
  await expect(screenChooser(page)).toBeVisible();
}

async function openFromScreener(page: Page) {
  await openScreen(page);
  await screenChooser(page).click();
  await openMenuItem(page).click();
  await expect(page).toHaveURL(/\/backtest$/);
  await expect(origin(page)).toBeVisible();
}

async function openFromDialog(page: Page, name = HIGH.name) {
  await page.getByRole("button", { name: "새 전략", exact: true }).click();
  await picker(page).getByRole("button", { name: `${name} 조건식으로 시작` }).click();
}

test("조건식 메뉴의 백테스트로 열기는 조건식 이름의 새 전략을 바로 계산하고 20일 뒤에 파는 때를 새로 넣었다고 알리며 조건식은 고치지 않는다", async ({ page, scenario }) => {
  const { runs, asked } = serve(scenario);
  await openFromScreener(page);
  expect(asked[0]).toEqual(HIGH);
  await expect(strategyName(page)).toHaveValue(HIGH.name);
  await expect.poll(() => runs.at(-1)).toBe(importedSource(HIGH));
  await expect(origin(page)).toContainText(`조건검색 조건식${HIGH.name}`);
  await expect(origin(page)).not.toContainText("바꿈");
  await expect(sellNote(page)).toBeVisible();
  expect(scenario.documents.screens()).toEqual({ screens: [HIGH], revision: 1 });
});

test("계산하지 못해도 가져온 살 때와 옮기지 못한 조건, 출처가 보이고 숫자를 바꿀 수 있다", async ({ page, scenario }) => {
  serve(scenario, [HIGH], partly);
  scenario.on("/api/backtest/run", () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "조건검색 일봉이 없습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await openFromScreener(page);
  await expect(buy(page).getByText("2번 조건: 프로그램 순매수는 지난 자료가 없어 뺐습니다")).toBeVisible();
  await expect(sellNote(page)).toBeVisible();
  await buy(page).getByRole("button", { name: "기간 60 바꾸기" }).click();
  await page.getByRole("dialog").getByRole("spinbutton").fill("20");
  await page.keyboard.press("Enter");
  await expect(origin(page)).toContainText("바꿈");
});

for (const [period, unit] of [["1W", "주"], ["1M", "달"]] as const) {
  test(`${unit}봉 조건으로 옮긴 전략은 그날까지의 봉으로 본다고 한 줄로 보이고 숫자를 바꿀 수 있다`, async ({ page, scenario }) => {
    const formed = `strategy("${HIGH.name}", period="1D")\n\nuniverse(markets="kospi", exclude="etf")\n\nc1 = tf("${period}", bars_since(rsi(close, 14) <= 45) < 5, current=True)\n\nbuy(when=c1)\ntime_stop(20)\n`;
    serve(scenario, [HIGH], (screen) => ({ ...converted(screen), source: formed }) as BacktestFromScreen);
    await openFromScreener(page);
    const row = buy(page).getByRole("list", { name: "살 조건 목록" }).getByRole("listitem").first();
    await expect(row).toContainText(`그날까지의 이번 ${unit} 봉으로 최근 5${unit} 안에 14${unit} RSI가 45 이하인 ${unit} 있음`);
    await row.getByRole("button", { name: "기간 5 바꾸기" }).click();
    await page.getByRole("dialog").getByRole("spinbutton").fill("8");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(row).toContainText(`최근 8${unit} 안에`);
    await (await expectCode(page)).toContain("< 8, current=True)");
    await expect(origin(page)).toContainText("바꿈");
  });
}

test("문장으로 못 읽는 주봉 내 지표 조건은 그날까지의 봉으로 본다는 말을 코드 앞에 보이고 param을 바꿀 수 있다", async ({ page, scenario }) => {
  const formed = `strategy("${HIGH.name}", period="1D")\n\nuniverse(markets="kospi", exclude="etf")\n\nc1_n = param(20, 5, 60, label="기간")\ndef c1_tf():\n    c1_gap = close / sma(close, c1_n)\n    return c1_gap > 1.05\nc1 = tf("1W", c1_tf(), current=True)\n\nbuy(when=c1)\ntime_stop(20)\n`;
  serve(scenario, [HIGH], (screen) => ({ ...converted(screen), source: formed }) as BacktestFromScreen);
  await openFromScreener(page);
  const row = buy(page).getByRole("list", { name: "살 조건 목록" }).getByRole("listitem").first();
  await expect(row).toContainText("그날까지의 이번 주 봉으로 c1_tf()");
  await buy(page).getByRole("button", { name: "기간 20 바꾸기" }).click();
  await page.getByRole("dialog").getByRole("spinbutton").fill("10");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await (await expectCode(page)).toContain("param(10, 5, 60");
});

test("자동 실행을 꺼 두었어도 가져온 전략은 한 번 바로 계산한다", async ({ page, scenario }) => {
  const { runs } = serve(scenario);
  await page.goto("/backtest");
  await page.getByRole("button", { name: "계산 조건" }).click();
  await page.getByRole("dialog", { name: "계산 조건" }).getByRole("button", { name: "수동" }).click();
  await page.keyboard.press("Escape");
  await openFromDialog(page);
  await expect.poll(() => runs.filter((source) => source === importedSource(HIGH)).length).toBe(1);
});

test("새 전략 창의 조건검색에서 고르기도 같은 전략을 연다", async ({ page, scenario }) => {
  const { runs } = serve(scenario);
  await page.goto("/backtest");
  await openFromDialog(page);
  await expect(newStrategyDialog(page)).toHaveCount(0);
  await expect(strategyName(page)).toHaveValue(HIGH.name);
  await expect(origin(page)).toContainText(HIGH.name);
  await expect(sellNote(page)).toBeVisible();
  await expect.poll(() => runs.at(-1)).toBe(importedSource(HIGH));
});

test("옮기지 못한 조건은 번호와 이유를 살 때 목록 끝에 보인다", async ({ page, scenario }) => {
  serve(scenario, [HIGH], partly);
  await openFromScreener(page);
  const items = buy(page).getByRole("list", { name: "살 조건 목록" }).getByRole("listitem");
  await expect(items.nth(-2)).toHaveText("2번 조건: 프로그램 순매수는 지난 자료가 없어 뺐습니다");
  await expect(items.nth(-1)).toHaveText("지수 편입 제외는 옮기지 않았습니다");
});

test("옮길 조건이 없으면 조건검색 창 안에 이유를 보이고 페이지를 옮기지 않는다", async ({ page, scenario }) => {
  serve(scenario, [HIGH], nothing);
  await openScreen(page);
  await screenChooser(page).click();
  await openMenuItem(page).click();
  const refusal = panel(page).getByRole("alert").filter({ hasText: "백테스트로 열 수 없습니다" });
  await expect(refusal).toContainText("1번 조건: 호가 잔량은 백테스트에서 볼 수 없습니다");
  await expect(page).toHaveURL(/\/chart/);
  await refusal.getByRole("button", { name: "백테스트 안내 닫기" }).click();
  await expect(refusal).toHaveCount(0);
});

test("옮길 조건이 없으면 새 전략 창을 닫지 않고 이유를 보이며 하던 전략을 그대로 둔다", async ({ page, scenario }) => {
  serve(scenario, [HIGH], nothing);
  await page.goto("/backtest");
  await expect(strategyName(page)).toHaveValue("60일 신고가 돌파");
  await openFromDialog(page);
  await expect(picker(page).getByRole("alert")).toContainText("1번 조건: 호가 잔량은 백테스트에서 볼 수 없습니다");
  await expect(newStrategyDialog(page)).toBeVisible();
  await expect(strategyName(page)).toHaveValue("60일 신고가 돌파");
});

test("저장한 조건식이 없으면 새 전략 창에 그렇다고 알린다", async ({ page, scenario }) => {
  serve(scenario, []);
  await page.goto("/backtest");
  await page.getByRole("button", { name: "새 전략", exact: true }).click();
  await expect(picker(page)).toContainText("저장한 조건식이 없습니다. 조건검색에서 조건식을 저장하면 여기서 고릅니다.");
});

test("조건식 목록을 읽지 못하면 새 전략 창에서 알리고 다시 읽으면 고를 수 있다", async ({ page, scenario }) => {
  serve(scenario);
  let readable = false;
  scenario.on((url, request) => url.pathname === "/api/screens" && request.method() === "GET", () => (readable ? { body: scenario.documents.screens() } : { status: 500, body: { error: { code: "internal", message: "읽기 실패" } } }));
  await page.goto("/backtest");
  await page.getByRole("button", { name: "새 전략", exact: true }).click();
  await expect(picker(page)).toContainText("조건식 목록을 읽지 못했습니다");
  readable = true;
  await picker(page).getByRole("button", { name: "다시 읽기" }).click();
  await expect(picker(page).getByRole("button", { name: `${HIGH.name} 조건식으로 시작` })).toBeVisible();
});

test("저장하지 않은 변경이 있으면 백테스트로 열기를 끄고 저장하면 다시 켠다", async ({ page, scenario }) => {
  const { asked } = serve(scenario);
  await openScreen(page);
  await panel(page).getByRole("button", { name: /^조건 \d+개 편집$/ }).click();
  await editorWindow(page).getByRole("group", { name: "대상 시장" }).getByRole("button", { name: "코스닥", exact: true }).click();
  await page.keyboard.press("Escape");
  await screenChooser(page).click();
  await expect(openMenuItem(page)).toBeDisabled();
  await expect(page.getByRole("menu", { name: "조건식 고르기" })).toContainText("저장한 뒤 열 수 있습니다");
  await page.keyboard.press("Escape");
  await panel(page).getByRole("button", { name: "저장", exact: true }).click();
  await pollSaved(() => scenario.documents.screens().screens[0]!.markets).toEqual(["kospi", "kosdaq"]);
  await screenChooser(page).click();
  await openMenuItem(page).click();
  await expect(page).toHaveURL(/\/backtest$/);
  expect(asked[0]!.markets).toEqual(["kospi", "kosdaq"]);
});

test("아직 저장하지 않은 새 조건식에서는 백테스트로 열기를 끈다", async ({ scenario, page }) => {
  serve(scenario);
  await openScreen(page);
  await screenChooser(page).click();
  await page.getByRole("menu", { name: "조건식 고르기" }).getByRole("menuitem", { name: "새 조건식" }).click();
  await screenChooser(page).click();
  await expect(openMenuItem(page)).toBeDisabled();
  await expect(page.getByRole("menu", { name: "조건식 고르기" })).toContainText("저장한 뒤 열 수 있습니다");
});

test("옮기기 요청이 실패하면 페이지를 옮기지 않고 조건검색 창 안에 이유를 보인다", async ({ page, scenario }) => {
  serve(scenario);
  scenario.on("/api/backtest/from-screen", () => ({ status: 500, body: { error: { code: "internal", message: "조건식을 옮기다 멈췄습니다" } } }));
  await openScreen(page);
  await screenChooser(page).click();
  await openMenuItem(page).click();
  await expect(panel(page).getByRole("alert").filter({ hasText: "백테스트로 열 수 없습니다" })).toContainText("조건식을 옮기다 멈췄습니다");
  await expect(page).toHaveURL(/\/chart/);
});

test("살 때를 읽을 수 없는 코드면 조건식대로가 코드를 건드리지 않고 이유를 보인다", async ({ page, scenario }) => {
  serve(scenario);
  await openFromScreener(page);
  const twice = importedSource(HIGH).replace("time_stop(20)", "buy(when=close > open)\ntime_stop(20)");
  await writeCode(page, twice);
  await origin(page).getByRole("button", { name: "조건식대로" }).click();
  await expect(origin(page).getByRole("alert")).toHaveText("사는 조건(buy)이 여러 개이거나 블록 안에 있어 살 때만 바꿀 수 없습니다");
  await (await expectCode(page)).toBe(twice);
});

test("실험 기록을 열면 그때 코드의 출처가 함께 돌아온다", async ({ page, scenario }) => {
  serve(scenario);
  await openFromScreener(page);
  await page.getByRole("button", { name: /^실험 기록 \d+개$/ }).click();
  const history = page.getByRole("region", { name: "실험 기록" });
  await history.getByRole("button", { name: "지금 상태 기록" }).click();
  await expect(history).toContainText("기록됨 #1");
  await page.getByRole("button", { name: "새 전략", exact: true }).click();
  await newStrategyDialog(page).getByRole("button", { name: "이동평균 골든크로스 템플릿 쓰기" }).click();
  await expect(origin(page)).toHaveCount(0);
  await strategyName(page).fill(HIGH.name);
  await strategyName(page).press("Enter");
  await history.getByRole("button", { name: "#1 열기" }).click();
  await expect(origin(page)).toContainText(HIGH.name);
});

test("살 때를 고치면 바꿈을 보이고 조건식대로는 살 때만 되돌리며 파는 때와 조건식은 그대로 둔다", async ({ page, scenario }) => {
  serve(scenario);
  await openFromScreener(page);
  const edited = importedSource(HIGH).replace("highest(high, 60)", "highest(high, 120)").replace("time_stop(20)", "stop_loss(7)\ntime_stop(40)");
  await writeCode(page, edited);
  await expect(origin(page)).toContainText("에서 바꿈");
  await expect(sellNote(page)).toHaveCount(0);
  await origin(page).getByRole("button", { name: "조건식대로" }).click();
  await (await expectCode(page)).toContain("highest(high, 60)");
  await (await expectCode(page)).toContain("stop_loss(7)\ntime_stop(40)");
  await expect(origin(page)).not.toContainText("바꿈");
  await undo(page).click();
  await (await expectCode(page)).toContain("highest(high, 120)");
  await expect(origin(page)).toContainText("에서 바꿈");
  expect(scenario.documents.screens()).toEqual({ screens: [HIGH], revision: 1 });
});

test("원본 조건식이 바뀌면 알리고 다시 가져오기를 눌러야 살 때만 바꾸며 파는 때는 남긴다", async ({ page, scenario }) => {
  serve(scenario);
  await openFromScreener(page);
  await writeCode(page, importedSource(HIGH).replace("time_stop(20)", "stop_loss(7)\ntime_stop(40)"));
  await expect(origin(page)).not.toContainText("조건식이 바뀌었습니다");
  const changed: Screen = { ...HIGH, conditions: [{ kind: "new_high", period: "D", recentBars: 1, field: "high", n: 120 }] };
  await page.goBack();
  await expect(page).toHaveURL(/\/chart/);
  scenario.documents.saveScreens({ screens: [changed], revision: 2 });
  await page.goForward();
  await expect(origin(page)).toContainText("조건식이 바뀌었습니다");
  await (await expectCode(page)).toContain("highest(high, 60)");
  await origin(page).getByRole("button", { name: "다시 가져오기" }).click();
  await (await expectCode(page)).toContain("highest(high, 120)");
  await (await expectCode(page)).toContain("stop_loss(7)\ntime_stop(40)");
  await expect(origin(page)).not.toContainText("조건식이 바뀌었습니다");
  await expect(origin(page)).not.toContainText("바꿈");
  await undo(page).click();
  await (await expectCode(page)).toContain("highest(high, 60)");
  await expect(origin(page)).toContainText("조건식이 바뀌었습니다");
});

test("조건식이 쓰는 내 지표가 바뀌어 옮긴 결과가 달라지면 창에 돌아올 때 알린다", async ({ page, scenario }) => {
  const { server } = serve(scenario);
  await openFromScreener(page);
  await expect(origin(page)).not.toContainText("조건식이 바뀌었습니다");
  server.convert = (screen) => ({ ...converted(screen), fingerprint: "지표를 고친 뒤" }) as BacktestFromScreen;
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await expect(origin(page)).toContainText("조건식이 바뀌었습니다");
  await (await expectCode(page)).toBe(importedSource(HIGH).trimEnd() + "\n");
});

test("원본 조건식을 지워도 전략은 남고 어느 조건식에서 왔는지 이름만 보인다", async ({ page, scenario }) => {
  serve(scenario);
  await openFromScreener(page);
  await page.goBack();
  scenario.documents.saveScreens({ screens: [], revision: 2 });
  await page.goForward();
  await expect(origin(page)).toContainText(HIGH.name);
  await (await expectCode(page)).toContain("highest(high, 60)");
  await expect(origin(page).getByRole("button")).toHaveCount(0);
  await expect(origin(page)).not.toContainText("확인하지 못했습니다");
});

test("조건식 목록을 읽지 못하면 지운 것으로 보지 않고 확인하지 못했다고 알린다", async ({ page, scenario }) => {
  serve(scenario);
  await openFromScreener(page);
  scenario.on((url, request) => url.pathname === "/api/screens" && request.method() === "GET", () => ({ status: 500, body: { error: { code: "internal", message: "읽기 실패" } } }));
  await page.reload();
  await expect(origin(page)).toContainText("조건식이 바뀌었는지 확인하지 못했습니다");
});

test("되돌리기 한 번으로 하던 전략과 저장 자리로 돌아온다", async ({ page, scenario }) => {
  serve(scenario);
  const store = serveStrategies(scenario);
  await page.goto("/backtest");
  await expect(strategyName(page)).toHaveValue("60일 신고가 돌파");
  await openCode(page);
  await editor(page).click();
  await page.keyboard.press("Control+s");
  await expect(saveState(page)).toHaveText("저장됨");
  const before = await readCode(page);
  await openFromScreener(page);
  await expect(saveState(page)).toHaveText("저장하지 않은 전략");
  await undo(page).click();
  await expect(strategyName(page)).toHaveValue("60일 신고가 돌파");
  await expect(saveState(page)).toHaveText("저장됨");
  await (await expectCode(page)).toBe(before);
  await expect(origin(page)).toHaveCount(0);
  expect(store.size).toBe(1);
});

test("저장한 전략을 다른 전략을 거쳐 다시 열어도 출처가 남는다", async ({ page, scenario }) => {
  serve(scenario);
  const store = serveStrategies(scenario);
  await openFromScreener(page);
  await openCode(page);
  await editor(page).click();
  await page.keyboard.press("Control+s");
  await expect(saveState(page)).toHaveText("저장됨");
  expect([...store.values()][0]!.origin).toMatchObject({ screenId: HIGH.id, name: HIGH.name, source: importedSource(HIGH) });
  await page.getByRole("button", { name: "새 전략", exact: true }).click();
  await newStrategyDialog(page).getByRole("button", { name: "이동평균 골든크로스 템플릿 쓰기" }).click();
  await expect(origin(page)).toHaveCount(0);
  await strategyBar(page).getByRole("button", { name: /^내 전략/ }).click();
  await page.getByRole("dialog", { name: "내 전략" }).getByRole("button", { name: new RegExp(`^${HIGH.name}`) }).first().click();
  await expect(origin(page)).toContainText(HIGH.name);
});

test("뒤로 갔다 다시 와도 가져오기를 되풀이하지 않고 고친 코드를 그대로 둔다", async ({ page, scenario }) => {
  serve(scenario);
  await openFromScreener(page);
  await writeCode(page, importedSource(HIGH).replace("time_stop(20)", "time_stop(5)"));
  await (await expectCode(page)).toContain("time_stop(5)");
  await page.goBack();
  await page.goForward();
  await (await expectCode(page)).toContain("time_stop(5)");
  await expect(origin(page)).toBeVisible();
  await expect(undo(page)).toBeDisabled();
});

for (const [name, stored] of [
  ["출처가 없는 옛 초안", null],
  ["출처 값이 깨진 초안", "{깨짐"],
  ["출처 값의 형이 다른 초안", JSON.stringify({ source: "x", origin: { screenId: 3 } })],
] as const) {
  test(`${name}도 그대로 열린다`, async ({ page, scenario }) => {
    serve(scenario);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(([source, value]) => {
      localStorage.setItem("vally.backtest.draft", source!);
      if (value !== null) localStorage.setItem("vally.backtest.draft.origin", value!);
    }, [importedSource(HIGH), stored] as const);
    await page.goto("/backtest");
    await expect(strategyName(page)).toHaveValue(HIGH.name);
    await expect(buy(page)).toBeVisible();
    await expect(origin(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("저장한 전략과 똑같은 조건식을 다시 골라도 저장 자리가 남아 전략이 둘이 되지 않는다", async ({ page, scenario }) => {
  serve(scenario);
  const store = serveStrategies(scenario);
  await openFromScreener(page);
  await openCode(page);
  await editor(page).click();
  await page.keyboard.press("Control+s");
  await expect(saveState(page)).toHaveText("저장됨");
  await openFromDialog(page);
  await expect(newStrategyDialog(page)).toHaveCount(0);
  await expect(saveState(page)).toHaveText("저장됨");
  await writeCode(page, importedSource(HIGH).replace("time_stop(20)", "time_stop(7)"));
  await page.keyboard.press("Control+s");
  await expect.poll(() => [...store.values()].map((saved) => saved.source.includes("time_stop(7)"))).toEqual([true]);
});

test("봉 주기를 주로 바꾸면 20일 뒤에 판다는 안내를 거둔다", async ({ page, scenario }) => {
  serve(scenario);
  await openFromScreener(page);
  await expect(sellNote(page)).toBeVisible();
  await page.getByRole("group", { name: "봉 주기" }).getByRole("button", { name: "주", exact: true }).click();
  await expect(origin(page)).toContainText("바꿈");
  await expect(sellNote(page)).toHaveCount(0);
});

test("분봉 전략을 수동으로 하다가 가져와도 한 번 바로 계산한다", async ({ page, scenario }) => {
  const { runs } = serve(scenario);
  await page.addInitScript(() => {
    localStorage.setItem("vally.backtest.run", "manual");
    localStorage.setItem("vally.backtest.draft", 'strategy("분봉", period="5m")\nbuy(when=close > open)\ntime_stop(5)\n');
  });
  await page.goto("/backtest");
  await expect(strategyName(page)).toHaveValue("분봉");
  await openFromDialog(page);
  await expect(origin(page)).toBeVisible();
  await expect.poll(() => runs.at(-1)).toBe(importedSource(HIGH));
});
