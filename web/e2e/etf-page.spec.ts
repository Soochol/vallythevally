import type { Page } from "@playwright/test";
import type { EtfAccumulation } from "../src/api/generated/EtfAccumulation";
import { ETF_DETAILS, ETF_FUNDS, etfDetailOf, withEtfMa } from "./fixtures/etf-data";
import { contrastOf, inkAndFill } from "./contrast";
import { cell, expect, test } from "./harness";
import { emulateSafeArea, expectInputsReadable, expectNoHorizontalScroll, expectSafeAreaRespected, expectTouchTargets } from "./phone";
import { selectOption } from "./select-option";

const MEGA = etfDetailOf("444200");
const FAILED = etfDetailOf("426030");

const list = (page: Page) => page.getByRole("list", { name: "ETF" });
const fundButton = (page: Page, code: string) => list(page).locator(`[data-code="${code}"]`);
const percent = (bps: number) => `${(bps / 100).toFixed(2)}%`;

test("목록 검색과 액티브 필터가 행을 줄인다", async ({ page }) => {
  await page.goto("/etf");
  await page.getByRole("button", { name: "목록" }).click();
  await expect(list(page).locator(".etf-fund")).toHaveCount(ETF_FUNDS.funds.length);

  await page.getByRole("searchbox", { name: "ETF 이름·코드 검색" }).fill("반도체");
  await expect(list(page).locator(".etf-fund")).toHaveCount(1);
  await expect(fundButton(page, "091160")).toBeVisible();

  await page.getByRole("searchbox", { name: "ETF 이름·코드 검색" }).fill("");
  await page.getByRole("group", { name: "운용 방식" }).getByRole("button", { name: "액티브" }).click();
  await expect(list(page).locator(".etf-fund")).toHaveCount(2);
  await expect(fundButton(page, "091160")).toHaveCount(0);

  await selectOption(page.getByRole("combobox", { name: "운용사" }), "신한자산운용");
  await expect(list(page).locator(".etf-fund")).toHaveCount(1);
  await expect(fundButton(page, "444200")).toBeVisible();
});

test("ETF를 고르면 주소가 /etf?code=...가 되고 새로 고침해도 같은 ETF가 열린다", async ({ page }) => {
  await page.goto("/etf");
  await page.getByRole("button", { name: "목록" }).click();
  await fundButton(page, "444200").click();
  await expect(page).toHaveURL(/\/etf\?code=444200&tab=holdings$/);
  await expect(page.getByRole("heading", { name: MEGA.fund.name, level: 2 })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/code=444200/);
  await expect(page.getByRole("heading", { name: MEGA.fund.name, level: 2 })).toBeVisible();
  await expect(fundButton(page, "444200")).toHaveAttribute("aria-pressed", "true");
});

test("요약 4칸과 트리맵·표가 응답 값과 맞다", async ({ page }) => {
  await page.goto("/etf?code=444200&tab=holdings");
  const summary = page.getByLabel("요약 지표");
  await expect(summary).toContainText("종목 수");
  await expect(summary.locator(".etf-entity-stat").nth(0).locator("dd")).toHaveText(`${MEGA.fund.holdingsCount}개`);
  await expect(summary.locator(".etf-entity-stat").nth(1).locator("dd")).toHaveText(percent(MEGA.fund.top5WeightBps));
  await expect(summary.locator(".etf-entity-stat").nth(2).locator("dd")).toHaveText(MEGA.fund.effectiveHoldings.toFixed(1));
  await expect(summary.locator(".etf-entity-stat").nth(3).locator("dd")).toHaveText("67% · 33%");

  const treemap = page.getByRole("group", { name: "구성 종목 트리맵" });
  await expect(treemap.getByRole("button")).toHaveCount(MEGA.holdings.length);
  for (const h of MEGA.holdings) await expect(treemap.locator(`[data-code="${h.code}"]`)).toHaveAttribute("aria-label", `${h.name} ${percent(h.weightBps)}`);

  const rows = page.getByRole("table", { name: "구성 종목 표" }).locator("tbody tr");
  await expect(rows).toHaveCount(MEGA.holdings.length);
  const ranked = MEGA.holdings.toSorted((a, b) => b.weightBps - a.weightBps);
  let cumulative = 0;
  for (const [i, h] of ranked.entries()) {
    cumulative += h.weightBps;
    await expect(rows.nth(i).locator(".etf-rank")).toHaveText(String(i + 1));
    await expect(rows.nth(i).locator(".etf-cumulative")).toHaveText(percent(cumulative));
    await expect(rows.nth(i)).toContainText(h.name);
    await expect(rows.nth(i)).toContainText(percent(h.weightBps));
  }

  const curve = page.getByRole("img", { name: /^누적 비중 곡선/ });
  const top5 = MEGA.fund.top5WeightBps;
  await expect(curve.locator('[data-rank="5"]')).toHaveAttribute("data-cumulative-bps", String(top5));
});

test("트리맵 칸을 누르면 연동 색 차트에 그 종목이 열린다", async ({ page }) => {
  await page.goto("/etf?code=444200");
  await page.getByRole("group", { name: "구성 종목 트리맵" }).locator('[data-code="000660"]').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스/);
});

test("표 행을 누르면 연동 색 차트에 그 종목이 열린다", async ({ page }) => {
  await page.goto("/etf?code=091160");
  await page.getByRole("table", { name: "구성 종목 표" }).locator('tr[data-code="005930"]').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
});

test("출처가 갱신 실패면 '갱신 실패'와 마지막 성공 기준일이 보인다", async ({ page }) => {
  await page.goto("/etf?code=444200");
  const freshness = page.getByRole("status", { name: "자료 신선도" });
  await expect(freshness).toHaveText(`자료 출처 스냅샷 · 기준일 ${MEGA.fund.status.holdingsAsOf}`);

  await fundButton(page, "426030").click();
  await expect(freshness).toContainText("갱신 실패");
  await expect(freshness).toContainText(`마지막 성공 기준일 ${FAILED.fund.status.holdingsAsOf}`);
});

test("이평선 칸이 있으면 점 3개가 상태대로 보이고, null이면 빈 자리다", async ({ page, scenario }) => {
  await page.goto("/etf?code=444200");
  const samsung = page.getByRole("table", { name: "구성 종목 표" }).locator('tr[data-code="005930"]');
  await expect(samsung.getByRole("img")).toHaveCount(3);
  await expect(samsung.getByRole("img", { name: "20일선 상회" })).toHaveAttribute("data-state", "above");
  await expect(samsung.getByRole("img", { name: "60일선 하회" })).toHaveAttribute("data-state", "below");
  await expect(samsung.getByRole("img", { name: "120일선 일치" })).toHaveAttribute("data-state", "equal");

  const row = page.getByRole("table", { name: "구성 종목 표" }).locator('tr[data-code="051910"]');
  await expect(row.getByRole("img")).toHaveCount(0);
  await expect(row.locator(".etf-ma-slot")).toHaveCount(3);

  scenario.reply("/api/etf/funds/091160", { body: withEtfMa("091160", { ma20: "below", ma60: null, ma120: "above" }) });
  await page.goto("/etf?code=091160");
  const semi = page.getByRole("table", { name: "구성 종목 표" }).locator('tr[data-code="000660"]');
  await expect(semi.getByRole("img")).toHaveCount(2);
  await expect(semi.locator(".etf-ma-slot")).toHaveCount(3);
});

test("없는 코드로 오면 목록과 '찾을 수 없음' 안내가 보인다", async ({ page }) => {
  await page.goto("/etf?code=999999");
  await expect(page.getByText("찾을 수 없음", { exact: true })).toBeVisible();
  await expect(list(page).locator(".etf-fund")).toHaveCount(ETF_DETAILS.length);
  await fundButton(page, "091160").click();
  await expect(page).toHaveURL(/code=091160/);
  await expect(page.getByText("찾을 수 없음", { exact: true })).toHaveCount(0);
});

test("편입 변경 탭은 주소에 남고 구성 탭으로 돌아올 수 있다", async ({ page }) => {
  await page.goto("/etf?code=444200&tab=history");
  await expect(page.getByRole("tab", { name: "편입 변경" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "구성" }).click();
  await expect(page).toHaveURL(/tab=holdings/);
  await expect(page.getByRole("group", { name: "구성 종목 트리맵" })).toBeVisible();
});

const withHoldingCount = (count: number) => {
  const extra = Array.from({ length: count - MEGA.holdings.length }, (_, index) => ({ code: `9${String(index).padStart(5, "0")}`, name: `보강종목${index + 1}`, weightBps: 90 - index, ma: { ma20: null, ma60: null, ma120: null } }));
  return { ...MEGA, holdings: [...MEGA.holdings, ...extra] };
};

const syntheticSellAccumulation = (rowCount: number): EtfAccumulation => {
  const samyangContributors: EtfAccumulation["rows"][number]["contributors"] = [
    { fundCode: "0091P0", fundName: "TIME K컬처액티브", style: "active", kind: "removed", realChange: null, beforeWeightBps: 412, afterWeightBps: null },
    { fundCode: "495230", fundName: "TIME 코리아밸류업액티브", style: "active", kind: "decreased", realChange: -0.183, beforeWeightBps: 268, afterWeightBps: 219 },
    { fundCode: "385720", fundName: "TIME 코스피액티브", style: "active", kind: "decreased", realChange: -0.121, beforeWeightBps: 305, afterWeightBps: 268 },
    { fundCode: "495330", fundName: "KoAct 코리아밸류업액티브", style: "active", kind: "removed", realChange: null, beforeWeightBps: 190, afterWeightBps: null },
    { fundCode: "441800", fundName: "TIME Korea플러스배당액티브", style: "active", kind: "decreased", realChange: -0.064, beforeWeightBps: 233, afterWeightBps: 218 },
  ];
  const rows: EtfAccumulation["rows"] = Array.from({ length: rowCount }, (_, index) => {
    if (index === 0) {
      return {
        code: "222800",
        name: "심텍",
        buyingEtfCount: 0,
        addedEtfCount: 0,
        increasedEtfCount: 0,
        sellingEtfCount: 7,
        removedEtfCount: 3,
        decreasedEtfCount: 4,
        medianRealChange: -0.184,
        ma: { ma20: "below", ma60: "below", ma120: "below" },
        contributors: samyangContributors.slice(0, 3),
      };
    }
    if (index === 1) {
      return {
        code: "003230",
        name: "삼양식품",
        buyingEtfCount: 0,
        addedEtfCount: 0,
        increasedEtfCount: 0,
        sellingEtfCount: 5,
        removedEtfCount: 2,
        decreasedEtfCount: 3,
        medianRealChange: -0.121,
        ma: { ma20: "below", ma60: "above", ma120: "above" },
        contributors: samyangContributors,
      };
    }
    return {
      code: String(100000 + index * 37).padStart(6, "0"),
      name: index === 2 ? "파마리서치" : `매도종목${index + 1}`,
      buyingEtfCount: 0,
      addedEtfCount: 0,
      increasedEtfCount: 0,
      sellingEtfCount: Math.max(1, 5 - Math.floor(index / 8)),
      removedEtfCount: index % 3 === 0 ? 1 : 0,
      decreasedEtfCount: Math.max(1, 4 - Math.floor(index / 8)),
      medianRealChange: -(0.04 + (index % 15) * 0.01),
      ma: { ma20: "below", ma60: "below", ma120: "above" },
      contributors: samyangContributors.slice(0, 2),
    };
  });
  return {
    window: 5,
    style: "active",
    direction: "sell",
    fromDate: "2026-11-11",
    toDate: "2026-11-18",
    collectedDays: 6,
    maAsOf: "2026-11-18",
    rows,
  };
};

const syntheticBuyAccumulation236 = (): EtfAccumulation => {
  const counts = [
    14, 12, 11, 10, 9, 9, 8, 8, 7, 7, 6, 6, 6, 5, 5,
    ...Array<number>(12).fill(4),
    ...Array<number>(18).fill(3),
    ...Array<number>(45).fill(2),
    ...Array<number>(146).fill(1),
  ];
  const sampleFunds = [
    { fundCode: "444200", fundName: "SOL AI반도체소부장액티브" },
    { fundCode: "091160", fundName: "KODEX 반도체" },
    { fundCode: "426030", fundName: "TIME 코스피액티브" },
    { fundCode: "385720", fundName: "KoAct 바이오헬스케어액티브" },
  ];
  const rows: EtfAccumulation["rows"] = counts.map((count, index) => {
    const isNull = index === 18 || (count <= 2 && index % 11 === 0);
    const mag =
      index === 2
        ? 0.95
        : count === 1 && index % 47 === 0
          ? 1.45
          : index < 15
            ? 0.08 + ((index * 7) % 10) * 0.035
            : 0.015 + ((index * 13) % 25) * 0.01;
    const edge = isNull ? count : count > 1 && index % 3 === 0 ? 1 : 0;
    const contributors = Array.from({ length: Math.min(count, sampleFunds.length) }, (_, idx) => {
      const fund = sampleFunds[idx]!;
      if (idx < edge) {
        return {
          fundCode: fund.fundCode,
          fundName: fund.fundName,
          style: "active" as const,
          kind: "added" as const,
          realChange: null,
          beforeWeightBps: null,
          afterWeightBps: 120 + idx * 45,
        };
      }
      const before = 160 + idx * 60;
      return {
        fundCode: fund.fundCode,
        fundName: fund.fundName,
        style: "active" as const,
        kind: "increased" as const,
        realChange: mag,
        beforeWeightBps: before,
        afterWeightBps: Math.round(before * (1 + mag)),
      };
    });
    return {
      code: String(100000 + ((index * 3571 + 13) % 899999)).padStart(6, "0"),
      name: `매집종목${String(index + 1).padStart(3, "0")}`,
      buyingEtfCount: count,
      addedEtfCount: edge,
      increasedEtfCount: count - edge,
      sellingEtfCount: 0,
      removedEtfCount: 0,
      decreasedEtfCount: 0,
      medianRealChange: isNull ? null : mag,
      ma: {
        ma20: index % 2 === 0 ? "above" : "below",
        ma60: index % 3 === 0 ? "above" : "below",
        ma120: index % 4 === 0 ? "above" : "below",
      },
      contributors,
    };
  });
  return {
    window: 5,
    style: "active",
    direction: "buy",
    fromDate: "2026-11-11",
    toDate: "2026-11-18",
    collectedDays: 6,
    maAsOf: "2026-11-18",
    rows,
  };
};

test.describe("1440×900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("트리맵의 모든 글자 타일은 글자와 바탕 대비가 4.5:1 이상이다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    const tiles = page.getByRole("group", { name: "구성 종목 트리맵" }).locator('.etf-tile:not([data-label="none"])');
    await expect.poll(() => tiles.count()).toBeGreaterThan(0);
    const pairs = await inkAndFill(tiles);
    for (const pair of pairs) expect(pair.opacity).toBe("1");
    for (const ratio of await contrastOf(page, pairs)) expect(ratio).toBeGreaterThanOrEqual(4.5);
    const labels = page.getByRole("group", { name: "구성 종목 트리맵" }).locator(".etf-tile-name, .etf-tile-weight");
    for (const opacity of await labels.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).opacity))) expect(opacity).toBe("1");
  });

  test("누적 곡선의 글자는 11px 이상이고 상위 5와 상위 10 표식이 겹치지 않는다", async ({ page, scenario }) => {
    scenario.reply("/api/etf/funds/444200", { body: withHoldingCount(14) });
    await page.goto("/etf?code=444200");
    const curve = page.getByRole("img", { name: /^누적 비중 곡선/ });
    await expect(curve.locator('[data-rank="10"] text')).toBeVisible();
    for (const size of await curve.locator("text").evaluateAll((nodes) => nodes.map((node) => parseFloat(getComputedStyle(node).fontSize)))) expect(size).toBeGreaterThanOrEqual(11);
    const [five, ten] = await Promise.all(["5", "10"].map((rank) => curve.locator(`[data-rank="${rank}"] text`).evaluate((node) => {
      const box = node.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    })));
    const apart = five!.right <= ten!.left || ten!.right <= five!.left || five!.bottom <= ten!.top || ten!.bottom <= five!.top;
    expect(apart).toBe(true);
    const box = await page.locator(".etf-curve-box").boundingBox();
    expect(box!.height).toBeGreaterThan(150);
  });

  test("ETF 화면에는 브라우저 기본 select가 없다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    await expect(list(page).locator(".etf-fund").first()).toBeVisible();
    await expect(page.locator("select")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "운용사" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "정렬" })).toBeVisible();
    await page.getByRole("tab", { name: "역추적" }).click();
    await expect(page.locator("select")).toHaveCount(0);
  });

  test("정렬을 바꾸면 목록 순서가 바뀐다", async ({ page }) => {
    await page.goto("/etf");
    await page.getByRole("button", { name: "목록" }).click();
    const codes = () => list(page).locator("[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
    const byTop5 = ETF_FUNDS.funds.toSorted((a, b) => b.top5WeightBps - a.top5WeightBps).map((fund) => fund.code);
    await selectOption(page.getByRole("combobox", { name: "정렬" }), "top5");
    await expect.poll(codes).toEqual(byTop5);
  });

  test("목록에서 비교 토글로 둘을 담으면 칩 둘과 겹침 보기가 보인다", async ({ page }) => {
    await page.goto("/etf");
    await page.getByRole("button", { name: "목록" }).click();
    const toggle = (code: string) => page.locator(`.etf-compare[data-basket-code="${code}"]`);
    await expect(page.getByRole("list", { name: "비교 바구니" })).toHaveCount(0);
    await toggle("444200").click();
    await expect(page.getByRole("button", { name: "겹침 보기" })).toBeDisabled();
    await toggle("091160").click();
    await expect(toggle("444200")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("list", { name: "비교 바구니" }).locator("li")).toHaveCount(2);
    const overlap = page.getByRole("button", { name: "겹침 보기" });
    await expect(overlap).toBeEnabled();
    expect((await toggle("444200").boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await overlap.click();
    await expect(page).toHaveURL(/tab=overlap&basket=444200%2C091160$/);
    await expect(page.getByRole("table", { name: "겹침 행렬" })).toBeVisible();
  });

  test("고른 줄의 보조 글자는 대비가 4.5:1 이상이다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    const picked = fundButton(page, "444200");
    await expect(picked).toHaveAttribute("aria-pressed", "true");
    const subs = picked.locator(".etf-fund-code, .etf-fund-meta, .etf-fund-issuer, .etf-conc-value");
    const inks = await subs.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color));
    const fill = await picked.evaluate((node) => getComputedStyle(node).backgroundColor);
    const surface = await page.locator(".etf-rail").evaluate((node) => getComputedStyle(node).backgroundColor);
    const ratios = await contrastOf(page, inks.map((ink) => ({ ink, fill, opacity: "1" })), surface);
    expect(ratios.length).toBeGreaterThan(0);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  test("구성 표는 스무 줄까지 보이고 모두 보기로 펼치며 이평선 범례가 있다", async ({ page, scenario }) => {
    scenario.reply("/api/etf/funds/444200", { body: withHoldingCount(26) });
    await page.goto("/etf?code=444200");
    const rows = page.getByRole("table", { name: "구성 종목 표" }).locator("tbody tr");
    await expect(rows).toHaveCount(20);
    await expect(page.locator(".etf-ma-legend")).toContainText("▲ 위");
    await expect(page.locator(".etf-ma-legend")).toContainText("▼ 아래");
    await expect(page.locator(".etf-ma-legend")).toContainText("– 같음");
    await expect(page.locator(".etf-table-wrap").first()).not.toHaveAttribute("data-scroll");
    await page.getByRole("button", { name: "모두 보기 (26개)" }).click();
    await expect(rows).toHaveCount(26);
    await expect(page.locator('tr[data-code="005930"] [data-state="above"]').first()).toHaveText("▲");
  });

  test("기본 데스크톱 진입은 동시 매집 레이더를 보이고 수집일이 2일 미만이면 첫 ETF 구성으로 폴백한다", async ({ page, scenario }) => {
    await page.goto("/etf");
    await expect(page.getByRole("tab", { name: "동시 매집" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("table", { name: "동시 매집 종목 표" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(0);

    scenario.reply("/api/etf/accumulation", {
      body: { window: 5, style: "active", direction: "buy", fromDate: null, toDate: null, collectedDays: 1, maAsOf: null, rows: [] },
    });
    await page.goto("/etf");
    await expect(page).toHaveURL(/\/etf$/);
    await expect(page.getByRole("tab", { name: "구성" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: MEGA.fund.name, level: 2 })).toBeVisible();
  });

  test("트리맵 3-렌즈 전환 시 4.5:1 대비를 유지하고 호버가 누적 곡선과 표를 동기화한다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=holdings");
    const treemap = page.getByRole("group", { name: "구성 종목 트리맵" });
    const lensGroup = page.getByRole("group", { name: "트리맵 렌즈" });

    for (const lensLabel of ["이평선 추세", "최근 매집", "비중 강도"]) {
      await lensGroup.getByRole("button", { name: lensLabel }).click();
      const tiles = treemap.locator('.etf-tile:not([data-label="none"])');
      await expect.poll(() => tiles.count()).toBeGreaterThan(0);
      const pairs = await inkAndFill(tiles);
      for (const pair of pairs) expect(pair.opacity).toBe("1");
      for (const ratio of await contrastOf(page, pairs)) expect(ratio).toBeGreaterThanOrEqual(4.5);
    }

    await treemap.locator('[data-code="005930"]').hover();
    await expect(page.getByRole("img", { name: /^누적 비중 곡선/ }).locator('[data-hover-rank="2"]')).toBeVisible();
    await expect(page.getByRole("table", { name: "구성 종목 표" }).locator('tr[data-code="005930"]')).toHaveAttribute("data-highlighted", "true");

    await page.getByRole("table", { name: "구성 종목 표" }).getByRole("button", { name: "삼성전자 역추적" }).click();
    await expect(page).toHaveURL(/tab=reverse&stock=005930/);
    await expect(page.getByRole("table", { name: "담은 ETF 표" })).toBeVisible();
  });

  test("도움말 버튼 클릭으로 설명 팝오버가 열리고 Escape·Tab·바깥 클릭으로 닫히며 바깥 클릭을 삼키지 않는다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=holdings");
    const helpBtn = page.getByRole("button", { name: "실효 종목 수 설명" });
    await expect(helpBtn).toHaveAttribute("aria-expanded", "false");
    await expect(helpBtn).not.toHaveAttribute("title");

    await helpBtn.click();
    const popover = page.getByRole("dialog", { name: "실효 종목 수 설명" });
    await expect(popover).toBeVisible();
    await expect(popover).toContainText("1 ÷ Σ(비중²)");
    await expect(helpBtn).toHaveAttribute("aria-expanded", "true");

    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(helpBtn).toHaveAttribute("aria-expanded", "false");
    await expect(helpBtn).toBeFocused();

    await helpBtn.click();
    await expect(popover).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(popover).toHaveCount(0);

    await helpBtn.click();
    await expect(popover).toBeVisible();
    await page.getByRole("tab", { name: "편입 변경" }).click();
    await expect(popover).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "편입 변경" })).toHaveAttribute("aria-selected", "true");
  });

  test("목록의 최근 리밸런싱 배지는 선택·비선택 모두 4.5:1 대비를 지키고 최근 리밸런싱순으로 정렬된다", async ({ page }) => {
    await page.goto("/etf");
    await page.getByRole("button", { name: "목록" }).click();
    const megaRow = fundButton(page, "444200");
    const activity = megaRow.locator(".etf-fund-activity");
    await expect(activity).toBeVisible();
    await expect(activity).toContainText("▲2");
    await expect(activity).toContainText("▼2");

    const surface = await page.locator(".etf-rail").evaluate((node) => getComputedStyle(node).backgroundColor);
    const defaultInks = await activity.locator("span").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color));
    const defaultFill = await megaRow.evaluate((node) => getComputedStyle(node).backgroundColor);
    for (const ratio of await contrastOf(page, defaultInks.map((ink) => ({ ink, fill: defaultFill, opacity: "1" })), surface)) {
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }

    await megaRow.click();
    await expect(megaRow).toHaveAttribute("aria-pressed", "true");
    const selectedInks = await activity.locator("span").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color));
    const selectedFill = await megaRow.evaluate((node) => getComputedStyle(node).backgroundColor);
    for (const ratio of await contrastOf(page, selectedInks.map((ink) => ({ ink, fill: selectedFill, opacity: "1" })), surface)) {
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }

    await selectOption(page.getByRole("combobox", { name: "정렬" }), "activity");
    const codes = () => list(page).locator("[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
    await expect.poll(codes).toEqual(["444200", "091160", "426030"]);
  });

  test("최근 매집 렌즈는 편출 범례를 보이고 편출 타일을 줄임과 다른 색으로 칠한다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=holdings");
    await page.getByRole("group", { name: "트리맵 렌즈" }).getByRole("button", { name: "최근 매집" }).click();

    const lensBar = page.locator(".etf-lens-bar");
    await expect(lensBar).toContainText("편출");
    await expect(lensBar.locator('.etf-lens-swatch[data-swatch="warn"]')).toHaveText("편출");

    const treemap = page.getByRole("group", { name: "구성 종목 트리맵" });
    const removedTile = treemap.locator('[data-code="086520"]');
    const decreasedTile = treemap.locator('[data-code="005930"]');
    await expect(removedTile).toBeVisible();
    await expect(decreasedTile).toBeVisible();

    const [removedBg, decreasedBg] = await Promise.all([
      removedTile.evaluate((node) => getComputedStyle(node).backgroundColor),
      decreasedTile.evaluate((node) => getComputedStyle(node).backgroundColor),
    ]);
    expect(removedBg).not.toBe(decreasedBg);

    const pairs = await inkAndFill(removedTile);
    for (const ratio of await contrastOf(page, pairs)) expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  test("벤토에서 렌즈 줄·TOP 상자·고유 베팅 줄의 바탕이 카드 바탕과 다르다", async ({ page }) => {
    const bgPair = async (selector: string) =>
      page.locator(selector).first().evaluate((node) => ({
        inset: getComputedStyle(node).backgroundColor,
        card: getComputedStyle(node.closest(".etf-card")!).backgroundColor,
      }));

    await page.goto("/etf?code=444200&tab=holdings");
    for (const [theme, expectedMode] of [
      ["bento-dark", "dark"],
      ["bento-light", "light"],
    ] as const) {
      await page.evaluate((value) => localStorage.setItem("vally.theme", value), theme);
      await page.goto("/etf?code=444200&tab=holdings");
      await expect(page.locator("html")).toHaveAttribute("data-style", "bento");
      await expect(page.locator("html")).toHaveAttribute("data-theme", expectedMode);
      await expect(page.locator(".etf-lens-bar")).toBeVisible();
      const lens = await bgPair(".etf-lens-bar");
      expect(lens.inset, `${theme} 렌즈 줄`).not.toBe(lens.card);

      await page.goto("/etf?tab=flows");
      await expect(page.locator(".etf-flow-rank-box").first()).toBeVisible();
      const rankBox = await bgPair(".etf-flow-rank-box");
      expect(rankBox.inset, `${theme} TOP 상자`).not.toBe(rankBox.card);
      const tableHead = await bgPair(".etf-table th");
      expect(tableHead.inset, `${theme} 표 머리`).toBe("rgba(0, 0, 0, 0)");

      await page.goto("/etf?tab=overlap&basket=444200,091160");
      await page.getByRole("table", { name: "겹침 행렬" }).locator('[data-row="444200"][data-column="091160"]').click();
      await expect(page.locator(".etf-unique-item").first()).toBeVisible();
      const uniqueItem = await bgPair(".etf-unique-item");
      expect(uniqueItem.inset, `${theme} 고유 베팅 줄`).not.toBe(uniqueItem.card);
    }
  });

  test("시장 탭에서는 목록이 접혀 있고 목록 버튼으로 펼치며 ETF 탭으로 가면 펴진다", async ({ page }) => {
    await page.goto("/etf");
    const railToggle = page.getByRole("button", { name: "목록" });
    await expect(railToggle).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("complementary", { name: "ETF 목록" })).toHaveCount(0);

    await page.getByRole("tab", { name: "구성" }).click();
    await expect(page.getByRole("complementary", { name: "ETF 목록" })).toBeVisible();
    await expect(railToggle).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("tab", { name: "자금 흐름" }).click();
    await expect(page.getByRole("complementary", { name: "ETF 목록" })).toHaveCount(0);
    await expect(railToggle).toHaveAttribute("aria-pressed", "false");

    await railToggle.click();
    await expect(railToggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("complementary", { name: "ETF 목록" })).toBeVisible();
  });

  test("ETF를 고르지 않고 구성 탭을 누르면 첫 ETF가 열리지 않고 고르라는 안내가 보인다", async ({ page }) => {
    await page.goto("/etf");
    await page.getByRole("tab", { name: "구성" }).click();
    await expect(page).toHaveURL(/\/etf\?tab=holdings$/);
    await expect(page.getByText("ETF를 고르세요", { exact: true })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "ETF 목록" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(0);
  });

  test("목록 정렬을 종목 수순으로 바꾸면 줄 오른쪽 값이 바뀌고 필터 초기화로 돌아간다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=holdings");
    await selectOption(page.getByRole("combobox", { name: "정렬" }), "count");
    await expect(fundButton(page, "444200").locator(".etf-fund-metric")).toHaveText(`${MEGA.fund.holdingsCount}종목`);
    const reset = page.getByRole("button", { name: "필터 초기화" });
    await expect(reset).toBeVisible();
    await reset.click();
    await expect(reset).toHaveCount(0);
    await expect(fundButton(page, "444200").locator(".etf-fund-metric")).toHaveText("-");
  });

  test("1440px에서 ETF 탭 본문이 탭 줄 아래 120px 안에서 시작한다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=holdings");
    const scopeBar = page.locator(".etf-scope-bar");
    const treemapCard = page.getByRole("region", { name: "트리맵" });
    await expect(treemapCard).toBeVisible();
    const [scopeBox, treemapBox] = await Promise.all([scopeBar.boundingBox(), treemapCard.boundingBox()]);
    expect(treemapBox!.y - (scopeBox!.y + scopeBox!.height)).toBeLessThanOrEqual(120);
  });

  test("동시 매집에서 매도·20일로 바꾸고 ETF로 들어갔다가 돌아가기를 누르면 같은 조건이 남는다", async ({ page }) => {
    await page.goto("/etf");
    await page.getByRole("group", { name: "매집 방향" }).getByRole("button", { name: "동시 매도" }).click();
    await page.getByRole("group", { name: "집계 기간" }).getByRole("button", { name: "20일" }).click();
    await expect(page).toHaveURL(/dir=sell&win=20/);

    await page.getByRole("table", { name: "동시 매도 종목 표" }).locator('tr[data-code="086520"]').click();
    await page.getByRole("region", { name: "에코프로 매도 ETF 목록" }).locator('[data-fund-code="444200"]').click();
    await expect(page).toHaveURL(/code=444200&tab=holdings/);

    const backBtn = page.getByRole("button", { name: "← 동시 매집으로 돌아가기" });
    await expect(backBtn).toBeVisible();
    await backBtn.click();

    await expect(page).toHaveURL(/dir=sell&win=20/);
    await expect(page.getByRole("group", { name: "매집 방향" }).getByRole("button", { name: "동시 매도" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("group", { name: "집계 기간" }).getByRole("button", { name: "20일" })).toHaveAttribute("aria-pressed", "true");
    await expect(backBtn).toHaveCount(0);
  });

  test("주소의 dir·win·f로 열면 그 조건의 세그먼트와 칩이 눌려 있다", async ({ page }) => {
    await page.goto("/etf?dir=sell&win=20&f=added");
    await expect(page.getByRole("group", { name: "매집 방향" }).getByRole("button", { name: "동시 매도" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("group", { name: "집계 기간" }).getByRole("button", { name: "20일" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("group", { name: "동시 매집 필터" }).getByRole("button", { name: "편출 포함" })).toHaveAttribute("aria-pressed", "true");
  });

  test("목록 정렬을 순자산순으로 바꾸면 줄 오른쪽 값이 순자산이고 주소에 sort가 남아 새로 고침해도 같다", async ({ page, scenario }) => {
    scenario.reply("/api/etf/funds", {
      body: {
        funds: ETF_DETAILS.map((detail) => ({
          ...detail.fund,
          latestAumWon: detail.fund.code === "444200" ? 1_200_000_000_000 : detail.fund.code === "091160" ? 500_000_000_000 : 100_000_000_000,
        })),
      },
    });
    await page.goto("/etf?code=444200&tab=holdings");
    await selectOption(page.getByRole("combobox", { name: "정렬" }), "aum");
    await expect(page).toHaveURL(/sort=aum/);
    await expect(fundButton(page, "444200").locator(".etf-fund-metric")).toHaveText("1.20조원");
    await expect(fundButton(page, "091160").locator(".etf-fund-metric")).toHaveText("5,000억원");

    await page.reload();
    await expect(page).toHaveURL(/sort=aum/);
    await expect(fundButton(page, "444200").locator(".etf-fund-metric")).toHaveText("1.20조원");
    const codes = await list(page).locator("[data-code]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
    expect(codes).toEqual(["444200", "091160", "426030"]);
  });

  test("표 열 머리를 누르면 순서가 바뀌고 aria-sort가 따라 바뀐다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=holdings");
    const holdingsTable = page.getByRole("table", { name: "구성 종목 표" });
    const weightHeader = holdingsTable.getByRole("columnheader", { name: /비중/ }).first();
    await expect(weightHeader).toHaveAttribute("aria-sort", "none");

    await weightHeader.getByRole("button").click();
    await expect(weightHeader).toHaveAttribute("aria-sort", "descending");
    await expect(holdingsTable.locator("tbody tr").first()).toHaveAttribute("data-code", "005380");

    await weightHeader.getByRole("button").click();
    await expect(weightHeader).toHaveAttribute("aria-sort", "ascending");
    await expect(holdingsTable.locator("tbody tr").first()).toHaveAttribute("data-code", "0222D0");

    await page.goto("/etf?tab=flows");
    const flowTable = page.getByRole("table", { name: "자금 유출입 랭킹 표" });
    const aumHeader = flowTable.getByRole("columnheader", { name: /순자산총액/ });
    await expect(aumHeader).toHaveAttribute("aria-sort", "none");
    await aumHeader.getByRole("button").click();
    await expect(aumHeader).toHaveAttribute("aria-sort", "descending");
    const firstDesc = await flowTable.locator("tbody tr").first().getAttribute("data-code");

    await aumHeader.getByRole("button").click();
    await expect(aumHeader).toHaveAttribute("aria-sort", "ascending");
    const firstAsc = await flowTable.locator("tbody tr").first().getAttribute("data-code");
    expect(firstAsc).not.toBe(firstDesc);
  });

  test("자금 흐름의 대상은 Select 하나이고 토글 칩은 둘이다", async ({ page }) => {
    await page.goto("/etf?tab=flows");
    const controls = page.getByRole("region", { name: "자금 흐름 필터" });
    await expect(controls.getByRole("combobox", { name: "대상" })).toHaveCount(1);
    await expect(controls.getByRole("combobox")).toHaveCount(1);
    const chipGroup = controls.getByRole("group", { name: "자금 흐름 조건 필터" });
    await expect(chipGroup.locator(".ui-chip")).toHaveCount(2);
    await expect(chipGroup.getByRole("button", { name: "3일+ 연속" })).toBeVisible();
    await expect(chipGroup.getByRole("button", { name: "AUM 1,000억+" })).toBeVisible();
  });

  test("좌수 차트에 초점을 두고 화살표를 누르면 툴팁 날짜가 하루씩 옮겨진다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=shares");
    const stage = page.locator(".etf-shares-stage");
    await expect(stage).toBeVisible();
    await stage.focus();

    const tooltip = page.getByTestId("etf-shares-tooltip");
    await expect(tooltip).toBeVisible();
    const dateLast = await tooltip.locator("strong").textContent();

    await page.keyboard.press("ArrowLeft");
    const datePrev = await tooltip.locator("strong").textContent();
    expect(datePrev).not.toBe(dateLast);

    await page.keyboard.press("ArrowRight");
    await expect(tooltip.locator("strong")).toHaveText(dateLast!);
  });

  test("편입 변경 날짜 띠는 한 줄이고 높이가 날짜 수와 무관하다", async ({ page, scenario }) => {
    const pairs30 = Array.from({ length: 30 }, (_, index) => {
      const day = String(30 - index).padStart(2, "0");
      const prevDay = String(Math.max(1, 29 - index)).padStart(2, "0");
      return {
        before: `2026-10-${prevDay}`,
        after: `2026-10-${day}`,
        commonScale: 1,
        added: 1,
        removed: 0,
        increased: 2,
        decreased: 1,
      };
    });
    scenario.reply("/api/etf/funds/444200/history", {
      body: { code: "444200", firstCollectedOn: "2026-10-01", pairs: pairs30 },
    });
    await page.goto("/etf?code=444200&tab=history");
    const timeline = page.locator(".etf-timeline");
    const buttons = timeline.getByRole("button");
    await expect(buttons).toHaveCount(30);
    const tops = await buttons.evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
    const box = await timeline.boundingBox();
    expect(box!.height).toBeLessThanOrEqual(84);
  });

  test("동시 매도 순위표는 10행 고정 sticky 스크롤이고 1440×900에서 sel 선택 시 스크롤 없이 첫 ETF 카드가 보인다", async ({ page, scenario }) => {
    scenario.reply("/api/etf/accumulation", { body: syntheticSellAccumulation(45) });
    await page.goto("/etf?dir=sell&sel=003230");

    const table = page.getByRole("table", { name: "동시 매도 종목 표" });
    await expect(table.locator("tbody tr")).toHaveCount(45);
    await expect(page.getByRole("button", { name: /모두 보기/ })).toHaveCount(0);

    const detail = page.getByRole("region", { name: "삼양식품 매도 ETF 목록" });
    const firstCard = detail.locator(".etf-acc-contrib-item").first();
    await expect(firstCard).toBeVisible();

    const scrollTop = await page.locator(".page-stage").evaluate((node) => node.scrollTop);
    expect(scrollTop).toBe(0);

    const [stageBox, cardBox] = await Promise.all([
      page.locator(".page-stage").boundingBox(),
      firstCard.boundingBox(),
    ]);
    const fold = stageBox!.y + stageBox!.height;
    expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(fold + 1);

    const scroller = page.getByRole("region", { name: "동시 매도 순위 45종목" });
    const metrics = await scroller.evaluate((node) => {
      const thead = node.querySelector("thead");
      const firstRow = node.querySelector("tbody tr");
      return {
        scrollerHeight: node.getBoundingClientRect().height,
        theadHeight: thead ? thead.getBoundingClientRect().height : 0,
        rowHeight: firstRow ? firstRow.getBoundingClientRect().height : 0,
        overflowX: node.scrollWidth - node.clientWidth,
      };
    });
    expect(Math.abs(metrics.scrollerHeight - (metrics.theadHeight + 10 * metrics.rowHeight))).toBeLessThanOrEqual(1);
    expect(metrics.overflowX).toBeLessThanOrEqual(1);

    const sticky = await scroller.evaluate((node) => {
      node.scrollTop = 200;
      const th = node.querySelector("thead th");
      const firstRow = node.querySelector("tbody tr");
      const scrollerTop = node.getBoundingClientRect().top;
      return {
        scrollTop: node.scrollTop,
        thOffset: th ? th.getBoundingClientRect().top - scrollerTop : 999,
        firstRowOffset: firstRow ? firstRow.getBoundingClientRect().top - scrollerTop : 999,
      };
    });
    expect(sticky.scrollTop).toBeGreaterThan(0);
    expect(Math.abs(sticky.thOffset)).toBeLessThanOrEqual(1);
    expect(sticky.firstRowOffset).toBeLessThan(0);

    await scroller.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("region", { name: "파마리서치 매도 ETF 목록" })).toBeVisible();
  });
});

test.describe("1280×900 컨빅션 레이더 v2", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("236행 합성 응답에서 콘솔 오류 0·가로 넘침 0·버블 20 이하·라벨 8 이하·라벨 겹침 0이고 버블↔행 연동과 드래그 확대·더블클릭 복귀가 동작한다", async ({ page, scenario }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => errors.push(err.message));

    const data236 = syntheticBuyAccumulation236();
    scenario.reply("/api/etf/accumulation", { body: data236 });
    await page.goto("/etf");

    const radarSection = page.getByRole("region", { name: "컨빅션 버블 레이더" });
    await expect(radarSection).toBeVisible();
    const top5Strip = page.getByRole("group", { name: "핵심 컨빅션 Top 5" });
    await expect(top5Strip.getByRole("button")).toHaveCount(5);
    const secondTopCard = top5Strip.getByRole("button").nth(1);
    await secondTopCard.click();
    await expect(secondTopCard).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("region", { name: `${data236.rows[1]!.name} 매집 ETF 목록` })).toBeVisible();
    await secondTopCard.click();
    await expect(secondTopCard).toHaveAttribute("aria-pressed", "false");

    const bubbles = radarSection.locator(".etf-radar-bubble");
    await expect(bubbles).toHaveCount(20);

    const labels = radarSection.locator(".etf-radar-label");
    const labelBoxes = await labels.evaluateAll((nodes) =>
      nodes.map((node) => {
        const b = node.getBoundingClientRect();
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
      }),
    );
    expect(labelBoxes.length).toBeGreaterThan(0);
    expect(labelBoxes.length).toBeLessThanOrEqual(8);
    for (let i = 0; i < labelBoxes.length; i += 1) {
      for (let j = i + 1; j < labelBoxes.length; j += 1) {
        const a = labelBoxes[i]!;
        const b = labelBoxes[j]!;
        const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        expect(overlap).toBe(false);
      }
    }

    const docOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(docOverflow).toBeLessThanOrEqual(1);

    const targetBubble = bubbles.first();
    const targetCode = (await targetBubble.getAttribute("data-bubble-code"))!;
    const targetRowData = data236.rows.find((row) => row.code === targetCode)!;
    const bubbleCenter = await targetBubble.locator(".etf-radar-circle").evaluate((node) => {
      const b = node.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
    await page.mouse.click(bubbleCenter.x, bubbleCenter.y);

    const inspector = page.getByRole("region", { name: `${targetRowData.name} 매집 ETF 목록` });
    await expect(inspector).toBeVisible();
    const scroller = page.getByRole("region", { name: "동시 매집 순위 236종목" });
    const selectedTr = scroller.locator(`tr[data-code="${targetCode}"]`);
    await expect(selectedTr).toHaveAttribute("aria-expanded", "true");
    const [scBox, trBox] = await Promise.all([scroller.boundingBox(), selectedTr.boundingBox()]);
    expect(trBox!.y).toBeGreaterThanOrEqual(scBox!.y - 1);
    expect(trBox!.y + trBox!.height).toBeLessThanOrEqual(scBox!.y + scBox!.height + 1);

    const secondBubbleCode = (await bubbles.nth(1).getAttribute("data-bubble-code"))!;
    await scroller.locator(`tr[data-code="${secondBubbleCode}"]`).hover();
    await expect(radarSection.locator(`[data-bubble-code="${secondBubbleCode}"]`)).toHaveAttribute("data-hovered", "true");

    const overlay = radarSection.getByTestId("etf-radar-overlay");
    const ovBox = (await overlay.boundingBox())!;
    await page.mouse.move(ovBox.x + ovBox.width * 0.45, ovBox.y + ovBox.height * 0.15);
    await page.mouse.down();
    await page.mouse.move(ovBox.x + ovBox.width * 0.85, ovBox.y + ovBox.height * 0.55, { steps: 6 });
    await page.mouse.up();

    await expect(radarSection.getByRole("button", { name: "직접 확대 ✕" })).toBeVisible();
    const zoomedCount = await page.getByRole("table", { name: "동시 매집 종목 표" }).locator("tbody tr").count();
    expect(zoomedCount).toBeLessThan(236);

    await page.mouse.dblclick(ovBox.x + ovBox.width * 0.5, ovBox.y + ovBox.height * 0.5);
    await expect(page.getByRole("table", { name: "동시 매집 종목 표" }).locator("tbody tr")).toHaveCount(236);
    expect(errors).toEqual([]);
  });

  test("다크·라이트 테마에서 레이더 라벨과 눈금 글자가 대비 4.5:1 이상이고 11px 이상이다", async ({ page, scenario }) => {
    scenario.reply("/api/etf/accumulation", { body: syntheticBuyAccumulation236() });
    await page.goto("/etf");
    for (const [theme, expectedMode] of [
      ["editorial-dark", "dark"],
      ["editorial-light", "light"],
    ] as const) {
      if (theme !== "editorial-dark") {
        await page.evaluate((value) => localStorage.setItem("vally.theme", value), theme);
        await page.reload();
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", expectedMode);
      const radarSection = page.getByRole("region", { name: "컨빅션 버블 레이더" });
      await expect(radarSection.locator(".etf-radar-label").first()).toBeVisible();

      const stageBg = await radarSection.locator(".etf-radar-stage").evaluate((node) => getComputedStyle(node).backgroundColor);
      const textMetrics = await radarSection.locator(".etf-radar-label, .etf-radar-tick").evaluateAll((nodes) =>
        nodes.map((node) => {
          const style = getComputedStyle(node);
          return {
            ink: style.fill,
            fontSize: parseFloat(style.fontSize),
          };
        }),
      );
      expect(textMetrics.length).toBeGreaterThan(0);
      for (const item of textMetrics) expect(item.fontSize).toBeGreaterThanOrEqual(11);
      const ratios = await contrastOf(
        page,
        textMetrics.map((item) => ({ ink: item.ink, fill: stageBg, opacity: "1" })),
        stageBg,
      );
      for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
  });
});

test.describe("390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("ETF를 고르면 상세만 보이고 목록 버튼으로 돌아간다", async ({ page }) => {
    await page.goto("/etf");
    await expect(list(page)).toBeVisible();
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(0);
    const firstItem = list(page).locator(".etf-item").first();
    expect((await firstItem.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await expectInputsReadable(page);

    await fundButton(page, "444200").click();
    await expect(page.getByRole("heading", { name: MEGA.fund.name, level: 2 })).toBeVisible();
    await expect(list(page)).toBeHidden();
    const backBtn = page.getByRole("button", { name: "목록", exact: true });
    expect((await backBtn.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await backBtn.click();
    await expect(list(page)).toBeVisible();
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(0);
  });

  test("주소에 code가 있으면 상세를 연다", async ({ page }) => {
    await page.goto("/etf?code=091160");
    await expect(page.getByRole("heading", { name: "KODEX 반도체", level: 2 })).toBeVisible();
    await expect(list(page)).toBeHidden();
  });

  test("390px 상세에서 비교 독이 탭 줄 위 safe-area 안에 놓이고 구성 종목이 두 줄 목록으로 보인다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=holdings&basket=444200,091160");
    await emulateSafeArea(page);
    const dock = page.getByRole("region", { name: "비교 바구니 관리", exact: true });
    await expect(dock).toBeVisible();
    await expect(page.getByRole("list", { name: "비교 바구니" }).locator("li")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "겹침 보기" })).toBeVisible();

    const phoneTabs = page.getByRole("navigation", { name: "휴대폰 탭" });
    const [dockBox, tabsBox] = [(await dock.boundingBox())!, (await phoneTabs.boundingBox())!];
    expect(dockBox.y + dockBox.height).toBeLessThanOrEqual(tabsBox.y + 1);
    await expectSafeAreaRespected(page, dock);

    const tabs = page.getByRole("tablist", { name: "ETF 상세" }).getByRole("tab");
    const tops = await tabs.evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);

    const holdingsList = page.getByRole("list", { name: "구성 종목 목록" });
    await expect(holdingsList).toBeVisible();
    expect((await holdingsList.locator(".etf-holding-row").first().boundingBox())!.height).toBeGreaterThanOrEqual(56);
    await expectTouchTargets(page, { allow: [".etf-tile"] });
    await expectNoHorizontalScroll(page);
  });

  test("390px 동시 매집에서 레이더 → 선택 종목 → 표 순서로 배치되고 236행 가로 넘침 0·라벨 겹침 0·표 높이 50dvh 이하·동작 버튼 44px 이상이다", async ({ page, scenario }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => errors.push(err.message));

    scenario.reply("/api/etf/accumulation", { body: syntheticSellAccumulation(20) });
    await page.goto("/etf?tab=accumulation&dir=sell&sel=003230");

    const tableSection = page.getByRole("region", { name: "동시 매도 종목" });
    const detailSection = page.getByRole("region", { name: "삼양식품 매도 ETF 목록" });
    const radarSection = page.getByRole("region", { name: "컨빅션 버블 레이더" });
    await expect(radarSection).toBeVisible();
    await expect(detailSection).toBeVisible();
    await expect(tableSection).toBeVisible();

    const [radarBox, detailBox, tableBox, scrollerBox, actionBox] = await Promise.all([
      radarSection.boundingBox(),
      detailSection.boundingBox(),
      tableSection.boundingBox(),
      page.getByRole("region", { name: "동시 매도 순위 20종목" }).boundingBox(),
      tableSection.locator(".etf-row-actions .btn").first().boundingBox(),
    ]);
    expect(radarBox!.y).toBeLessThan(detailBox!.y);
    expect(detailBox!.y).toBeLessThan(tableBox!.y);
    expect(scrollerBox!.height).toBeLessThanOrEqual(844 * 0.5 + 1);
    expect(actionBox!.height).toBeGreaterThanOrEqual(43.5);
    await expectNoHorizontalScroll(page);

    scenario.reply("/api/etf/accumulation", { body: syntheticBuyAccumulation236() });
    await page.goto("/etf?tab=accumulation");
    await expect(page.getByRole("group", { name: "핵심 컨빅션 Top 5" }).getByRole("button")).toHaveCount(5);
    const radar236 = page.getByRole("region", { name: "컨빅션 버블 레이더" });
    await expect(radar236.locator(".etf-radar-bubble")).toHaveCount(20);
    const labelBoxes = await radar236.locator(".etf-radar-label").evaluateAll((nodes) =>
      nodes.map((node) => {
        const b = node.getBoundingClientRect();
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
      }),
    );
    expect(labelBoxes.length).toBeLessThanOrEqual(8);
    for (let i = 0; i < labelBoxes.length; i += 1) {
      for (let j = i + 1; j < labelBoxes.length; j += 1) {
        const a = labelBoxes[i]!;
        const b = labelBoxes[j]!;
        const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        expect(overlap).toBe(false);
      }
    }
    await expectNoHorizontalScroll(page);
    expect(errors).toEqual([]);
  });
});
