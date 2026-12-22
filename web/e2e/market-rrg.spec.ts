import type { MarketOverviewProCard } from "../src/api/generated/MarketOverviewProCard";
import type { MarketOverviewRrgQuadrant } from "../src/api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../src/api/generated/MarketOverviewRrgSeries";
import { marketOverviewBaseline, marketOverviewScopedCalls } from "./fixtures/market-data";
import { rotationMap, section } from "./fixtures/market-page";
import { expect, test } from "./harness";
import type { Page } from "@playwright/test";
import type { Scenario } from "./fixtures/scenario";

const marks = (page: Page) => rotationMap(page).locator(".rt-mark[data-code]");
const mark = (page: Page, code: string) => rotationMap(page).locator(`.rt-mark[data-code="${code}"]`);
const hit = (page: Page, code: string) => mark(page, code).locator(".rt-hit");
const filterButton = (page: Page, name: RegExp) => section(page, "sectors").getByRole("group", { name: "자리 고르기" }).getByRole("button", { name });
const modeButton = (page: Page, name: string) => section(page, "sectors").getByRole("group", { name: "테마·업종" }).getByRole("button", { name, exact: true });

async function openRotation(page: Page) {
  await page.goto("/market");
  await rotationMap(page).scrollIntoViewIfNeeded();
  await expect(marks(page).first()).toBeVisible();
}

function serveRotation(scenario: Scenario, change: (value: { themes: MarketOverviewRrgSeries[]; sectors: MarketOverviewRrgSeries[] }) => { themes?: MarketOverviewRrgSeries[]; sectors?: MarketOverviewRrgSeries[] }) {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!.body as MarketOverviewProCard;
  if (base.rrg.status !== "ok") throw new Error("expected ok rrg fixture");
  const value = base.rrg.value;
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", { body: { ...base, rrg: { status: "ok", value: { ...value, ...change(value) } } } });
}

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

test("순환 지도는 네 자리 이름과 풀이, 모든 테마의 점과 꼬리, 이름표를 그리고 이름표가 자리 이름을 가리지 않는다", async ({ page, scenario }) => {
  serveRotation(scenario, () => ({ themes: syntheticThemes(40) }));
  await openRotation(page);
  const map = rotationMap(page);
  await expect(marks(page)).toHaveCount(40);
  for (const [quadrant, label] of [["improving", "강해지는 중"], ["leading", "주도"], ["lagging", "소외"], ["weakening", "힘 빠지는 중"]] as const) {
    await expect(map.locator(`.rt-quadrant[data-quadrant="${quadrant}"] b`)).toHaveText(label);
  }
  await expect(map.locator('.rt-mark[data-featured="true"]')).toHaveCount(14);
  await expect(map.locator(".rt-label").first()).toBeVisible();
  const covered = await map.evaluate((root) => {
    const corners = [...root.querySelectorAll(".rt-quadrant b")].map((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    });
    return [...root.querySelectorAll(".rt-label")].filter((node) => {
      const box = node.getBoundingClientRect();
      return corners.some((corner) => box.left < corner.right && box.right > corner.left && box.top < corner.bottom && box.bottom > corner.top);
    }).map((node) => node.textContent);
  });
  expect(covered).toEqual([]);
});

test("점에 손을 올리면 그 테마만 남기고 흐려지며 이름과 오늘 등락률이 뜨고, 누르면 손을 떼도 남고 다시 누르면 풀린다", async ({ page }) => {
  await openRotation(page);
  const biotech = hit(page, "304");
  await biotech.hover();
  await expect(rotationMap(page).locator(".rt-tip")).toContainText("바이오 신약");
  await expect(rotationMap(page).locator(".rt-tip")).toContainText("+1.42%");
  await expect(rotationMap(page).locator('.rt-mark[data-code][data-dimmed="true"]')).toHaveCount(3);

  await biotech.click();
  await page.mouse.move(0, 0);
  await expect(biotech).toHaveAttribute("aria-pressed", "true");
  await expect(rotationMap(page).locator(".rt-tip")).toContainText("바이오 신약");

  await biotech.click();
  await page.mouse.move(0, 0);
  await expect(biotech).toHaveAttribute("aria-pressed", "false");
  await expect(rotationMap(page).locator(".rt-tip")).toHaveCount(0);
  await expect(rotationMap(page).locator('.rt-mark[data-code][data-dimmed="true"]')).toHaveCount(0);
});

test("점은 키보드로 고르고 풀 수 있으며 고른 뒤에도 초점이 그 점에 남는다", async ({ page }) => {
  await openRotation(page);
  const biotech = rotationMap(page).getByRole("button", { name: "바이오 신약 강해지는 중 +1.42%" });
  await biotech.focus();
  await expect(rotationMap(page).locator(".rt-tip")).toContainText("바이오 신약");
  await page.keyboard.press("Enter");
  await expect(biotech).toHaveAttribute("aria-pressed", "true");
  await expect(biotech).toBeFocused();
  await page.keyboard.press("Space");
  await expect(biotech).toHaveAttribute("aria-pressed", "false");
  await expect(biotech).toBeFocused();
});

test("자리 단추는 종목 수를 보이고 고른 자리만 또렷이 남기며 비어 있는 자리는 누를 수 없다", async ({ page, scenario }) => {
  const themes = syntheticThemes(20).filter((theme) => theme.quadrant !== "weakening");
  const leading = themes.filter((theme) => theme.quadrant === "leading").length;
  serveRotation(scenario, () => ({ themes }));
  await openRotation(page);
  await expect(filterButton(page, /^전체/)).toHaveText(`전체 ${themes.length}`);
  await expect(filterButton(page, /^힘 빠지는 중/)).toBeDisabled();
  await filterButton(page, /^주도/).click();
  await expect(filterButton(page, /^주도/)).toHaveText(`주도 ${leading}`);
  await expect(rotationMap(page).locator('.rt-mark[data-code][data-dimmed="false"]')).toHaveCount(leading);
  await expect(rotationMap(page).locator('.rt-mark[data-code][data-dimmed="false"]:not([data-quadrant="leading"])')).toHaveCount(0);
  expect(marketOverviewScopedCalls(scenario, "pro", "all")).toBe(1);
});

test("업종으로 바꾸면 고른 자리와 고른 점이 풀리고, 점이 하나뿐인 업종도 자리에 그린다", async ({ page, scenario }) => {
  serveRotation(scenario, ({ sectors }) => ({ sectors: sectors.map((series) => ({ ...series, points: series.points.slice(-1) })) }));
  await openRotation(page);
  await filterButton(page, /^주도/).click();
  await modeButton(page, "업종").click();
  await expect(page).toHaveURL(/rrg=sectors/);
  await expect(filterButton(page, /^전체/)).toHaveAttribute("aria-pressed", "true");
  await expect(mark(page, "013").locator(".rt-head")).toBeVisible();
  await expect(rotationMap(page).locator('.rt-hit[aria-pressed="true"]')).toHaveCount(0);
});
