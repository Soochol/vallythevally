import type { Page } from "@playwright/test";
import type { MarketOverviewProCard } from "../src/api/generated/MarketOverviewProCard";
import type { MarketOverviewRrgQuadrant } from "../src/api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../src/api/generated/MarketOverviewRrgSeries";
import { marketOverviewBaseline, marketOverviewScopedCalls } from "./fixtures/market-data";
import { expect, test } from "./harness";

const main = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
const rrgCard = (page: Page) => main(page).getByRole("region", { name: "순환 지도", exact: true });

async function revealRrg(page: Page) {
  await main(page).getByRole("navigation", { name: "보기" }).getByRole("button", { name: "업종·테마", exact: true }).click();
  const card = rrgCard(page);
  await card.scrollIntoViewIfNeeded();
  await expect(card.locator(".mk-rrg-svg")).toBeVisible();
  return card;
}

const normalizeRgba = (page: Page, colors: string[]) =>
  page.evaluate((list) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    return list.map((value) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "#000";
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    });
  }, colors);

test("RRG 테마 궤적은 날짜 순으로 굵어지고 마지막 선분이 사분면 색이며 머리는 화살표다", async ({ page }) => {
  await page.goto("/market");
  const rrg = await revealRrg(page);

  const series = rrg.locator('.mk-rrg-series[data-code="301"]');
  const segments = series.locator(".mk-rrg-seg");
  await expect(segments).toHaveCount(4);

  const widths = await segments.evaluateAll((nodes) =>
    nodes.map((node) => Number.parseFloat(getComputedStyle(node).strokeWidth)),
  );
  expect(widths).toHaveLength(4);
  for (let idx = 1; idx < widths.length; idx += 1) {
    expect(widths[idx]!).toBeGreaterThan(widths[idx - 1]!);
  }

  const [lastStroke, upVar] = await page.evaluate(() => {
    const last = document.querySelectorAll('.mk-rrg-series[data-code="301"] .mk-rrg-seg');
    const stroke = getComputedStyle(last[last.length - 1]!).stroke;
    const up = getComputedStyle(document.documentElement).getPropertyValue("--up").trim();
    return [stroke, up];
  });
  const [strokeRgba, quadrantRgba] = await normalizeRgba(page, [lastStroke!, upVar!]);
  expect(strokeRgba).toEqual(quadrantRgba);

  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(4);
  await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(4);
  await expect(rrg.locator(".mk-rrg-head")).toHaveCount(0);

  const labelOverlapsPill = await rrg.locator(".mk-rrg-svg").evaluate((svg) => {
    const pills = Array.from(svg.querySelectorAll(".mk-rrg-quad-pill rect")).map((el) => el.getBoundingClientRect());
    const labels = Array.from(svg.querySelectorAll(".mk-rrg-node-label")).map((el) => ({
      text: el.textContent ?? "",
      rect: el.getBoundingClientRect(),
    }));
    const hits: string[] = [];
    for (const label of labels) {
      for (const pill of pills) {
        const overlap =
          label.rect.left < pill.right &&
          label.rect.right > pill.left &&
          label.rect.top < pill.bottom &&
          label.rect.bottom > pill.top;
        if (overlap) hits.push(label.text);
      }
    }
    return hits;
  });
  expect(labelOverlapsPill).toEqual([]);
});

test("점이 하나뿐인 업종 계열은 화살표 대신 머리 동그라미를 그린다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(
    new URL("http://host/api/market-overview/pro?scope=all"),
    "GET",
  )!.body as MarketOverviewProCard;
  if (base.rrg.status !== "ok") throw new Error("expected ok rrg fixture");
  const singlePointSectors = base.rrg.value.sectors.map((series) => ({
    ...series,
    points: series.points.slice(-1),
  }));
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: {
      ...base,
      rrg: {
        status: "ok",
        value: {
          ...base.rrg.value,
          sectors: singlePointSectors,
        },
      },
    },
  });

  await page.goto("/market");
  const rrg = await revealRrg(page);
  await rrg.getByRole("group", { name: "순환 지도 대상" }).getByRole("button", { name: "업종" }).click();

  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(singlePointSectors.length);
  await expect(rrg.locator(".mk-rrg-head")).toHaveCount(singlePointSectors.length);
  await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(0);
});

test("궤적에 올리면 그래프의 활성 표시가 켜지고 읽기 칸이 그 계열로 바뀐다", async ({ page }) => {
  await page.goto("/market");
  const rrg = await revealRrg(page);
  const svg = rrg.locator(".mk-rrg-svg");
  const tip = rrg.getByTestId("rrg-tooltip");

  await expect(svg).toHaveAttribute("data-has-active", "false");
  await expect(tip).toContainText("HBM·AI반도체");

  await rrg.locator('.mk-rrg-series[data-code="304"] .mk-rrg-hit').hover();
  await expect(svg).toHaveAttribute("data-has-active", "true");
  await expect(tip).toContainText("바이오 신약");
  await expect(rrg.locator('.mk-rrg-series[data-code="304"]')).toHaveAttribute("data-active", "true");
});

function syntheticThemes(count: number): MarketOverviewRrgSeries[] {
  const dates = ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"];
  const classify = (rx: number, ry: number): MarketOverviewRrgQuadrant => {
    if (rx >= 100 && ry >= 100) return "leading";
    if (rx >= 100) return "weakening";
    if (ry >= 100) return "improving";
    return "lagging";
  };
  return Array.from({ length: count }, (_, idx) => {
    const radius = 2.2 - (idx / count) * 1.85;
    const angle = (idx * 2.399963) % (Math.PI * 2);
    const points = dates.map((date, step) => {
      const a = angle - (4 - step) * 0.12;
      const r = radius * (0.72 + step * 0.07);
      return {
        date,
        rsRatio: Number((100 + Math.cos(a) * r).toFixed(3)),
        rsMomentum: Number((100 + Math.sin(a) * r).toFixed(3)),
      };
    });
    const last = points[points.length - 1]!;
    return {
      code: `T${String(idx + 1).padStart(3, "0")}`,
      name: `합성테마 ${String(idx + 1).padStart(2, "0")}`,
      quadrant: classify(last.rsRatio, last.rsMomentum),
      changeRate: Number((((idx % 11) - 5) * 0.45).toFixed(2)),
      memberCount: 10 + (idx % 9),
      points,
    };
  });
}

test("테마 60개에서 상위 12 궤적과 나머지 48 흐린 점을 그리고 30·전체 전환과 점 클릭이 재요청 없이 동작한다", async ({
  page,
  scenario,
}) => {
  const base = marketOverviewBaseline(
    new URL("http://host/api/market-overview/pro?scope=all"),
    "GET",
  )!.body as MarketOverviewProCard;
  if (base.rrg.status !== "ok") throw new Error("expected ok rrg fixture");
  const sixty = syntheticThemes(60);
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: {
      ...base,
      rrg: {
        status: "ok",
        value: {
          ...base.rrg.value,
          themes: sixty,
        },
      },
    },
  });

  await page.goto("/market");
  const rrg = await revealRrg(page);

  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(12);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(48);
  await expect(rrg.locator(".mk-rrg-chip")).toHaveCount(60);

  const trailCtl = rrg.getByRole("group", { name: "궤적 표시" });
  await expect(trailCtl).toBeVisible();

  const ticksBefore = await rrg.locator(".mk-rrg-tick").allTextContents();
  expect(marketOverviewScopedCalls(scenario, "pro", "all")).toBe(1);

  await trailCtl.getByRole("button", { name: "30", exact: true }).click();
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(30);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(30);
  await expect(rrg.locator(".mk-rrg-tick")).toHaveText(ticksBefore);
  expect(marketOverviewScopedCalls(scenario, "pro", "all")).toBe(1);

  await trailCtl.getByRole("button", { name: "전체", exact: true }).click();
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(60);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(0);
  expect(marketOverviewScopedCalls(scenario, "pro", "all")).toBe(1);

  await trailCtl.getByRole("button", { name: "상위 12", exact: true }).click();
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(12);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(48);

  const targetRest = rrg.locator('.mk-rrg-rest[data-code="T040"]');
  const promoted = rrg.locator('.mk-rrg-series[data-code="T040"]');
  await targetRest.hover();
  await expect(promoted).toHaveAttribute("data-active", "true");
  await expect(targetRest).toHaveCount(0);
  await promoted.locator(".mk-rrg-hit").click();
  await expect(rrg.locator('.mk-rrg-chip[data-code="T040"]')).toHaveAttribute("aria-pressed", "true");
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(13);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(47);
  expect(marketOverviewScopedCalls(scenario, "pro", "all")).toBe(1);

  await rrg.getByRole("group", { name: "순환 지도 대상" }).getByRole("button", { name: "업종" }).click();
  await expect(trailCtl).toHaveCount(0);
});

test("활성 계열은 SVG 맨 위에 그려져 겹친 점을 눌러도 가로채이지 않고 필터 전환과 0개 사분면 비활성화가 동작한다", async ({
  page,
  scenario,
}) => {
  const base = marketOverviewBaseline(
    new URL("http://host/api/market-overview/pro?scope=all"),
    "GET",
  )!.body as MarketOverviewProCard;
  if (base.rrg.status !== "ok") throw new Error("expected ok rrg fixture");
  const dates = ["2026-11-05", "2026-11-06", "2026-11-09"];
  const overlappingThemes: MarketOverviewRrgSeries[] = [
    {
      code: "301",
      name: "겹침주도A",
      quadrant: "leading",
      changeRate: 3.1,
      memberCount: 12,
      points: [
        { date: dates[0]!, rsRatio: 101.0, rsMomentum: 100.8 },
        { date: dates[1]!, rsRatio: 101.5, rsMomentum: 101.1 },
        { date: dates[2]!, rsRatio: 102.0, rsMomentum: 101.5 },
      ],
    },
    {
      code: "302",
      name: "겹침주도B",
      quadrant: "leading",
      changeRate: 1.2,
      memberCount: 9,
      points: [
        { date: dates[0]!, rsRatio: 100.6, rsMomentum: 100.5 },
        { date: dates[1]!, rsRatio: 101.2, rsMomentum: 100.9 },
        { date: dates[2]!, rsRatio: 102.0, rsMomentum: 101.5 },
      ],
    },
    {
      code: "303",
      name: "소외단독C",
      quadrant: "lagging",
      changeRate: -1.7,
      memberCount: 8,
      points: [
        { date: dates[0]!, rsRatio: 98.5, rsMomentum: 98.8 },
        { date: dates[1]!, rsRatio: 98.2, rsMomentum: 98.4 },
        { date: dates[2]!, rsRatio: 98.0, rsMomentum: 98.1 },
      ],
    },
  ];
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: {
      ...base,
      rrg: {
        status: "ok",
        value: {
          ...base.rrg.value,
          themes: overlappingThemes,
        },
      },
    },
  });

  await page.goto("/market");
  const rrg = await revealRrg(page);
  const svg = rrg.locator(".mk-rrg-svg");

  const filterGroup = rrg.getByRole("group", { name: "사분면 필터" });
  const weakeningBtn = filterGroup.locator('.mk-rrg-filter-btn[data-quadrant="weakening"]');
  const improvingBtn = filterGroup.locator('.mk-rrg-filter-btn[data-quadrant="improving"]');
  await expect(weakeningBtn).toBeDisabled();
  await expect(weakeningBtn).toHaveAttribute("aria-pressed", "false");
  await expect(improvingBtn).toBeDisabled();

  await rrg.locator('.mk-rrg-chip[data-code="301"]').click();
  await expect(svg).toHaveAttribute("data-has-active", "true");
  await expect(rrg.locator('.mk-rrg-chip[data-code="301"]')).toHaveAttribute("aria-pressed", "true");

  await expect(svg.locator(".mk-rrg-active-overlay")).toHaveAttribute("data-code", "301");

  const hitBox = await svg.locator('.mk-rrg-series[data-code="301"] .mk-rrg-hit').boundingBox();
  expect(hitBox).not.toBeNull();
  await page.mouse.click(hitBox!.x + hitBox!.width / 2, hitBox!.y + hitBox!.height / 2);
  await expect(rrg.locator('.mk-rrg-chip[data-code="301"]')).toHaveAttribute("aria-pressed", "false");
  await expect(rrg.locator('.mk-rrg-chip[data-code="302"]')).toHaveAttribute("aria-pressed", "false");

  await rrg.locator('.mk-rrg-chip[data-code="301"]').click();
  await expect(svg).toHaveAttribute("data-has-active", "true");

  await filterGroup.locator('.mk-rrg-filter-btn[data-quadrant="lagging"]').click();
  await expect(svg).toHaveAttribute("data-has-active", "false");
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(1);
  await expect(rrg.locator('.mk-rrg-series[data-code="303"]')).toBeVisible();
});

test("RRG SVG 궤적은 Tab과 Shift+Tab으로 모든 계열을 순서대로 왕복하며 팬텀 정지나 포커스 유실 없이 빠져나온다", async ({
  page,
}) => {
  await page.goto("/market");
  const rrg = await revealRrg(page);
  const svg = rrg.locator(".mk-rrg-svg");
  const expectedCodes = await svg.locator(".mk-rrg-series").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-code")!),
  );
  expect(expectedCodes.length).toBe(4);

  const activeFocus = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return {
        tag: el?.tagName.toLowerCase() ?? null,
        cls: el?.getAttribute("class") ?? null,
        code: el?.getAttribute("data-code") ?? null,
        insideSvg: el?.closest(".mk-rrg-svg") !== null,
      };
    });

  await svg.locator(`.mk-rrg-series[data-code="${expectedCodes[0]}"]`).focus();
  const forwardVisited: string[] = [];
  for (let idx = 0; idx < expectedCodes.length; idx += 1) {
    const current = await activeFocus();
    expect(current).toEqual({
      tag: "g",
      cls: "mk-rrg-series",
      code: expectedCodes[idx],
      insideSvg: true,
    });
    forwardVisited.push(current.code!);
    if (idx === 1) {
      await page.keyboard.press("Enter");
      await expect(rrg.locator(`.mk-rrg-chip[data-code="${expectedCodes[1]}"]`)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
    await page.keyboard.press("Tab");
  }
  expect(forwardVisited).toEqual(expectedCodes);
  const afterForward = await activeFocus();
  expect(afterForward.insideSvg).toBe(false);

  const backwardVisited: string[] = [];
  for (let idx = expectedCodes.length - 1; idx >= 0; idx -= 1) {
    await page.keyboard.press("Shift+Tab");
    const current = await activeFocus();
    expect(current).toEqual({
      tag: "g",
      cls: "mk-rrg-series",
      code: expectedCodes[idx],
      insideSvg: true,
    });
    backwardVisited.push(current.code!);
  }
  expect(backwardVisited).toEqual([...expectedCodes].reverse());
  await page.keyboard.press("Shift+Tab");
  expect((await activeFocus()).insideSvg).toBe(false);

  await rrg.locator(`.mk-rrg-chip[data-code="${expectedCodes[0]}"]`).click();
  await expect(rrg.locator(`.mk-rrg-chip[data-code="${expectedCodes[0]}"]`)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await rrg.locator('.mk-rrg-filter-btn[data-quadrant="all"]').focus();
  await page.keyboard.press("Shift+Tab");
  expect(await activeFocus()).toEqual({
    tag: "g",
    cls: "mk-rrg-series",
    code: expectedCodes[expectedCodes.length - 1],
    insideSvg: true,
  });

  const hitBox = await svg.locator(`.mk-rrg-series[data-code="${expectedCodes[0]}"] .mk-rrg-hit`).boundingBox();
  expect(hitBox).not.toBeNull();
  await page.mouse.click(hitBox!.x + hitBox!.width / 2, hitBox!.y + hitBox!.height / 2);
  await expect(rrg.locator(`.mk-rrg-chip[data-code="${expectedCodes[0]}"]`)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await page.mouse.click(hitBox!.x + hitBox!.width / 2, hitBox!.y + hitBox!.height / 2);
  await expect(rrg.locator(`.mk-rrg-chip[data-code="${expectedCodes[0]}"]`)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Enter");
  await expect(rrg.locator(`.mk-rrg-chip[data-code="${expectedCodes[0]}"]`)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  const afterEnterUnpin = await activeFocus();
  expect(afterEnterUnpin.tag).not.toBe("body");
  expect(afterEnterUnpin).toEqual({
    tag: "g",
    cls: "mk-rrg-series",
    code: expectedCodes[0],
    insideSvg: true,
  });
});
