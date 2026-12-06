import type { Page } from "@playwright/test";
import type { MarketOverviewProCard } from "../src/api/generated/MarketOverviewProCard";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { expect, test } from "./harness";

const main = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
const rrgCard = (page: Page) => main(page).getByRole("region", { name: "로테이션 RRG", exact: true });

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
  await rrg.getByRole("group", { name: "RRG 대상" }).getByRole("button", { name: "업종" }).click();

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
