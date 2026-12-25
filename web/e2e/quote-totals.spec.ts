import type { QuoteTotalPoint } from "../src/api/generated/QuoteTotalPoint";
import type { QuoteTotalsPage } from "../src/api/generated/QuoteTotalsPage";
import { parseChartSettings } from "../src/chart/settings";
import { formatEokAmount, formatVolume } from "../src/lib/format";
import { cell, chartPeriods, DEFAULT_LAYOUT_ID, expect, openChart, pollSaved, reloadChart, saveLayout, test, withFirstChart } from "./harness";
import { addInput, detailRegion, kindOption, openAdd, openSettingsFromLegend, closeGear } from "./indicator-ui";

const ASK_SHARES = 61_287;
const BID_SHARES = 110_859;
const ASK_WON = 12_300_000_000;
const BID_WON = 22_100_000_000;
const NET_SHARES = `−${formatVolume(BID_SHARES - ASK_SHARES)}`;
const NET_WON = `−${formatEokAmount(BID_WON - ASK_WON)}`;
const RATIO = `호가비${(ASK_SHARES / BID_SHARES).toFixed(2)}배`;

function samplePoint(t: number): QuoteTotalPoint {
  return {
    t,
    ask: ASK_SHARES,
    bid: BID_SHARES,
    askWon: ASK_WON,
    bidWon: BID_WON,
    askBandWon: 4_000_000_000,
    bidBandWon: 6_000_000_000,
    askSpanPpm: 5_000,
    bidSpanPpm: 5_000,
  };
}

test("총잔량을 더하면 잔량과 호가비가 기본으로 보이고 일봉에서는 사라진다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const requested: { symbol: string; period: string }[] = [];

  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const url = new URL(request.url());
      const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
      const period = url.searchParams.get("period") ?? "";
      const to = url.searchParams.get("to") ?? "2026-11-09";
      requested.push({ symbol, period });
      if (symbol === "005930") {
        const body: QuoteTotalsPage = {
          available: true,
          venue: "combined",
          days: [{ date: to, state: "closed" }],
          points: bars.map((b) => samplePoint(b.t)),
        };
        return { body };
      }
      const body: QuoteTotalsPage = {
        available: true,
        venue: "combined",
        days: [{ date: to, state: "notCollected" }],
        points: [],
      };
      return { body };
    },
  );

  await page.goto("/chart?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "총잔량", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await openSettingsFromLegend(page, totalsRow.locator("[data-indicator-edit]"));
  await expect(page.getByRole("dialog", { name: "차트 설정 패널" }).getByRole("region", { name: "총잔량 설정", exact: true })).toContainText("주식·ETF 분봉의 호가 자료입니다");
  await closeGear(page);
  await expect(totalsRow.locator("[data-indicator-values]")).toHaveText(`${NET_SHARES}${RATIO}`);

  const periods = chartPeriods(page);
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toHaveCount(0);
  expect(requested.filter((r) => r.period === "D")).toEqual([]);

  await periods.getByRole("button", { name: "분봉", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText(NET_SHARES);

  await page.getByRole("button", { name: "종목·창·지표·명령 찾기" }).click();
  const searchBox = page.getByRole("dialog").getByRole("combobox");
  await searchBox.fill("000660");
  await page.getByRole("dialog").getByRole("option").filter({ hasText: "000660" }).first().click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toContainText("자료를 받지 않는 종목");
});

test("저장된 잔량 지표는 그대로 보이고 단위를 바꾸면 범례가 즉시 바뀐다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const legacySettings = {
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    indicators: [{ id: "legacy-totals", spec: { kind: "quoteTotals" }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    panels: [{ id: "quotes", stretch: 0.25 }],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
      chartSettings: legacySettings,
    }),
  });

  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = {
        available: true,
        venue: "combined",
        days: [{ date: to, state: "closed" }],
        points: bars.map((b) => samplePoint(b.t)),
      };
      return { body };
    },
  );

  await page.goto("/chart?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText(NET_SHARES);

  await openSettingsFromLegend(page, totalsRow.locator("[data-indicator-edit]"));
  const popover = page.getByRole("dialog", { name: "차트 설정 패널" }).getByRole("region", { name: "총잔량 설정", exact: true });
  await popover.getByRole("button", { name: "금액(억 원)", exact: true }).click();
  await expect(totalsRow).toContainText("총잔량 금액");
  await expect(totalsRow).toContainText(NET_WON);
});

test("호가비 스위치를 끄면 마우스를 올린 봉의 호가비만 사라지고 새로고침해도 꺼진 채로 남는다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
      chartSettings: {
        v: 2,
        style: "candle",
        scale: "normal",
        compare: [],
        indicators: [{ id: "qt", spec: { kind: "quoteTotals", unit: "density" }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
        panels: [{ id: "quotes", stretch: 0.28 }],
      },
    }),
  });
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = { available: true, venue: "combined", days: [{ date: to, state: "closed" }], points: bars.map((b) => samplePoint(b.t)) };
      return { body };
    },
  );

  await openChart(page, "/chart?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const totalsRow = page.locator("[data-indicator-row='qt']");
  const values = totalsRow.locator("[data-indicator-values]");
  const hoverChart = () => cell(page).hover({ position: { x: 200, y: 200 } });

  await hoverChart();
  await expect(values).toBeVisible();
  await expect(values).toHaveText(`${NET_SHARES}${RATIO}`);
  await page.mouse.move(2, 2);
  await expect(values).toBeHidden();

  await openSettingsFromLegend(page, totalsRow.locator("[data-indicator-edit]"));
  const toggle = detailRegion(page, "총잔량 설정").getByRole("switch", { name: "호가비 함께 보기" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await closeGear(page);
  await hoverChart();
  await expect(values).toBeVisible();
  await expect(values).toHaveText(NET_SHARES);

  await saveLayout(page);
  await reloadChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await hoverChart();
  await expect(values).toBeVisible();
  await expect(values).toHaveText(NET_SHARES);
});

test("매도·매수 따로를 고르면 두 총잔량이 각각 보이고 한쪽만 남길 수 있으며 새로고침해도 유지된다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
      chartSettings: {
        v: 2,
        style: "candle",
        scale: "normal",
        compare: [],
        indicators: [{ id: "qt", spec: { kind: "quoteTotals", unit: "shares" }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
        panels: [{ id: "quotes", stretch: 0.28 }],
      },
    }),
  });
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const points = bars.map((b, i) => ({ ...samplePoint(b.t), ask: Math.round(ASK_SHARES * (1 + 0.5 * Math.sin(i / 9))), bid: Math.round(BID_SHARES * (1 + 0.4 * Math.cos(i / 13))) }));
      points[points.length - 1] = samplePoint(bars.at(-1)!.t);
      const body: QuoteTotalsPage = { available: true, venue: "combined", days: [{ date: to, state: "closed" }], points };
      return { body };
    },
  );

  await openChart(page, "/chart?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const totalsRow = page.locator("[data-indicator-row='qt']");
  const values = totalsRow.locator("[data-indicator-values]");
  await page.mouse.move(2, 2);
  await openSettingsFromLegend(page, totalsRow.locator("[data-indicator-edit]"));
  const detail = detailRegion(page, "총잔량 설정");
  const ask = detail.getByRole("switch", { name: "매도 총잔량" });
  const bid = detail.getByRole("switch", { name: "매수 총잔량" });
  await expect(ask).toHaveCount(0);
  await detail.getByRole("button", { name: "매도·매수 따로", exact: true }).click();
  await expect(detail.getByRole("switch", { name: "호가비 함께 보기" })).toHaveCount(0);
  await expect(values).toHaveText(`매도${formatVolume(ASK_SHARES)}매수${formatVolume(BID_SHARES)}`);
  await page.screenshot({ path: test.info().outputPath("split.png") });

  await ask.click();
  await expect(values).toHaveText(`매수${formatVolume(BID_SHARES)}`);
  await expect(bid).toBeDisabled();
  await closeGear(page);
  await saveLayout(page);
  await reloadChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(values).toHaveText(`매수${formatVolume(BID_SHARES)}`);
});

test("서버에 호가 자료 폴더가 없으면 자료 폴더 미설정 안내를 보인다", async ({ page, scenario }) => {
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = { available: false, venue: "combined", days: [{ date: to, state: "none" }], points: [] };
      return { body };
    },
  );

  await page.goto("/chart?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "총잔량", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText("자료 폴더 미설정");
});

const UNIT_BUTTONS = ["잔량(주)", "금액(억 원)"] as const;

const THEME_CASES = ["dark", "light"] as const;

async function assertUnitGridNoOverlap(container: import("@playwright/test").Locator, context: string) {
  const result = await container.evaluate((el) => {
    const group = el.querySelector<HTMLElement>('[role="group"][aria-label="표시 단위"]');
    if (!group) return { issues: ["표시 단위 그룹이 없습니다"], rows: 0, cols: 0 };
    const gr = group.getBoundingClientRect();
    const containerRect = el.getBoundingClientRect();
    const issues: string[] = [];
    if (gr.left < containerRect.left - 0.5 || gr.right > containerRect.right + 0.5) {
      issues.push(`그룹이 컨테이너를 넘침 (${Math.round(gr.left)}..${Math.round(gr.right)} vs ${Math.round(containerRect.left)}..${Math.round(containerRect.right)})`);
    }
    const buttons = [...group.querySelectorAll<HTMLButtonElement>("button")].map((button) => {
      const br = button.getBoundingClientRect();
      const parts = [...button.querySelectorAll<HTMLElement>(".ui-seg-label, .ui-seg-sub")].map((part) => {
        const pr = part.getBoundingClientRect();
        return {
          text: part.textContent?.trim() ?? "",
          left: pr.left,
          right: pr.right,
          top: pr.top,
          bottom: pr.bottom,
          scrollWidth: part.scrollWidth,
          clientWidth: part.clientWidth,
        };
      });
      return {
        name: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
        left: br.left,
        right: br.right,
        top: br.top,
        bottom: br.bottom,
        parts,
      };
    });
    if (buttons.length !== 2) issues.push(`단위 버튼 수가 2가 아님 (${buttons.length})`);
    for (let i = 0; i < buttons.length; i++) {
      const a = buttons[i]!;
      if (a.left < gr.left - 0.5 || a.right > gr.right + 0.5 || a.top < gr.top - 0.5 || a.bottom > gr.bottom + 0.5) {
        issues.push(`${a.name} 버튼이 그룹 밖으로 넘침`);
      }
      if (a.parts.length !== 2) issues.push(`${a.name} 라벨·단위 분리 누락`);
      for (const p of a.parts) {
        if (p.scrollWidth > p.clientWidth + 1) issues.push(`${a.name} 텍스트 잘림: ${p.text}`);
        if (p.left < a.left - 0.5 || p.right > a.right + 0.5 || p.top < a.top - 0.5 || p.bottom > a.bottom + 0.5) {
          issues.push(`${a.name} 텍스트가 버튼 밖으로 넘침: ${p.text}`);
        }
      }
      if (a.parts.length === 2 && a.parts[0]!.bottom > a.parts[1]!.top + 0.5) {
        issues.push(`${a.name} 라벨과 보조 단위가 겹침`);
      }
      for (let j = i + 1; j < buttons.length; j++) {
        const b = buttons[j]!;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 0.5 && overlapY > 0.5) {
          issues.push(`${a.name}와 ${b.name} 버튼이 겹침`);
        }
      }
    }
    const distinctRows = new Set(buttons.map((b) => Math.round(b.top / 4))).size;
    const distinctCols = new Set(buttons.map((b) => Math.round(b.left / 4))).size;
    return { issues, rows: distinctRows, cols: distinctCols };
  });
  expect(result.issues, context).toEqual([]);
  expect(result.rows, `${context} 1행`).toBe(1);
  expect(result.cols, `${context} 2열`).toBe(2);
}

test("차트 설정 패널과 팝오버에서 총잔량 표시 단위 두 가지가 모든 테마에서 겹침 없이 한 줄 2열로 보인다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
      chartSettings: {
        v: 2,
        style: "candle",
        scale: "normal",
        compare: [],
        indicators: [{ id: "qt", spec: { kind: "quoteTotals", unit: "won" }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
        panels: [{ id: "quotes", stretch: 0.28 }],
      },
    }),
  });
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = { available: true, venue: "combined", days: [{ date: to, state: "closed" }], points: bars.map((b) => samplePoint(b.t)) };
      return { body };
    },
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const totalsRow = page.locator("[data-indicator-row='qt']");
  await expect(totalsRow).toContainText("총잔량 금액");

  await openSettingsFromLegend(page, totalsRow.locator("[data-indicator-edit]"));
  const rightPanel = page.getByRole("dialog", { name: "차트 설정 패널", exact: true });
  await expect(rightPanel).toBeVisible();
  const detail = rightPanel.getByRole("region", { name: "총잔량 금액 설정", exact: true });
  await expect(detail).toBeVisible();
  for (const theme of THEME_CASES) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await assertUnitGridNoOverlap(detail, `legend-panel ${theme}`);
  }
  await closeGear(page);
  await expect(rightPanel).toHaveCount(0);

  const gear = page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true });
  await gear.click();
  await expect(rightPanel).toBeVisible();
  const panelBox = await rightPanel.boundingBox();
  expect(Math.round(panelBox!.width)).toBe(320);

  await openSettingsFromLegend(page, totalsRow.locator("[data-indicator-edit]"));
  await expect(rightPanel.locator("[data-indicator-detail='quoteTotals']")).toBeVisible();
  for (const theme of THEME_CASES) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await assertUnitGridNoOverlap(rightPanel, `right-panel ${theme}`);
  }
});

test("좁은 차트 폭에서 총잔량 두 단위의 레전드 이름·값·단위가 겹치지 않고 우측 Y축을 침범하지 않는다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
      chartSettings: {
        v: 2,
        style: "candle",
        scale: "normal",
        compare: [],
        indicators: [{ id: "qt", spec: { kind: "quoteTotals", unit: "shares" }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
        panels: [{ id: "quotes", stretch: 0.3 }],
      },
    }),
  });
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = { available: true, venue: "combined", days: [{ date: to, state: "closed" }], points: bars.map((b) => samplePoint(b.t)) };
      return { body };
    },
  );

  await page.setViewportSize({ width: 320, height: 640 });
  const modeExpectations: readonly (readonly [unit: "shares" | "won", label: (typeof UNIT_BUTTONS)[number], expectedText: string])[] = [
    ["shares", "잔량(주)", NET_SHARES],
    ["won", "금액(억 원)", NET_WON],
  ];

  for (const [unit, buttonName, expectedText] of modeExpectations) {
    await page.addInitScript((nextUnit) => {
      localStorage.setItem(
        "vally.phone.state",
        JSON.stringify({
          symbol: "005930",
          period: "5m",
          lastMinute: "5m",
          priceAlerts: [],
          chartSettings: {
            v: 2,
            style: "candle",
            scale: "normal",
            compare: [],
            indicators: [{ id: "qt", spec: { kind: "quoteTotals", unit: nextUnit }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
            panels: [{ id: "quotes", stretch: 0.3 }],
          },
        }),
      );
    }, unit);
    await page.goto("/?screen=stock&code=005930&period=5m");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const totalsRow = page.locator("[data-indicator-row='qt']");
    await expect(totalsRow).toContainText("총잔량");
    await expect(totalsRow).toContainText(expectedText);
    await expect(totalsRow).toContainText(RATIO);

    const legendIssues = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>("[data-indicator-row='qt']");
      if (!row) return ["총잔량 레전드 줄이 없습니다"];
      const rr = row.getBoundingClientRect();
      const name = row.querySelector<HTMLElement>("[data-indicator-edit]");
      const values = row.querySelector<HTMLElement>("[data-indicator-values]");
      if (!name || !values) return ["이름 또는 값 요소가 없습니다"];
      const nr = name.getBoundingClientRect();
      const vr = values.getBoundingClientRect();
      const issues: string[] = [];
      if (getComputedStyle(name).overflow === "visible") issues.push("이름 버튼 overflow가 visible임");
      if (nr.right > vr.left + 0.5) issues.push(`이름(${Math.round(nr.right)})과 값(${Math.round(vr.left)})이 겹침`);
      const spans = [...values.querySelectorAll<HTMLElement>("span")].map((s) => ({ text: s.textContent ?? "", r: s.getBoundingClientRect() }));
      for (let i = 0; i < spans.length; i++) {
        for (let j = i + 1; j < spans.length; j++) {
          if (spans[i]!.r.right > spans[j]!.r.left + 0.5) {
            issues.push(`값 겹침: ${spans[i]!.text} & ${spans[j]!.text}`);
          }
        }
      }
      const axisCanvases = [...document.querySelectorAll("canvas")]
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.width >= 40 && r.width <= 120 && r.right >= window.innerWidth - 2 && r.bottom > rr.top && r.top < rr.bottom);
      const axisLeft = axisCanvases.length > 0 ? Math.min(...axisCanvases.map((r) => r.left)) : window.innerWidth;
      if (rr.right > axisLeft + 0.5) {
        issues.push(`레전드(${Math.round(rr.right)})가 우측 Y축(${Math.round(axisLeft)})을 침범함`);
      }
      return issues;
    });
    expect(legendIssues, `320px 레전드 ${buttonName}`).toEqual([]);
  }
});

test.describe("호가비 지표", () => {
  test.use({ clockStart: "20261109100000" });

  test("호가비는 호가지표 그룹에서 별도 패널로 열리고 실시간 갱신·0 잔량·일봉 숨김·설정을 지원한다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
    const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
    const requested: { symbol: string; period: string }[] = [];
    let latestPair: readonly [number, number] = [134_000, 100_000];

    scenario.on(
      (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
      (request) => {
        const url = new URL(request.url());
        const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
        const period = url.searchParams.get("period") ?? "";
        const to = url.searchParams.get("to") ?? "2026-11-09";
        requested.push({ symbol, period });
        const points = bars.map((b, idx) => {
          const [ask, bid] = idx === bars.length - 1 ? latestPair : [134_000, 100_000];
          return { ...samplePoint(b.t), ask, bid };
        });
        const body: QuoteTotalsPage = {
          available: true,
          venue: "combined",
          days: [{ date: to, state: "closed" }],
          points,
        };
        return { body };
      },
    );

    await page.goto("/chart?symbol=005930&period=5m");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const dialog = await openAdd(page);
    await addInput(page).fill("호가비");
    await expect(dialog.locator(".ia-group")).toHaveText(["호가지표"]);
    await expect(kindOption(page, "호가비")).toBeVisible();
    await kindOption(page, "호가비").click();
    await expect(kindOption(page, "호가비")).toHaveAttribute("aria-selected", "true");

    await addInput(page).fill("총잔량");
    await kindOption(page, "총잔량").click();
    await expect(kindOption(page, "총잔량")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await page.mouse.move(2, 2);

    const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
    const ratioRow = page.locator("[data-indicator-row]").filter({ hasText: "호가비", hasNotText: "총잔량" });
    await expect(totalsRow).toHaveCount(1);
    await expect(ratioRow).toHaveCount(1);
    await expect(ratioRow).toContainText("1.34배");

    await saveLayout(page);
    await pollSaved(() => {
      const chart = scenario.documents.layout().windows.find((w) => w.kind === "chart");
      if (!chart) return null;
      const settings = parseChartSettings(chart.chartSettings);
      const totals = settings.indicators.find((ind) => ind.spec.kind === "quoteTotals");
      const ratio = settings.indicators.find((ind) => ind.spec.kind === "quoteRatio");
      if (!totals || !ratio) return null;
      return { separate: totals.panel !== ratio.panel && totals.panel !== "price" && ratio.panel !== "price" };
    }).toEqual({ separate: true });

    latestPair = [50_000, 100_000];
    await page.clock.fastForward(5_000);
    await expect(ratioRow).toContainText("0.50배");

    latestPair = [100_000, 0];
    await page.clock.fastForward(5_000);
    await expect(ratioRow).toContainText("매수 잔량 없음");

    latestPair = [0, 100_000];
    await page.clock.fastForward(5_000);
    await expect(ratioRow).toContainText("매도 잔량 없음");

    latestPair = [0, 0];
    await page.clock.fastForward(5_000);
    await expect(ratioRow.locator("[data-indicator-values]")).toHaveText("");

    latestPair = [134_000, 100_000];
    await page.clock.fastForward(5_000);
    await expect(ratioRow).toContainText("1.34배");

    await openSettingsFromLegend(page, ratioRow.locator("[data-indicator-edit]"));
    const detail = detailRegion(page, "호가비 설정");
    await expect(detail).toBeVisible();
    const graph = detail.getByRole("group", { name: "그래프" });
    await graph.getByRole("button", { name: "라인", exact: true }).click();
    await expect(graph.getByRole("button", { name: "라인", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(detail).toContainText("선 굵기");
    await expect(detail.getByRole("group", { name: "매도 많음 색" })).toBeVisible();
    await expect(detail.getByRole("group", { name: "매수 많음 색" })).toBeVisible();
    await detail.getByRole("group", { name: "굵기" }).getByRole("button", { name: "3", exact: true }).click();
    await expect(detail.getByRole("group", { name: "굵기" }).getByRole("button", { name: "3", exact: true })).toHaveAttribute("aria-pressed", "true");
    await closeGear(page);

    const periods = chartPeriods(page);
    await periods.getByRole("button", { name: "일", exact: true }).click();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(ratioRow).toHaveCount(0);
    expect(requested.filter((r) => r.period === "D")).toEqual([]);

    await periods.getByRole("button", { name: "분봉", exact: true }).click();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(ratioRow).toHaveCount(1);
    await expect(ratioRow).toContainText("1.34배");

    await openSettingsFromLegend(page, ratioRow.locator("[data-indicator-edit]"));
    await expect(detailRegion(page, "호가비 설정").getByRole("group", { name: "굵기" }).getByRole("button", { name: "3", exact: true })).toHaveAttribute("aria-pressed", "true");
  });
});
