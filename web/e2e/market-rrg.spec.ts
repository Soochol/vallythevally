import type { Page } from "@playwright/test";
import type { MarketOverviewProCard } from "../src/api/generated/MarketOverviewProCard";
import type { MarketOverviewRrgQuadrant } from "../src/api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../src/api/generated/MarketOverviewRrgSeries";
import { marketOverviewBaseline, marketOverviewScopedCalls } from "./fixtures/market-data";
import { expect, test } from "./harness";

const main = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
const rrgCard = (page: Page) => main(page).getByRole("region", { name: "순환 지도", exact: true });

async function revealRrg(page: Page) {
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

test("기본 상태는 1일 수익률 절댓값 상위 3개만 궤적을 그리고 나머지는 회색 점이며 사분면 바탕 없이 강해지는 중 색은 --ind-4다", async ({ page }) => {
  await page.goto("/market");
  const rrg = await revealRrg(page);

  await expect(rrg.locator(".mk-rrg-bg")).toHaveCount(0);
  await expect(rrg.locator(".mk-rrg-quad-pill")).toHaveCount(0);
  await expect(rrg.getByTestId("rrg-tooltip")).toHaveCount(0);
  await expect(rrg.getByRole("group", { name: "궤적 표시" })).toHaveCount(0);

  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(3);
  await expect(rrg.locator(".mk-rrg-trail")).toHaveCount(3);
  await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(3);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(1);
  await expect(rrg.locator('.mk-rrg-rest[data-code="302"]')).toBeVisible();

  await expect(rrg.locator(".mk-rrg-date-tag")).toHaveCount(3);
  await expect(rrg.locator(".mk-rrg-node-label")).toHaveCount(3);

  const series = rrg.locator('.mk-rrg-series[data-code="301"]');
  const segments = series.locator(".mk-rrg-seg");
  await expect(segments).toHaveCount(4);
  const widths = await segments.evaluateAll((nodes) =>
    nodes.map((node) => Number.parseFloat(getComputedStyle(node).strokeWidth)),
  );
  for (let idx = 1; idx < widths.length; idx += 1) {
    expect(widths[idx]!).toBeGreaterThan(widths[idx - 1]!);
  }

  const [improvingFill, ind4Var] = await page.evaluate(() => {
    const label = document.querySelector('.mk-rrg-quad-text[data-quadrant="improving"]')!;
    return [getComputedStyle(label).fill, getComputedStyle(document.documentElement).getPropertyValue("--ind-4").trim()];
  });
  const [fillRgba, ind4Rgba] = await normalizeRgba(page, [improvingFill!, ind4Var!]);
  expect(fillRgba).toEqual(ind4Rgba);

  const labelOverlapsCorner = await rrg.locator(".mk-rrg-svg").evaluate((svg) => {
    const corners = Array.from(svg.querySelectorAll(".mk-rrg-quad-text")).map((el) => el.getBoundingClientRect());
    const labels = Array.from(svg.querySelectorAll(".mk-rrg-node-label")).map((el) => ({
      text: el.textContent ?? "",
      rect: el.getBoundingClientRect(),
    }));
    const hits: string[] = [];
    for (const label of labels) {
      for (const corner of corners) {
        const overlap =
          label.rect.left < corner.right &&
          label.rect.right > corner.left &&
          label.rect.top < corner.bottom &&
          label.rect.bottom > corner.top;
        if (overlap) hits.push(label.text);
      }
    }
    return hits;
  });
  expect(labelOverlapsCorner).toEqual([]);
});

test("목록 줄 클릭으로 기본 3개가 사라지고 최대 4개 FIFO 토글과 같은 사분면에서도 서로 다른 색·색 상자 일치를 검증한다", async ({
  page,
  scenario,
}) => {
  const base = marketOverviewBaseline(
    new URL("http://host/api/market-overview/pro?scope=all"),
    "GET",
  )!.body as MarketOverviewProCard;
  if (base.rrg.status !== "ok") throw new Error("expected ok rrg fixture");
  const dates = ["2026-11-05", "2026-11-06", "2026-11-09"];
  const sixThemes: MarketOverviewRrgSeries[] = [
    { code: "L1", name: "주도일번", quadrant: "leading", changeRate: 4.2, memberCount: 10, points: [{ date: dates[0]!, rsRatio: 100.8, rsMomentum: 100.4 }, { date: dates[1]!, rsRatio: 101.4, rsMomentum: 101.0 }, { date: dates[2]!, rsRatio: 102.2, rsMomentum: 101.6 }] },
    { code: "L2", name: "주도이번", quadrant: "leading", changeRate: 3.1, memberCount: 9, points: [{ date: dates[0]!, rsRatio: 100.4, rsMomentum: 100.2 }, { date: dates[1]!, rsRatio: 101.0, rsMomentum: 100.7 }, { date: dates[2]!, rsRatio: 101.5, rsMomentum: 101.1 }] },
    { code: "I1", name: "강해짐일", quadrant: "improving", changeRate: 2.5, memberCount: 8, points: [{ date: dates[0]!, rsRatio: 98.8, rsMomentum: 100.2 }, { date: dates[1]!, rsRatio: 99.1, rsMomentum: 100.8 }, { date: dates[2]!, rsRatio: 99.6, rsMomentum: 101.4 }] },
    { code: "W1", name: "힘빠짐일", quadrant: "weakening", changeRate: -0.5, memberCount: 7, points: [{ date: dates[0]!, rsRatio: 101.5, rsMomentum: 99.8 }, { date: dates[1]!, rsRatio: 101.3, rsMomentum: 99.4 }, { date: dates[2]!, rsRatio: 101.0, rsMomentum: 99.0 }] },
    { code: "G1", name: "소외일번", quadrant: "lagging", changeRate: -1.1, memberCount: 6, points: [{ date: dates[0]!, rsRatio: 99.0, rsMomentum: 99.2 }, { date: dates[1]!, rsRatio: 98.6, rsMomentum: 98.8 }, { date: dates[2]!, rsRatio: 98.2, rsMomentum: 98.3 }] },
    { code: "G2", name: "소외이번", quadrant: "lagging", changeRate: -0.2, memberCount: 5, points: [{ date: dates[0]!, rsRatio: 99.4, rsMomentum: 99.5 }, { date: dates[1]!, rsRatio: 99.2, rsMomentum: 99.1 }, { date: dates[2]!, rsRatio: 98.9, rsMomentum: 98.7 }] },
  ];
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: { ...base, rrg: { status: "ok", value: { ...base.rrg.value, themes: sixThemes } } },
  });

  await page.goto("/market");
  const rrg = await revealRrg(page);

  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(3);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(3);

  await rrg.locator('.mk-rrg-row[data-code="W1"]').click();
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(1);
  await expect(rrg.locator('.mk-rrg-series[data-code="W1"]')).toBeVisible();
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(5);

  await rrg.locator('.mk-rrg-row[data-code="L1"]').click();
  await rrg.locator('.mk-rrg-row[data-code="L2"]').click();
  await rrg.locator('.mk-rrg-row[data-code="G1"]').click();
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(4);
  await expect(rrg.locator(".mk-rrg-date-tag")).toHaveCount(4);
  await expect(rrg.locator(".mk-rrg-node-label")).toHaveCount(4);

  const pairs = await rrg.evaluate((root) => {
    const codes = ["W1", "L1", "L2", "G1"];
    return codes.map((code) => {
      const seg = root.querySelector(`.mk-rrg-series[data-code="${code}"] .mk-rrg-seg`)!;
      const swatch = root.querySelector(`.mk-rrg-row[data-code="${code}"] .mk-rrg-swatch`)!;
      return {
        code,
        stroke: getComputedStyle(seg).stroke,
        swatch: getComputedStyle(swatch).backgroundColor,
      };
    });
  });
  const normalized = await normalizeRgba(page, pairs.flatMap((entry) => [entry.stroke, entry.swatch]));
  const strokes = pairs.map((_, idx) => normalized[idx * 2]!.join(","));
  const swatches = pairs.map((_, idx) => normalized[idx * 2 + 1]!.join(","));
  expect(new Set(strokes).size).toBe(4);
  expect(strokes).toEqual(swatches);
  expect(strokes[1]).not.toBe(strokes[2]);

  await rrg.locator('.mk-rrg-row[data-code="G2"]').click();
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(4);
  await expect(rrg.locator('.mk-rrg-series[data-code="W1"]')).toHaveCount(0);
  await expect(rrg.locator('.mk-rrg-series[data-code="G2"]')).toBeVisible();

  await rrg.locator('.mk-rrg-row[data-code="G2"]').click();
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(3);
  await expect(rrg.locator('.mk-rrg-series[data-code="G2"]')).toHaveCount(0);
});

test("목록 줄과 지도 점 사이의 양방향 호버 강조, 회색 점 호버 이름표, 열 머리 정렬과 사분면 필터가 동작한다", async ({
  page,
  scenario,
}) => {
  const base = marketOverviewBaseline(
    new URL("http://host/api/market-overview/pro?scope=all"),
    "GET",
  )!.body as MarketOverviewProCard;
  if (base.rrg.status !== "ok") throw new Error("expected ok rrg fixture");
  const twenty = syntheticThemes(20);
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: { ...base, rrg: { status: "ok", value: { ...base.rrg.value, themes: twenty } } },
  });

  await page.goto("/market");
  const rrg = await revealRrg(page);
  expect(marketOverviewScopedCalls(scenario, "pro", "all")).toBe(1);

  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(3);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(17);
  await expect(rrg.locator(".mk-rrg-node-label")).toHaveCount(3);

  const firstRestCode = await rrg.locator(".mk-rrg-rest").first().getAttribute("data-code");
  expect(firstRestCode).not.toBeNull();
  const restDot = rrg.locator(`.mk-rrg-rest[data-code="${firstRestCode}"]`);
  const restRow = rrg.locator(`.mk-rrg-row[data-code="${firstRestCode}"]`);

  await restDot.hover();
  await expect(restRow).toHaveAttribute("data-hot", "true");
  await expect(rrg.locator(".mk-rrg-node-label")).toHaveCount(4);
  await expect(rrg.locator(`.mk-rrg-node-label[data-code="${firstRestCode}"]`)).toBeVisible();

  await restRow.hover();
  await expect(restDot).toHaveAttribute("data-hot", "true");
  await expect(rrg.locator(`.mk-rrg-node-label[data-code="${firstRestCode}"]`)).toBeVisible();

  const leadingGroup = rrg.locator('.mk-rrg-group[data-quadrant="leading"]');
  const ratioHeader = rrg.getByRole("button", { name: "RS-Ratio" });
  await ratioHeader.click();
  const ratiosDesc = await leadingGroup.locator(".mk-rrg-row").evaluateAll((rows) =>
    rows.map((row) => Number.parseFloat(row.querySelectorAll(".mk-rrg-row-num")[0]!.textContent ?? "0")),
  );
  for (let idx = 1; idx < ratiosDesc.length; idx += 1) {
    expect(ratiosDesc[idx - 1]!).toBeGreaterThanOrEqual(ratiosDesc[idx]!);
  }
  await ratioHeader.click();
  const ratiosAsc = await leadingGroup.locator(".mk-rrg-row").evaluateAll((rows) =>
    rows.map((row) => Number.parseFloat(row.querySelectorAll(".mk-rrg-row-num")[0]!.textContent ?? "0")),
  );
  for (let idx = 1; idx < ratiosAsc.length; idx += 1) {
    expect(ratiosAsc[idx - 1]!).toBeLessThanOrEqual(ratiosAsc[idx]!);
  }

  await rrg.getByRole("button", { name: "RS-Momentum" }).click();
  const momDesc = await leadingGroup.locator(".mk-rrg-row").evaluateAll((rows) =>
    rows.map((row) => Number.parseFloat(row.querySelectorAll(".mk-rrg-row-num")[1]!.textContent ?? "0")),
  );
  for (let idx = 1; idx < momDesc.length; idx += 1) {
    expect(momDesc[idx - 1]!).toBeGreaterThanOrEqual(momDesc[idx]!);
  }

  await rrg.getByRole("button", { name: "1일 수익률" }).click();
  const rateDesc = await leadingGroup.locator(".mk-rrg-row").evaluateAll((rows) =>
    rows.map((row) =>
      Number.parseFloat((row.querySelectorAll(".mk-rrg-row-num")[2]!.textContent ?? "0").replace("−", "-").replace("%", "")),
    ),
  );
  for (let idx = 1; idx < rateDesc.length; idx += 1) {
    expect(rateDesc[idx - 1]!).toBeGreaterThanOrEqual(rateDesc[idx]!);
  }

  const filterGroup = rrg.getByRole("group", { name: "사분면 필터" });
  const leadingCount = twenty.filter((item) => item.quadrant === "leading").length;
  await filterGroup.locator('.mk-rrg-filter-btn[data-quadrant="leading"]').click();
  await expect(rrg.locator(".mk-rrg-row")).toHaveCount(leadingCount);
  const svgPointCount = (await rrg.locator(".mk-rrg-series").count()) + (await rrg.locator(".mk-rrg-rest").count());
  expect(svgPointCount).toBe(leadingCount);
  expect(marketOverviewScopedCalls(scenario, "pro", "all")).toBe(1);
});

test("점이 하나뿐인 업종 계열은 화살표 대신 머리 동그라미를 그리고 날짜표를 붙이지 않는다", async ({ page, scenario }) => {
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

  const expectedTrails = Math.min(3, singlePointSectors.length);
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(expectedTrails);
  await expect(rrg.locator(".mk-rrg-head")).toHaveCount(expectedTrails);
  await expect(rrg.locator(".mk-rrg-arrow")).toHaveCount(0);
  await expect(rrg.locator(".mk-rrg-date-tag")).toHaveCount(0);
});

test("0개 사분면 칩은 비활성이고 지도 점을 키보드로 눌러도 궤적을 켜고 끌 수 있다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(
    new URL("http://host/api/market-overview/pro?scope=all"),
    "GET",
  )!.body as MarketOverviewProCard;
  if (base.rrg.status !== "ok") throw new Error("expected ok rrg fixture");
  const dates = ["2026-11-05", "2026-11-06", "2026-11-09"];
  const twoQuadrants: MarketOverviewRrgSeries[] = [
    { code: "301", name: "주도A", quadrant: "leading", changeRate: 3.1, memberCount: 12, points: [{ date: dates[0]!, rsRatio: 101.0, rsMomentum: 100.8 }, { date: dates[1]!, rsRatio: 101.5, rsMomentum: 101.1 }, { date: dates[2]!, rsRatio: 102.0, rsMomentum: 101.5 }] },
    { code: "302", name: "주도B", quadrant: "leading", changeRate: 1.2, memberCount: 9, points: [{ date: dates[0]!, rsRatio: 100.6, rsMomentum: 100.5 }, { date: dates[1]!, rsRatio: 101.2, rsMomentum: 100.9 }, { date: dates[2]!, rsRatio: 101.8, rsMomentum: 101.2 }] },
    { code: "303", name: "소외C", quadrant: "lagging", changeRate: -1.7, memberCount: 8, points: [{ date: dates[0]!, rsRatio: 98.5, rsMomentum: 98.8 }, { date: dates[1]!, rsRatio: 98.2, rsMomentum: 98.4 }, { date: dates[2]!, rsRatio: 98.0, rsMomentum: 98.1 }] },
    { code: "304", name: "소외D", quadrant: "lagging", changeRate: -0.3, memberCount: 7, points: [{ date: dates[0]!, rsRatio: 99.1, rsMomentum: 99.2 }, { date: dates[1]!, rsRatio: 98.9, rsMomentum: 98.9 }, { date: dates[2]!, rsRatio: 98.6, rsMomentum: 98.5 }] },
  ];
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: { ...base, rrg: { status: "ok", value: { ...base.rrg.value, themes: twoQuadrants } } },
  });

  await page.goto("/market");
  const rrg = await revealRrg(page);
  const filterGroup = rrg.getByRole("group", { name: "사분면 필터" });
  await expect(filterGroup.locator('.mk-rrg-filter-btn[data-quadrant="weakening"]')).toBeDisabled();
  await expect(filterGroup.locator('.mk-rrg-filter-btn[data-quadrant="improving"]')).toBeDisabled();

  await rrg.locator('.mk-rrg-rest[data-code="304"]').focus();
  await page.keyboard.press("Enter");
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(1);
  await expect(rrg.locator('.mk-rrg-series[data-code="304"]')).toBeVisible();
  await expect(rrg.locator('.mk-rrg-row[data-code="304"]')).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-code"))).toBe("304");

  await page.keyboard.press("Enter");
  await expect(rrg.locator(".mk-rrg-series")).toHaveCount(0);
  await expect(rrg.locator(".mk-rrg-rest")).toHaveCount(4);
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-code"))).toBe("304");

  await rrg.locator('.mk-rrg-row[data-code="301"]').click();
  await rrg.locator('.mk-rrg-row[data-code="302"]').click();
  await page.mouse.move(0, 0);
  await expect(rrg.locator('.mk-rrg-series[data-dimmed="true"]')).toHaveCount(0);
});
