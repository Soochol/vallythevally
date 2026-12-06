import type { QuoteTotalPoint } from "../src/api/generated/QuoteTotalPoint";
import type { QuoteTotalsPage } from "../src/api/generated/QuoteTotalsPage";
import { formatEokAmount, formatVolume } from "../src/lib/format";
import { cell, DEFAULT_LAYOUT_ID, expect, test, withFirstChart } from "./harness";
import { openAdd } from "./indicator-ui";

const ASK_SHARES = 61_287;
const BID_SHARES = 110_859;
const ASK_WON = 12_300_000_000;
const BID_WON = 22_100_000_000;
const ASK_BAND_WON = 4_000_000_000;
const BID_BAND_WON = 6_000_000_000;
const SPAN_PPM = 5_000;

function samplePoint(t: number): QuoteTotalPoint {
  return {
    t,
    ask: ASK_SHARES,
    bid: BID_SHARES,
    askWon: ASK_WON,
    bidWon: BID_WON,
    askBandWon: ASK_BAND_WON,
    bidBandWon: BID_BAND_WON,
    askSpanPpm: SPAN_PPM,
    bidSpanPpm: SPAN_PPM,
  };
}

test("총잔량을 더하면 밀도가 기본으로 보이고 일봉에서는 사라진다", async ({ page, scenario }) => {
  const sample = scenario.market.page({ symbol: "005930", period: "5m", venue: "combined" });
  const bars = sample.current ? [...sample.bars, sample.current] : sample.bars;
  const askDensityText = `${formatEokAmount(ASK_BAND_WON / (SPAN_PPM / 10_000))}/1%`;
  const bidDensityText = `${formatEokAmount(BID_BAND_WON / (SPAN_PPM / 10_000))}/1%`;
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

  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "총잔량", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText("총잔량 밀도");
  await totalsRow.locator("[data-indicator-edit]").click();
  await expect(page.getByRole("complementary", { name: "차트 설정 패널" }).getByRole("region", { name: "총잔량 밀도 설정", exact: true })).toContainText("주식·ETF 분봉의 호가 자료입니다");
  await page.keyboard.press("Escape");
  await expect(totalsRow).toContainText(askDensityText);
  await expect(totalsRow).toContainText(bidDensityText);

  const periods = page.getByRole("toolbar").getByRole("group", { name: "봉 주기" });
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toHaveCount(0);
  expect(requested.filter((r) => r.period === "D")).toEqual([]);

  await periods.getByRole("button", { name: "분봉", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText(askDensityText);
  await expect(totalsRow).toContainText(bidDensityText);

  await page.getByRole("button", { name: "종목·지표·명령 찾기" }).click();
  const searchBox = page.getByRole("dialog").getByRole("combobox");
  await searchBox.fill("000660");
  await page.getByRole("dialog").getByRole("option").filter({ hasText: "000660" }).first().click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(totalsRow).toContainText("수집하지 않는 종목");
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

  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText(formatVolume(ASK_SHARES));
  await expect(totalsRow).toContainText(formatVolume(BID_SHARES));

  await totalsRow.locator("[data-indicator-edit]").click();
  const popover = page.getByRole("complementary", { name: "차트 설정 패널" }).getByRole("region", { name: "총잔량 설정", exact: true });
  await popover.getByRole("button", { name: "밀도(억 원/1%)", exact: true }).click();
  await expect(totalsRow).toContainText("총잔량 밀도");
  await expect(totalsRow).toContainText(`${formatEokAmount(ASK_BAND_WON / (SPAN_PPM / 10_000))}/1%`);
  await expect(totalsRow).toContainText(`${formatEokAmount(BID_BAND_WON / (SPAN_PPM / 10_000))}/1%`);

  await popover.getByRole("button", { name: "금액(억 원)", exact: true }).click();
  await expect(totalsRow).toContainText("총잔량 금액");
  await expect(totalsRow).toContainText(formatEokAmount(ASK_WON));
  await expect(totalsRow).toContainText(formatEokAmount(BID_WON));

  await popover.getByRole("button", { name: "소화 시간(분/1%)", exact: true }).click();
  await expect(totalsRow).toContainText("총잔량 소화 시간");
  await expect(totalsRow).toContainText("분/1%");
});

test("서버에 호가 자료 폴더가 없으면 수집 폴더 미설정 안내를 보인다", async ({ page, scenario }) => {
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = { available: false, venue: "combined", days: [{ date: to, state: "none" }], points: [] };
      return { body };
    },
  );

  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "총잔량", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.mouse.move(2, 2);

  const totalsRow = page.locator("[data-indicator-row]").filter({ hasText: "총잔량" });
  await expect(totalsRow).toHaveCount(1);
  await expect(totalsRow).toContainText("수집 폴더 미설정");
});

const UNIT_BUTTONS = ["잔량(주)", "금액(억 원)", "밀도(억 원/1%)", "소화 시간(분/1%)"] as const;

const THEME_CASES = [
  { style: "editorial", theme: "dark" },
  { style: "editorial", theme: "light" },
  { style: "bento", theme: "dark" },
  { style: "carbon", theme: "dark" },
  { style: "glass", theme: "dark" },
  { style: "forest", theme: "dark" },
] as const;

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
    if (buttons.length !== 4) issues.push(`단위 버튼 수가 4가 아님 (${buttons.length})`);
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
  expect(result.rows, `${context} 2행`).toBe(2);
  expect(result.cols, `${context} 2열`).toBe(2);
}

test("300px 우측 패널과 팝오버에서 총잔량 표시 단위 4모드가 모든 테마에서 겹침 없이 2×2 그리드로 보인다", async ({ page, scenario }) => {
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

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const totalsRow = page.locator("[data-indicator-row='qt']");
  await expect(totalsRow).toContainText("총잔량 밀도");

  await totalsRow.locator("[data-indicator-edit]").click();
  const rightPanel = page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
  await expect(rightPanel).toBeVisible();
  const detail = rightPanel.getByRole("region", { name: "총잔량 밀도 설정", exact: true });
  await expect(detail).toBeVisible();
  for (const { style, theme } of THEME_CASES) {
    await page.evaluate(({ s, t }) => {
      document.documentElement.dataset.style = s;
      document.documentElement.dataset.theme = t;
    }, { s: style, t: theme });
    await assertUnitGridNoOverlap(detail, `legend-panel ${style}-${theme}`);
  }
  await page.keyboard.press("Escape");
  await expect(rightPanel).toHaveCount(0);

  const gear = page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true });
  await gear.click();
  await expect(rightPanel).toBeVisible();
  const panelBox = await rightPanel.boundingBox();
  expect(Math.round(panelBox!.width)).toBe(300);

  await totalsRow.locator("[data-indicator-edit]").click();
  await expect(rightPanel.locator("[data-indicator-detail='quoteTotals']")).toBeVisible();
  for (const { style, theme } of THEME_CASES) {
    await page.evaluate(({ s, t }) => {
      document.documentElement.dataset.style = s;
      document.documentElement.dataset.theme = t;
    }, { s: style, t: theme });
    await assertUnitGridNoOverlap(rightPanel, `right-panel ${style}-${theme}`);
  }
});

test("좁은 차트 폭에서 총잔량 4모드 레전드 이름·값·단위가 겹치지 않고 우측 Y축을 침범하지 않는다", async ({ page, scenario }) => {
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
  const modeExpectations: readonly (readonly [unit: "shares" | "won" | "density" | "turnover", label: (typeof UNIT_BUTTONS)[number], expectedText: string])[] = [
    ["shares", "잔량(주)", formatVolume(ASK_SHARES)],
    ["won", "금액(억 원)", formatEokAmount(ASK_WON)],
    ["density", "밀도(억 원/1%)", "/1%"],
    ["turnover", "소화 시간(분/1%)", "분/1%"],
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
