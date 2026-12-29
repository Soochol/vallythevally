import { floatBarSettled } from "./fixtures/heatmap-view";
import type { Page } from "@playwright/test";
import type { HeatmapThemes } from "../src/api/generated/HeatmapThemes";
import { boardOf } from "../dev/fakeHeatmapBoard";
import { HEATMAP_NAMES, heatmapQuote, QUOTED_AT, type HeatmapTable } from "./fixtures/heatmap-data";
import { expect, pollSaved, test, type Scenario } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const tile = (page: Page, code: string) => main(page).locator(`.hm-tile[data-code="${code}"]`);

const THEME_NAMES = ["반도체", "2차전지", "자동차", "바이오", "금융지주", "인터넷", "조선", "방산"];
const STOCK_NAMES = [
  "삼성전자", "SK하이닉스", "한미반도체", "리노공업", "이오테크닉스", "DB하이텍", "주성엔지니어링", "원익IPS", "테크윙",
  "LG에너지솔루션", "삼성SDI", "포스코퓨처엠", "에코프로비엠", "엘앤에프", "솔브레인", "천보", "SK아이이테크놀로지", "대주전자재료",
  "현대차", "기아", "현대모비스", "HL만도", "한온시스템", "현대위아", "에스엘", "화신", "세종공업",
  "삼성바이오로직스", "셀트리온", "유한양행", "한미약품", "알테오젠", "HLB", "녹십자", "종근당", "대웅제약",
  "KB금융", "신한지주", "하나금융지주", "우리금융지주", "메리츠금융지주", "한국금융지주", "BNK금융지주", "JB금융지주", "DGB금융지주",
  "NAVER", "카카오", "크래프톤", "엔씨소프트", "넷마블", "펄어비스", "더존비즈온", "카카오뱅크", "카카오페이",
  "HD한국조선해양", "삼성중공업", "한화오션", "HD현대미포", "HD현대중공업", "한화엔진", "STX엔진", "케이조선", "대한조선",
  "한화에어로스페이스", "LIG넥스원", "한국항공우주", "현대로템", "풍산", "빅텍", "휴니드", "스페코", "퍼스텍",
];
const CODES = STOCK_NAMES.map((_, i) => String(100_001 + i));

function wideThemes(): HeatmapThemes {
  return { revision: 100, themes: THEME_NAMES.map((name, i) => ({ id: `theme-${i}`, name, symbols: CODES.slice(i * 9, i * 9 + 9) })) };
}

function wideTable(): HeatmapTable {
  return Object.fromEntries(CODES.map((code, i) => [code, { rate: Math.round((((i * 37) % 21) - 10) * 0.7 * 100) / 100, traded: 5_000 + ((i * 7919) % 90_000) }]));
}

function seedWideBoard(scenario: Scenario, table: HeatmapTable): string[] {
  const asked: string[] = [];
  scenario.documents.saveHeatmapThemes(wideThemes());
  scenario.on("/api/quotes", (request) => {
    const symbols = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",");
    return { body: symbols.flatMap((symbol) => (table[symbol] ? [heatmapQuote(symbol, table[symbol])] : [])) };
  });
  scenario.on("/api/heatmap/board", (request) => {
    asked.push(request.url());
    const memberOf = (code: string) => {
      const row = table[code];
      return row ? { symbol: code, name: STOCK_NAMES[CODES.indexOf(code)] ?? HEATMAP_NAMES[code] ?? code, price: heatmapQuote(code, row).price, changeRate: row.rate, tradedMillionWon: row.traded } : null;
    };
    return { body: boardOf(scenario.documents.heatmapThemes(), memberOf, "rate", QUOTED_AT) };
  });
  return asked;
}

const boardError = { error: { code: "internal", message: "보드를 만들지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } };

async function countTileRenders(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen = new WeakMap<object, unknown>();
    const counts: Record<string, number> = {};
    const w = window as unknown as Record<string, unknown>;
    w.__tileRenders = counts;
    const noop = () => undefined;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: noop,
      onCommitFiberUnmount: noop,
      onScheduleFiberRoot: noop,
      onPostCommitFiberRoot: noop,
      onCommitFiberRoot: (_id: number, root: { current: unknown }) => {
        type Fiber = { child: Fiber | null; sibling: Fiber | null; return: Fiber | null; stateNode: unknown; memoizedProps: unknown };
        const start = root.current as Fiber;
        let fiber: Fiber | null = start;
        while (fiber) {
          const node = fiber.stateNode;
          if (node instanceof HTMLElement && node.classList.contains("hm-tile") && node.dataset.code) {
            if (seen.get(node) !== fiber.memoizedProps) {
              counts[node.dataset.code] = (counts[node.dataset.code] ?? 0) + 1;
              seen.set(node, fiber.memoizedProps);
            }
          }
          if (fiber.child) fiber = fiber.child;
          else {
            while (fiber && fiber !== start && !fiber.sibling) fiber = fiber.return;
            fiber = fiber && fiber !== start ? fiber.sibling : null;
          }
        }
      },
    };
  });
}

const renderCounts = (page: Page) => page.evaluate(() => ({ ...((window as unknown as { __tileRenders: Record<string, number> }).__tileRenders) }));
const resetCounts = (page: Page) => page.evaluate(() => {
  const counts = (window as unknown as { __tileRenders: Record<string, number> }).__tileRenders;
  for (const key of Object.keys(counts)) delete counts[key];
});
const settled = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test("보드 요청이 실패하면 다시 시도가 있는 상태 판을 보이고 누르면 다시 요청한다", async ({ page, scenario }) => {
  let asked = 0;
  scenario.on("/api/heatmap/board", () => {
    asked += 1;
    return { status: 503, body: boardError };
  });
  await page.goto("/heatmap");
  const alert = main(page).getByRole("alert");
  await expect(alert).toContainText("보드를 만들지 못했습니다");
  await expect(alert).toContainText("자동으로 다시 받습니다");
  const before = asked;
  await alert.getByRole("button", { name: "다시 시도" }).click();
  await pollSaved(() => asked).toBeGreaterThan(before);
});

test("보드 응답을 붙잡은 동안 그룹 뼈대가 보인다", async ({ page, scenario }) => {
  scenario.documents.saveHeatmapThemes(wideThemes());
  const held = scenario.hold("/api/heatmap/board");
  await page.goto("/heatmap");
  await held.received;
  await expect(main(page).getByRole("status", { name: "보드를 불러오는 중" })).toBeVisible();
  await expect(main(page).locator(".hm-tile")).toHaveCount(0);
  held.reply({ body: boardOf(scenario.documents.heatmapThemes(), () => null, "rate", QUOTED_AT) });
});

test("테마 여덟 개·종목 일흔두 개 보드에서 한 종목의 시세 프레임은 타일 하나만 다시 그린다", async ({ page, scenario }) => {
  const table = wideTable();
  seedWideBoard(scenario, table);
  await countTileRenders(page);
  await page.goto("/heatmap?view=board");
  await expect(main(page).locator(".hm-tile")).toHaveCount(72);
  const target = CODES[10]!;
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes(target))).toBe(true);
  await settled(page);
  await resetCounts(page);
  table[target] = { rate: 9.5, traded: table[target]!.traded };
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [heatmapQuote(target, table[target]!, "realtime")] });
  await expect(tile(page, target)).toHaveAttribute("data-side", "up");
  await expect(tile(page, target)).toHaveAccessibleName(/\+9\.50%$/);
  await settled(page);
  const counts = await renderCounts(page);
  test.info().annotations.push({ type: "tile-renders", description: JSON.stringify({ total: Object.values(counts).reduce((a, b) => a + b, 0), tiles: Object.keys(counts).length }) });
  expect(Object.keys(counts)).toEqual([target]);
  expect(counts[target]).toBe(1);
});

test("1440×900에서 첫 타일의 위 끝은 y=240 이하이고 390×844에서는 y=300 이하다", async ({ page, scenario }) => {
  seedWideBoard(scenario, wideTable());
  await page.goto("/heatmap?view=board");
  await expect(tile(page, CODES[0]!)).toBeVisible();
  const top = async () => Math.min(...(await main(page).locator(".hm-tile").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().y))));
  expect(await top()).toBeLessThanOrEqual(240);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tile(page, CODES[0]!)).toBeVisible();
  expect(await top()).toBeLessThanOrEqual(300);
});

test("글자가 붙은 타일 가운데 이름이 말줄임된 것은 10% 이하다", async ({ page, scenario }) => {
  seedWideBoard(scenario, wideTable());
  await page.goto("/heatmap?view=board");
  await expect(main(page).locator(".hm-tile")).toHaveCount(72);
  const result = await main(page).locator(".hm-tile-name").evaluateAll((nodes) => ({
    labelled: nodes.length,
    clipped: nodes.filter((node) => node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1).length,
  }));
  expect(result.labelled).toBeGreaterThan(0);
  expect(result.clipped / result.labelled).toBeLessThanOrEqual(0.1);
});

test("1440 통합 지도에서 같은 테마 가로 이웃 타일 간격은 1px 이하이고 다른 테마 이웃 간격은 3px 이상이며 이름은 칸 가운데에 있고 등락률보다 작지 않다", async ({ page, scenario }) => {
  seedWideBoard(scenario, wideTable());
  await page.goto("/heatmap?view=board");
  await expect(main(page).locator(".hm-tile")).toHaveCount(72);

  const metrics = await main(page).locator(".hm-tile").evaluateAll((nodes) => {
    const rects = nodes.map((node) => {
      const el = node as HTMLElement;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      const theme = el.closest<HTMLElement>("[data-atlas-theme]")?.dataset.atlasTheme ?? el.dataset.theme ?? "";
      return {
        theme,
        left: r.left + parseFloat(s.borderLeftWidth),
        right: r.right - parseFloat(s.borderRightWidth),
        top: r.top + parseFloat(s.borderTopWidth),
        bottom: r.bottom - parseFloat(s.borderBottomWidth),
      };
    });
    const sameTheme: number[] = [];
    const crossTheme: number[] = [];
    for (const a of rects) {
      let nearest: { gap: number; theme: string } | null = null;
      for (const b of rects) {
        if (a === b) continue;
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapY <= 4) continue;
        const gap = b.left - a.right;
        if (gap < -0.5) continue;
        if (nearest === null || gap < nearest.gap) nearest = { gap, theme: b.theme };
      }
      if (nearest === null || nearest.gap > 10) continue;
      if (nearest.theme === a.theme) sameTheme.push(nearest.gap);
      else crossTheme.push(nearest.gap);
    }
    const labels = nodes.flatMap((node) => {
      const name = node.querySelector(".hm-tile-name");
      if (!name) return [];
      const rate = node.querySelector(".hm-tile-rate");
      const text = node.querySelector(".hm-tile-text")!.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      const nameStyle = getComputedStyle(name);
      return [{
        nameSize: parseFloat(nameStyle.fontSize),
        nameWeight: Number(nameStyle.fontWeight),
        rateSize: rate ? parseFloat(getComputedStyle(rate).fontSize) : null,
        offCenterX: Math.abs((text.left + text.right) / 2 - (box.left + box.right) / 2),
        offCenterY: Math.abs((text.top + text.bottom) / 2 - (box.top + box.bottom) / 2),
        spills: text.left < box.left || text.right > box.right || text.top < box.top || text.bottom > box.bottom,
      }];
    });
    return {
      sameTheme,
      crossTheme,
      labels,
    };
  });

  expect(metrics.sameTheme.length).toBeGreaterThan(0);
  expect(metrics.crossTheme.length).toBeGreaterThan(0);
  for (const gap of metrics.sameTheme) expect(gap).toBeLessThanOrEqual(1.05);
  for (const gap of metrics.crossTheme) expect(gap).toBeGreaterThanOrEqual(2.95);
  expect(metrics.labels.length).toBe(72);
  for (const label of metrics.labels) {
    expect(label.nameSize).toBeGreaterThanOrEqual(9);
    expect(label.nameWeight).toBe(500);
    expect(label.nameSize).toBeGreaterThanOrEqual(label.rateSize ?? 0);
    expect(label.offCenterX).toBeLessThanOrEqual(1);
    expect(label.offCenterY).toBeLessThanOrEqual(1);
    expect(label.spills).toBe(false);
  }
});

test("등락률순 배치에서 가로세로 비 4:1을 넘는 타일은 72개 중 4개 이하다", async ({ page, scenario }) => {
  seedWideBoard(scenario, wideTable());
  await page.goto("/heatmap?view=board&sort=rate");
  await expect(main(page).locator(".hm-tile")).toHaveCount(72);
  const stretched = await main(page).locator(".hm-tile").evaluateAll((nodes) => nodes.filter((node) => {
    const box = node.getBoundingClientRect();
    return Math.max(box.width / box.height, box.height / box.width) > 4;
  }).length);
  expect(stretched).toBeLessThanOrEqual(4);
});

test("리스트 탭은 여덟 테마를 왼쪽에 두고 고른 테마의 종목만 34px 줄로 보인다", async ({ page, scenario }) => {
  seedWideBoard(scenario, wideTable());
  await page.goto("/heatmap?view=list");
  await expect(main(page).locator(".hm-theme-item")).toHaveCount(8);
  await expect(main(page).locator(".hm-list-row")).toHaveCount(9);
  const rowBox = (await main(page).locator(".hm-list-row").first().boundingBox())!;
  const itemBox = (await main(page).locator(".hm-theme-item").first().boundingBox())!;
  expect(rowBox.height).toBe(34);
  expect(itemBox.height).toBe(34);
  expect(itemBox.x + itemBox.width).toBeLessThan(rowBox.x);
  const clipped = await main(page).locator(".hm-theme-name, .hm-list-name").evaluateAll((nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent));
  expect(clipped).toEqual([]);
});

test("2560×1440에서 본문이 스테이지 폭을 채우고 통합 지도와 확대 지도가 남은 높이를 채운다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  seedWideBoard(scenario, wideTable());
  await page.goto("/heatmap?view=board");
  await expect(main(page).locator(".hm-tile")).toHaveCount(72);

  const stageBox = (await main(page).boundingBox())!;
  const frameBodyBox = (await main(page).locator(".page-frame-body").boundingBox())!;
  const bodyBox = (await main(page).locator(".hm-body").boundingBox())!;
  const atlasBox = (await main(page).locator(".hm-atlas").boundingBox())!;
  expect(bodyBox.width).toBeGreaterThanOrEqual(frameBodyBox.width - 2);
  const barTop = (await main(page).locator(".page-float-bar").boundingBox())!.y;
  const gapAboveBar = (box: { y: number; height: number }) => barTop - (box.y + box.height);
  expect(stageBox.y + stageBox.height - barTop).toBeLessThanOrEqual(70);
  expect(gapAboveBar(atlasBox)).toBeGreaterThanOrEqual(4);
  expect(gapAboveBar(atlasBox)).toBeLessThanOrEqual(16);

  await main(page).locator(".hm-atlas-head").first().click();
  await expect(main(page).locator(".hm-zoom-map-wrap .hm-tile").first()).toBeVisible();
  const zoomMapBox = (await main(page).locator(".hm-zoom-map-wrap").boundingBox())!;
  expect(gapAboveBar(zoomMapBox)).toBeGreaterThanOrEqual(4);
  expect(gapAboveBar(zoomMapBox)).toBeLessThanOrEqual(16);
});

test("종목 표가 화면보다 길면 표만 스크롤돼 마지막 종목까지 보이고 테마 목록과 열 머리는 제자리에 있다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  seedWideBoard(scenario, wideTable());
  await page.goto("/heatmap?view=list");
  await expect(main(page).locator(".hm-list-row")).toHaveCount(9);
  await floatBarSettled(page);
  const topOf = async (selector: string) => (await main(page).locator(selector).first().boundingBox())!.y;
  const before = [await topOf(".hm-theme-item"), await topOf(".hm-theme-cols"), await topOf(".hm-toolbar")];

  const lastRow = main(page).locator(".hm-list-row").last();
  expect(await main(page).locator(".hm-theme-table").evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop; })).toBeGreaterThan(0);
  expect([await topOf(".hm-theme-item"), await topOf(".hm-theme-cols"), await topOf(".hm-toolbar")]).toEqual(before);
  const barBox = (await main(page).locator(".page-float-bar").boundingBox())!;
  const lastRowBox = (await lastRow.boundingBox())!;
  expect(lastRowBox.y + lastRowBox.height).toBeLessThanOrEqual(barBox.y);
});

async function scrollToolbarScroller(page: Page) {
  return main(page).locator(".hm-sticky-head").evaluate((head: Element) => {
    let scroller: Element = document.scrollingElement!;
    for (let el = head.parentElement; el; el = el.parentElement) {
      const overflowY = getComputedStyle(el).overflowY;
      if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight) {
        scroller = el;
        break;
      }
    }
    const overview = head.querySelector<HTMLElement>(".hm-overview")!;
    const toolbar = document.querySelector<HTMLElement>(".page-float-bar")!;
    const viewTop = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
    const restingOffset = head.getBoundingClientRect().top - viewTop;
    const beforeOverviewTop = overview.getBoundingClientRect().top;
    const beforeToolbarTop = toolbar.getBoundingClientRect().top;
    scroller.scrollTop = scroller.scrollHeight;
    const rect = head.getBoundingClientRect();
    const overviewRect = overview.getBoundingClientRect();
    const toolbarRect = toolbar.getBoundingClientRect();
    const hitsOn = (el: HTMLElement, owner: Element) => {
      const r = el.getBoundingClientRect();
      const xs = Array.from({ length: 5 }, (_, i) => r.left + ((i + 1) * r.width) / 6);
      const ys = [r.top + 2, r.top + r.height / 2, r.bottom - 2];
      return xs.flatMap((x) => ys.map((y) => document.elementFromPoint(x, y))).every((hit) => hit !== null && owner.contains(hit));
    };
    const alphaOf = (el: Element) => Number(/rgba?\(([^)]+)\)/.exec(getComputedStyle(el).backgroundColor)?.[1]?.split(",")[3] ?? "1");
    return {
      scrolledPastBar: scroller.scrollTop - restingOffset,
      restingOffset,
      gap: Math.abs(rect.top - viewTop),
      overviewShift: Math.abs(overviewRect.top - beforeOverviewTop),
      toolbarShift: Math.abs(toolbarRect.top - beforeToolbarTop),
      coveredByBar: hitsOn(overview, head) && hitsOn(toolbar, toolbar),
      alpha: alphaOf(head),
    };
  });
}

async function expectToolbarPinned(page: Page) {
  await expect(main(page).locator(".hm-overview")).toBeVisible();
  await expect(main(page).locator(".hm-toolbar")).toBeVisible();
  await floatBarSettled(page);
  const pinned = await scrollToolbarScroller(page);
  expect(pinned.scrolledPastBar).toBeGreaterThan(28);
  expect(pinned.gap).toBeLessThanOrEqual(1);
  if (pinned.restingOffset <= 1) {
    expect(pinned.overviewShift).toBeLessThanOrEqual(1);
  }
  expect(pinned.toolbarShift).toBeLessThanOrEqual(1);
  expect(pinned.coveredByBar).toBe(true);
  expect(pinned.alpha).toBe(1);
}

const PINNED_VIEWS = [
  { name: "리스트", path: "/heatmap?view=list", ready: ".hm-list-row", phone: { width: 390, height: 844 } },
  { name: "통합 지도", path: "/heatmap?view=board", ready: ".hm-atlas", phone: { width: 844, height: 390 } },
  { name: "테마별 지도", path: "/heatmap?view=board&map=themes", ready: ".hm-map", phone: { width: 390, height: 844 } },
  { name: "테마 확대", path: "/heatmap?view=board&zoom=theme-0", ready: ".hm-zoom", phone: { width: 390, height: 844 } },
] as const;

for (const view of PINNED_VIEWS) {
  test(`${view.name} 보기에서 스크롤해도 요약 줄은 위 끝에, 조작 줄은 아래 끝에 붙어 있다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width: 800, height: 420 });
    seedWideBoard(scenario, wideTable());
    await page.goto(view.path);
    await expect(main(page).locator(view.ready).first()).toBeVisible();
    await expectToolbarPinned(page);
  });
}

const PHONE_PINNED_VIEWS = [
  { name: "목록", path: "/heatmap?view=list", ready: ".phone-stock-row", phone: { width: 390, height: 844 } },
  { name: "통합 지도", path: "/heatmap?view=board", ready: ".hm-atlas", phone: { width: 844, height: 390 } },
  { name: "테마별 지도", path: "/heatmap?view=board&map=themes", ready: ".hm-map", phone: { width: 390, height: 844 } },
  { name: "테마 확대", path: "/heatmap?view=board&zoom=theme-0", ready: ".hm-zoom", phone: { width: 390, height: 844 } },
] as const;

test.describe("휴대폰 히트맵 보기", () => {
  test.use(PHONE);

  for (const view of PHONE_PINNED_VIEWS) {
    test(`${view.phone.width}×${view.phone.height} ${view.name} 보기에서 스크롤해도 머리글과 하단 다섯 칸이 고정된다`, async ({ page, scenario }) => {
      await page.setViewportSize(view.phone);
      seedWideBoard(scenario, wideTable());
      await page.goto(view.path);
      await expect(main(page).locator(view.ready).first()).toBeVisible();
      const header = page.getByTestId("phone-site-header");
      const bottomBar = page.getByTestId("phone-tab-bar");
      const beforeHeaderTop = (await header.boundingBox())!.y;
      const beforeBottomTop = (await bottomBar.boundingBox())!.y;
      const scrolled = await main(page).locator(".phone-shell-scroll").evaluate((scroller) => {
        scroller.scrollTop = scroller.scrollHeight;
        return scroller.scrollTop;
      });
      expect(scrolled).toBeGreaterThan(20);
      expect(Math.abs((await header.boundingBox())!.y - beforeHeaderTop)).toBeLessThanOrEqual(1);
      expect(Math.abs((await bottomBar.boundingBox())!.y - beforeBottomTop)).toBeLessThanOrEqual(1);
    });
  }

  test("390×844에서 지도 높이가 폭의 1.2배 이상이고 칸을 누르면 하단 시트가 열리며 차트로 이동한다", async ({ page, scenario }) => {
    seedWideBoard(scenario, wideTable());
    await page.goto("/heatmap?view=board");
    const atlasBox = (await main(page).locator(".hm-atlas").boundingBox())!;
    expect(atlasBox.height / atlasBox.width).toBeGreaterThanOrEqual(1.2);

    await page.goto("/heatmap?view=board&map=themes");
    const mapBox = (await main(page).locator(".hm-map").first().boundingBox())!;
    expect(mapBox.height / mapBox.width).toBeGreaterThanOrEqual(1.2);
    await expectTouchTargets(page, { allow: [".hm-tile"] });
    await expectNoHorizontalScroll(page);

    const firstTile = tile(page, CODES[0]!);
    await firstTile.click();
    await expect(page.locator(".hm-tile-card")).toHaveCount(0);
    const sheet = page.getByRole("dialog", { name: STOCK_NAMES[0]!, exact: true });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("button", { name: "차트에서 열기", exact: true })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "관심", exact: true })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "테마에서 빼기", exact: true })).toBeVisible();
    await expectTouchTargets(page);

    await sheet.getByRole("button", { name: "차트에서 열기", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`\\/\\?screen=stock&code=${CODES[0]!}(?:&section=chart)?$`));
  });
});
