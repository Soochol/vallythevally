import type { Locator, Page } from "@playwright/test";
import type { EtfAccumulation } from "../src/api/generated/EtfAccumulation";
import { ACCUMULATION_5_ACTIVE, ACCUMULATION_5_ACTIVE_SELL, ETF_FUNDS, etfDetailOf } from "./fixtures/etf-data";
import { contrastOf, inkAndFill } from "./contrast";
import { cell, expect, test } from "./harness";
import { emulateSafeArea, expectInputsReadable, expectNoHorizontalScroll, expectTouchTargets, phoneChoice } from "./phone";
import { tokenColor } from "./window-probes";

const MEGA = etfDetailOf("444200");

const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const controls = (page: Page, name: string) => page.getByRole("group", { name: `${name} 보기`, exact: true });
async function settledWallControls(page: Page): Promise<Locator> {
  const bar = controls(page, "담은 종목과 덜어낸 종목");
  await expect(wall(page)).toBeVisible();
  await bar.evaluate((actions) => Promise.all(actions.parentElement!.getAnimations().map((animation) => animation.finished)));
  return bar;
}
const wall = (page: Page) => page.getByRole("group", { name: "종목마다 담은 ETF와 덜어낸 ETF" });
const wallStock = (page: Page, name: string) => wall(page).getByRole("button", { name: new RegExp(`^${name},`) });
const stockPanel = (page: Page, name: string) => page.getByRole("group", { name: `${name} 자세히` });
const fundHeading = (page: Page, name: string) => page.getByRole("heading", { name, level: 2, exact: true });
const foundFunds = (page: Page) => page.getByRole("list", { name: "ETF", exact: true }).getByRole("button");
const treemap = (page: Page) => page.getByRole("group", { name: "구성 종목 트리맵" });
const scrollTop = (page: Page) => page.locator(".page-stage").evaluate((stage) => stage.scrollTop);

const expectReadable = async (page: Page, texts: Locator) => {
  await expect.poll(() => texts.count()).toBeGreaterThan(0);
  const pairs = await inkAndFill(texts);
  for (const pair of pairs) expect(pair.opacity).toBe("1");
  for (const ratio of await contrastOf(page, pairs)) expect(ratio).toBeGreaterThanOrEqual(4.5);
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
    comparedDays: [],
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
    comparedDays: [],
    maAsOf: "2026-11-18",
    rows,
  };
};

test.describe("1440×900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("처음 화면은 가장 많이 담은 종목과 덜어낸 종목을 말하고 그 종목 판을 연다", async ({ page }) => {
    await page.goto("/etf");
    await expect(region(page, "담은 종목과 덜어낸 종목").getByRole("heading", { level: 2 })).toHaveText("담은 종목과 덜어낸 종목");
    await expect(region(page, "담은 종목과 덜어낸 종목")).toContainText("액티브 ETF 2개가 SK하이닉스를 담고, 2개가 에코프로를 덜어냈습니다");
    await expect(wall(page).getByRole("button")).toHaveCount(4);
    await expect(wallStock(page, "SK하이닉스")).toHaveAttribute("aria-pressed", "true");
    await expect(stockPanel(page, "SK하이닉스")).toContainText("최근 5일 동안 액티브 ETF 2개가 담고 0개가 덜어냈습니다.");
  });

  test("종목을 누르면 그 종목 판으로 바뀌고 새로 고침해도 남는다", async ({ page }) => {
    await page.goto("/etf");
    await wallStock(page, "에코프로").click();
    await expect(page).toHaveURL(/\/etf\?sel=086520$/);
    await expect(stockPanel(page, "에코프로").getByRole("heading", { name: "덜어낸 ETF 2개" })).toBeVisible();
    await expect(stockPanel(page, "에코프로").getByRole("button", { name: /SOL 코리아메가테크액티브/ }).first()).toContainText("3.8% 모두");

    await page.reload();
    await expect(wallStock(page, "에코프로")).toHaveAttribute("aria-pressed", "true");
    await expect(stockPanel(page, "에코프로")).toBeVisible();
  });

  test("블록에 올리면 같은 ETF의 블록만 켜지고 설명이 따라온다", async ({ page }) => {
    await page.goto("/etf");
    await wallStock(page, "SK하이닉스").locator('[data-fund="444200"]').hover();
    await expect(wall(page).locator('[data-fund="444200"][data-lit="true"]')).toHaveCount(4);
    await expect(wall(page).locator('[data-fund="426030"][data-lit="false"]')).toHaveCount(2);
    await expect(page.locator(".tip-drop")).toContainText("SK하이닉스를 더 담음");
    await expect(page.locator(".tip-drop")).toContainText("비중 14%에서 18%로");
    await page.mouse.move(2, 2);
    await expect(page.locator(".tip-drop")).toHaveCount(0);
    await expect(wall(page).locator("[data-lit]")).toHaveCount(0);
  });

  test("많이 바꾼 ETF를 고정하면 그 ETF를 열 수 있다", async ({ page }) => {
    await page.goto("/etf");
    const section = region(page, "담은 종목과 덜어낸 종목");
    await section.getByRole("group", { name: "많이 바꾼 ETF" }).getByRole("button", { name: /SOL 코리아메가테크액티브/ }).click();
    await expect(section).toContainText("SOL 코리아메가테크액티브: 최근 5일 동안 2종목을 담고 2종목을 덜어냈습니다");
    await section.getByRole("button", { name: "이 ETF 열기" }).click();
    await expect(page).toHaveURL(/\/etf\?code=444200$/);
    await expect(fundHeading(page, MEGA.fund.name)).toBeVisible();
  });

  test("기간을 바꾸고 ETF에 들어갔다 나오면 같은 조건과 같은 자리로 돌아온다", async ({ page }) => {
    await page.goto("/etf");
    await (await settledWallControls(page)).getByRole("group", { name: "구성 비교 기간" }).getByRole("button", { name: "20일" }).click();
    await expect(wallStock(page, "NAVER")).toBeVisible();
    await foundFunds(page).filter({ hasText: "KODEX 반도체" }).scrollIntoViewIfNeeded();
    const before = await scrollTop(page);
    expect(before).toBeGreaterThan(0);
    await foundFunds(page).filter({ hasText: "KODEX 반도체" }).click();
    await expect(fundHeading(page, "KODEX 반도체")).toBeInViewport();
    expect(await scrollTop(page)).toBe(0);

    await page.getByRole("button", { name: "ETF 전체", exact: true }).click();
    await expect(page).toHaveURL(/\/etf\?win=20$/);
    await expect(page.getByRole("group", { name: "구성 비교 기간", includeHidden: true }).getByRole("button", { name: "20일", includeHidden: true })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => scrollTop(page)).toBe(before);
  });

  test("모두 펼친 ETF 목록에서 들어갔다 나오면 펼친 채로 같은 자리로 돌아온다", async ({ page, scenario }) => {
    const funds = Array.from({ length: 60 }, (_, index) => ({ ...ETF_FUNDS.funds[0]!, code: String(900000 + index), name: `시험 ETF ${String(index).padStart(2, "0")}` }));
    scenario.reply("/api/etf/funds", { body: { funds } });
    scenario.reply((url) => /^\/api\/etf\/funds\/9\d{5}$/.test(url.pathname), { body: MEGA });
    await page.goto("/etf?sort=name");
    await page.getByRole("button", { name: "ETF 60개 모두 보기" }).click();
    await foundFunds(page).filter({ hasText: "시험 ETF 55" }).scrollIntoViewIfNeeded();
    const before = await scrollTop(page);
    await foundFunds(page).filter({ hasText: "시험 ETF 55" }).click();
    await page.getByRole("button", { name: "ETF 전체", exact: true }).click();
    await expect(foundFunds(page)).toHaveCount(60);
    await expect.poll(() => scrollTop(page)).toBe(before);
  });

  test("담은 ETF와 덜어낸 ETF가 하나씩인 종목도 벽에 서고 종목 판은 두 쪽의 이름을 모두 보인다", async ({ page, scenario }) => {
    const bought = ACCUMULATION_5_ACTIVE.rows[0]!;
    const sold = ACCUMULATION_5_ACTIVE_SELL.rows[0]!;
    const isSide = (side: string) => (url: URL) => url.pathname === "/api/etf/accumulation" && url.searchParams.get("direction") === side;
    scenario.reply(isSide("buy"), { body: { ...ACCUMULATION_5_ACTIVE, rows: [{ ...bought, contributors: [bought.contributors[0]!] }] } });
    scenario.reply(isSide("sell"), { body: { ...ACCUMULATION_5_ACTIVE_SELL, rows: [{ ...sold, code: bought.code, name: bought.name, contributors: [sold.contributors[0]!] }] } });
    await page.goto("/etf");
    await expect(wall(page).getByRole("button")).toHaveCount(1);
    const panel = stockPanel(page, bought.name);
    await expect(panel.getByRole("group", { name: "담은 ETF" })).toContainText(bought.contributors[0]!.fundName);
    await expect(panel.getByRole("group", { name: "덜어낸 ETF" })).toContainText(sold.contributors[0]!.fundName);
  });

  test("ETF 찾기와 ETF 화면은 패시브 ETF가 바꾼 종목 수를 같게 말한다", async ({ page }) => {
    await page.goto("/etf");
    const passive = foundFunds(page).filter({ hasText: "KODEX 반도체" });
    await expect(passive).toContainText("담음 2, 덜어냄 1");
    await passive.click();
    await expect(region(page, "바뀐 종목")).toContainText("최근 5일 동안 2종목을 담고 1종목을 덜어냈습니다");
  });

  test("담은 ETF가 없는 종목을 찾으면 그렇게 말한다", async ({ page, scenario }) => {
    scenario.reply("/api/symbols", { body: [{ code: "035720", name: "카카오", kind: "stock", market: "kospi", nxtEnabled: true }] });
    await page.goto(`/etf?q=${encodeURIComponent("카카오")}`);
    await expect(page.getByText("카카오를 담고 있는 ETF가 없습니다")).toBeVisible();
  });

  test("구성 종목이 모두 보합이면 끌어올리거나 내린 종목을 말하지 않는다", async ({ page, scenario }) => {
    scenario.reply("/api/quotes", { body: MEGA.holdings.map(({ code }) => ({ symbol: code, price: 1000, change: 0, changeRate: 0, volume: 0, tradingValue: 0, t: 1795000000 })) });
    await page.goto("/etf?code=444200");
    await expect(treemap(page)).toContainText("0.00%");
    await expect(region(page, "구성 종목").getByRole("heading", { name: /끌어/ })).toHaveCount(0);
  });

  test("표로 보기는 종목마다 담은 ETF와 덜어낸 ETF 수를 보이고 Escape로 닫힌다", async ({ page }) => {
    await page.goto("/etf");
    await (await settledWallControls(page)).getByRole("button", { name: "표로 보기" }).click();
    const dialog = page.getByRole("dialog", { name: "종목마다 담은 ETF와 덜어낸 ETF" });
    await expect(dialog.getByRole("row", { name: /^SK하이닉스/ }).getByRole("cell")).toHaveText(["2", "1", "0", "0"]);
    await expect(dialog.getByRole("row", { name: /^에코프로/ }).getByRole("cell")).toHaveText(["0", "0", "2", "1"]);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("자금 흐름은 강물로 이어지고 묶음을 누르면 그 묶음만 펼친다", async ({ page }) => {
    await page.goto("/etf?tab=flows");
    const flows = region(page, "ETF 자금 흐름");
    await expect(flows).toBeInViewport();
    await expect(flows).toContainText("11월 16일부터 11월 20일까지 들고 난 돈을 합치면 반도체에 가장 많은 520억원이 들어왔고, 자동차에서 가장 많은 230억원이 나갔습니다");
    await expect(controls(page, "담은 종목과 덜어낸 종목")).toBeHidden();
    await expect(flows.locator(".eb-river-node", { hasText: "KODEX 200" })).toHaveCount(0);
    await flows.getByRole("button", { name: "반도체, 들어온 돈 520억원, 평소의 10배 이상, 이 묶음만 보기" }).click();
    await expect(flows).toContainText("KODEX 반도체에 가장 많은 520억원이 들어왔습니다");
    await expect(flows.locator('.eb-river-node[data-side="out"]')).toHaveCount(0);
    await page.reload();
    await flows.getByRole("button", { name: "반도체 닫기" }).click();
    await expect(flows.locator('.eb-river-node[data-side="out"]').first()).toBeVisible();
    await flows.getByRole("button", { name: "모든 ETF" }).click();
    await expect(flows.locator(".eb-river-node", { hasText: "KODEX 200" })).toBeVisible();
  });

  test("강물은 평소와 견준 배수와 거래대금 대비 비율을 보인다", async ({ page }) => {
    await page.goto("/etf?tab=flows");
    const flows = region(page, "ETF 자금 흐름");
    await expect(flows).toContainText("평소보다 가장 많이 늘어난 곳은 반도체입니다. 들어온 돈이 평소 5일의 10배 이상입니다.");
    await expect(flows.locator(".eb-river-unit small")).toHaveText(["하루 거래대금의", "ETF 돈 5일치"]);
    const stock = flows.getByRole("button", { name: /^SK스퀘어, 들어온 돈 203억원, 평소 하루 거래대금의 8\.1%/ });
    await stock.hover();
    await expect(page.locator(".tip-drop")).toContainText(/하루 거래대금의\s*8\.1%/);
    await expect(page.locator(".tip-drop .eb-tip-days rect")).not.toHaveCount(0);
  });

  test("물길에 올리면 이어진 마디만 남고 ETF와 종목으로 이어진다", async ({ page }) => {
    await page.goto("/etf");
    const flows = region(page, "ETF 자금 흐름");
    const car = flows.getByRole("button", { name: /^현대차, 나간 돈/ });
    await car.hover();
    await expect(flows.locator('.eb-river-node[data-side="in"][data-dimmed="false"]')).toHaveCount(0);
    await expect(car).toHaveAttribute("data-dimmed", "false");
    await expect(page.locator(".tip-drop")).toContainText("KODEX 자동차");
    await flows.getByRole("button", { name: /^삼성전자, 들어온 돈/ }).click();
    await expect(stockPanel(page, "삼성전자")).toBeInViewport();
    await expect(stockPanel(page, "삼성전자")).toContainText("ETF 전체가 쥔 몫은 3.2%이고, 10월 23일보다 0.4%p 늘었습니다. 가장 큰 원인은 ETF에 투자자 돈이 들어온 것입니다.");
    await flows.getByRole("button", { name: /^KODEX 반도체, 들어온 돈/ }).click();
    await expect(fundHeading(page, "KODEX 반도체")).toBeVisible();
    await expect(page.getByText("0.13% 비쌈")).toBeVisible();
  });

  test("날짜 줄은 방향키와 끌기로 옮기고 재생은 마지막 날에 멈춘다", async ({ page }) => {
    await page.goto("/etf?flow=1");
    const flows = region(page, "ETF 자금 흐름");
    const days = flows.getByRole("slider", { name: "자금을 볼 마지막 날" });
    await expect(days).toHaveAttribute("aria-valuetext", "11월 20일, 들어온 돈 180억원, 나간 돈 50.0억원");
    await days.press("ArrowLeft");
    await expect(flows).toContainText("11월 19일에는 들고 난 돈을 합치면 반도체에 가장 많은 180억원이 들어왔고");
    await days.scrollIntoViewIfNeeded();
    const box = (await days.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.88, box.y + 30);
    await page.mouse.up();
    await expect(days).toHaveAttribute("aria-valuenow", "17");
    await flows.getByRole("button", { name: "20일 재생" }).click();
    await expect(flows.getByRole("button", { name: "멈추기" })).toBeVisible();
    await expect(flows.getByRole("button", { name: "20일 재생" })).toBeVisible();
    await expect(days).toHaveAttribute("aria-valuenow", "19");
  });

  test("ETF 찾기는 이름으로 거르고 종목 이름을 넣으면 그 종목이 큰 순서로 보인다", async ({ page }) => {
    await page.goto("/etf");
    await expect(foundFunds(page)).toHaveCount(3);
    const search = page.getByRole("searchbox", { name: "ETF나 종목 이름" });
    await search.fill("반도체");
    await expect(foundFunds(page)).toHaveText([/KODEX 반도체/]);
    await search.fill("삼성전자");
    await expect(foundFunds(page)).toHaveText([/KODEX 반도체.*31%/, /SOL 코리아메가테크액티브.*22%/]);
    await page.getByRole("group", { name: "운용 방식" }).getByRole("button", { name: "액티브", exact: true }).click();
    await expect(foundFunds(page)).toHaveText([/SOL 코리아메가테크액티브/]);
    await search.fill("없는이름");
    await expect(page.getByText("맞는 ETF나 종목이 없습니다")).toBeVisible();
  });

  test("ETF 찾기의 정렬은 주소에 남고 오른쪽 값이 따라 바뀐다", async ({ page }) => {
    await page.goto("/etf");
    await expect(foundFunds(page).first()).toContainText("3종목 바꿈");
    await page.getByRole("group", { name: "정렬" }).getByRole("button", { name: "큰 순" }).click();
    await expect(page).toHaveURL(/sort=cap/);
    await expect(foundFunds(page)).toHaveText([/KODEX 반도체.*8,610억원/, /SOL 코리아메가테크액티브.*5,005억원/, /TIME 미국나스닥100액티브.*자료 없음/]);
    await page.reload();
    await expect(foundFunds(page).first()).toContainText("KODEX 반도체");
  });

  test("ETF 화면은 구성, 바뀐 종목, 자금, 겹치는 ETF를 한 줄로 잇는다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    await expect(treemap(page).getByRole("button")).toHaveCount(MEGA.holdings.length);
    await expect(region(page, "바뀐 종목")).toContainText("최근 5일 동안 2종목을 담고 2종목을 덜어냈습니다");
    await expect(region(page, "들고 난 돈")).toContainText("5일 동안 210억원이 들어왔습니다");
    await expect(region(page, "들고 난 돈").getByRole("listitem")).toHaveCount(3);
    await expect(region(page, "겹치는 ETF")).toContainText("TIME 미국나스닥100액티브와 51% 겹칩니다");
  });

  test("겹치는 ETF를 고르면 나란히 비교하고 주소에 남는다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    const section = region(page, "겹치는 ETF");
    await section.getByRole("group", { name: "겹치는 ETF 목록" }).getByRole("button", { name: /KODEX 반도체/ }).click();
    await expect(page).toHaveURL(/code=444200&with=091160$/);
    await expect(section).toContainText("KODEX 반도체와 43% 겹칩니다");
    const comparison = section.getByRole("group", { name: "SOL 코리아메가테크액티브와 KODEX 반도체 비교" });
    await expect(comparison.locator(".eb-compare", { hasText: "SK스퀘어" })).toHaveText("없음SK스퀘어39%");
    await comparison.getByRole("button", { name: "KODEX 반도체 열기" }).click();
    await expect(fundHeading(page, "KODEX 반도체")).toBeInViewport();
  });

  test("트리맵 종목을 누르면 그 종목을 담은 ETF로 가고 차트로 이어진다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    await treemap(page).locator('[data-code="005930"]').click();
    const panel = stockPanel(page, "삼성전자");
    await expect(panel).toBeInViewport();
    await expect(panel).toContainText("지금은 ETF 3개 가운데 2개에 들어 있습니다.");
    await panel.getByRole("button", { name: "차트 열기" }).click();
    await expect(page).toHaveURL(/\/chart$/);
    await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
  });

  test("다른 ETF 고르기는 찾은 첫 ETF를 Enter로 연다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    await page.getByRole("button", { name: "다른 ETF", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "다른 ETF" });
    await dialog.getByRole("textbox", { name: "다른 ETF 찾기" }).fill("나스닥");
    await expect(dialog.locator(".eb-picker-row")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(fundHeading(page, "TIME 미국나스닥100액티브")).toBeVisible();
  });

  test("구성 표는 바꾼 종목의 5일 전 비중을 보인다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    await controls(page, "구성 종목").getByRole("button", { name: "표로 보기" }).click();
    const table = page.getByRole("dialog", { name: "SOL 코리아메가테크액티브 구성" });
    await expect(table.getByRole("row")).toHaveCount(MEGA.holdings.length + 1);
    await expect(table.getByRole("row", { name: /^삼성전자/ }).getByRole("cell").last()).toHaveText("27.50%");
    await expect(table.getByRole("row", { name: /^현대차/ }).getByRole("cell").last()).toHaveText("바꾸지 않음");
  });

  test("벽은 금액으로 바꾸고 하루씩 넘겨 볼 수 있다", async ({ page, scenario }) => {
    const asked: string[] = [];
    scenario.on((url) => url.pathname === "/api/etf/accumulation" && url.searchParams.has("on"), (request) => {
      const { searchParams } = new URL(request.url());
      asked.push(searchParams.get("on")!);
      return { body: { ...ACCUMULATION_5_ACTIVE, fromDate: "2026-11-17", toDate: "2026-11-18", rows: searchParams.get("direction") === "sell" ? [] : ACCUMULATION_5_ACTIVE.rows.slice(0, 1) } };
    });
    await page.goto("/etf");
    const section = region(page, "담은 종목과 덜어낸 종목");
    await (await settledWallControls(page)).getByRole("group", { name: "벽의 단위" }).getByRole("button", { name: "금액" }).click();
    await expect(section).toContainText(/약 [\d,]+억원/);
    const days = controls(page, "담은 종목과 덜어낸 종목").getByRole("group", { name: "비교할 날짜" });
    await expect(days).toContainText("11월 11일~18일");
    await days.getByRole("button", { name: "하루 앞" }).click();
    await expect(days).toContainText("11월 18일");
    await expect(wall(page).getByRole("button")).toHaveCount(1);
    expect(new Set(asked)).toEqual(new Set(["2026-11-18"]));
    await days.getByRole("button", { name: "하루 뒤" }).click();
    await expect(days).toContainText("11월 11일~18일");
    await expect(wall(page).getByRole("button")).toHaveCount(4);
  });

  test("종목 알림은 고른 갈래를 이 브라우저에 기억한다", async ({ page }) => {
    await page.goto("/etf");
    const panel = stockPanel(page, "SK하이닉스");
    await panel.getByRole("button", { name: "알림 받기" }).click();
    const pop = page.getByRole("dialog", { name: "SK하이닉스 ETF 알림" });
    await expect(pop.getByRole("switch", { name: "새로 담은 ETF가 나오면" })).toBeChecked();
    await pop.getByRole("switch", { name: "ETF 3개 이상이 같은 날 담으면" }).click();
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await page.reload();
    await panel.getByRole("button", { name: "알림 받는 중" }).click();
    await expect(pop.getByRole("switch", { name: "ETF 3개 이상이 같은 날 담으면" })).toBeChecked();
    await expect(pop.getByRole("switch", { name: "ETF 3개 이상이 같은 날 덜어내면" })).not.toBeChecked();
  });

  test("새 자료가 나오면 ETF 알림이 울린다", async ({ page, scenario }) => {
    await page.addInitScript(() => localStorage.setItem("vally.etfAlerts", JSON.stringify({ rules: [{ code: "000660", name: "SK하이닉스", kinds: ["added"], followedSince: "2026-11-17" }], rings: [], rungKeys: [] })));
    scenario.reply("/api/etf/stock-news", { body: { latestDay: "2026-11-18", items: [{ day: "2026-11-18", code: "000660", name: "SK하이닉스", addedFunds: ["KODEX 반도체"], removedFunds: [], buyingEtfCount: 1, sellingEtfCount: 0 }] } });
    await page.goto("/etf");
    await expect(page.getByText("KODEX 반도체가 SK하이닉스를 새로 담았습니다")).toBeVisible();
  });

  test("ETF 화면은 같은 날 KODEX 200에 넣은 돈과 견준다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    await expect(region(page, "코스피200보다 나았나")).toContainText(/에 100만원씩 넣었다면 이 ETF는 \d+만원, KODEX 200은 \d+만원이 됐습니다/);
  });

  for (const theme of ["editorial-dark", "editorial-light"]) {
    test(`${theme}에서 트리맵 글자는 두 색 모두 대비 4.5:1 이상이다`, async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem("vally.theme", value), theme);
      await page.goto("/etf?code=444200");
      for (const lens of ["하루 등락", "5일 사이 바뀐 비중"]) {
        await page.getByRole("group", { name: "트리맵 색" }).getByRole("button", { name: lens }).click();
        await treemap(page).evaluate((map) => Promise.all(map.getAnimations({ subtree: true }).map((animation) => animation.finished)));
        await expectReadable(page, treemap(page).locator(".eb-tile:not(:empty)"));
      }
    });
  }

  test("첫 화면은 가장 최근 구성의 날짜와 시각을 적고 이전 구성인 ETF 수는 올렸을 때 알린다", async ({ page }) => {
    await page.goto("/etf");
    const freshness = page.getByRole("status", { name: "자료 신선도" });
    await expect(freshness).toHaveText("구성 11월 17일 12:21 · 자금 11월 20일");
    await freshness.getByText("구성 11월 17일").hover();
    await expect(page.getByRole("tooltip")).toHaveText("2개는 이전 구성");
  });

  test("갱신에 실패한 ETF는 마지막 구성 날짜를 알린다", async ({ page }) => {
    await page.goto("/etf?code=444200");
    const freshness = page.getByRole("status", { name: "자료 신선도" });
    await expect(freshness).toHaveText("구성 10월 30일 · 자금 11월 20일");
    await page.goto("/etf?code=426030");
    await expect(freshness).toHaveText("갱신 실패 · 마지막 구성 11월 17일 12:21 · 자금 11월 20일");
    await expect(freshness.getByText("갱신 실패")).toHaveCSS("color", await tokenColor(page, "--warning"));
  });
});

for (const [search, landing] of [
  ["code=444200&tab=history", "바뀐 종목"],
  ["code=444200&tab=shares", "들고 난 돈"],
  ["tab=overlap&basket=444200,091160", "겹치는 ETF"],
] as const) {
  test(`휴대폰 주소 ${search}는 데스크톱에서 ${landing} 구획으로 내려간다`, async ({ page }) => {
    await page.goto(`/etf?${search}`);
    await expect(fundHeading(page, MEGA.fund.name)).toHaveCount(1);
    await expect(region(page, landing)).toBeInViewport();
    expect(await scrollTop(page)).toBeGreaterThan(0);
  });
}

for (const width of [1024, 1440, 1920]) {
  test(`${width}px에서 ETF 화면은 가로로 넘치지 않는다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width, height: 900 });
    scenario.reply((url) => url.pathname === "/api/etf/accumulation" && url.searchParams.get("direction") === "buy", { body: syntheticBuyAccumulation236() });
    await page.goto("/etf");
    await expect(wall(page).getByRole("button").first()).toBeVisible();
    const overflow = () => page.locator(".page-stage").evaluate((stage) => stage.scrollWidth - stage.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    const names = await wall(page).locator(".eb-column").evaluateAll((columns) => columns.map((column) => column.getBoundingClientRect()).map(({ left, right }) => ({ left, right })));
    for (const [index, box] of names.entries()) if (index > 0) expect(box.left).toBeGreaterThanOrEqual(names[index - 1]!.right - 0.5);

    await page.goto("/etf?code=444200");
    await expect(region(page, "겹치는 ETF")).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });
}

test("동작 줄이기에서는 블록이 쌓이는 움직임이 없다", async ({ page, scenario }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  scenario.reply((url) => url.pathname === "/api/etf/accumulation" && url.searchParams.get("direction") === "buy", { body: ACCUMULATION_5_ACTIVE });
  await page.goto("/etf");
  await expect(wall(page).locator(".eb-block-slot").first()).toHaveCSS("animation-name", "none");
});

test.describe("390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("ETF를 고르면 상품 보기 고르기로 바뀌고 더 보기 시트에서 목록으로 돌아간다", async ({ page }) => {
    await page.goto("/etf");
    const phoneList = page.getByRole("list", { name: "ETF 목록" });
    await expect(phoneList).toBeVisible();
    await expect(phoneChoice(page, "ETF 보기").getByRole("radio")).toHaveText([
      "목록",
      "자금 흐름",
      "함께 산 종목",
    ]);
    const firstItem = phoneList.locator(".phone-etf-row-btn").first();
    expect((await firstItem.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await expectInputsReadable(page);

    await phoneList.locator('.phone-etf-row-btn[data-code="444200"]').click();
    await expect(page.getByTestId("phone-etf-screen")).toHaveAttribute("data-etf-mode", "fund");
    await expect(phoneChoice(page, "ETF 상품 보기").getByRole("radio")).toHaveText([
      "구성",
      "바뀐 종목",
      "좌수 · 자금",
    ]);
    await expect(phoneList).toHaveCount(0);

    await page.getByTestId("phone-etf-fund-more").click();
    await page.getByRole("button", { name: "ETF 목록으로", exact: true }).click();
    await expect(phoneList).toBeVisible();
    await expect(page.getByTestId("phone-etf-screen")).toHaveAttribute("data-etf-mode", "market");
  });

  test("주소에 code가 있으면 상품 화면을 연다", async ({ page }) => {
    await page.goto("/etf?code=091160");
    await expect(page.getByTestId("phone-etf-screen")).toHaveAttribute("data-etf-mode", "fund");
    await expect(page.getByTestId("phone-site-header")).toContainText("KODEX 반도체");
    await expect(page.getByRole("list", { name: "ETF 목록" })).toHaveCount(0);
  });

  test("390px 상품에서 비교 바구니가 하단 다섯 칸 위에 놓이고 종목 줄을 누르면 담은 ETF가 나온다", async ({ page }) => {
    await page.goto("/etf?code=444200&tab=holdings&basket=444200,091160");
    await emulateSafeArea(page);
    const basketStrip = page.getByRole("region", { name: "비교 바구니", exact: true });
    await expect(basketStrip).toBeVisible();
    await expect(basketStrip.getByRole("button", { name: "비교 보기 (2/4)" })).toBeVisible();
    const tabBarTop = (await page.getByTestId("phone-tab-bar").boundingBox())!.y;
    const basketBox = (await basketStrip.boundingBox())!;
    expect(basketBox.y + basketBox.height).toBeLessThanOrEqual(tabBarTop + 0.5);
    const lastHolding = page.getByRole("list", { name: "구성 종목 목록" }).locator(".phone-etf-holding-btn").last();
    await lastHolding.scrollIntoViewIfNeeded();
    const lastBox = (await lastHolding.boundingBox())!;
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(basketBox.y + 0.5);

    const holdingsList = page.getByRole("list", { name: "구성 종목 목록" });
    await expect(holdingsList).toBeVisible();
    expect((await holdingsList.locator(".phone-etf-holding-btn").first().boundingBox())!.height).toBeGreaterThanOrEqual(56);
    await expect(holdingsList.getByRole("button", { name: /역추적/ })).toHaveCount(0);
    const bodyText = await page.getByTestId("phone-etf-screen").innerText();
    expect(bodyText).not.toContain("행 클릭");
    expect(bodyText).not.toContain("올리면");
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await holdingsList.locator(".phone-etf-holding-btn").filter({ hasText: "삼성전자" }).click();
    const reverseList = page.getByRole("list", { name: "담은 ETF 목록" });
    await expect(reverseList).toBeVisible();
    await expect(reverseList).toContainText("KODEX 반도체");
  });

  test("390px 함께 산 종목에서 가로 넘침 0과 44px 터치 대상을 지키고 역추적 단추·행 클릭 문구가 없다", async ({ page, scenario }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => errors.push(err.message));

    scenario.reply("/api/etf/accumulation", { body: syntheticSellAccumulation(20) });
    await page.goto("/etf?tab=accumulation&dir=sell");
    const accList = page.getByRole("list", { name: /여러 ETF가 함께/ });
    await expect(accList).toBeVisible();
    await expect(accList.getByRole("button", { name: /역추적/ })).toHaveCount(0);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    scenario.reply("/api/etf/accumulation", { body: syntheticBuyAccumulation236() });
    await page.goto("/etf?tab=accumulation");
    await expect(page.getByRole("list", { name: /여러 ETF가 함께/ })).toBeVisible();
    const accText = await page.getByTestId("phone-etf-screen").innerText();
    expect(accText).not.toContain("행 클릭");
    await expectNoHorizontalScroll(page);
    expect(errors).toEqual([]);
  });
});
