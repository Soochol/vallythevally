import { november9BarAt } from "./fixtures/frames";
import type { Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { installChartProbe } from "./chart-probe";
import { installFrameProbe } from "./frame-probe";
import { parseChartSettings } from "../src/chart/settings";
import { type Scenario, barTimes, cell, chartOf, DEFAULT_LAYOUT_ID, dragTowardPast, expect, test, firstChart, withFirstChart, pollSaved } from "./harness";
import { addTyped, closeAdd, expectOnChart, detailRegion, kindOption, openAdd, rightPanel, openSettingsFromLegend, closeGear } from "./indicator-ui";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100030" });

const ICHIMOKU_FOR_30_MINUTE_BARS = { kind: "ichimoku", conversion: 3, base: 5, spanB: 8, displacement: 6 };

async function seedLayout(scenario: Scenario, period: NonNullable<Parameters<Scenario["market"]["page"]>[0]["period"]>, indicators: object[], panels: object[], symbol = "005930") {
  const current: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { id, name, sync, placement, revision } = current;
  const chartSettings = { v: 2, style: "candle", scale: "normal", indicators, compare: [], panels };
  const body: Parameters<Scenario["documents"]["saveLayout"]>[0] = { id, name, sync, placement, revision: revision + 1, windows: withFirstChart(current, { symbol, venue: "combined", period, chartSettings }) };
  scenario.documents.saveLayout(body);
  if (period === "1m") scenario.on("/api/bars", request => {
    const url = new URL(request.url());
    const data = scenario.market.page({ symbol, period, before: url.searchParams.has("before") ? Number(url.searchParams.get("before")) : null });
    return { body: { ...data, bars: data.bars.filter(bar => bar.t < Date.parse("2026-11-09T10:00:00+09:00") / 1000), current: null } };
  });

}

const series = (page: Page) => page.evaluate(() => window.frameProbe.snapshot());

async function trade(scenario: Scenario, page: Page, delivered: number[], price: number, time: string) {
  expect(await scenario.live.update("005930", { t: Date.parse(`2026-11-09T${time.slice(0,2)}:${time.slice(2,4)}:00+09:00`) / 1000, c: price, o: price, h: price, l: price, v: 1000 })).toBeGreaterThan(0);
  await pollSaved(() => delivered.includes(price), { timeout: 2000 }).toBe(true);
  await expect(chartOf(cell(page))).toHaveAttribute("data-last-close", String(price), { timeout: 2000 });
}

test("후행스팬이 있는 칸에서 체결을 흘려도 모든 선의 update는 그 선의 마지막 점만 바꾼다", async ({ page, scenario }) => {
  const errors: string[] = [];
  const delivered: number[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  scenario.live.observe(m => {

    if (m.type === "bar" || m.type === "confirmed") delivered.push(m.bar.c);
  });
  await seedLayout(scenario, "1m", [{ id: "i1", spec: ICHIMOKU_FOR_30_MINUTE_BARS, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }], []);
  await page.addInitScript(installFrameProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const row = page.locator('[data-indicator-row="i1"]');
  await expect(row).toContainText("일목균형표 3 5 8 6");
  await expect.poll(async () => (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0).length).toBe(6);

  await expect(async () => {
    await trade(scenario, page, delivered, 201_000, "100031");
  }).toPass({ timeout: 15_000 });
  for (const [i, p] of [201_500, 200_500, 202_000].entries()) await trade(scenario, page, delivered, p, `10004${i}`);
  const barsBefore = Number(await chartOf(cell(page)).getAttribute("data-bar-count"));
  scenario.live.bar("005930", november9BarAt("10:00", 202_000), "confirmed");
  await expect(async () => {
    await trade(scenario, page, delivered, 203_000, "100101");
  }).toPass({ timeout: 45_000 });
  await trade(scenario, page, delivered, 203_500, "100102");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(barsBefore + 1));
  const beforeSameClose = delivered.length;
  await trade(scenario, page, delivered, 203_500, "100103");
  await pollSaved(() => delivered.length).toBeGreaterThan(beforeSameClose);
  const updatedLast = async () => (await series(page)).filter((s) => s.type === "Custom" && !("spanA" in (s.data.at(-1) ?? {}))).map((l) => Number(l.updates.at(-1)?.time) === Number(l.data.at(-1)?.time));
  await expect.poll(updatedLast).toEqual([true, true, true, true, true]);

  const snap = await series(page);
  const main = snap.find((s) => s.type === "Candlestick")!;
  const lastMain = Number(main.data.at(-1)!.time);
  const lines = snap.filter((s) => s.type === "Custom" && !("spanA" in (s.data.at(-1) ?? {})));
  expect(lines).toHaveLength(5);
  for (const line of lines) {
    const times = line.updates.map((u) => Number(u.time));
    expect(times.length).toBeGreaterThan(0);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.at(-1)).toBe(Number(line.data.at(-1)!.time));
  }
  const ends = lines.map((l) => Number(l.data.at(-1)!.time));
  expect(ends.filter((t) => t > lastMain)).toHaveLength(2);
  expect(ends.filter((t) => t === lastMain)).toHaveLength(2);
  expect(ends.filter((t) => t < lastMain)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("열기만 하면 v1 차트 설정을 서버에 쓰지 않고, 기본 거래량 지표를 보인다", async ({ page, scenario }) => {
  await page.clock.install();
  const puts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && r.url().includes("/api/layouts/")) puts.push(r.url());
  });
  const saved: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  expect(firstChart(saved).chartSettings).toMatchObject({ v: 1, indicators: [] });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("[data-indicator-row]")).toHaveCount(1);
  await expect(page.locator("[data-indicator-row]", { hasText: "거래량" })).toHaveCount(1);
  await expect(page.locator('[data-indicator-group="ma:sma"]')).toContainText("이동평균");
  await expect(page.getByRole("button", { name: "이동평균 5 설정 열기", exact: true })).toBeVisible();
  await page.clock.runFor(2500);
  expect(puts).toEqual([]);
  const after: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  expect(after.revision).toBe(saved.revision);
});

for (const wasmDelay of [0, 80]) {
  const name = wasmDelay === 0 ? "첫 화면에서 거래량 막대는 봉보다 많아야 한 프레임 늦게 그려진다" : "WASM 응답이 늦어도 첫 화면의 기본 거래량은 봉보다 많아야 한 프레임 늦게 준비된다";
  test(name, async ({ page, scenario }) => {
    const seededIndicators = wasmDelay > 0
      ? [{ id: "v", spec: { kind: "volume", maPeriod: null }, panel: "p", visible: true, style: { colors: ["ind-1"], width: 1 } }, ma("m1", 20)]
      : [{ id: "v", spec: { kind: "volume", maPeriod: null }, panel: "p", visible: true, style: { colors: ["ind-1"], width: 1 } }];
    await seedLayout(scenario, "D", seededIndicators, [{ id: "p", stretch: 0.25 }]);
    let wasmRequests = 0;
    await page.context().route("**/*.wasm", async route => {
      wasmRequests++;
      if (wasmDelay > 0) await new Promise(resolve => setTimeout(resolve, wasmDelay));
      await route.continue();
    });
    await page.addInitScript(installFrameProbe);
    await page.addInitScript(() => {
      const frames: Window["volumeFrames"] = [];
      window.volumeFrames = frames;
      const tick = () => {
        const s = window.frameProbe?.snapshot() ?? [];
        const main = s.find(x => x.type === "Candlestick")?.data ?? [];
        const last = main.at(-1);
        frames.push({
          main: main.length,
          volume: s.find(x => x.type === "Histogram")?.data.length ?? 0,
          lastClose: last && "close" in last ? last.close : null,
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect.poll(() => page.evaluate(() => window.volumeFrames.some(f => f.volume > 0))).toBe(true);
    if (wasmDelay > 0) await pollSaved(() => wasmRequests).toBeGreaterThan(0);
    else expect(wasmRequests).toBe(0);
    const frames = await page.evaluate(() => window.volumeFrames);
    const symbols = scenario.requests.filter(r => new URL(r.url()).pathname === "/api/bars").map(r => new URL(r.url()).searchParams.get("symbol"));
    await test.info().attach("volume-frames", { body: JSON.stringify({ wasmDelay, frames, symbols }), contentType: "application/json" });
    expect(symbols.length).toBeGreaterThan(0);
    expect(new Set(symbols)).toEqual(new Set(["005930"]));
    expect(new Set(frames.filter(f => f.main > 0).map(f => f.lastClose)).size).toBe(1);
    const firstMain = frames.findIndex(f => f.main > 0);
    const firstVolume = frames.findIndex(f => f.volume > 0);
    test.info().annotations.push({ type: "frames", description: `main ${firstMain}, volume ${firstVolume}, gap ${firstVolume - firstMain}` });
    expect(firstMain).toBeGreaterThanOrEqual(0);
    expect(firstVolume - firstMain).toBeGreaterThanOrEqual(0);
    expect(firstVolume - firstMain).toBeLessThanOrEqual(1);
  });
}

const ma = (id: string, period: number) => ({ id, spec: { kind: "ma", method: "sma", period }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } });

test("설정값이 틀린 지표는 그리지 않고 설정 오류를 남기며, 같은 칸의 다른 지표는 그린다", async ({ page, scenario }) => {
  await seedLayout(scenario, "D", [ma("bad", 0), ma("good", 5)], []);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator('[data-indicator-row="bad"]')).toContainText("설정 오류");
  await expect(page.locator('[data-indicator-row="good"]')).toContainText(/\d/);
  await expect(page.locator('[data-indicator-row="good"]')).not.toContainText("오류");
});

test("wasm을 받지 못해도 봉과 기본 거래량은 그리고 다른 지표 범례에 계산 오류를 남긴다", async ({ page, scenario }) => {
  await seedLayout(scenario, "D", [ma("m", 5), { id: "v", spec: { kind: "volume", maPeriod: null }, panel: "p", visible: true, style: { colors: ["ind-1"], width: 1 } }], [{ id: "p", stretch: 0.25 }]);
  await page.addInitScript(installFrameProbe);
  await page.context().route("**/*.wasm", (route) => route.abort());
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).not.toHaveAttribute("data-bar-count", "0");
  await expect(page.locator('[data-indicator-row="m"]')).toContainText("계산 오류");
  await expect(page.locator('[data-indicator-row="v"]')).not.toContainText("오류");
  await expect.poll(async () => (await series(page)).find(s => s.type === "Histogram")?.data.length ?? 0).toBeGreaterThan(0);
});

test("일목균형표를 띄운 채 과거로 스크롤해도 다가갈 때마다 과거 페이지는 하나다", async ({ page, scenario }) => {
  await page.clock.install();
  await seedLayout(scenario, "D", [{ id: "i1", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }], [], "086520");
  const older: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/bars") && r.url().includes("before=")) older.push(r.url());
  });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const chart = chartOf(cell(page));
  await expect(page.locator('[data-indicator-row="i1"]')).toContainText(/\d/);
  await page.clock.runFor(1000);
  expect(older).toEqual([]);
  const before = await barTimes(chart);
  await dragTowardPast(page, chart, async () => expect((await barTimes(chart)).count).toBeGreaterThan(before.count));
  await page.clock.runFor(1500);
  expect(older).toHaveLength(1);
  await expect(page.locator('[data-indicator-row="i1"]')).toContainText(/\d/);
});

test("이동평균선을 띄운 채 과거로 끌면 워커 응답 전에도 선이 남고, 응답 뒤에는 붙인 과거까지 그린다", async ({ page, scenario }) => {
  await page.clock.install();
  await seedLayout(scenario, "D", [ma("m", 5)], [], "086520");
  await page.addInitScript(installFrameProbe);
  await page.addInitScript(holdWorkerReplies);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const chart = chartOf(cell(page));
  const row = page.locator('[data-indicator-row="m"]');
  const line = async () => (await series(page)).find((s) => s.type === "Custom")?.data.flatMap((d) => "value" in d ? [Number(d.time)] : []) ?? [];
  const price = /\d,\d{3}/;
  await expect(row).toContainText(price);
  await expect.poll(async () => (await line()).length).toBeGreaterThan(0);
  const firstBefore = (await line())[0]!;
  const before = await barTimes(chart);

  await page.evaluate(() => window.workerHold.start());
  await dragTowardPast(page, chart, async () => expect((await barTimes(chart)).count).toBeGreaterThan(before.count));
  await expect.poll(() => page.evaluate(() => window.workerHold.held())).toBeGreaterThan(0);
  expect((await line())[0]).toBe(firstBefore);
  expect(await row.innerText()).toMatch(price);

  await page.evaluate(() => window.workerHold.release());
  await expect.poll(async () => (await line())[0]).toBeLessThan(firstBefore);
  await expect(row).toContainText(price);
});

declare global {
  interface Window {
    workerReplies: number;
    workerHold: { start(): void; held(): number; release(): void };
    volumeFrames: { main: number; volume: number; lastClose: number | null }[];
  }
}

function countWorkerReplies(): void {
  window.workerReplies = 0;
  const Base = window.Worker;
  window.Worker = class extends Base {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener("message", () => {
        window.workerReplies++;
      });
    }
  };
}

function holdWorkerReplies(): void {
  const held: { worker: Worker; data: unknown }[] = [];
  const released = new WeakSet<MessageEvent>();
  let holding = false;
  window.workerHold = {
    start: () => { holding = true; },
    held: () => held.length,
    release: () => {
      holding = false;
      for (const { worker, data } of held.splice(0)) {
        const event = new MessageEvent("message", { data });
        released.add(event);
        worker.dispatchEvent(event);
      }
    },
  };
  const Base = window.Worker;
  window.Worker = class extends Base {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener("message", (event) => {
        if (!holding || released.has(event)) return;
        event.stopImmediatePropagation();
        held.push({ worker: this, data: event.data });
      });
    }
  };
}

test.describe("체결 없던 분 뒤", () => {
  test.use({ clockStart: "20261109100330" });

  test("선행스팬을 다시 놓은 프레임에 그 봉 확정과 다음 봉이 겹쳐도, 모든 선을 시각 순서대로 끝까지 그린다", async ({ page, scenario }) => {
    const errors: string[] = [];
    const delivered: number[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error" && m.text().includes("지표")) errors.push(m.text());
    });
    scenario.live.observe(m => {

      if (m.type === "bar" || m.type === "confirmed") delivered.push(m.bar.c);
    });
    const style = { colors: ["ind-1"], width: 1 };
    await seedLayout(scenario, "1m", [
      { id: "i1", spec: ICHIMOKU_FOR_30_MINUTE_BARS, panel: "price", visible: true, style },
      { id: "i2", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style },
      { id: "i3", spec: { kind: "volume", maPeriod: 5 }, panel: "p1", visible: true, style },
    ], [{ id: "p1", stretch: 0.25 }]);
    await page.addInitScript(installFrameProbe);
    await page.addInitScript(countWorkerReplies);
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const drawn = async () => {
      const snap = await series(page);
      const lastMain = Number(snap.find((s) => s.type === "Candlestick")!.data.at(-1)!.time);
      return { lastMain, lines: snap.filter((s) => s.type !== "Candlestick" && s.data.length > 0) };
    };
    await expect.poll(async () => (await drawn()).lines.length).toBe(11);
    const lagging = async () => {
      const { lastMain, lines } = await drawn();
      const behind = lines.filter((l) => Number(l.data.at(-1)!.time) < lastMain);
      return behind.map((l) => (l.data.at(-1) as { value: number }).value);
    };

    await expect(async () => {
      await trade(scenario, page, delivered, 201_000, "100031");
    }).toPass({ timeout: 15_000 });
    await expect.poll(lagging).toEqual([201_000]);

    await page.evaluate(() => window.frameProbe.hold());
    const repliesBefore = await page.evaluate(() => window.workerReplies);
    const deliveredBefore = delivered.length;
    for (const [price, time, confirmedTime, confirmedPrice] of [[202_000, "100201", "10:00", 201_000], [203_000, "100301", "10:02", 202_000]] as const) {
      scenario.live.bar("005930", november9BarAt(confirmedTime, confirmedPrice), "confirmed");
      expect(await scenario.live.update("005930", { t: Date.parse(`2026-11-09T${time.slice(0,2)}:${time.slice(2,4)}:00+09:00`) / 1000, c: price, o: price, h: price, l: price, v: 1000 })).toBeGreaterThan(0);
      await pollSaved(() => delivered.includes(price)).toBe(true);
    }
    await expect.poll(async () => (await page.evaluate(() => window.workerReplies)) - repliesBefore).toBe(delivered.length - deliveredBefore);
    await page.evaluate(() => window.frameProbe.release());
    await expect(chartOf(cell(page))).toHaveAttribute("data-last-close", "203000");

    expect(errors).toEqual([]);
    const { lastMain, lines } = await drawn();
    for (const line of lines) {
      const times = line.updates.map((u) => Number(u.time));
      expect(times).toEqual([...times].sort((a, b) => a - b));
    }
    const ends = lines.map((l) => Number(l.data.at(-1)!.time));
    const ahead = ends.filter((t) => t > lastMain);
    expect(ahead).toHaveLength(3);
    expect(ahead[0]).toBe(ahead[1]);
    expect(ahead[1]).toBe(ahead[2]);
    expect(ends.filter((t) => t === lastMain)).toHaveLength(lines.length - 4);
    expect(await lagging()).toEqual([203_000]);
  });
});

test("범례 설정 패널에서 색상표·점선 테마 색을 고르면 토큰을 저장하고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  const saved = async () => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings).indicators.filter((i) => i.spec.kind === "ma").map((i) => i.style.colors);
  const baseMaColors = [["ind-1"], ["ind-2"], ["ind-3"], ["ind-4"]];
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  for (const query of ["이평 9", "이평 11"]) await addTyped(page, query);
  await closeAdd(page);
  await page.keyboard.press("Control+s");
  await pollSaved(saved).toEqual([...baseMaColors, ["ind-5"], ["ind-6"]]);

  const openMaStyle = async (period: number) => {
    await openSettingsFromLegend(page, page.getByRole("button", { name: "이동평균 설정 열기", exact: true }));
    const panel = detailRegion(page, "이동평균 설정");
    await expect(panel).toBeVisible();
    const dot = panel.getByRole("button", { name: `이동평균 ${period} 색·굵기`, exact: true });
    if ((await dot.getAttribute("aria-expanded")) !== "true") await dot.click();
    return { panel, theme: panel.getByRole("group", { name: "테마 색", exact: true }), table: panel.getByRole("group", { name: "색상표", exact: true }) };
  };

  const first = await openMaStyle(9);
  await expect(first.table.getByRole("button")).toHaveCount(40);
  await expect(first.theme.getByRole("button")).toHaveCount(8);
  for (let i = 17; i <= 24; i += 1) {
    await expect(first.theme.getByRole("button", { name: new RegExp(`^테마 ${i} `) })).toBeVisible();
  }
  await expect(first.panel.getByRole("group", { name: "선 색", exact: true })).toContainText("테마 5");
  await first.theme.getByRole("button", { name: /^테마 24 / }).click();
  await expect(first.theme.getByRole("button", { name: /^테마 24 / })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+s");
  await pollSaved(saved).toEqual([...baseMaColors, ["ind-24"], ["ind-6"]]);

  const second = await openMaStyle(11);
  await second.table.getByRole("button", { name: "약한 파랑 #3B6DC0", exact: true }).click();
  await expect(second.table.getByRole("button", { name: "약한 파랑 #3B6DC0", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(second.theme.getByRole("button", { pressed: true })).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await pollSaved(saved).toEqual([...baseMaColors, ["ind-24"], ["pal-blue-soft"]]);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const again = await openMaStyle(9);
  await expect(again.theme.getByRole("button", { name: /^테마 24 / })).toHaveAttribute("aria-pressed", "true");
  await again.table.getByRole("button", { name: "청록 #00A993", exact: true }).click();
  await page.keyboard.press("Control+s");
  await pollSaved(saved).toEqual([...baseMaColors, ["pal-teal-base"], ["pal-blue-soft"]]);

  const last = await openMaStyle(11);
  await expect(last.table.getByRole("button", { name: "약한 파랑 #3B6DC0", exact: true })).toHaveAttribute("aria-pressed", "true");
  await last.theme.getByRole("button", { name: /^테마 17 / }).click();
  await page.keyboard.press("Control+s");
  await pollSaved(saved).toEqual([...baseMaColors, ["pal-teal-base"], ["ind-17"]]);
});

test("일목균형표 설정에서 표시 요소 토글·보기 프리셋·구름대 불투명도를 바꾸면 차트 시리즈에 즉시 반영되고 새로고침 후에도 유지된다", async ({ page, scenario }) => {
  await seedLayout(
    scenario,
    "D",
    [{ id: "i1", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    [],
  );
  await page.addInitScript(installFrameProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const ichimokuState = async () => {
    const custom = (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0);
    const cloud = custom.find((s) => "spanA" in (s.data.at(-1) ?? {}));
    const lines = custom.filter((s) => !("spanA" in (s.data.at(-1) ?? {})));
    return {
      cloudVisible: cloud?.visible ?? null,
      cloudOpacity: cloud?.style.opacity ?? null,
      lineVisibility: lines.map((s) => s.visible),
    };
  };
  const savedStyle = async () =>
    parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings)
      .indicators.find((i) => i.id === "i1")?.style.ichimoku;

  await expect.poll(ichimokuState).toEqual({
    cloudVisible: true,
    cloudOpacity: 0.18,
    lineVisibility: [true, true, true, true, true],
  });

  await openSettingsFromLegend(page, "i1");
  const editor = detailRegion(page, "일목균형표 9 26 52 26 설정");
  await expect(editor).toBeVisible();

  await editor.getByRole("switch", { name: "구름대", exact: true }).click();
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: false,
    cloudOpacity: 0.18,
    lineVisibility: [true, true, true, true, true],
  });

  await editor.getByRole("switch", { name: "전환선", exact: true }).click();
  await editor.getByRole("switch", { name: "후행스팬", exact: true }).click();
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: false,
    cloudOpacity: 0.18,
    lineVisibility: [false, true, true, true, false],
  });

  await editor.getByRole("button", { name: "구름대만 보기", exact: true }).click();
  await editor.getByLabel("구름대 불투명도", { exact: true }).fill("30");
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: true,
    cloudOpacity: 0.3,
    lineVisibility: [false, false, true, true, false],
  });
  await cell(page).focus();
  await page.keyboard.press("Control+s");

  await pollSaved(savedStyle).toEqual({
    showCloud: true,
    showConversion: false,
    showBase: false,
    showSpanA: true,
    showSpanB: true,
    showLagging: false,
    cloudOpacity: 0.3,
  });

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(ichimokuState).toEqual({
    cloudVisible: true,
    cloudOpacity: 0.3,
    lineVisibility: [false, false, true, true, false],
  });

  await openSettingsFromLegend(page, "i1");
  await expect(editor.getByRole("switch", { name: "구름대", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(editor.getByRole("switch", { name: "전환선", exact: true })).toHaveAttribute("aria-checked", "false");
  await expect(editor.getByRole("switch", { name: "기준선", exact: true })).toHaveAttribute("aria-checked", "false");
  await expect(editor.getByRole("switch", { name: "후행스팬", exact: true })).toHaveAttribute("aria-checked", "false");
});

test("일목균형표 기간 파라미터·선 색상·선 굵기·구름/선 숨김 변경이 차트 시리즈·구름·범례에 즉시 반영되고 새로고침 후에도 유지된다", async ({ page, scenario }) => {
  await seedLayout(
    scenario,
    "D",
    [{ id: "i1", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    [],
  );
  await page.addInitScript(installFrameProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const readState = async () => {
    const custom = (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0);
    const cloud = custom.find((s) => "spanA" in (s.data.at(-1) ?? {}));
    const lines = custom.filter((s) => !("spanA" in (s.data.at(-1) ?? {})));
    return {
      cloudLastTime: cloud ? Number(cloud.data.at(-1)!.time) : null,
      cloudVisible: cloud?.visible ?? null,
      cloudBullColor: cloud?.style.bullColor ?? null,
      cloudBearColor: cloud?.style.bearColor ?? null,
      lineCount: lines.length,
      lineWidths: lines.map((s) => s.style.width),
      lineColors: lines.map((s) => s.style.color),
      lineVisibility: lines.map((s) => s.visible),
      spanALastTime: lines[2] ? Number(lines[2].data.at(-1)!.time) : null,
    };
  };
  const legendState = () =>
    page.locator('[data-indicator-row="i1"]').evaluate((row) => {
      const tokens = [...row.querySelectorAll("[data-indicator-token]")].map((el) => el.textContent ?? "");
      const values = [...row.querySelectorAll("[data-indicator-values] > span")].map((el) => ({
        text: el.textContent ?? "",
        color: getComputedStyle(el).color,
      }));
      const swatch = row.querySelector<HTMLElement>("span.rounded-full");
      return {
        tokens,
        values,
        swatchColor: swatch ? getComputedStyle(swatch).backgroundColor : "",
      };
    });

  await expect.poll(async () => (await readState()).lineCount).toBe(5);
  await expect.poll(async () => (await readState()).cloudLastTime).not.toBeNull();
  const initial = await readState();
  const initialLegend = await legendState();
  expect(initial.lineWidths).toEqual([1.6, 2, 1, 1, 1.2]);
  expect(initialLegend.tokens).toEqual(["9", "26", "52", "26"]);
  expect(initialLegend.values).toHaveLength(6);
  expect(initialLegend.values.at(-1)?.text).toMatch(/^(양운|음운) /);

  await openSettingsFromLegend(page, "i1");
  const editor = detailRegion(page, "일목균형표 9 26 52 26 설정");
  await expect(editor).toBeVisible();

  await editor.getByRole("button", { name: "단기 (7·22·44)", exact: true }).click();
  await expect.poll(async () => (await legendState()).tokens).toEqual(["7", "22", "44", "22"]);
  await expect.poll(async () => (await readState()).cloudLastTime).not.toBe(initial.cloudLastTime);
  const shortPreset = await readState();
  expect(shortPreset.cloudLastTime!).toBeLessThan(initial.cloudLastTime!);
  expect(shortPreset.spanALastTime).toBe(shortPreset.cloudLastTime);

  const displacementInput = editor.locator('input[data-field="displacement"]');
  await displacementInput.fill("10");
  await expect.poll(async () => (await legendState()).tokens).toEqual(["7", "22", "44", "10"]);
  await expect.poll(async () => (await readState()).cloudLastTime).not.toBe(shortPreset.cloudLastTime);
  const customDisplacement = await readState();
  expect(customDisplacement.cloudLastTime!).toBeLessThan(shortPreset.cloudLastTime!);

  await editor.getByRole("switch", { name: "구름대", exact: true }).click();
  await expect.poll(async () => (await readState()).cloudVisible).toBe(false);
  await expect.poll(async () => (await legendState()).values.map((v) => v.text)).toHaveLength(5);
  expect((await legendState()).values.some((v) => /^(양운|음운) /.test(v.text))).toBe(false);

  await editor.getByRole("switch", { name: "구름대", exact: true }).click();
  await editor.getByRole("switch", { name: "선행스팬 1", exact: true }).click();
  await expect.poll(async () => (await readState()).lineVisibility).toEqual([true, true, false, true, true]);
  await expect.poll(async () => (await legendState()).values).toHaveLength(5);
  expect((await legendState()).values.at(-1)?.text).toMatch(/^(양운|음운) /);

  await editor.getByRole("group", { name: "굵기", exact: true }).getByRole("button", { name: "3", exact: true }).click();
  await expect.poll(async () => (await readState()).lineWidths).toEqual([3.6, 4, 3, 3, 3.2]);

  const lineColorGroup = editor.getByRole("group", { name: "선 색", exact: true });
  const spanAColorGroup = editor.getByRole("group", { name: "선행스팬 A (양운)", exact: true });
  const spanBColorGroup = editor.getByRole("group", { name: "선행스팬 B (음운)", exact: true });
  await lineColorGroup.getByRole("group", { name: "테마 색", exact: true }).getByRole("button", { name: /^테마 20 / }).click();
  await expect.poll(async () => (await readState()).lineColors[0]).not.toBe(initial.lineColors[0]);
  const themed = await readState();
  expect(themed.lineColors[1]).not.toBe(initial.lineColors[1]);
  expect(themed.lineColors[2]).not.toBe(initial.lineColors[2]);
  expect(themed.lineColors[3]).not.toBe(initial.lineColors[3]);
  expect(themed.lineColors[4]).not.toBe(initial.lineColors[4]);
  expect(themed.cloudBullColor).toBe(themed.lineColors[2]);
  expect(themed.cloudBearColor).toBe(themed.lineColors[3]);
  expect(themed.cloudBullColor).not.toBe(initial.cloudBullColor);
  expect(themed.cloudBearColor).not.toBe(initial.cloudBearColor);
  const themedLegend = await legendState();
  expect(themedLegend.swatchColor).not.toBe(initialLegend.swatchColor);
  expect(themedLegend.values[0]?.color).toBe(themedLegend.swatchColor);

  await lineColorGroup.getByRole("group", { name: "색상표", exact: true }).getByRole("button", { name: "약한 파랑 #3B6DC0", exact: true }).click();
  await expect.poll(async () => (await readState()).lineColors[0]).not.toBe(themed.lineColors[0]);
  const hexLegend = await legendState();
  expect(hexLegend.swatchColor).not.toBe(themedLegend.swatchColor);

  await spanAColorGroup.getByRole("group", { name: "테마 색", exact: true }).getByRole("button", { name: /^테마 17 / }).click();
  await expect.poll(async () => {
    const s = await readState();
    return s.lineColors[2] === s.cloudBullColor && s.lineColors[2] !== themed.lineColors[2];
  }).toBe(true);

  await spanAColorGroup.getByRole("group", { name: "색상표", exact: true }).getByRole("button", { name: "청록 #00A993", exact: true }).click();
  await spanBColorGroup.getByRole("group", { name: "색상표", exact: true }).getByRole("button", { name: "보라 #9D85F4", exact: true }).click();
  await expect.poll(async () => {
    const s = await readState();
    return {
      a: s.lineColors[2]?.toUpperCase(),
      b: s.lineColors[3]?.toUpperCase(),
      bull: s.cloudBullColor?.toUpperCase(),
      bear: s.cloudBearColor?.toUpperCase(),
    };
  }).toEqual({
    a: "#00A993",
    b: "#9D85F4",
    bull: "#00A993",
    bear: "#9D85F4",
  });

  await editor.getByRole("button", { name: "구름대만 보기", exact: true }).click();
  const cloudStyled = await readState();
  const cloudLegend = await legendState();
  expect(cloudLegend.values).toHaveLength(3);
  expect(cloudLegend.swatchColor).toBe(cloudLegend.values[0]?.color);
  expect(cloudLegend.values[0]?.color).not.toBe(cloudLegend.values[1]?.color);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await legendState()).tokens).toEqual(["7", "22", "44", "10"]);
  await expect.poll(readState).toEqual(cloudStyled);

  await openSettingsFromLegend(page, "i1");
  const reopened = detailRegion(page, "일목균형표 7 22 44 10 설정");
  await expect(reopened).toBeVisible();
  await reopened.getByRole("group", { name: "선행스팬 A (양운)", exact: true }).getByRole("button", { name: /^테마 상승/ }).click();
  await reopened.getByRole("group", { name: "선행스팬 B (음운)", exact: true }).getByRole("button", { name: /^테마 하락/ }).click();
  await expect.poll(async () => {
    const s = await readState();
    return { a: s.lineColors[2], b: s.lineColors[3], bull: s.cloudBullColor, bear: s.cloudBearColor };
  }).toEqual({
    a: initial.lineColors[2],
    b: initial.lineColors[3],
    bull: initial.cloudBullColor,
    bear: initial.cloudBearColor,
  });
});

test("분봉 차트에서 일목균형표를 반복 토글 ON/OFF해도 가시 시간축 범위와 마지막 봉 화면 위치가 이동하지 않는다", async ({ page, scenario }) => {
  await seedLayout(scenario, "1m", [], []);
  await page.addInitScript(installChartProbe);
  await page.addInitScript(installFrameProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => Boolean(window.chartProbe))).toBe(true);

  const settledViewport = () => page.evaluate(async () => {
    let previous = "";
    let equalFrames = 0;
    for (let i = 0; i < 120; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const scale = window.chartProbe.chart.timeScale();
      const range = scale.getVisibleLogicalRange();
      const main = window.frameProbe.snapshot().find((s) => s.type === "Candlestick");
      const lastTime = main?.data.at(-1)?.time;
      const lastX = lastTime !== undefined ? scale.timeToCoordinate(lastTime) : null;
      const key = JSON.stringify([range, lastX, scale.width()]);
      equalFrames = key === previous ? equalFrames + 1 : 0;
      previous = key;
      if (equalFrames >= 4 && range !== null && lastX !== null) return { range, lastX };
    }
    throw new Error("Viewport did not settle");
  });

  const baseline = await settledViewport();
  const ichimokuOption = kindOption(page, "일목균형표");

  const ichimokuRow = page.locator("[data-indicator-row]", { hasText: "일목균형표" });
  await openAdd(page);
  for (let cycle = 0; cycle < 3; cycle++) {
    await ichimokuOption.click();
    await expectOnChart(page, "일목균형표");
    await expect.poll(async () => (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0).length).toBe(6);
    const afterOn = await settledViewport();
    expect(afterOn.range.from).toBeCloseTo(baseline.range.from, 4);
    expect(afterOn.range.to).toBeCloseTo(baseline.range.to, 4);
    expect(afterOn.lastX).toBeCloseTo(baseline.lastX, 1);

    await ichimokuRow.hover();
    await ichimokuRow.getByRole("button", { name: /(지우기|패널 닫기)$/ }).click();
    await expect(ichimokuOption).not.toContainText("차트에");
    await expect.poll(async () => (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0).length).toBe(0);
    const afterOff = await settledViewport();
    expect(afterOff.range.from).toBeCloseTo(baseline.range.from, 4);
    expect(afterOff.range.to).toBeCloseTo(baseline.range.to, 4);
    expect(afterOff.lastX).toBeCloseTo(baseline.lastX, 1);
  }
  await closeAdd(page);

  await openAdd(page);
  await ichimokuOption.click();
  await expectOnChart(page, "일목균형표");
  await closeAdd(page);
  await expect.poll(async () => (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0).length).toBe(6);
  const toggleBtn = page.locator("[data-indicator-row]", { hasText: "일목균형표" }).locator('[data-indicator-command="toggle"]');
  await page.locator("[data-indicator-row]", { hasText: "일목균형표" }).hover();
  await toggleBtn.click();
  await expect.poll(async () => (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0).length).toBe(0);
  const afterHide = await settledViewport();
  expect(afterHide.range.from).toBeCloseTo(baseline.range.from, 4);
  expect(afterHide.range.to).toBeCloseTo(baseline.range.to, 4);
  expect(afterHide.lastX).toBeCloseTo(baseline.lastX, 1);

  await toggleBtn.click();
  await expect.poll(async () => (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0).length).toBe(6);
  const afterShow = await settledViewport();
  expect(afterShow.range.from).toBeCloseTo(baseline.range.from, 4);
  expect(afterShow.range.to).toBeCloseTo(baseline.range.to, 4);
  expect(afterShow.lastX).toBeCloseTo(baseline.lastX, 1);
});

test("일목균형표가 켜진 분봉 차트 초기 로드에서 워커 응답이 이중 오프셋을 만들지 않는다", async ({ page, scenario }) => {
  await seedLayout(
    scenario,
    "1m",
    [{ id: "i1", spec: ICHIMOKU_FOR_30_MINUTE_BARS, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    [],
  );
  await page.addInitScript(installChartProbe);
  await page.addInitScript(installFrameProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => Boolean(window.chartProbe))).toBe(true);
  await expect.poll(async () => (await series(page)).filter((s) => s.type === "Custom" && s.data.length > 0).length).toBe(6);

  const info = await page.evaluate(async () => {
    for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const scale = window.chartProbe.chart.timeScale();
    const range = scale.getVisibleLogicalRange();
    const main = window.frameProbe.snapshot().find((s) => s.type === "Candlestick");
    const lastTime = main?.data.at(-1)?.time;
    const lastIndex = lastTime !== undefined ? scale.timeToIndex(lastTime, false) : null;
    return { range, lastIndex };
  });
  expect(info.range).not.toBeNull();
  expect(info.lastIndex).not.toBeNull();
  const expectedRightOffset = Math.min(ICHIMOKU_FOR_30_MINUTE_BARS.displacement + 4, 32);
  expect(info.range!.to - info.lastIndex!).toBeCloseTo(expectedRightOffset, 2);
});

test("이평선 6개는 모두 테마 토큰을 받고, 커스텀 밝은 HEX는 화이트 모드에서 원본을 보존한 채 대비 보정되어 표시된다", async ({ page, scenario }) => {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSettingsFromLegend(page, page.getByRole("button", { name: "이동평균 설정 열기", exact: true }));
  const chips = detailRegion(page, "이동평균 설정").getByRole("group", { name: "이동평균 기간" });
  for (const period of [10, 240]) {
    await chips.getByRole("button", { name: `이동평균 ${period}`, exact: true }).click();
  }
  await closeGear(page);

  const savedMaColors = () =>
    parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings)
      .indicators.filter((i) => i.spec.kind === "ma")
      .map((i) => i.style.colors[0]);

  await page.keyboard.press("Control+s");
  await pollSaved(savedMaColors).toEqual(["ind-1", "ind-2", "ind-3", "ind-4", "ind-5", "ind-6"]);

  const ma20Btn = page.getByRole("button", { name: "이동평균 20 설정 열기", exact: true });
  await expect(ma20Btn).toBeVisible();
  await openSettingsFromLegend(page, page.getByRole("button", { name: "이동평균 설정 열기", exact: true }));
  const panel = detailRegion(page, "이동평균 설정");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "이동평균 20 색·굵기", exact: true }).click();
  const more = panel.getByRole("button", { name: "색 더 보기", exact: true });
  if ((await more.count()) > 0) await more.click();
  await panel.getByRole("button", { name: "직접 고르기", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "선 색", exact: true });
  await picker.getByRole("textbox", { name: "HEX", exact: true }).fill("#F6E3A0");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await page.keyboard.press("Control+s");
  await pollSaved(savedMaColors).toEqual(["ind-1", "#F6E3A0", "ind-3", "ind-4", "ind-5", "ind-6"]);
  await closeGear(page);
  await expect(rightPanel(page)).toBeHidden();

  const legendContrast = () =>
    ma20Btn.evaluate((btn) => {
      const fg = getComputedStyle(btn).color;
      const bg = getComputedStyle(document.documentElement).getPropertyValue("--chart-bg").trim();
      const parseRgb = (text: string): [number, number, number] | null => {
        const full = /^#[0-9a-f]{3}$/i.test(text) ? text.replace(/[0-9a-f]/gi, "$&$&") : text;
        const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(full);
        if (hex) return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16)];
        const fn = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(text);
        return fn ? [Number(fn[1]), Number(fn[2]), Number(fn[3])] : null;
      };
      const lin = (c: number) => {
        const n = c / 255;
        return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
      };
      const lum = ([r, g, b]: [number, number, number]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      const fgRgb = parseRgb(fg);
      const bgRgb = parseRgb(bg);
      if (!fgRgb || !bgRgb) return { fg, bg, ratio: 0 };
      const [hi, lo] = [lum(fgRgb), lum(bgRgb)].sort((a, b) => b - a) as [number, number];
      return { fg, bg, ratio: (hi + 0.05) / (lo + 0.05) };
    });

  await expect.poll(async () => (await legendContrast()).fg).toBe("rgb(246, 227, 160)");

  await openSystemSettings(page);
  const sysDialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await sysDialog.getByRole("tab", { name: /^화면/ }).click();
  await sysDialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: "화이트", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("Escape");

  await expect.poll(async () => (await legendContrast()).fg).not.toBe("rgb(246, 227, 160)");
  await expect.poll(async () => (await legendContrast()).ratio).toBeGreaterThanOrEqual(3.5);
  expect(savedMaColors()).toEqual(["ind-1", "#F6E3A0", "ind-3", "ind-4", "ind-5", "ind-6"]);

  await openSettingsFromLegend(page, page.getByRole("button", { name: "이동평균 설정 열기", exact: true }));
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "이동평균 20 색·굵기", exact: true }).click();
  await expect(panel.getByText(/테마 대비 자동 보정 표시/)).toBeVisible();
  await closeGear(page);

  await openSystemSettings(page);
  await sysDialog.getByRole("tab", { name: /^화면/ }).click();
  await sysDialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: "다크", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(async () => (await legendContrast()).fg).toBe("rgb(246, 227, 160)");
});
