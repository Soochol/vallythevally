import type { Page } from "@playwright/test";
import { type ChartSettings, SAVED_CHART_BASE_SETTINGS, type IndicatorConfig } from "../src/chart/settings";
import type { Bar } from "../src/api/generated/Bar";
import type { QuoteTotalsPage } from "../src/api/generated/QuoteTotalsPage";
import { installChartProbe } from "./chart-probe";
import { type Scenario, cell, chartOf, DEFAULT_LAYOUT_ID, expect, pickChartPeriod, saveChartShare, test, firstChart, withFirstChart, pickDesktopVenue, pollSaved, saveLayout } from "./harness";
import { chartHead, chartPriceRow, chartSymbol } from "./chart-head";
import { chooseSettingsMenu, closeChartSettings, openChartSettings, settingsPanel } from "./chart-settings-menu";

const RIGHT_OFFSET = 6;

const saved = (scenario: Scenario) => firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings as ChartSettings;
const shownBars = (page: Page) => page.evaluate(() => {
  const range = window.chartProbe.chart.timeScale().getVisibleLogicalRange();
  return range && Math.round(range.to - range.from + 1);
});
const expectShownBars = (page: Page, bars: number) => expect.poll(() => shownBars(page)).toBe(bars + RIGHT_OFFSET);
const settingsButton = (page: Page) => page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true });
const popover = settingsPanel;
const barsGroup = (page: Page) => popover(page).getByRole("group", { name: "화면에 보이는 봉" });

const openSettings = openChartSettings;
const closeSettings = closeChartSettings;


async function choosePeriod(page: Page, label: string) {
  await closeSettings(page);
  await pickChartPeriod(page, label);
  await expect(cell(page)).toHaveAttribute("aria-label", new RegExp(` ${label}$`));
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function open(page: Page) {
  await page.addInitScript(installChartProbe);
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const section = (page: Page, name: string) => popover(page).getByRole("region", { name, exact: true });

test("위 막대에는 차트 개별 설정이 없고 차트 창 머리의 차트 설정 패널 버튼이 설정 탭을 연다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  await expect(bar.getByRole("group", { name: "차트 개별 설정" })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "지표", exact: true })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "차트 설정", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "봉 모양", exact: true })).toHaveCount(0);
  await openSettings(page, "봉 · 선");
  await expect(popover(page)).toBeVisible();
  await expect(settingsButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("dialog", { name: "지표 더하기" })).toHaveCount(0);
  const menuTabs = popover(page).getByRole("tablist", { name: "차트 설정 메뉴" });
  await expect(menuTabs).toBeVisible();
  for (const name of ["봉 · 선", "축 · 눈금", "시간"]) {
    await expect(menuTabs.getByRole("tab", { name, exact: true })).toBeVisible();
  }
  await expect(menuTabs.getByRole("tab")).toHaveCount(3);
  await expect(section(page, "봉 · 선")).toBeVisible();
  const box = (await popover(page).boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(340);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
});

test("차트 설정 패널은 닫기 버튼·Esc 어느 것으로 닫아도 바꾼 설정이 남는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await openSettings(page);
  await popover(page).getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "라인", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => saved(scenario).style).toBe("line");
  await popover(page).getByRole("button", { name: "패널 닫기", exact: true }).click();
  await expect(popover(page)).toBeHidden();
  await expect(settingsButton(page)).toHaveAttribute("aria-pressed", "false");
  expect(saved(scenario).style).toBe("line");

  await openSettings(page);
  await popover(page).getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "영역", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => saved(scenario).style).toBe("area");
  await page.keyboard.press("Escape");
  await expect(popover(page)).toBeHidden();
  await expect(settingsButton(page)).toBeFocused();
  await expect(settingsButton(page)).toHaveAttribute("aria-pressed", "false");
  expect(saved(scenario).style).toBe("area");

  await openSettings(page);
  await popover(page).getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "바", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => saved(scenario).style).toBe("bar");
});

test("메뉴 탭이 위에, 내용이 아래에 놓이고 각 구역에 이 칸 배지가 없으며 새로고침해도 처음 모양으로 열린다", async ({ page }) => {
  await open(page);
  await openSettings(page);
  const navBox = (await popover(page).getByRole("tablist", { name: "차트 설정 메뉴" }).boundingBox())!;
  const paneBox = (await section(page, "봉 · 선").boundingBox())!;
  expect(navBox.y).toBeLessThan(paneBox.y);
  for (const name of ["봉 · 선", "축 · 눈금", "시간"] as const) {
    await chooseSettingsMenu(page, name);
    await expect(section(page, name).getByText("이 칸", { exact: true })).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
  await expect(popover(page)).toBeHidden();
  await reload(page);
  await openSettings(page);
  await expect(section(page, "봉 · 선")).toBeVisible();
});

test("구역마다 그 구역의 항목이 한 열에 함께 보인다", async ({ page }) => {
  await open(page);
  await openSettings(page, "봉 · 선");
  const bars = section(page, "봉 · 선");
  for (const name of ["봉 모양", "최고·최저 등락률"]) await expect(bars.getByRole("group", { name })).toBeVisible();
  for (const name of ["범례", "봉 값 등락률", "화면 내 최고·최저", "캔들을 지표 위에"]) await expect(bars.getByRole("switch", { name: new RegExp(`^${name}`) })).toBeVisible();
  await expect(bars.getByRole("group", { name: "가격 축" })).toHaveCount(0);

  await chooseSettingsMenu(page, "축 · 눈금");
  const axes = section(page, "축 · 눈금");
  await expect(axes.getByRole("group", { name: "가격 축" })).toBeVisible();
  for (const name of ["가격만 축에 맞춤", "가로 격자선", "세로 격자선", "날짜 구분선"]) await expect(axes.getByRole("switch", { name: new RegExp(`^${name}`) })).toBeVisible();
  await expect(axes.getByRole("group", { name: "봉 모양" })).toHaveCount(0);

  await chooseSettingsMenu(page, "시간");
  const time = section(page, "시간");
  await expect(time.getByRole("group", { name: "화면에 보이는 봉" })).toBeVisible();
  await expect(time.getByRole("spinbutton", { name: "보이는 봉 수 직접 입력" })).toBeVisible();
  await expect(time.getByRole("switch", { name: /^정규장만 보기/ })).toBeVisible();
  await expect(time.getByRole("switch", { name: /^날짜 구분선/ })).toHaveCount(0);
  await expect(time.getByRole("group", { name: "가격 축" })).toHaveCount(0);
});

test("가로·세로 격자선 스위치는 각각 독립적으로 차트 격자선을 켜고 끄며 저장·복원되고 Esc로 닫아도 남는다", async ({ page, scenario }) => {
  await open(page);
  const gridVisible = () => page.evaluate(() => {
    const { horzLines, vertLines } = window.chartProbe.chart.options().grid;
    return { horz: horzLines.visible, vert: vertLines.visible };
  });
  await expect.poll(gridVisible).toEqual({ horz: true, vert: true });

  const settings = await openSettings(page, "축 · 눈금");
  const horzSwitch = settings.getByRole("switch", { name: /^가로 격자선/ });
  const vertSwitch = settings.getByRole("switch", { name: /^세로 격자선/ });
  await expect(horzSwitch).toHaveAttribute("aria-checked", "true");
  await expect(vertSwitch).toHaveAttribute("aria-checked", "true");

  await horzSwitch.click();
  await expect(horzSwitch).toHaveAttribute("aria-checked", "false");
  await expect(vertSwitch).toHaveAttribute("aria-checked", "true");
  await expect.poll(gridVisible).toEqual({ horz: false, vert: true });
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showHorzGrid).toBe(false);
  expect(saved(scenario).showVertGrid).toBe(true);

  await closeSettings(page);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(gridVisible).toEqual({ horz: false, vert: true });

  await openSettings(page, "축 · 눈금");
  await vertSwitch.click();
  await expect.poll(gridVisible).toEqual({ horz: false, vert: false });
  await page.keyboard.press("Escape");
  await expect(popover(page)).toBeHidden();
  await expect.poll(gridVisible).toEqual({ horz: false, vert: false });
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showVertGrid).toBe(false);
});

test("보이는 봉 수는 고른 대로 맞추고, 다른 주기 프로필과 독립 보관하며, 새로고침 뒤 복원한다", async ({ page, scenario }) => {
  await open(page);
  await expectShownBars(page, 130);
  const settings = await openSettings(page, "시간");
  await expect(barsGroup(page).getByRole("button", { name: "자동", exact: true })).toHaveAttribute("aria-pressed", "true");

  await barsGroup(page).getByRole("button", { name: "240", exact: true }).click();
  await expectShownBars(page, 240);
  await expect(barsGroup(page).getByRole("button", { name: "240", exact: true })).toHaveAttribute("aria-pressed", "true");
  await saveLayout(page);
  await pollSaved(() => saved(scenario).visibleBars).toBe(240);

  await choosePeriod(page, "주");
  await expectShownBars(page, 130);
  await choosePeriod(page, "일");
  await expectShownBars(page, 240);

  await openSettings(page, "시간");
  const input = settings.getByRole("spinbutton", { name: "보이는 봉 수 직접 입력" });
  await input.fill("800");
  await input.press("Enter");
  await expectShownBars(page, 800);
  await expect.poll(async () => Number(await chartOf(cell(page)).getAttribute("data-bar-count"))).toBeGreaterThan(800);
  await saveLayout(page);
  await pollSaved(() => saved(scenario).visibleBars).toBe(800);
  await expect(barsGroup(page).getByRole("button", { pressed: true })).toHaveCount(0);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expectShownBars(page, 800);
  await openSettings(page, "시간");
  await expect(input).toHaveValue("800");
  await expect(popover(page).locator(":focus")).toHaveCount(1);

  await input.fill("5");
  await input.press("Enter");
  await expect(input).toHaveValue("10");
  await expectShownBars(page, 10);

  await barsGroup(page).getByRole("button", { name: "자동", exact: true }).click();
  await expectShownBars(page, 130);
  await expect(input).toHaveValue("");
  await saveLayout(page);
  await pollSaved(() => saved(scenario).visibleBars).toBeNull();
});

test("화면 내 최고·최저 스위치는 보이는 봉의 최고가·최저가 꼬리표를 켜고 끄며 새로고침 뒤 복원한다", async ({ page, scenario }) => {
  await open(page);
  const high = cell(page).locator("[data-extreme=high] > span");
  const low = cell(page).locator("[data-extreme=low] > span");
  await expect(high).toBeHidden();
  await expect(low).toBeHidden();

  const settings = await openSettings(page, "시간");
  await barsGroup(page).getByRole("button", { name: "60", exact: true }).click();
  await expectShownBars(page, 60);
  await chooseSettingsMenu(page, "봉 · 선");
  const toggle = settings.getByRole("switch", { name: /화면 내 최고·최저/ });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showExtremes).toBe(true);

  const expected = () => page.evaluate(() => {
    const { chart, main } = window.chartProbe;
    const scale = chart.timeScale();
    const range = scale.getVisibleLogicalRange()!;
    let high = -Infinity;
    let low = Infinity;
    let last = 0;
    for (let i = Math.max(0, Math.floor(range.from)); i <= Math.ceil(range.to); i++) {
      const bar = main.dataByIndex(i);
      const x = bar ? scale.timeToCoordinate(bar.time) : null;
      if (!bar || !("high" in bar) || x === null || x < 0 || x > scale.width()) continue;
      high = Math.max(high, bar.high);
      low = Math.min(low, bar.low);
      last = bar.close;
    }
    const won = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
    const pct = (v: number) => { const p = Math.round((v - last) / last * 10000) / 100; return `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p).toFixed(2)}%`; };
    return { high: `${won.format(high)} ${pct(high)}`, low: `${won.format(low)} ${pct(low)}` };
  });
  const tagsMatch = async () => {
    const want = await expected();
    return (await high.textContent()) === want.high && (await low.textContent()) === want.low;
  };
  await expect(high).toBeVisible();
  await expect(low).toBeVisible();
  await expect.poll(tagsMatch).toBe(true);
  const chartBox = (await chartOf(cell(page)).boundingBox())!;
  for (const tag of [high, low]) {
    const box = (await tag.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(chartBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(chartBox.x + chartBox.width);
  }

  await page.evaluate(() => {
    const scale = window.chartProbe.chart.timeScale();
    const range = scale.getVisibleLogicalRange()!;
    scale.setVisibleLogicalRange({ from: range.from - 37.6, to: range.to - 37.6 });
  });
  await expect.poll(tagsMatch).toBe(true);
  await expect(high).toBeVisible();
  await expect(low).toBeVisible();

  await closeSettings(page);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(high).toBeVisible();
  await expect(low).toBeVisible();
  await openSettings(page, "봉 · 선");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(high).toBeHidden();
  await expect(low).toBeHidden();
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showExtremes).toBe(false);
});

test("팝오버의 봉 모양과 가격 축은 활성 칸에 바로 반영한다", async ({ page, scenario }) => {
  await open(page);
  const settings = await openSettings(page, "봉 · 선");
  const style = settings.getByRole("group", { name: "봉 모양" });
  await style.getByRole("button", { name: "라인", exact: true }).click();
  await expect(style.getByRole("button", { name: "라인", exact: true })).toHaveAttribute("aria-pressed", "true");
  await saveLayout(page);
  await pollSaved(() => saved(scenario).style).toBe("line");
  await style.getByRole("button", { name: "캔들", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => saved(scenario).style).toBe("candle");

  await chooseSettingsMenu(page, "축 · 눈금");
  const scale = settings.getByRole("group", { name: "가격 축" });
  await scale.getByRole("button", { name: "로그", exact: true }).click();
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-scale", "log");
  await scale.getByRole("button", { name: "일반", exact: true }).click();
  await expect(chartOf(cell(page))).toHaveAttribute("data-price-scale", "normal");
  await saveLayout(page);
  await pollSaved(() => saved(scenario).scale).toBe("normal");
});

test("비교 종목이 있으면 팝오버의 가격 축은 %로 고정한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", chartSettings: { ...saved(scenario), compare: ["000660"] } }) });
  await open(page);
  const settings = await openSettings(page, "축 · 눈금");
  const scale = settings.getByRole("group", { name: "가격 축" });
  for (const name of ["일반", "로그", "%"]) await expect(scale.getByRole("button", { name, exact: true })).toBeDisabled();
  await expect(scale.getByRole("button", { name: "%", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(settings.getByText("비교 종목이 있으면 % 축으로 그립니다")).toBeVisible();
});

test("화면 가장자리에 반쯤 잘린 봉은 최고·최저에서 빼고, 두 등락률 기준은 이동·확대 뒤 화면 끝 봉 종가를 쓴다", async ({ page, scenario }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const day = 86_400;
  const start = Date.parse("2025-01-01T00:00:00+09:00") / 1000;
  const bars = Array.from({ length: 300 }, (_, i) => {
    const h = 100_000 - i * 100;
    return { t: start + i * day, o: h - 200, h, l: h - 500, c: h - 300, v: 1000 };
  });
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930" && url.searchParams.get("period") === "D",
    { body: { symbol: "005930", venue: "combined", period: "D", bars, current: null, nextBefore: null, seq: null } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D",
    chartSettings: { ...saved(scenario), visibleBars: 60, showExtremes: true } }) });
  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expectShownBars(page, 60);
  const high = cell(page).locator("[data-extreme=high] > span");
  const highText = (index: number, lastIndex: number, basis: ChartSettings["extremeBasis"] = "last") => {
    const price = bars[index]!.h;
    const close = bars[lastIndex]!.c;
    return `${won(price)} ${basis === "last" ? pct(close, price) : pct(price, close)}`;
  };
  await expect(high).toHaveText(highText(240, 299));

  await page.evaluate(() => {
    const scale = window.chartProbe.chart.timeScale();
    const range = scale.getVisibleLogicalRange()!;
    scale.setVisibleLogicalRange({ from: range.from - 100.1, to: range.to - 100.1 });
  });
  await expect.poll(() => page.evaluate(() => window.chartProbe.chart.timeScale().getVisibleLogicalRange()!.from)).toBeLessThan(200);
  const edge = await page.evaluate(() => {
    const { chart, main } = window.chartProbe;
    const range = chart.timeScale().getVisibleLogicalRange()!;
    const cut = Math.floor(range.from);
    const x = (i: number) => chart.timeScale().timeToCoordinate(main.dataByIndex(i)!.time);
    const right = Math.ceil(range.to);
    return { cutX: x(cut), firstShown: x(cut)! < 0 ? cut + 1 : cut, lastShown: x(right)! > chart.timeScale().width() ? right - 1 : right };
  });
  expect(edge.cutX).not.toBeNull();
  expect(edge.cutX!).toBeLessThan(0);
  const firstShown = edge.firstShown;
  await expect(high).toBeVisible();
  await expect(high).toHaveText(highText(firstShown, edge.lastShown));

  const low = cell(page).locator("[data-extreme=low] > span");
  const lowText = (index: number, basis: ChartSettings["extremeBasis"] = "last") => {
    const price = bars[index]!.l;
    const close = bars[index]!.c;
    return `${won(price)} ${basis === "last" ? pct(close, price) : pct(price, close)}`;
  };
  await expect(low).toHaveText(lowText(edge.lastShown));
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: testInfo.outputPath("historical-visible-close.png") });
  for (const basis of ["last", "extreme"] as const) {
    await openSettings(page, "봉 · 선");
    await basisGroup(page).getByRole("button", { name: basis === "last" ? "현재가 대비" : "고가·저가 대비", exact: true }).click();
    await closeSettings(page);
    for (const range of [{ from: 238.6, to: 298.6 }, { from: 0.3, to: 60.3 }, { from: 79.2, to: 109.2 }, { from: 20.3, to: 180.3 }]) {
      const shown = await page.evaluate((target) => {
        const { chart, main } = window.chartProbe;
        const scale = chart.timeScale();
        scale.setVisibleLogicalRange(target);
        return new Promise<number[]>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
          const inside: number[] = [];
          for (let i = 0; i < 300; i++) {
            const x = scale.timeToCoordinate(main.dataByIndex(i)!.time);
            if (x !== null && x >= 0 && x <= scale.width()) inside.push(i);
          }
          resolve(inside);
        })));
      }, range);
      expect(shown.length).toBeGreaterThan(0);
      if (range.to < 298) expect(shown.at(-1)).toBeLessThan(bars.length - 1);
      await expect(high).toHaveText(highText(shown[0]!, shown.at(-1)!, basis));
      await expect(low).toHaveText(lowText(shown.at(-1)!, basis));
    }
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: testInfo.outputPath(`historical-${basis}.png`) });
    await page.evaluate(() => window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 240, to: 305.5 }));
    await expect(high).toHaveText(highText(240, 299, basis));
    await expect(low).toHaveText(lowText(299, basis));
  }
  expect(errors).toEqual([]);
});

test("봉이 없는 화면은 두 등락률 기준 모두 최고·최저 꼬리표를 숨긴다", async ({ page, scenario }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  openWith(scenario, { showExtremes: true }, []);
  await open(page);
  for (const basis of ["현재가 대비", "고가·저가 대비"]) {
    await openSettings(page, "봉 · 선");
    const button = basisGroup(page).getByRole("button", { name: basis, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    for (const side of ["high", "low"]) await expect(cell(page).locator(`[data-extreme=${side}] > span`)).toBeHidden();
  }
  expect(errors).toEqual([]);
});

test("비교 종목이 있어 축 고정 안내가 붙어도 1280x600에서 팝오버가 화면 안에 다 들어간다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { chartSettings: { ...saved(scenario), compare: ["000660"] } }) });
  await page.setViewportSize({ width: 1280, height: 600 });
  await open(page);
  const settings = await openSettings(page, "축 · 눈금");
  const box = (await settings.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  const scale = settings.getByRole("group", { name: "가격 축" });
  for (const name of ["일반", "로그", "%"]) await expect(scale.getByRole("button", { name, exact: true })).toBeDisabled();
  const note = (await settings.getByText("비교 종목이 있으면", { exact: false }).boundingBox())!;
  const scaleBox = (await scale.boundingBox())!;
  expect(note.y).toBeGreaterThan(scaleBox.y);
});

const won = (x: number) => new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 }).format(x);
const pct = (from: number, to: number) => {
  const p = Math.round((to - from) / from * 10000) / 100;
  return `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p).toFixed(2)}%`;
};
const DAY = 86_400;
const START = Date.parse("2025-01-01T00:00:00+09:00") / 1000;
const zigzagBars: Bar[] = Array.from({ length: 300 }, (_, i) => {
  const c = 50_000 + (i % 7) * 300 - (i % 3) * 450;
  return { t: START + i * DAY, o: c - 150 + (i % 2) * 400, h: c + 600, l: c - 700, c, v: 1000 + i };
});
const ohlc = (page: Page) => cell(page).locator("[data-ohlc]");
const ohlcChangeSwitch = (page: Page) => popover(page).getByRole("switch", { name: /^봉 값 등락률/ });
const extremesSwitch = (page: Page) => popover(page).getByRole("switch", { name: /^화면 내 최고·최저/ });
const basisGroup = (page: Page) => popover(page).getByRole("group", { name: "최고·최저 등락률" });

function openWith(scenario: Scenario, settings: Partial<ChartSettings>, bars: Bar[] = zigzagBars) {
  openWithRaw(scenario, { ...SAVED_CHART_BASE_SETTINGS, ...settings }, bars);
}

function openWithRaw(scenario: Scenario, chartSettings: object, bars: Bar[] = zigzagBars) {
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930" && url.searchParams.get("period") === "D",
    { body: { symbol: "005930", venue: "combined", period: "D", bars, current: null, nextBefore: null, seq: null } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D",
    chartSettings }) });
}

async function reload(page: Page) {
  await closeSettings(page);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const ohlcCells = (bar: Bar, prev: Bar | null) =>
  ([["시", bar.o], ["고", bar.h], ["저", bar.l], ["종", bar.c]] as const).map(([k, v]) => `${k}${won(v)}${prev ? ` (${pct(prev.c, v)})` : ""}`);

const PRICE_MA: IndicatorConfig = { id: "ma-price", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } };
const VOLUME_ID = SAVED_CHART_BASE_SETTINGS.indicators[0]!.id;
const legendSwitch = (page: Page) => popover(page).getByRole("switch", { name: /^범례/ });
const fallbackBadge = (page: Page) => chartHead(page).getByText("통합", { exact: true });

function showFallbackBadge(scenario: Scenario) {
  scenario.reply("/api/symbols/005930", { body: { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: false } });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), venue: "nxt" });
}
const legendRows = (page: Page) => ({
  name: chartSymbol(page),
  priceRow: chartPriceRow(page),
  maRow: cell(page).locator(`[data-indicator-row="${PRICE_MA.id}"], [data-indicator-group-item="${PRICE_MA.id}"]`),
  compareRow: cell(page).locator(`[data-compare-row="000660"]`),
});
const middle = async (locator: ReturnType<Page["locator"]>) => {
  const box = (await locator.boundingBox())!;
  return { left: box.x, right: box.x + box.width, y: box.y + box.height / 2 };
};

async function expectLegendOff(page: Page) {
  const rows = legendRows(page);
  await expect(rows.name).toBeVisible();
  await expect(cell(page).locator("[data-legend-period]")).toHaveCount(0);
  await expect(chartHead(page).locator("[data-legend-sub]")).toBeHidden();
  for (const row of [rows.priceRow, rows.maRow, rows.compareRow]) await expect(row).toBeHidden();
  await expect(ohlc(page)).toBeVisible();
  await expect(cell(page).locator(`[data-indicator-row="${VOLUME_ID}"]`)).toBeVisible();
  const venue = await middle(fallbackBadge(page));
  const name = await middle(rows.name);
  expect(Math.abs(venue.y - name.y)).toBeLessThan(8);
  expect(name.right).toBeLessThanOrEqual(venue.left);
}

test("범례 스위치를 끄면 통합 표시와 봉 값 줄만 한 줄로 남기고, 다른 주기 프로필과 독립 보관하며 새로고침해도 꺼진 채다", async ({ page, scenario }) => {
  showFallbackBadge(scenario);
  openWith(scenario, { indicators: [...SAVED_CHART_BASE_SETTINGS.indicators, PRICE_MA], compare: ["000660"] });
  await open(page);
  const rows = legendRows(page);
  for (const row of [...Object.values(rows), ohlc(page)]) await expect(row).toBeVisible();
  await openSettings(page, "봉 · 선");
  await expect(legendSwitch(page)).toHaveAttribute("aria-checked", "true");

  await legendSwitch(page).click();
  await expect(legendSwitch(page)).toHaveAttribute("aria-checked", "false");
  await expectLegendOff(page);
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showLegend).toBe(false);
  expect(saved(scenario)).not.toHaveProperty("showOhlc");

  await expect(ohlcChangeSwitch(page)).toBeEnabled();
  await ohlcChangeSwitch(page).click();
  await expect(ohlc(page).locator(":scope > span").first()).toContainText("(");
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showOhlcChange).toBe(true);

  await closeSettings(page);
  await expectLegendOff(page);

  await pickChartPeriod(page, "5분");
  await expect(cell(page)).toHaveAttribute("aria-label", / 5분$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(rows.name).toBeVisible();
  await expect(rows.compareRow).toBeVisible();
  await expect(ohlc(page).locator(":scope > span").first()).toContainText("(");

  await choosePeriod(page, "일");
  await expectLegendOff(page);
  await pollSaved(() => firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).period).toBe("D");

  await reload(page);
  await expect(cell(page)).toHaveAttribute("aria-label", /: 삼성전자 통합 일$/);
  await expectLegendOff(page);
  expect(saved(scenario)).toMatchObject({ showLegend: false, showOhlcChange: true });
  expect(saved(scenario)).not.toHaveProperty("showOhlc");
  await openSettings(page, "봉 · 선");
  await expect(legendSwitch(page)).toHaveAttribute("aria-checked", "false");

  await legendSwitch(page).click();
  for (const row of [...Object.values(rows), ohlc(page)]) await expect(row).toBeVisible();
  const venue = await middle(fallbackBadge(page));
  const name = await middle(rows.name);
  expect(Math.abs(venue.y - name.y)).toBeLessThan(8);
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showLegend).toBe(true);
});

test("범례를 끈 채 거래소 조회가 실패해도 위 막대에서 다른 거래소로 복구한다", async ({ page, scenario }) => {
  openWith(scenario, { showLegend: false });
  await page.route("**/api/bars?*", (route) => new URL(route.request().url()).searchParams.get("venue") === "krx"
    ? route.fulfill({ status: 503, json: { error: { code: "kiwoom_unavailable", message: "시험용 KRX 조회 실패" } } })
    : route.fallback());
  await open(page);
  await expect(ohlc(page)).toBeVisible();
  await pickDesktopVenue(page, "KRX");
  await expect(cell(page).getByRole("button", { name: "다시 시도", exact: true })).toBeVisible();
  await pickDesktopVenue(page, "통합");
  await expect(cell(page)).toHaveAttribute("aria-label", /: 삼성전자 통합 일$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(ohlc(page)).toBeVisible();
});

test("showOhlc: false가 든 옛 설정은 봉 값 줄과 범례를 모두 보인다", async ({ page, scenario }) => {
  const { showLegend: _legend, ...current } = SAVED_CHART_BASE_SETTINGS;
  openWithRaw(scenario, { ...current, indicators: [...current.indicators, PRICE_MA], showOhlc: false });
  await open(page);
  for (const row of [legendRows(page).name, legendRows(page).priceRow, legendRows(page).maRow, ohlc(page)]) await expect(row).toBeVisible();
  await openSettings(page, "봉 · 선");
  await expect(legendSwitch(page)).toHaveAttribute("aria-checked", "true");
  await ohlcChangeSwitch(page).click();
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showOhlcChange).toBe(true);
  expect(saved(scenario)).toMatchObject({ showLegend: true });
  expect(saved(scenario)).not.toHaveProperty("showOhlc");
});

test("범례를 끈 좁은 칸에서는 종목명·통합 표시가 창 머리에, 오류 안내와 봉 값이 차트 안 다음 줄에 잘리지 않고 놓인다", async ({ page, scenario }) => {
  showFallbackBadge(scenario);
  await page.setViewportSize({ width: 1013, height: 800 });
  openWith(scenario, { showLegend: false, showOhlcChange: true });
  saveChartShare(scenario, 0.4);
  await open(page);
  await pollSaved(() => scenario.live.subscriptions().some((s) => s.symbol === "005930")).toBe(true);
  scenario.live.emit({ type: "sub_error", sub: scenario.live.subscriptions().find((s) => s.symbol === "005930")!.sub, code: "realtime_limit" });
  const notice = cell(page).locator(".chart-legend").getByText("실시간 한도 초과: 조회 값만 보입니다", { exact: true });
  await expect(notice).toBeVisible();
  const venue = await middle(fallbackBadge(page));
  const name = await middle(legendRows(page).name);
  expect(Math.abs(venue.y - name.y)).toBeLessThan(8);
  const legend = (await cell(page).locator(".chart-legend").boundingBox())!;
  for (const part of [notice, ...await ohlc(page).locator(":scope > span").all()]) {
    const box = (await part.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(legend.x + legend.width);
  }
  expect(await notice.evaluate((el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getClientRects().length; })).toBe(1);

  const wide = (await cell(page).locator(".chart-legend").boundingBox())!.width;
  await page.setViewportSize({ width: 793, height: 800 });
  await expect.poll(async () => (await cell(page).locator(".chart-legend").boundingBox())!.width).toBeLessThan(wide);
  const narrow = (await cell(page).locator(".chart-legend").boundingBox())!;
  for (const value of await ohlc(page).locator(":scope > span").all()) {
    const box = (await value.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(narrow.x + narrow.width);
  }
});

test("봉 값이 그대로면 크기가 바뀌어 다시 그려도 봉 값 줄의 칸을 새로 만들지 않는다", async ({ page, scenario }) => {
  showFallbackBadge(scenario);
  await page.setViewportSize({ width: 993, height: 800 });
  openWith(scenario, { showLegend: false, showOhlcChange: true });
  saveChartShare(scenario, 0.4);
  await page.clock.install();
  await open(page);
  await pollSaved(() => scenario.live.subscriptions().some((s) => s.symbol === "005930")).toBe(true);
  scenario.live.emit({ type: "sub_error", sub: scenario.live.subscriptions().find((s) => s.symbol === "005930")!.sub, code: "realtime_limit" });
  await expect(cell(page).locator(".chart-legend").getByText("실시간 한도 초과: 조회 값만 보입니다", { exact: true })).toBeVisible();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(ohlc(page).locator(":scope > span")).toHaveCount(4);
  await ohlc(page).evaluate((line) => {
    const rebuilt: string[] = [];
    let shown = line.textContent;
    new MutationObserver((records) => {
      for (let i = 1; i < records.length; i++) rebuilt.push(`${line.textContent}`);
      if (line.textContent === shown) rebuilt.push(`${line.textContent}`);
      shown = line.textContent;
    }).observe(line, { childList: true });
    (window as unknown as { rebuiltOhlc: typeof rebuilt }).rebuiltOhlc = rebuilt;
  });
  const wide = (await cell(page).locator(".chart-legend").boundingBox())!.width;
  await page.setViewportSize({ width: 793, height: 800 });
  await expect.poll(async () => (await cell(page).locator(".chart-legend").boundingBox())!.width).toBeLessThan(wide);
  await page.clock.runFor(1000);
  expect(await page.evaluate(() => (window as unknown as { rebuiltOhlc: unknown[] }).rebuiltOhlc)).toEqual([]);
});

test("범례를 끈 지수는 통합 표시 자리 없이 봉 값이 범례 왼쪽 끝에서 시작한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "IDX:001", venue: null, period: "D",
    chartSettings: { ...SAVED_CHART_BASE_SETTINGS, showLegend: false } }) });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(ohlc(page)).toBeVisible();
  await expect(fallbackBadge(page)).toHaveCount(0);
  const legend = (await cell(page).locator(".chart-legend").boundingBox())!;
  expect((await ohlc(page).boundingBox())!.x).toBe(legend.x);
});

test("가격 패널에 겹친 거래량의 범례 줄도 범례를 끄면 숨는다", async ({ page, scenario }) => {
  const volume = SAVED_CHART_BASE_SETTINGS.indicators[0]!;
  openWith(scenario, { indicators: [{ ...volume, panel: "price" }], panels: [] });
  await open(page);
  const volumeRow = cell(page).locator(`[data-indicator-row="${volume.id}"]`);
  await expect(volumeRow).toBeVisible();
  await openSettings(page, "봉 · 선");
  await legendSwitch(page).click();
  await expect(volumeRow).toBeHidden();
  await expect(ohlc(page)).toBeVisible();
});

test("390x844에서 상단 범례 띠에 봉 값 줄이 보이고 차트 안 범례는 숨겨지며 종목 바꾸기 시트에서 거래소를 바꿀 수 있다", async ({ page }) => {
  await page.addInitScript(
    (settings) => {
      localStorage.setItem(
        "vally.phone.state",
        JSON.stringify({
          symbol: "005930",
          period: "D",
          lastMinute: "5m",
          priceAlerts: [],
          chartSettings: settings,
        }),
      );
    },
    {
      ...SAVED_CHART_BASE_SETTINGS,
      showLegend: false,
      indicators: [...SAVED_CHART_BASE_SETTINGS.indicators, PRICE_MA],
      compare: ["000660"],
    },
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?screen=stock&code=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("phone-chart-legend-bar")).toBeVisible();
  await expect(page.getByTestId("phone-chart-legend-bar")).toContainText("시");
  await expect(legendRows(page).maRow).toBeHidden();
  await expect(legendRows(page).compareRow).toBeHidden();
  await page.getByTestId("phone-stock-picker").click();
  const sheet = page.getByTestId("phone-symbol-switch-sheet");
  await expect(sheet.getByRole("button", { name: "통합", exact: true })).toBeVisible();
});

test("봉 값 등락률 스위치는 시·고·저·종 옆에 직전 봉 종가 대비 %를 붙이고, 십자선이 가리키는 봉을 따른다", async ({ page, scenario }) => {
  openWith(scenario, { visibleBars: 60 });
  await open(page);
  const spans = ohlc(page).locator(":scope > span");
  const texts = () => spans.allTextContents();
  const last = zigzagBars.length - 1;
  await settingsButton(page).hover();
  await expect.poll(texts).toEqual(ohlcCells(zigzagBars[last]!, null).map((x, i) => i < 4 ? (x as string).replace(/ \(.*\)$/, "") : x));

  await openSettings(page, "봉 · 선");
  await expect(ohlcChangeSwitch(page)).toHaveAttribute("aria-checked", "false");
  await ohlcChangeSwitch(page).click();
  await expect(ohlcChangeSwitch(page)).toHaveAttribute("aria-checked", "true");
  await expect.poll(texts).toEqual(ohlcCells(zigzagBars[last]!, zigzagBars[last - 1]!));
  await saveLayout(page);
  await pollSaved(() => saved(scenario).showOhlcChange).toBe(true);
  for (const [n, v] of [[0, zigzagBars[last]!.o], [3, zigzagBars[last]!.c]] as const) {
    const change = v - zigzagBars[last - 1]!.c;
    await expect(spans.nth(n).locator("span")).toHaveClass(change > 0 ? "text-up" : change < 0 ? "text-down" : "text-text-2");
  }

  await closeSettings(page);
  const hovered = last - 20;
  let attempt = 0;
  await expect(async () => {
    const x = await page.evaluate((i) => window.chartProbe.chart.timeScale().timeToCoordinate(window.chartProbe.main.dataByIndex(i)!.time), hovered);
    const box = (await chartOf(cell(page)).boundingBox())!;
    await page.mouse.move(box.x + x!, box.y + box.height / 3 + (attempt++ % 5));
    expect(await texts()).toEqual(ohlcCells(zigzagBars[hovered]!, zigzagBars[hovered - 1]!));
  }).toPass();
});

test("화면 내 최고·최저 삼각형은 극값 봉의 최고가 3px 위와 최저가 3px 아래에 놓이고 글자는 그 바깥쪽에 온다", async ({ page, scenario }) => {
  const bars = Array.from({ length: 300 }, (_, i) => {
    const h = 100_000 - i * 100;
    return { t: START + i * DAY, o: h - 200, h, l: h - 500, c: h - 300, v: 1000 };
  });
  openWith(scenario, { visibleBars: 60, showExtremes: true }, bars);
  await open(page);
  await expectShownBars(page, 60);
  for (const [side, token] of [["high", "--up"], ["low", "--down"]] as const) {
    const tag = cell(page).locator(`.chart-extreme[data-extreme=${side}]`);
    await expect(tag.locator("> span")).toBeVisible();
    const dot = await tag.evaluate((root, name) => {
      const origin = new DOMMatrix(getComputedStyle(root).transform);
      const frame = root.parentElement!.getBoundingClientRect();
      const i = root.querySelector(":scope > i")!;
      const box = i.getBoundingClientRect();
      const probe = document.createElement("i");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      const label = root.querySelector(":scope > span")!.getBoundingClientRect();
      const high = root.getAttribute("data-extreme") === "high";
      const price = frame.y + origin.f;
      return { dx: Math.abs(box.x + box.width / 2 - frame.x - origin.e), gap: high ? price - box.bottom : box.top - price, outside: high ? label.bottom <= box.top : label.top >= box.bottom, painted: getComputedStyle(i).backgroundColor === expected };
    }, token);
    expect(dot.dx).toBeLessThanOrEqual(0.5);
    expect(dot.gap).toBeCloseTo(3, 1);
    expect(dot.outside).toBe(true);
    expect(dot.painted).toBe(true);
  }
});

test("최신 봉이 최고가를 찍은 뒤 등락률 부호가 생기고 사라져도 최고 글자는 제자리에 있다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D",
    chartSettings: { ...saved(scenario), visibleBars: 60, showExtremes: true, extremeBasis: "extreme" } }) });
  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await pollSaved(() => scenario.live.subscriptions().map((value) => value.symbol)).toContain("005930");
  const label = cell(page).locator("[data-extreme=high] > span");
  const boxes: { x: number; y: number; width: number }[] = [];
  for (const c of [300_000, 299_500, 300_000, 299_000]) {
    expect(await scenario.live.update("005930", { c, h: 300_000, v: 1_000 })).toBeGreaterThan(0);
    await expect(label).toHaveText(`300,000 ${pct(300_000, c)}`);
    const box = (await label.boundingBox())!;
    boxes.push({ x: box.x, y: box.y, width: box.width });
  }
  for (const box of boxes) {
    expect(Math.abs(box.x - boxes[0]!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(box.y - boxes[0]!.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(box.width - boxes[0]!.width)).toBeLessThanOrEqual(0.5);
  }
});

test("최고·최저 등락률을 고가·저가 대비로 바꾸면 꼬리표가 최고가·최저가 대비 현재가 %를 적고, 새로고침 뒤 유지하며, 최고·최저가 꺼지면 비활성이다", async ({ page, scenario }) => {
  const bars = Array.from({ length: 300 }, (_, i) => {
    const h = 100_000 - i * 100;
    return { t: START + i * DAY, o: h - 200, h, l: h - 500, c: h - 300, v: 1000 };
  });
  openWith(scenario, { visibleBars: 60, showExtremes: true }, bars);
  await open(page);
  await expectShownBars(page, 60);
  const high = cell(page).locator("[data-extreme=high] > span");
  const low = cell(page).locator("[data-extreme=low] > span");
  const lastClose = bars.at(-1)!.c;
  const highBar = bars[240]!;
  const lowBar = bars[299]!;
  await expect(high).toHaveText(`${won(highBar.h)} ${pct(lastClose, highBar.h)}`);
  await expect(low).toHaveText(`${won(lowBar.l)} ${pct(lastClose, lowBar.l)}`);

  await openSettings(page, "봉 · 선");
  const current = basisGroup(page).getByRole("button", { name: "현재가 대비", exact: true });
  const extreme = basisGroup(page).getByRole("button", { name: "고가·저가 대비", exact: true });
  await expect(current).toHaveAttribute("aria-pressed", "true");
  await expect(current).toHaveAttribute("title", /화면 오른쪽 끝 봉 종가/);
  await expect(extreme).toHaveAttribute("title", /화면 오른쪽 끝 봉 종가/);
  await extreme.click();
  await expect(extreme).toHaveAttribute("aria-pressed", "true");
  await saveLayout(page);
  await pollSaved(() => saved(scenario).extremeBasis).toBe("extreme");
  await closeSettings(page);
  const extremeTexts = [`${won(highBar.h)} ${pct(highBar.h, lastClose)}`, `${won(lowBar.l)} ${pct(lowBar.l, lastClose)}`];
  await expect(high).toHaveText(extremeTexts[0]!);
  await expect(low).toHaveText(extremeTexts[1]!);
  expect(extremeTexts[0]).toContain(" −");
  expect(extremeTexts[1]).toContain(" +");

  await reload(page);
  await expect(high).toHaveText(extremeTexts[0]!);
  await expect(low).toHaveText(extremeTexts[1]!);
  await openSettings(page, "봉 · 선");
  await expect(extreme).toHaveAttribute("aria-pressed", "true");
  await extremesSwitch(page).click();
  await expect(high).toBeHidden();
  for (const button of [current, extreme]) await expect(button).toBeDisabled();
  await saveLayout(page);
  await pollSaved(() => saved(scenario)).toMatchObject({ showExtremes: false, extremeBasis: "extreme" });
});

test("1024x768에서 차트 설정 팝오버의 세 구역 모든 조작이 화면 안에 있고, 등락률이 붙은 봉 값 줄은 범례 폭 안에서 줄을 바꾼다", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page);
  const settings = await openSettings(page);
  for (const menu of ["봉 · 선", "축 · 눈금", "시간"] as const) {
    await chooseSettingsMenu(page, menu);
    const controls = settings.locator("button, input");
    expect(await controls.count()).toBeGreaterThan(4);
    for (const control of await controls.all()) {
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1024);
      expect(box.y + box.height).toBeLessThanOrEqual(768);
    }
  }

  await chooseSettingsMenu(page, "봉 · 선");
  await ohlcChangeSwitch(page).click();
  await expect(ohlc(page)).toContainText("(");
  await closeSettings(page);
  await expect(ohlc(page)).toBeVisible();
  const legend = (await cell(page).locator(".chart-legend").boundingBox())!;
  for (const value of await ohlc(page).locator(":scope > span").all()) {
    const box = (await value.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(legend.x + legend.width);
  }
});

test("기본 설정의 봉 값 줄은 좁은 데스크톱 칸에서도 지금처럼 한 줄이다", async ({ page }) => {
  await page.setViewportSize({ width: 973, height: 700 });
  await open(page);
  const row = (await ohlc(page).boundingBox())!;
  const first = (await ohlc(page).locator(":scope > span").first().boundingBox())!;
  expect(row.height).toBeLessThan(first.height * 1.5);
});

test("분봉에서 지표 패널이 좌측 축을 써도 화면 내 최고·최저 삼각형과 글자는 극값 캔들 자리에 정확히 놓인다", async ({ page, scenario }) => {
  const kstAt = (hh: number, mm: number) =>
    Date.parse(`2026-11-06T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+09:00`) / 1000;
  const makeBars = (startH: number, startM: number, count: number, highIdx: number, lowIdx: number): Bar[] => {
    const start = kstAt(startH, startM);
    return Array.from({ length: count }, (_, i) => {
      const base = 70_000 + Math.round(Math.sin(i / 8) * 1_200);
      return {
        t: start + i * 300,
        o: base,
        h: i === highIdx ? 84_000 : base + 250,
        l: i === lowIdx ? 58_000 : base - 250,
        c: base + 50,
        v: 1_000 + i * 10,
      };
    });
  };
  const pre = makeBars(8, 0, 12, -1, -1);
  const reg = makeBars(9, 0, 79, 78, 20);
  const after = makeBars(15, 35, 30, 29, 2);
  const allBars = [...pre, ...reg, ...after];

  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930" && url.searchParams.get("period") === "5m",
    { body: { symbol: "005930", venue: "combined", period: "5m", bars: allBars, current: null, nextBefore: null, seq: null } },
  );
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    () => {
      const body: QuoteTotalsPage = {
        available: true,
        venue: "combined",
        days: [{ date: "2026-11-06", state: "closed" }],
        points: allBars.map((b) => ({
          t: b.t,
          ask: 50_000,
          bid: 60_000,
          askWon: 3_500_000_000,
          bidWon: 4_200_000_000,
          askBandWon: 1_000_000_000,
          bidBandWon: 1_200_000_000,
          askSpanPpm: 5_000,
          bidSpanPpm: 5_000,
        })),
      };
      return { body };
    },
  );

  const volPanelId = SAVED_CHART_BASE_SETTINGS.panels[0]!.id;
  const quoteTotalsInd: IndicatorConfig = {
    id: "qt-left-axis",
    spec: { kind: "quoteTotals", view: "net", showAsk: true, showBid: true, unit: "won", showRatio: true },
    axis: "left",
    panel: volPanelId,
    visible: true,
    style: { colors: ["ind-2", "ind-3"], width: 1 },
  };
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
      chartSettings: {
        ...SAVED_CHART_BASE_SETTINGS,
        visibleBars: 60,
        showExtremes: true,
        indicators: [...SAVED_CHART_BASE_SETTINGS.indicators, quoteTotalsInd],
      },
    }),
  });

  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(allBars.length));
  await expect(cell(page).locator("[data-extreme=high] > span")).toBeVisible();
  await expect(cell(page).locator("[data-extreme=low] > span")).toBeVisible();

  const measure = () => page.evaluate(() => {
    const { chart, main } = window.chartProbe;
    const scale = chart.timeScale();
    const range = scale.getVisibleLogicalRange()!;
    const paneEl = chart.panes()[0]!.getHTMLElement()!;
    const tds = [...paneEl.querySelectorAll("td")];
    const plotCanvas = tds[1]!.querySelector("canvas")!;
    const canvasRect = plotCanvas.getBoundingClientRect();
    let high = { price: -Infinity, time: 0 };
    let low = { price: Infinity, time: 0 };
    for (let i = Math.max(0, Math.floor(range.from) - 5); i <= Math.ceil(range.to) + 5; i++) {
      const bar = main.dataByIndex(i);
      if (!bar || !("high" in bar)) continue;
      const x = scale.timeToCoordinate(bar.time);
      if (x === null || x < 0 || x > scale.width()) continue;
      if (bar.high > high.price) high = { price: bar.high, time: bar.time as number };
      if (bar.low < low.price) low = { price: bar.low, time: bar.time as number };
    }
    const readSide = (side: "high" | "low", target: { price: number; time: number }) => {
      const root = document.querySelector(`.chart-extreme[data-extreme=${side}]`) as HTMLElement;
      const dotRect = root.querySelector(":scope > i")!.getBoundingClientRect();
      const labelRect = root.querySelector(":scope > span")!.getBoundingClientRect();
      const expectedX = canvasRect.left + scale.timeToCoordinate(target.time as never)!;
      const expectedY = canvasRect.top + main.priceToCoordinate(target.price)!;
      return {
        dx: dotRect.left + dotRect.width / 2 - expectedX,
        dy: side === "high" ? dotRect.bottom + 3 - expectedY : dotRect.top - 3 - expectedY,
        labelLeftInPlot: labelRect.left - canvasRect.left,
        labelRightInPlot: labelRect.right - canvasRect.left,
        plotWidth: canvasRect.width,
      };
    };
    return {
      high: readSide("high", high),
      low: readSide("low", low),
    };
  });

  const full = await measure();
  for (const side of [full.high, full.low]) {
    expect(Math.abs(side.dx)).toBeLessThanOrEqual(1);
    expect(Math.abs(side.dy)).toBeLessThanOrEqual(1);
    expect(side.labelLeftInPlot).toBeGreaterThanOrEqual(0);
    expect(side.labelRightInPlot).toBeLessThanOrEqual(side.plotWidth);
  }

  await openSettings(page, "시간");
  await popover(page).getByRole("switch", { name: /^정규장만 보기/ }).click();
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(reg.length));
  await expect(cell(page).locator("[data-extreme=low] > span")).toBeVisible();
  await expect(async () => {
    const regular = await measure();
    for (const side of [regular.high, regular.low]) {
      expect(Math.abs(side.dx)).toBeLessThanOrEqual(1);
      expect(Math.abs(side.dy)).toBeLessThanOrEqual(1);
      expect(side.labelLeftInPlot).toBeGreaterThanOrEqual(0);
      expect(side.labelRightInPlot).toBeLessThanOrEqual(side.plotWidth);
    }
  }).toPass();
});

test("차트 창 설정 버튼으로 연 패널은 내부 조작으로 닫히지 않고 차트 캔버스를 클릭하면 닫힌다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const toggle = page.locator('[data-chart-panel-toggle="cell-0"]');
  const rightPanel = page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
  await toggle.click();
  await expect(rightPanel).toBeVisible();

  await rightPanel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await rightPanel.getByRole("tab", { name: "축 · 눈금", exact: true }).click();
  await rightPanel.getByRole("switch", { name: /^가로 격자선/ }).click();
  await rightPanel.getByRole("tab", { name: "시간", exact: true }).click();
  await rightPanel.getByRole("spinbutton", { name: "보이는 봉 수 직접 입력" }).click();
  await expect(rightPanel).toBeVisible();

  await rightPanel.getByRole("tab", { name: /^지표/ }).click();
  await rightPanel.getByRole("option", { name: "RSI", exact: true }).click();
  await rightPanel.getByRole("button", { name: "RSI 설정", exact: true }).click();
  const rsiDetail = rightPanel.getByRole("region", { name: "RSI 14 설정", exact: true });
  await expect(rsiDetail).toBeVisible();
  const moreColors = rsiDetail.getByRole("button", { name: "색 더 보기", exact: true });
  if (await moreColors.count()) await moreColors.click();
  await rsiDetail.getByRole("button", { name: "직접 고르기", exact: true }).click();
  const colorDialog = page.getByRole("dialog", { name: /색$/ });
  await expect(colorDialog).toBeVisible();
  await colorDialog.getByRole("tab", { name: "사용자 지정", exact: true }).click();
  await expect(colorDialog).toBeVisible();
  await expect(rightPanel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(colorDialog).toBeHidden();
  await expect(rightPanel).toBeVisible();

  const canvasBox = (await chartOf(cell(page)).locator("canvas").first().boundingBox())!;
  await page.mouse.click(canvasBox.x + 40, canvasBox.y + canvasBox.height - 40);
  await expect(rightPanel).toBeHidden();

  await toggle.click();
  await expect(rightPanel).toBeVisible();
  await toggle.click();
  await expect(rightPanel).toBeHidden();

  await toggle.click();
  await expect(rightPanel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rightPanel).toBeHidden();
});

test("차트 창 설정 버튼으로 연 패널은 다른 창을 클릭하면 닫힌다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  const toggle = page.locator('[data-chart-panel-toggle="cell-0"]');
  const rightPanel = page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
  await toggle.click();
  await expect(rightPanel).toBeVisible();

  await rightPanel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(rightPanel).toBeVisible();

  await page.getByRole("complementary", { name: "관심종목" }).click();
  await expect(rightPanel).toBeHidden();
});

test("위 막대 차트 설정 팝오버는 차트 캔버스나 다른 창을 클릭하면 닫힌다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);

  await openSettings(page, "축 · 눈금");
  await popover(page).getByRole("switch", { name: /^가로 격자선/ }).click();
  await expect(popover(page)).toBeVisible();

  const canvasBox = (await chartOf(cell(page)).locator("canvas").first().boundingBox())!;
  await page.mouse.click(canvasBox.x + 40, canvasBox.y + canvasBox.height - 40);
  await expect(popover(page)).toBeHidden();

  await openSettings(page, "시간");
  await page.getByRole("complementary", { name: "관심종목" }).click();
  await expect(popover(page)).toBeHidden();
});
