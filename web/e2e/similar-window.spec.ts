import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternMatchItem } from "../src/api/generated/PatternMatchItem";
import type { PatternSimilarRequest } from "../src/api/generated/PatternSimilarRequest";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import { DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";
import { ALL_DENSITIES, applyDensity, tokenColor } from "./window-probes";

function setSamsungChart(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined", period: "D" }),
  });
}

test.use({ clockStart: "20261109100000" });

const SAMPLE_BARS: PatternBar[] = [
  { date: "2026-11-02", open: 59000, high: 59800, low: 58700, close: 59500, volume: 1200000, ma5: 59100, ma20: 57500, ma60: 55000, atr20: 1100, vma20: 1000000 },
  { date: "2026-11-03", open: 59500, high: 60400, low: 59300, close: 60200, volume: 1350000, ma5: 59400, ma20: 57700, ma60: 55200, atr20: 1100, vma20: 1020000 },
  { date: "2026-11-04", open: 60100, high: 61000, low: 59900, close: 60800, volume: 1400000, ma5: 59800, ma20: 58000, ma60: 55400, atr20: 1100, vma20: 1050000 },
  { date: "2026-11-05", open: 60800, high: 61500, low: 60500, close: 61200, volume: 1500000, ma5: 60200, ma20: 58300, ma60: 55600, atr20: 1100, vma20: 1080000 },
  { date: "2026-11-06", open: 61200, high: 61400, low: 60700, close: 60900, volume: 950000, ma5: 60500, ma20: 58600, ma60: 55800, atr20: 1100, vma20: 1090000 },
];

const MATCHES: PatternMatchItem[] = [
  {
    code: "000660",
    name: "SK하이닉스",
    start: "2024-07-22",
    end: "2024-07-26",
    score: 88.2,
    components: { body: 91, tail: 85, gap: 82, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: SAMPLE_BARS,
    coreStartIndex: 0,
  },
  {
    code: "035420",
    name: "NAVER",
    start: "2026-08-18",
    end: "2026-08-24",
    score: 79.4,
    components: { body: 80, tail: 84, gap: 75, maPosition: null, volume: null },
    dtwShift: 1,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: SAMPLE_BARS,
    coreStartIndex: 0,
  },
];

function makeSimilarResponse(matches: PatternMatchItem[], elapsedMs = 4): PatternSimilarResponse {
  return {
    generation: 12,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 5,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: [
        { body: 0.45, upperTail: 0.27, lowerTail: 0.27, gap: 0, volRatio: 0.2, ma5Dist: 0.36, ma20Dist: 1.8, dir: "up" },
        { body: 0.64, upperTail: 0.18, lowerTail: 0.18, gap: 0, volRatio: 0.3, ma5Dist: 0.72, ma20Dist: 2.2, dir: "up" },
        { body: 0.64, upperTail: 0.18, lowerTail: 0.18, gap: -0.09, volRatio: 0.35, ma5Dist: 0.9, ma20Dist: 2.5, dir: "up" },
        { body: 0.36, upperTail: 0.27, lowerTail: 0.27, gap: 0, volRatio: 0.4, ma5Dist: 0.9, ma20Dist: 2.6, dir: "up" },
        { body: -0.27, upperTail: 0.18, lowerTail: 0.18, gap: 0, volRatio: -0.2, ma5Dist: 0.36, ma20Dist: 2.1, dir: "down" },
      ],
      bars: SAMPLE_BARS,
      coreStartIndex: 0,
    },
    scanned: { total: 22224, passedFrame: 420, aboveMinScore: matches.length },
    matches,
    elapsedMs,
    cached: false,
  };
}

async function openSimilarWindow(page: Page) {
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^유사 패턴/ }).click();
  await expect(page.getByTestId("similar-window")).toBeVisible();
}

test("유사 패턴 창을 열고 최근 5봉으로 검색해 기준 카드·사례 목록을 확인하고 행을 눌러도 펼침 없이 차트만 이동한다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const seen: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (req) => {
    const body = req.postDataJSON() as PatternSimilarRequest;
    seen.push(body);
    return { body: makeSimilarResponse(MATCHES) };
  });

  await page.goto("/");
  await openSimilarWindow(page);

  await expect(page.getByTestId("similar-empty")).toBeVisible();
  const emptyFind = page.getByTestId("similar-empty-recent-5");
  await expect(emptyFind).toHaveCSS("height", "24px");
  await expect(emptyFind).toHaveCSS("background-color", await tokenColor(page, "--accent"));
  await page.getByTestId("similar-window").focus();
  await page.keyboard.press("Shift+Slash");
  const emptyHelp = page.getByTestId("similar-shortcut-help");
  await expect(emptyHelp).toBeVisible();
  const library = (await page.getByTestId("similar-library-trigger").boundingBox())!;
  await expect.poll(async () => Math.abs((await emptyHelp.boundingBox())!.y - library.y - library.height)).toBeLessThan(24);
  await page.keyboard.press("Escape");
  await expect(emptyHelp).toHaveCount(0);
  await emptyFind.click();

  await expect(page.getByTestId("similar-ref-card")).toBeVisible();
  await expect(page.getByTestId("similar-ref-card")).toContainText("삼성전자");
  await expect(page.getByTestId("similar-ref-card")).toContainText("5봉 · 정배열");
  await expect(page.getByTestId("similar-ref-card")).not.toContainText("005930");
  await expect(page.getByTestId("similar-ref-summary")).toHaveAttribute("title", /→.*정배열 5>20>60 · 20선 ↗/);
  await expect(page.getByTestId("similar-result-count")).toHaveText("2건");
  await expect(page.getByTestId("similar-footer-pos")).toHaveCount(0);
  await expect(page.getByTestId("similar-window")).not.toContainText("차트에서 구간 고르기");

  const rows = page.getByTestId("similar-match-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("SK하이닉스");
  await expect(rows.nth(0)).toContainText("88");

  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("similar-row-expand")).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("similar-row-expand")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("similar-row-expand")).toHaveCount(0);
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");

  await rows.nth(1).getByTestId("similar-row-star").click();
  await expect(page.getByTestId("similar-starred-filter")).toContainText("1");

  await page.getByTestId("similar-sort-recent").click();
  await expect(rows.nth(0)).toContainText("NAVER");
  await expect(rows.nth(0)).toHaveAttribute("aria-selected", "true");

  expect(seen.length).toBe(1);
  expect(seen[0]?.ref.kind).toBe("bars");
});

test("사례 날짜는 시작일만 24.07.22처럼 두 자리 연도로 보인다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES) }));
  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);
  const dates = await page.getByTestId("similar-match-row").locator(".sim-row-date").allTextContents();
  expect(dates.length).toBe(2);
  for (const date of dates) expect(date, JSON.stringify(dates)).toMatch(/^\d{2}\.\d{2}\.\d{2}$/);
});

test("정렬 고르기의 고른 항목은 글자색 본문색·굵기 600이고 안 고른 항목은 보조색이며 기준 카드 미니 차트 띠는 단색 면이다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES) }));
  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);

  const look = await page.getByTestId("similar-window").evaluate((root) => {
    const resolve = (token: string, property: "color" | "backgroundColor") => {
      const probe = document.createElement("span");
      probe.style[property] = `var(${token})`;
      root.appendChild(probe);
      const value = getComputedStyle(probe)[property];
      probe.remove();
      return value;
    };
    const selected = root.querySelector('[data-testid="similar-sort-score"]') as HTMLElement;
    const other = root.querySelector('[data-testid="similar-sort-recent"]') as HTMLElement;
    const band = root.querySelector('[data-testid="similar-ref-card"] svg > rect') as SVGRectElement;
    return {
      selectedPressed: selected.getAttribute("aria-pressed"),
      selectedColor: getComputedStyle(selected).color,
      selectedWeight: getComputedStyle(selected).fontWeight,
      otherColor: getComputedStyle(other).color,
      otherWeight: getComputedStyle(other).fontWeight,
      text: resolve("--text", "color"),
      text2: resolve("--text-2", "color"),
      bandFill: getComputedStyle(band).fill,
      hover: resolve("--hover", "backgroundColor"),
    };
  });
  const note = JSON.stringify(look);
  expect(look.selectedPressed, note).toBe("true");
  expect(look.selectedColor, note).toBe(look.text);
  expect(look.selectedWeight, note).toBe("600");
  expect(look.otherColor, note).toBe(look.text2);
  expect(look.bandFill, note).toBe(look.hover);
});

test("전면 토글·상세 필터 변경과 결과 0건 완화 단추가 즉시 재검색을 실행한다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  const seen: PatternSimilarRequest[] = [];
  scenario.on("/api/patterns/similar", (req) => {
    const body = req.postDataJSON() as PatternSimilarRequest;
    seen.push(body);
    if (body.filters?.vol === "spike" && body.filters?.dir === "all") {
      return { body: makeSimilarResponse([]) };
    }
    return { body: makeSimilarResponse(MATCHES) };
  });

  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);

  await page.getByTestId("similar-toggle-dtw").click();
  await expect.poll(() => seen.length).toBe(2);
  expect(seen[1]?.filters?.dtw).toBe(true);

  const listTop = async () => (await page.getByTestId("similar-match-list").boundingBox())!.y;
  const topBeforeOpen = await listTop();
  await page.getByTestId("similar-detail-toggle").click();
  await expect(page.getByTestId("similar-detail-panel")).toBeVisible();
  expect(await listTop()).toBe(topBeforeOpen);
  await page.getByTestId("similar-vol-spike").click();

  await expect(page.getByTestId("similar-detail-badge")).toHaveText("1");
  await expect(page.getByTestId("similar-zero-results")).toBeVisible();
  await expect(page.getByTestId("similar-relax-dir-most")).toBeVisible();

  await page.getByTestId("similar-relax-dir-most").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);
  await expect(page.getByTestId("similar-detail-badge")).toHaveText("2");
  expect(seen.at(-1)?.filters?.dir).toBe("most");
});


test("점수는 숫자만, 특징은 가장 닮은 요인 하나이고 비교 규모는 풍선말이며 단축키는 단추로 연 공용 틀 popover에 나온다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES, 7) }));
  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  const win = page.getByTestId("similar-window");
  const rows = page.getByTestId("similar-match-row");
  await expect(rows).toHaveCount(2);

  await expect(win.locator("svg circle")).toHaveCount(0);
  await expect(win.locator(".sim-pill")).toHaveCount(0);
  await expect(rows.nth(0).locator(".sim-score")).toHaveText("88");
  await expect(rows.nth(0).locator(".sim-score")).not.toHaveAttribute("data-strong", "");
  await expect(win.locator(".sim-score-bar")).toHaveCount(0);
  await expect(rows.nth(0).locator(".sim-row-reason")).toHaveText("마지막 봉까지 같음");
  const frameLine = page.getByTestId("similar-ref-summary");
  await expect(frameLine).toHaveCount(1);
  const lineHeights = await frameLine.evaluate((el) => ({ box: el.getBoundingClientRect().height, line: parseFloat(getComputedStyle(el).lineHeight) }));
  expect(lineHeights.box).toBeLessThanOrEqual(lineHeights.line + 1);

  await expect(page.getByTestId("similar-result-count")).toHaveAttribute("title", "22,224곳 중 420곳 비교 · 7ms");

  await expect(page.getByTestId("similar-shortcut-help")).toHaveCount(0);
  await page.getByTestId("similar-help-btn").click();
  const help = page.getByTestId("similar-shortcut-help");
  await expect(help).toBeVisible();
  await expect(help.locator(".pop-frame")).toHaveCount(1);
  await expect(help).toContainText("S / L / R");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);

  await page.keyboard.press("Shift+Slash");
  await expect(page.getByTestId("similar-shortcut-help")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByTestId("similar-save-btn").click();
  await expect(page.getByTestId("similar-save-modal").locator(".pop-frame")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("similar-save-modal")).toHaveCount(0);

  await page.getByTestId("similar-library-trigger").click();
  await expect(page.getByTestId("similar-library-popover").locator(".pop-frame")).toHaveCount(1);
});

test("최소 폭에서 모든 목록 밀도마다 도구 줄·기준 카드·사례 줄의 단추와 글자가 겹치거나 창 밖으로 잘리지 않는다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES) }));
  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);
  await page.getByTestId("similar-window").evaluate((el) => {
    const host = el.closest<HTMLElement>("[data-window-kind]") ?? el;
    host.style.width = "300px";
  });
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    const clash = await page.getByTestId("similar-window").evaluate((win) => {
      const rectOf = (el: Element) => el.getBoundingClientRect();
      const shown = (els: Element[]) => els.filter((el) => rectOf(el).width > 0 && getComputedStyle(el).visibility !== "hidden");
      const groups: Record<string, Element[]> = {
        toolbar: shown([...win.querySelectorAll(".sim-toolbar button, .sim-toolbar-hint")]),
        filters: shown([...win.querySelectorAll(".sim-toggles button")]),
        row: shown([...win.querySelectorAll('[data-testid="similar-match-row"]:first-child .sim-row-thumb, [data-testid="similar-match-row"]:first-child .sim-row-info, [data-testid="similar-match-row"]:first-child .sim-score, [data-testid="similar-match-row"]:first-child .sim-star-btn')]),
      };
      const winBox = rectOf(win);
      const report: Record<string, string[]> = {};
      for (const [name, els] of Object.entries(groups)) {
        const found: string[] = [];
        for (let i = 0; i < els.length; i++) {
          const a = rectOf(els[i]!);
          if (a.left < winBox.left - 0.5 || a.right > winBox.right + 0.5) found.push(`밖:${els[i]!.className}`);
          for (let j = i + 1; j < els.length; j++) {
            const b = rectOf(els[j]!);
            if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) found.push(`${els[i]!.className}|${els[j]!.className}`);
          }
        }
        report[name] = found;
      }
      return report;
    });
    expect(clash, density).toEqual({ toolbar: [], filters: [], row: [] });
  }
});

test("패턴 저장과 단축키 popover는 공용 틀·--overlay 바탕·안쪽 여백 0으로 단추 아래에 열리고 Tab이 안에서만 돌며 Esc로 닫으면 단추로 돌아간다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES, 7) }));
  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  await expect(page.getByTestId("similar-match-row")).toHaveCount(2);

  for (const entry of [
    { id: "similar-save-modal", trigger: "similar-save-btn" },
    { id: "similar-shortcut-help", trigger: "similar-help-btn" },
  ]) {
    const trigger = page.getByTestId(entry.trigger);
    await trigger.click();
    const pop = page.getByTestId(entry.id);
    await expect(pop).toBeVisible();
    const look = await pop.evaluate((root, triggerId) => {
      const probe = document.createElement("div");
      probe.style.background = "var(--overlay)";
      document.body.append(probe);
      const overlay = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const style = getComputedStyle(root);
      const frame = [...root.children].find((child) => child.classList.contains("pop-frame"));
      const head = frame?.querySelector(":scope > .pop-frame-head");
      const body = frame?.querySelector(":scope > .pop-frame-body");
      const side = (el: Element | null | undefined) => (el ? [getComputedStyle(el).paddingLeft, getComputedStyle(el).paddingRight] : []);
      const trigger = document.querySelector(`[data-testid=${triggerId}]`)!.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      return {
        framed: frame !== undefined,
        rootPadding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        background: style.backgroundColor === overlay,
        head: side(head),
        body: side(body),
        nearTrigger: Math.abs(box.top - trigger.bottom) < 24 || Math.abs(box.bottom - trigger.top) < 24,
      };
    }, entry.trigger);
    const note = JSON.stringify(look);
    expect(look.framed, note).toBe(true);
    expect(look.rootPadding, note).toEqual(["0px", "0px", "0px", "0px"]);
    expect(look.background, note).toBe(true);
    expect(look.head, note).toEqual(["12px", "12px"]);
    expect(look.body, note).toEqual(["12px", "12px"]);
    expect(look.nearTrigger, note).toBe(true);
    for (let step = 0; step < 14; step += 1) {
      await page.keyboard.press("Tab");
      expect(await pop.evaluate((root) => root.contains(document.activeElement)), `Tab ${step + 1}번째 ${entry.id}`).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
});

test("행에 마우스를 올리면 요인 점수 툴팁이 뜨고 기준 카드와 함께 화면을 남긴다", async ({ page, scenario }) => {
  setSamsungChart(scenario);
  scenario.on("/api/patterns/similar", () => ({ body: makeSimilarResponse(MATCHES, 7) }));
  await page.goto("/");
  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  const rows = page.getByTestId("similar-match-row");
  await expect(rows).toHaveCount(2);

  await rows.nth(0).hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("SK하이닉스 · 2024.07.22–07.26");
  await expect(tip).toContainText("몸통91");
  await expect(tip).toContainText("꼬리85");
  await expect(tip).toContainText("갭82");
  await expect(tip).toContainText("이평 위치—");
  await expect(tip).toContainText("거래량—");
  await expect(tip).toContainText("✓ 정배열");
  await expect(tip).toContainText("✓ 봉 방향 모두 같음");
  await expect(page.getByTestId("similar-row-expand")).toHaveCount(0);

  const directory = resolve("../target/similar-window-ux");
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: resolve(directory, "row-tooltip.png"), animations: "disabled", caret: "hide" });
  await page.getByTestId("similar-ref-card").screenshot({ path: resolve(directory, "ref-card.png"), animations: "disabled", caret: "hide" });
});
