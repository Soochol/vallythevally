import { detailAmount, detailButton, lineEnd, marketCol, periodGroup, periodPick, revealCard, section, unitGroup } from "./fixtures/market-page";
import { expect, test } from "./harness";

test("단위 조각은 기간 조각보다 왼쪽에 고정되고 9개 기간을 차례로 눌러도 기간 조각 첫 버튼의 x 위치가 바뀌지 않는다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/home");
  const controls = periodPick(page);
  await expect(controls).toBeVisible();
  const groupOrder = await controls.locator('[role="group"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
  expect(groupOrder).toEqual(["단위", "기간"]);

  const periods = [
    { label: "오늘", pressedUnit: "일", enabledUnits: ["일"] },
    { label: "5일", pressedUnit: "일", enabledUnits: ["일"] },
    { label: "10일", pressedUnit: "일", enabledUnits: ["일"] },
    { label: "20일", pressedUnit: "일", enabledUnits: ["일"] },
    { label: "60일", pressedUnit: "일", enabledUnits: ["일", "주"] },
    { label: "120일", pressedUnit: "일", enabledUnits: ["일", "주"] },
    { label: "1년", pressedUnit: "일", enabledUnits: ["일", "주", "월"] },
    { label: "3년", pressedUnit: "주", enabledUnits: ["주", "월"] },
    { label: "5년", pressedUnit: "주", enabledUnits: ["주", "월"] },
  ] as const;

  const firstPeriodBtn = periodGroup(page).getByRole("button", { name: "오늘", exact: true });
  const xs: number[] = [];

  for (const step of periods) {
    await periodGroup(page).getByRole("button", { name: step.label, exact: true }).click();
    await expect(unitGroup(page)).toBeVisible();
    await expect(unitGroup(page).getByRole("button", { name: step.pressedUnit, exact: true })).toHaveAttribute("aria-pressed", "true");
    for (const unitLabel of ["일", "주", "월"] as const) {
      const btn = unitGroup(page).getByRole("button", { name: unitLabel, exact: true });
      if ((step.enabledUnits as readonly string[]).includes(unitLabel)) await expect(btn).toBeEnabled();
      else await expect(btn).toBeDisabled();
    }
    const unitBox = (await unitGroup(page).boundingBox())!;
    const periodBox = (await periodGroup(page).boundingBox())!;
    expect(unitBox.x + unitBox.width).toBeLessThanOrEqual(periodBox.x);
    xs.push((await firstPeriodBtn.boundingBox())!.x);
  }

  expect(new Set(xs).size, `period first button x values: ${JSON.stringify(xs)}`).toBe(1);
});

test("기간을 60일로 바꾸면 두 시장의 누적선·거래대금·신용융자를 다시 받고 주 단위가 거래대금에 적용되며 새로고침해도 남는다", async ({ page, scenario }) => {
  await page.goto("/home");
  await expect(periodGroup(page).getByRole("button", { name: "오늘" })).toHaveAttribute("aria-pressed", "true");
  await expect(unitGroup(page)).toBeVisible();
  await expect(unitGroup(page).getByRole("button", { name: "일", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(unitGroup(page).getByRole("button", { name: "주", exact: true })).toBeDisabled();
  await expect(unitGroup(page).getByRole("button", { name: "월", exact: true })).toBeDisabled();

  await periodGroup(page).getByRole("button", { name: "60일", exact: true }).click();
  await expect(page).toHaveURL(/period=60/);
  await expect(marketCol(page, "kospi").getByRole("img", { name: "코스피 최근 3일 누적 순매수" })).toBeVisible();
  await expect(marketCol(page, "kosdaq").getByRole("img", { name: "코스닥 최근 3일 누적 순매수" })).toBeVisible();
  const turnover = await revealCard(page, "거래대금 추이");
  await expect(turnover.getByRole("list", { name: "일별 거래대금" })).toHaveCount(2);
  for (const market of ["kospi", "kosdaq"]) {
    for (const route of ["flow", "turnover", "credit"]) {
      await expect.poll(() => scenario.requests.some((request) => request.url().includes(`/${route}?market=${market}&period=60`))).toBe(true);
    }
  }

  await unitGroup(page).getByRole("button", { name: "주" }).click();
  await expect(page).toHaveURL(/unit=week/);
  await expect(turnover.getByRole("list", { name: "주별 하루 평균 거래대금" })).toHaveCount(2);

  await page.reload();
  await expect(unitGroup(page).getByRole("button", { name: "주" })).toHaveAttribute("aria-pressed", "true");
  await expect(periodGroup(page).getByRole("button", { name: "60일", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("5년을 고르면 주 단위로 바뀌고 일 단위는 막히며 월 단위는 거래대금도 달마다 묶고 새로고침해도 남는다", async ({ page, scenario }) => {
  await page.goto("/home?period=60&unit=day");
  await periodGroup(page).getByRole("button", { name: "5년" }).click();
  await expect(page).toHaveURL(/period=5y/);
  await expect(page).not.toHaveURL(/unit=/);
  await expect(unitGroup(page).getByRole("button", { name: "주" })).toHaveAttribute("aria-pressed", "true");
  await expect(unitGroup(page).getByRole("button", { name: "일" })).toBeDisabled();
  await expect(marketCol(page, "kospi").getByRole("img", { name: "코스피 최근 3일 누적 순매수" })).toBeVisible();
  await expect.poll(() => scenario.requests.some((request) => /\/api\/bars\?symbol=IDX%3A001&period=D&limit=1000$/.test(request.url()))).toBe(true);

  await unitGroup(page).getByRole("button", { name: "월" }).click();
  await expect(page).toHaveURL(/unit=month/);
  const turnover = await revealCard(page, "거래대금 추이");
  await expect(turnover.getByRole("list", { name: "월별 하루 평균 거래대금" })).toHaveCount(2);
  for (const market of ["kospi", "kosdaq"]) {
    await expect.poll(() => scenario.requests.some((request) => request.url().includes(`/turnover?market=${market}&period=5y`))).toBe(true);
  }

  await page.reload();
  await expect(unitGroup(page).getByRole("button", { name: "월" })).toHaveAttribute("aria-pressed", "true");
  await expect(periodGroup(page).getByRole("button", { name: "5년" })).toHaveAttribute("aria-pressed", "true");
});

test("거래대금 구획의 기간 조각은 시간별 구획과 같은 기간을 고르고 함께 바뀐다", async ({ page }) => {
  await page.goto("/home?view=money");
  const pick = periodPick(page, "turnoverCredit").getByRole("group", { name: "기간" });
  await pick.getByRole("button", { name: "120일", exact: true }).click();
  await expect(page).toHaveURL(/period=120/);
  await expect(periodGroup(page).getByRole("button", { name: "120일", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("신용융자 잔고는 시장마다 증감 선을 그리고 마지막 잔고와 기간 증감을 적는다", async ({ page, scenario }) => {
  await page.goto("/home?period=120");
  const credit = await revealCard(page, "신용융자 잔고");
  for (const [market, balance] of [["코스피", "19.1조"], ["코스닥", "6.2조"]] as const) {
    const column = credit.getByRole("region", { name: market, exact: true });
    await expect(column.getByRole("img", { name: `${market} 최근 120일 신용융자 잔고 증감` })).toBeVisible();
    await expect(column.locator('.mk-line[data-line="credit"]')).toHaveAttribute("d", /^M/);
    await expect(column.getByTestId("credit-latest")).toContainText(balance);
    await expect(column.getByTestId("credit-latest")).toContainText("+1,200억");
  }
  for (const market of ["kospi", "kosdaq"] as const) {
    await expect.poll(() => scenario.requests.some((request) => request.url().includes(`/credit?market=${market}&period=120`))).toBe(true);
  }
  await expect(section(page, "turnoverCredit")).toBeVisible();
});

test("기간을 5일·10일·20일·60일·120일·1년·3년·5년으로 바꾸면 세부 주체 9칸과 차익·비차익 합계가 나오고, 일부 날만 있으면 날 수를 보이며, 세부 주체를 켜면 양 시장 기간 그래프에 선과 값이 표시된다", async ({ page, scenario }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const isoDay = (index: number) => new Date(Date.UTC(2021, 0, 1 + index)).toISOString().slice(0, 10);

  const makeDays = (total: number, withDetail: number) =>
    Array.from({ length: total }, (_, index) => ({
      date: isoDay(index),
      individualEok: -10,
      foreignEok: 20,
      institutionEok: -10,
      ...(index < withDetail
        ? {
            institutionDetailEok: {
              financialInvestment: 10,
              investmentTrust: -5,
              pensionFund: 8,
              privateFund: -3,
              insurance: 4,
              bank: -2,
              otherFinancial: 6,
              state: -1,
              otherCorporation: 7,
            },
          }
        : {}),
    }));

  const makeProgram = (total: number) =>
    Array.from({ length: total }, (_, index) => ({
      date: isoDay(index),
      arbitrageEok: 3,
      nonArbitrageEok: -5,
      totalEok: -2,
    }));

  scenario.on(
    (url) => url.pathname === "/api/market-overview/flow",
    (request) => {
      const parsed = new URL(request.url());
      const market = parsed.searchParams.get("market") === "kosdaq" ? "kosdaq" : "kospi";
      const period = parsed.searchParams.get("period") ?? "20";
      const counts: Record<string, [number, number]> = {
        "5": [5, 5],
        "10": [10, 10],
        "20": [20, 20],
        "60": [60, 38],
        "120": [120, 120],
        "1y": [250, 250],
        "3y": [750, 750],
        "5y": [1250, 900],
      };
      const [total, detailDays] = counts[period] ?? [20, 20];
      return {
        body: {
          context: { market, phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
          period,
          investors: { status: "ok", value: makeDays(total, detailDays) },
          program: { status: "ok", value: makeProgram(total) },
        },
      };
    },
  );

  await page.goto("/home");
  const detailSection = section(page, "leaders");

  for (const [label, expectedFin] of [["5일", "+50억"], ["10일", "+100억"]] as const) {
    await periodGroup(page).getByRole("button", { name: label, exact: true }).click();
    await expect(detailAmount(page, "kospi", "financialInvestment")).toHaveText(expectedFin);
    await expect(detailSection.getByTestId("institution-detail-coverage")).toHaveCount(0);
  }
  await periodPick(page).screenshot({ path: testInfo.outputPath("period-pick.png") });

  await periodGroup(page).getByRole("button", { name: "20일", exact: true }).click();
  await expect(detailAmount(page, "kospi", "financialInvestment")).toHaveText("+200억");
  await expect(detailAmount(page, "kospi", "investmentTrust")).toHaveText("−100억");
  await expect(detailAmount(page, "kospi", "pensionFund")).toHaveText("+160억");
  await expect(detailAmount(page, "kospi", "privateFund")).toHaveText("−60억");
  await expect(detailAmount(page, "kospi", "insurance")).toHaveText("+80억");
  await expect(detailAmount(page, "kospi", "bank")).toHaveText("−40억");
  await expect(detailAmount(page, "kospi", "otherFinancial")).toHaveText("+120억");
  await expect(detailAmount(page, "kospi", "state")).toHaveText("−20억");
  await expect(detailAmount(page, "kospi", "otherCorporation")).toHaveText("+140억");
  await expect(detailAmount(page, "kospi", "arbitrage")).toHaveText("+60억");
  await expect(detailAmount(page, "kospi", "nonArbitrage")).toHaveText("−100억");
  await expect(detailAmount(page, "kosdaq", "financialInvestment")).toHaveText("+200억");
  await expect(detailSection.getByTestId("institution-detail-coverage")).toHaveCount(0);

  await periodGroup(page).getByRole("button", { name: "60일", exact: true }).click();
  await expect(detailAmount(page, "kospi", "financialInvestment")).toHaveText("+380억");
  await expect(detailAmount(page, "kospi", "otherCorporation")).toHaveText("+266억");
  await expect(detailAmount(page, "kospi", "arbitrage")).toHaveText("+180억");
  await expect(detailAmount(page, "kospi", "nonArbitrage")).toHaveText("−300억");
  await expect(detailSection.getByTestId("institution-detail-coverage")).toHaveText("38/60일");

  await detailButton(page, "financialInvestment").click();
  await expect(detailButton(page, "financialInvestment")).toHaveAttribute("aria-pressed", "true");
  for (const market of ["kospi", "kosdaq"] as const) {
    const col = marketCol(page, market);
    await expect(col.locator('.mk-mcol-plot[data-kind="flow"] .mk-line[data-line="financialInvestment"]')).toHaveAttribute("d", /^M/);
    await expect(lineEnd(col, "financialInvestment")).toHaveText("+380억");
  }
  await detailSection.screenshot({ path: testInfo.outputPath("period-60d-partial-detail.png") });
  await detailButton(page, "financialInvestment").click();

  for (const [label, expectedFin, expectedCoverage] of [
    ["120일", "+1,200억", null],
    ["1년", "+2,500억", null],
    ["3년", "+7,500억", null],
    ["5년", "+9,000억", "900/1250일"],
  ] as const) {
    await periodGroup(page).getByRole("button", { name: label, exact: true }).click();
    await expect(detailAmount(page, "kospi", "financialInvestment")).toHaveText(expectedFin);
    if (expectedCoverage === null) {
      await expect(detailSection.getByTestId("institution-detail-coverage")).toHaveCount(0);
    } else {
      await expect(detailSection.getByTestId("institution-detail-coverage")).toHaveText(expectedCoverage);
    }
  }
});
