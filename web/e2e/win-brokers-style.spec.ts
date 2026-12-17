import type { Locator, Page } from "@playwright/test";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import { ALL_DENSITIES, applyDensity, sizeWindow } from "./window-probes";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TODAY = "20261109";
const MIN_WIDTH = 480;
const WIDE_WIDTH = 742;
const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
test.use({ viewport: { width: 1440, height: 900 }, clockStart: "20261109093230" });

const BUYERS = ["키움증권", "JP모간", "미래에셋", "한국투자"];
const SELLERS = ["신한투자", "대신증권", "KB증권", "메리츠"];
const entry = (code: string, name: string, qty: number) => ({ code, name, qty, qtyChange: 0 });

const SNAPSHOTS: readonly FeedBrokers[] = Array.from({ length: 12 }, (_, step) => ({
  t: at(`09:${String(step * 2).padStart(2, "0")}:00`),
  buys: BUYERS.map((name, i) => entry(`1${i}`, name, (BUYERS.length - i) * 100 * (step + 1) + step * 7)),
  sells: SELLERS.map((name, i) => entry(`2${i}`, name, (SELLERS.length - i) * 90 * (step + 1) + step * 3)),
}));

const brokerDay = (patch: Partial<BrokerDay>): BrokerDay => ({
  symbol: "005930",
  date: TODAY,
  source: "flow",
  snapshots: [...SNAPSHOTS],
  gaps: [],
  live: true,
  cursor: "f:1:12",
  reset: true,
  ...patch,
});

const window_ = (page: Page) => page.getByTestId("brokers-window");

async function openBrokers(page: Page, scenario: Scenario) {
  scenario.on((url) => url.pathname === "/api/symbols/005930/brokers", (request) => {
    const after = new URL(request.url()).searchParams.get("after");
    return { body: brokerDay(after === null ? {} : { snapshots: [], reset: false }) };
  });
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", {
    body: { symbol: "005930", venue: "combined", period: "1m", bars: [], current: null, nextBefore: null, seq: null } satisfies BarsPage,
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "brokers", link: "a", kind: "brokers" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(window_(page).getByTestId("broker-card")).toHaveCount(8);
}

const pickView = (win: Locator, label: "입체" | "거래원" | "기본" | "이동") =>
  win.getByRole("group", { name: "보기" }).getByRole("button", { name: label, exact: true }).click();

const rowProblems = (win: Locator) =>
  win.evaluate((root) => {
    const problems: string[] = [];
    const rootRect = root.getBoundingClientRect();
    const rows = [...root.querySelectorAll<HTMLElement>(".win-toolbar, .win-summary")].filter((row) => row.getBoundingClientRect().height > 0);
    for (const row of rows) {
      const name = row.className;
      if (row.scrollWidth > row.clientWidth + 1) problems.push(`${name} 가로로 잘림 ${row.scrollWidth}/${row.clientWidth}`);
      const items = [...row.querySelectorAll<HTMLElement>(":scope > :not(.win-toolbar-trailing), :scope > .win-toolbar-trailing > *")].filter((item) => item.getBoundingClientRect().width > 0);
      items.forEach((item, index) => {
        const rect = item.getBoundingClientRect();
        if (rect.left < rootRect.left - 1 || rect.right > rootRect.right + 1) problems.push(`${name} 창 밖 ${item.className}`);
        for (const other of items.slice(index + 1)) {
          const o = other.getBoundingClientRect();
          if (Math.min(rect.right, o.right) - Math.max(rect.left, o.left) > 1 && Math.min(rect.bottom, o.bottom) - Math.max(rect.top, o.top) > 1) {
            problems.push(`${name} 겹침 ${item.className} / ${other.className}`);
          }
        }
      });
      for (const el of row.querySelectorAll<HTMLElement>(".win-figure-value, .win-text-btn, .ui-seg-item, .win-tag")) {
        if (el.scrollWidth > el.clientWidth + 1) problems.push(`${name} 글자 잘림 ${el.className} ${el.textContent}`);
      }
    }
    return problems;
  });

const minus = (text: string) => Number(text.replace("−", "-").replace(/,/g, "").replace("+", ""));

test("입체 보기는 카드 사이 회색 줄과 빈 칸 회색 면이 없고 순위는 작은 숫자, 외국계는 이름표로 보인다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);

  const look = await win.evaluate((root) => {
    const grid = root.querySelector<HTMLElement>(".br-cards")!;
    const cards = [...root.querySelectorAll<HTMLElement>('[data-testid="broker-card"]')];
    const first = cards[0]!.getBoundingClientRect();
    const second = cards[1]!.getBoundingClientRect();
    const eighth = cards[7]!.getBoundingClientRect();
    const gapPoint = document.elementFromPoint((first.right + second.left) / 2, first.top + first.height / 2);
    const emptyPoint = document.elementFromPoint(eighth.right + (second.left - first.right) + first.width / 2, eighth.top + 8);
    const css = (el: Element | null) => (el === null ? null : getComputedStyle(el));
    return {
      gridHit: `${grid.tagName}.${grid.className}`,
      gridBackground: css(grid)!.backgroundColor,
      gridBorderBottom: css(grid)!.borderBottomWidth,
      gapIsGrid: gapPoint === grid,
      emptyIsGrid: emptyPoint === grid,
      emptyHit: emptyPoint === null ? null : `${emptyPoint.tagName}.${emptyPoint.className}`,
      cardBackground: css(cards[0]!)!.backgroundColor,
      cardRadius: css(cards[0]!)!.borderTopLeftRadius,
      gap: second.left - first.right,
      ranks: [...root.querySelectorAll<HTMLElement>('[data-testid="broker-rank"]')].map((el) => ({ text: el.textContent, size: getComputedStyle(el).fontSize, background: getComputedStyle(el).backgroundColor, border: getComputedStyle(el).borderTopWidth })),
      tags: cards.map((card) => card.querySelector(".win-tag")?.textContent ?? null),
      names: cards.map((card) => card.dataset.broker),
      loneForeignMark: [...root.querySelectorAll("*")].some((el) => el.children.length === 0 && el.textContent === "외"),
    };
  });
  expect(look.gridBackground).toBe("rgba(0, 0, 0, 0)");
  expect(look.gridBorderBottom).toBe("0px");
  expect(look.gapIsGrid).toBe(true);
  expect(look.emptyHit, "빈 칸 위치에 놓인 요소").toBe(look.gridHit);
  expect(look.cardBackground).not.toBe("rgba(0, 0, 0, 0)");
  expect(look.cardRadius).toBe("6px");
  expect(look.gap).toBeGreaterThanOrEqual(8);
  expect(look.ranks.map((rank) => rank.text)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
  for (const rank of look.ranks) expect(rank).toMatchObject({ size: "11px", background: "rgba(0, 0, 0, 0)", border: "0px" });
  expect(look.tags.filter((tag) => tag !== null)).toEqual(["외국계"]);
  expect(look.tags[look.names.indexOf("JP모간")]).toBe("외국계");
  expect(look.loneForeignMark).toBe(false);
});

test("입체 보기 아래 줄은 상위 순매수와 외국계 합계를 카드 값과 같게 보인다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);

  const cards = await win.getByTestId("broker-card").evaluateAll((nodes) =>
    nodes.map((node) => ({ name: (node as HTMLElement).dataset.broker!, value: node.querySelector('[data-testid="broker-cumulative"]')!.textContent! })),
  );
  const total = cards.reduce((sum, card) => sum + minus(card.value), 0);
  const foreign = cards.filter((card) => card.name === "JP모간").reduce((sum, card) => sum + minus(card.value), 0);
  const topNet = win.getByTestId("broker-top-net");
  const foreignNet = win.getByTestId("broker-foreign-net");
  await expect(topNet).toContainText("상위 10 순매수");
  await expect(foreignNet).toContainText("외국계 합계");
  expect(minus((await topNet.locator(".win-figure-value").innerText()).trim())).toBe(total);
  expect(minus((await foreignNet.locator(".win-figure-value").innerText()).trim())).toBe(foreign);
  const footer = await win.locator(".br-foot").boundingBox();
  const bar = await win.locator(".br-bar").boundingBox();
  expect(footer!.height).toBe(28);
  expect(bar!.height).toBe(32);
});

test("입체 보기 카드는 평균 라벨이 값 앞에 오고 시작 시각은 차트 아래 왼쪽, 최대 규모는 오른쪽이며 외국계 합계는 아래 줄 오른쪽 끝에 있다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await expect(win.locator(".br-scale")).toHaveCount(0);
  const look = await win.evaluate((root) => {
    const box = root.getBoundingClientRect();
    const cards = [...root.querySelectorAll("[data-testid=broker-card]")].map((card) => {
      const bars = card.querySelector("[data-testid=broker-bars]")!.getBoundingClientRect();
      const start = card.querySelector("[data-testid=broker-time-axis]")!.getBoundingClientRect();
      const peak = card.querySelector("[data-testid=broker-bar-scale]")!;
      const peakBox = peak.getBoundingClientRect();
      const avg = card.querySelector(".br-both-avg")!;
      return {
        startLeft: start.left - bars.left,
        peakRight: bars.right - peakBox.right,
        peakBelow: peakBox.top >= bars.bottom - 1,
        peakText: peak.textContent,
        avgLabel: avg.firstElementChild!.textContent,
        avgOrder: avg.children.length === 2 && avg.firstElementChild!.matches(".br-both-avg-label") && avg.lastElementChild!.matches("[data-testid=broker-est-price]"),
      };
    });
    const foot = root.querySelector(".br-foot")!.getBoundingClientRect();
    const top = root.querySelector("[data-testid=broker-top-net]")!.getBoundingClientRect();
    const foreign = root.querySelector("[data-testid=broker-foreign-net]")!.getBoundingClientRect();
    return { cards, topLeft: top.left - box.left, foreignRight: box.right - foreign.right, foreignAfterTop: foreign.left > top.right, footRight: box.right - foot.right };
  });
  const note = JSON.stringify(look);
  expect(look.cards.length, note).toBeGreaterThan(0);
  for (const card of look.cards) {
    expect(card.startLeft, note).toBeCloseTo(0, 0);
    expect(card.peakRight, note).toBeCloseTo(0, 0);
    expect(card.peakBelow, note).toBe(true);
    expect(card.peakText, note).toMatch(/^최대 [\d,]+$/);
    expect(card.avgLabel, note).toBe("평균");
    expect(card.avgOrder, note).toBe(true);
  }
  expect(look.topLeft, note).toBe(12);
  expect(look.foreignRight - look.footRight, note).toBe(12);
  expect(look.foreignAfterTop, note).toBe(true);
});

test("네 보기의 도구 줄·요약 줄은 최소 폭과 모든 밀도에서 겹치거나 잘리지 않고 높이가 같다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, MIN_WIDTH, 420);

  for (const view of ["입체", "거래원", "기본", "이동"] as const) {
    await pickView(win, view);
    await expect(win.locator(view === "입체" ? ".br-cards" : view === "거래원" ? ".br-list" : view === "기본" ? ".br-tbl" : ".br-tr")).toBeVisible();
    for (const density of ALL_DENSITIES) {
      await applyDensity(page, density);
      expect(await rowProblems(win), `${view} ${density} ${MIN_WIDTH}px`).toEqual([]);
      const heights = await win.evaluate((root) => ({
        toolbars: [...root.querySelectorAll<HTMLElement>(".win-toolbar")].map((row) => row.getBoundingClientRect().height),
        summaries: [...root.querySelectorAll<HTMLElement>(".win-summary")].map((row) => row.getBoundingClientRect().height),
        leftPad: [...root.querySelectorAll<HTMLElement>(".win-toolbar, .win-summary")].map((row) => parseFloat(getComputedStyle(row).paddingLeft)),
      }));
      for (const height of heights.toolbars) expect(height, `${view} ${density} 도구 줄`).toBe(32);
      for (const height of heights.summaries) expect(height, `${view} ${density} 요약 줄`).toBe(28);
      for (const pad of heights.leftPad) expect(pad, `${view} ${density} 줄마다 왼쪽 여백이 같다`).toBe(heights.leftPad[0]);
      if (density === "compact") expect(heights.leftPad[0]).toBe(12);
    }
  }
});

test("거래원 보기는 열 이름 줄이 있고 구분선 없이 외국계 이름표와 합계를 보인다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await pickView(win, "거래원");

  await expect(win.locator(".br-list-head")).toHaveText(/거래원.*순매수 흐름.*순매수/);
  expect((await win.locator(".br-list-head").boundingBox())!.height).toBe(22);
  const divider = win.getByTestId("broker-sell-divider");
  await expect(divider).toHaveCount(1);
  expect(await divider.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  await expect(win.getByTestId("broker-row").filter({ hasText: "JP모간" }).locator(".win-tag")).toHaveText("외국계");
  await expect(win.getByTestId("broker-foreign-sum")).not.toHaveText("-");
  await expect(win.locator(".br-foot")).toContainText("외국계 합계");
});

test("기본 보기는 가운데 세로줄 없이 양쪽 표 사이를 간격으로 나누고 아래 줄에 상위 순매수와 외국계 합계를 보인다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await pickView(win, "기본");

  const borders = await win.locator(".br-tbl-row").first().evaluate((row) => [...row.children].map((cell) => getComputedStyle(cell).borderRightWidth));
  expect(borders.every((width) => width === "0px")).toBe(true);
  const gutter = await win.locator(".br-tbl-row").first().evaluate((row) => {
    const cells = [...row.children].map((cell) => cell.getBoundingClientRect());
    return cells[3]!.left - cells[2]!.right;
  });
  expect(gutter).toBeGreaterThanOrEqual(12);
  await expect(win.locator(".br-foot")).toContainText("상위 5 순매수");
  await expect(win.locator(".br-foot")).toContainText("외국계 합계");
  await expect(win.getByTestId("broker-table-foreign")).toContainText(/[+−]\d/);
});

test("이동 보기는 매도 파랑·매수 빨강 두 색뿐이고 범례 없이 피크·확인 비율이 남는다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await pickView(win, "이동");

  await expect(win.getByTestId("broker-transfer-legend")).toHaveCount(0);
  await expect(win.getByTestId("broker-transfer-preset-peak")).toHaveText("피크");
  await expect(win.getByTestId("broker-transfer-kpi")).toContainText(/확인\d+%/);
  const fills = await win.getByTestId("broker-transfer-node").evaluateAll((nodes) =>
    nodes
      .filter((node) => !(node.getAttribute("data-name") ?? "").startsWith("기타"))
      .map((node) => [node.getAttribute("data-side"), node.querySelector("rect")!.getAttribute("fill")]),
  );
  expect(fills.length).toBeGreaterThan(0);
  for (const [side, fill] of fills) expect(fill).toBe(side === "src" ? "var(--down)" : "var(--up)");
  const buttonKinds = await win.locator(".br-tr-bar").evaluate((bar) => [...bar.querySelectorAll("button")].map((button) => button.className.includes("win-text-btn") || button.className.includes("ui-seg-item")));
  expect(buttonKinds.every(Boolean)).toBe(true);
});

test("기본 보기는 열 이름 줄·표 줄·합계 줄의 첫 글자가 창 안쪽 왼쪽에서 같은 12px에 놓인다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await pickView(win, "기본");
  const look = await win.evaluate((root) => {
    const left = root.getBoundingClientRect().left;
    const glyphLeft = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return Math.round((range.getBoundingClientRect().left - left) * 10) / 10;
    };
    return {
      head: glyphLeft(root.querySelector(".br-tbl-head > :first-child")!),
      rows: [...root.querySelectorAll(".br-tbl-row .br-tbl-label")].filter((_, index) => index % 2 === 0).map(glyphLeft),
      totals: glyphLeft(root.querySelector(".br-tbl-totals > :first-child")!),
    };
  });
  const note = JSON.stringify(look);
  expect(look.head, note).toBe(12);
  expect(look.rows.length, note).toBeGreaterThan(0);
  expect(look.rows.every((x) => x === 12), note).toBe(true);
  expect(look.totals, note).toBe(12);
});

for (const view of ["거래원", "기본"] as const) {
  test(`${view} 보기의 외국계 합계는 입체 보기처럼 아래 줄 오른쪽 끝(안쪽 여백 12px)에 놓인다`, async ({ page, scenario }) => {
    await openBrokers(page, scenario);
    const win = window_(page);
    await sizeWindow(win, WIDE_WIDTH, 560);
    await pickView(win, view);
    const look = await win.evaluate((root) => {
      const box = root.getBoundingClientRect();
      const foreign = [...root.querySelectorAll(".br-foot .win-figure")].find((figure) => figure.textContent?.startsWith("외국계 합계"))!;
      const rect = foreign.getBoundingClientRect();
      const first = root.querySelector(".br-foot > :first-child")!.getBoundingClientRect();
      return { right: box.right - rect.right, left: first.left - box.left, siblings: root.querySelectorAll(".br-foot > *").length };
    });
    expect(look.right, JSON.stringify(look)).toBe(12);
    expect(look.left, JSON.stringify(look)).toBe(12);
    expect(look.siblings, JSON.stringify(look)).toBeGreaterThanOrEqual(2);
  });
}

test("이동 보기의 띠는 매도색 한 가지의 옅은 면이고 시간 범위는 plain Segmented 하나로 묶인다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await pickView(win, "이동");
  await expect(win.getByTestId("broker-transfer-link").first()).toBeVisible();
  const look = await win.evaluate((root) => {
    const colorOf = (token: string) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${token})`;
      root.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const links = [...root.querySelectorAll("[data-testid=broker-transfer-link]")].map((link) => {
      const style = getComputedStyle(link);
      const other = (link.getAttribute("data-src") ?? "").startsWith("기타") || (link.getAttribute("data-dst") ?? "").startsWith("기타");
      return { other, fill: style.fill, opacity: Number(style.fillOpacity), dash: style.strokeDasharray, stroke: style.stroke };
    });
    const range = root.querySelector(".br-tr-bar [aria-label='시간 범위']")!;
    const names = [...root.querySelectorAll("[data-testid=broker-transfer-node] text")].map((text) => getComputedStyle(text).fontWeight);
    const head = [...root.querySelectorAll("[data-testid=broker-transfer-sankey] > text")].map((text) => text.textContent);
    return {
      down: colorOf("--down"),
      neutral: colorOf("--text-3"),
      links,
      gradients: root.querySelectorAll("linearGradient").length,
      segmentedCount: root.querySelectorAll(".br-tr-bar .ui-seg").length,
      rangeVariant: range.getAttribute("data-variant"),
      rangeLabels: [...range.querySelectorAll("button")].map((button) => button.textContent),
      peakIsTextButton: root.querySelector("[data-testid=broker-transfer-preset-peak]")!.classList.contains("win-text-btn"),
      names,
      head,
    };
  });
  const note = JSON.stringify(look);
  expect(look.gradients, note).toBe(0);
  expect(look.links.length, note).toBeGreaterThan(0);
  for (const link of look.links) {
    expect(link.fill, note).toBe(link.other ? look.neutral : look.down);
    expect(link.opacity, note).toBeLessThanOrEqual(0.3);
    expect(link.dash, note).toBe("none");
    expect(link.stroke, note).toBe("none");
  }
  expect(look.segmentedCount, note).toBe(2);
  expect(look.rangeVariant, note).toBe("plain");
  expect(look.rangeLabels, note).toEqual(["전체", "60분", "30분", "10분"]);
  expect(look.peakIsTextButton, note).toBe(true);
  expect(look.head, note).toEqual(expect.arrayContaining(["공급 · 매도 증가", "흡수 · 매수 증가"]));
  expect(look.names.length, note).toBeGreaterThan(0);
  expect(look.names.every((weight) => weight === "400"), note).toBe(true);
});

test("이동 보기 아래 시간 조절 막대는 안쪽 여백 12px만큼 들어간 옅은 면이고 테두리가 없다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await pickView(win, "이동");
  const brush = win.getByTestId("broker-transfer-brush");
  await expect(brush).toBeVisible();
  const look = await win.evaluate((root) => {
    const box = root.getBoundingClientRect();
    const wrap = root.querySelector("[data-testid=broker-transfer-brush]")!;
    const rect = wrap.getBoundingClientRect();
    const style = getComputedStyle(wrap);
    const selection = getComputedStyle(root.querySelector(".br-tr-brush-sel")!);
    return {
      left: rect.left - box.left,
      right: box.right - rect.right,
      border: style.borderTopWidth,
      background: style.backgroundColor,
      selectionStroke: selection.stroke,
    };
  });
  const note = JSON.stringify(look);
  expect(look.left, note).toBe(12);
  expect(look.right, note).toBe(12);
  expect(look.border, note).toBe("0px");
  expect(look.background, note).not.toBe("rgba(0, 0, 0, 0)");
  expect(look.selectionStroke, note).toBe("none");
});

test("기본 보기는 두 쪽 모두 오른쪽 끝에서 왼쪽으로 자라는 막대와 600 굵기 열 제목·합계를 쓰고 기준 시각 줄이 없다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await pickView(win, "기본");
  await expect(win.locator(".br-tbl-row").first()).toBeVisible();
  const look = await win.evaluate((root) => {
    const colorOf = (token: string) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${token})`;
      root.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const bars = [...root.querySelectorAll(".br-tbl-qty")].flatMap((cell) => {
      const bar = cell.querySelector(".br-tbl-bar");
      if (bar === null) return [];
      return [{ side: cell.getAttribute("data-side"), gap: Math.round((cell.getBoundingClientRect().right - bar.getBoundingClientRect().right) * 10) / 10 }];
    });
    const totals = [...root.querySelectorAll(".br-tbl-totals > *")].map((cell) => {
      const style = getComputedStyle(cell);
      return { text: cell.textContent, weight: style.fontWeight, color: style.color, tone: cell.getAttribute("data-tone") };
    });
    return {
      bars,
      totals,
      heads: [...root.querySelectorAll(".br-tbl-side-sell, .br-tbl-side-buy")].map((cell) => getComputedStyle(cell).fontWeight),
      stamps: root.querySelectorAll("[data-testid=broker-table-stamp]").length,
      up: colorOf("--up"),
      down: colorOf("--down"),
      tagGaps: [...root.querySelectorAll(".br-tbl-name .win-tag")].map((tag) => Math.round((tag.getBoundingClientRect().left - tag.previousElementSibling!.getBoundingClientRect().right) * 10) / 10),
    };
  });
  const note = JSON.stringify(look);
  expect(look.bars.some((bar) => bar.side === "sell"), note).toBe(true);
  expect(look.bars.some((bar) => bar.side === "buy"), note).toBe(true);
  for (const bar of look.bars) expect(bar.gap, note).toBeLessThanOrEqual(0);
  expect(look.bars.every((bar) => bar.gap === look.bars[0]!.gap), note).toBe(true);
  expect(look.heads, note).toEqual(["600", "600"]);
  expect(look.totals.map((cell) => cell.text.replace(/[\d,]+/, "")), note).toEqual(["합계", "", "합계", ""]);
  expect([look.totals[1]!.weight, look.totals[3]!.weight], note).toEqual(["600", "600"]);
  expect([look.totals[1]!.color, look.totals[3]!.color], note).toEqual([look.down, look.up]);
  expect(look.stamps, note).toBe(0);
  expect(look.tagGaps.length, note).toBeGreaterThan(0);
  for (const gap of look.tagGaps) expect(gap, note).toBe(4);
});

test("거래원 보기는 줄마다 깔린 회색 기준선이 없고 외국계 표지와 이름 사이가 4px이다", async ({ page, scenario }) => {
  await openBrokers(page, scenario);
  const win = window_(page);
  await sizeWindow(win, WIDE_WIDTH, 560);
  await pickView(win, "거래원");
  await expect(win.getByTestId("broker-row").first()).toBeVisible();
  const look = await win.evaluate((root) => ({
    lines: root.querySelectorAll(".br-spark svg line").length,
    plots: root.querySelectorAll(".br-spark svg").length,
    tagGaps: [...root.querySelectorAll(".br-row-label .win-tag")].map((tag) => Math.round((tag.getBoundingClientRect().left - tag.previousElementSibling!.getBoundingClientRect().right) * 10) / 10),
  }));
  const note = JSON.stringify(look);
  expect(look.plots, note).toBeGreaterThan(0);
  expect(look.lines, note).toBe(0);
  expect(look.tagGaps.length, note).toBeGreaterThan(0);
  for (const gap of look.tagGaps) expect(gap, note).toBe(4);
});
