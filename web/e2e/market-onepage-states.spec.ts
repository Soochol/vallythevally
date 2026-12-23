import { anyMarketOverviewCall, marketOverviewBaseline } from "./fixtures/market-data";
import { card, featuredPick, featuredRows, leaderRows, main, revealCard, rotationMap, section, unfold } from "./fixtures/market-page";
import { KIS_MARKET_SOURCE, KIWOOM_MARKET_SOURCE } from "./fixtures/market-source";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { expect, test } from "./harness";

const loadedPage = async (page: import("@playwright/test").Page) => {
  await page.goto("/home");
  await expect(section(page, "top").locator('article.mk-mcol[data-market-col="kospi"]')).toBeVisible();
};

test("프로 인텔리전스 경로가 503으로 실패해도 나머지 구획은 그대로 보이고 순환 지도와 공시만 안내를 보인다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/pro", () => ({ status: 503, body: { error: { code: "not_prepared", message: "프로 지표 자료가 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await loadedPage(page);
  await expect(section(page, "breadth").locator(".wl-buckets li")).toHaveCount(9);
  await expect(section(page, "sectors").getByRole("alert")).toContainText("프로 지표 자료가 아직 준비되지 않았습니다");
  await unfold(page, "disclosures");
  await expect(section(page, "disclosures").getByRole("alert")).toContainText("프로 지표 자료가 아직 준비되지 않았습니다");
});

test("공시 구역만 실패해도 순환 지도는 궤적을 그린다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!.body as Record<string, unknown>;
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: { ...base, disclosures: { status: "failed", error: { code: "not_prepared", message: "공시 자료가 비어 있습니다", reason: null, retryAt: null, manualActionRequired: false } } },
  });
  await loadedPage(page);
  await unfold(page, "disclosures");
  const disc = section(page, "disclosures");
  await expect(disc.getByRole("alert")).toContainText("공시 자료가 비어 있습니다");
  await expect(disc.locator('[data-kind="not-prepared"]')).toBeVisible();
  await expect(disc.getByRole("button", { name: "다시 확인" })).toBeVisible();
  await expect(rotationMap(page).locator(".rt-mark[data-code]")).toHaveCount(4);
});

test("한 경로(거래대금)가 오류로 답하면 그 칸만 오류이고 나머지 칸은 보인다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/turnover", () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "키움이 응답하지 않습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await loadedPage(page);
  const failures = (await revealCard(page, "거래대금 추이")).getByRole("alert");
  await expect(failures).toContainText(["잠시 뒤 다시 시도하세요", "잠시 뒤 다시 시도하세요"]);
  await expect(card(page, "거래대금 추이")).not.toContainText(/키움|한투|ka\d{5}/);
  await expect(main(page).getByRole("alert")).toHaveCount(2);
  await expect(section(page, "breadth").locator(".wl-buckets li")).toHaveCount(9);
  await expect(
    section(page, "top").locator('article.mk-mcol[data-market-col="kospi"]').getByRole("img", { name: "코스피 오늘 누적 순매수" }),
  ).toBeVisible();
  await expect(section(page, "sectors").locator(".mk-tile").first()).toBeVisible();
  await expect(main(page).getByRole("alert")).toHaveCount(2);
});

test("파생 경로가 503으로 실패해도 등락 분포만 안내를 보이고 나머지는 그대로다", async ({ page, scenario }) => {
  scenario.on((url) => url.pathname === "/api/market-overview/derived", () => ({ status: 503, body: { error: { code: "not_prepared", message: "파생 표본이 아직 준비되지 않았습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await loadedPage(page);
  await expect(section(page, "breadth").getByRole("alert")).toContainText("파생 표본이 아직 준비되지 않았습니다");
  await section(page, "breadth").scrollIntoViewIfNeeded();
  await expect(featuredRows(page).first()).toBeVisible();
  await expect((await revealCard(page, "거래대금 추이")).locator(".mk-turnover li").first()).toBeVisible();
  await expect(
    section(page, "top").locator('article.mk-mcol[data-market-col="kospi"]').getByRole("img", { name: "코스피 오늘 누적 순매수" }),
  ).toBeVisible();
  await expect(section(page, "sectors").locator(".mk-tile").first()).toBeVisible();
});

test("키움 연결 전이면 요청 없이 연결 안내를 보이고 연결되면 구획을 받는다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "disconnected", message: "키움에 연결하지 않았습니다" };
  await page.goto("/home");
  await expect(main(page).getByText("시세 연결 전입니다")).toBeVisible();
  await expect(main(page).locator(".mk-section")).toHaveCount(0);
  expect(anyMarketOverviewCall(scenario)).toBe(false);
  scenario.live.link(CONNECTED_KIWOOM);
  await expect(section(page, "top").locator('article.mk-mcol[data-market-col="kospi"]')).toBeVisible();
});

test("한투 단독 원천에서는 순매수 상위·특징 종목이 요청 없이 미지원 안내를 보이고 실시간 전환 시 즉시 바뀐다", async ({ page, scenario }) => {
  scenario.live.marketSource = KIS_MARKET_SOURCE;
  await loadedPage(page);
  for (const id of ["leaders", "breadth"]) await expect(section(page, id).getByTestId("feed-unavailable")).toBeVisible();
  const paths = () => scenario.requests.map((request) => new URL(request.url()).pathname);
  expect(paths()).not.toContain("/api/market-overview/themes");
  expect(paths()).not.toContain("/api/market-overview/net-leaders");
  expect(paths()).not.toContain("/api/market-overview/featured");

  scenario.live.source(KIWOOM_MARKET_SOURCE);
  await section(page, "leaders").scrollIntoViewIfNeeded();
  await expect(leaderRows(page).first()).toBeVisible();
  await section(page, "breadth").scrollIntoViewIfNeeded();
  await expect(featuredRows(page).first()).toBeVisible();

  scenario.live.source(KIS_MARKET_SOURCE);
  await expect(section(page, "leaders").getByTestId("feed-unavailable")).toBeVisible();
});

test("코스피 지수만 503으로 실패해도 코스닥이 살아 있으면 신선도가 실패 상태가 되지 않는다", async ({ page, scenario }) => {
  scenario.on(
    (url) => url.pathname === "/api/market-overview/index" && url.searchParams.get("market") === "kospi",
    () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "코스피 지연", reason: null, retryAt: null, manualActionRequired: false } } }),
  );
  await loadedPage(page);
  const freshness = page.getByLabel("자료 신선도");
  await expect(freshness).not.toHaveAttribute("data-tone", "failed");
  await expect(freshness).not.toContainText("받지 못함");
});

test("공시 알약의 개수는 필터 가능한 항목 수와 같고 알약을 누르면 그 유형만 남는다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/pro?scope=all"), "GET")!.body as Record<string, unknown>;
  const items = Array.from({ length: 30 }, (_, idx) => ({
    code: "005930",
    name: "삼성전자",
    market: "kospi",
    category: "contract",
    reportName: `단일판매·공급계약체결 ${idx + 1}`,
    receiptNo: `20261109${String(idx + 1).padStart(6, "0")}`,
    receiptDate: "20261109",
    filer: "삼성전자",
    remarks: "",
    changeRate: 1.5,
  }));
  scenario.reply((url) => url.pathname === "/api/market-overview/pro", {
    body: { ...base, disclosures: { status: "ok", value: { totalMatched: 35, counts: { contract: 30, shareholder: 0, earnings: 0, capital: 5 }, items } } },
  });
  await loadedPage(page);
  await unfold(page, "disclosures");
  const disc = section(page, "disclosures");
  await expect(disc.getByTestId("disclosure-total")).toHaveText("총 35건 중 최근 30건");
  const filters = disc.getByRole("group", { name: "공시 유형 필터" });
  await expect(filters.getByRole("button", { name: /전체/ })).toContainText("30");
  await expect(filters.getByRole("button", { name: /수주·계약/ })).toContainText("30");
  const capital = filters.getByRole("button", { name: /증자·CB/ });
  await expect(capital).toContainText("0");
  await filters.getByRole("button", { name: /수주·계약/ }).click();
  await expect(disc.locator(".mk-disc-item")).toHaveCount(30);
  await capital.click();
  await expect(disc.locator(".mk-disc-item")).toHaveCount(0);
});

test("특징 종목 중 신고가·신저가만 실패하면 신고가를 골랐을 때만 오류와 다시 시도를 보이고 나머지는 유지되며 다시 시도로 복구된다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/featured"), "GET")!.body as Record<string, unknown>;
  const failedPart = {
    status: "failed",
    error: { code: "kiwoom_unavailable", message: "신고가 목록을 받지 못했습니다", reason: null, retryAt: null, manualActionRequired: false },
  };
  let attempts = 0;
  scenario.on(
    (url) => url.pathname === "/api/market-overview/featured",
    () => {
      attempts += 1;
      return attempts === 1 ? { body: { ...base, newHigh: failedPart, newLow: failedPart } } : { body: base };
    },
  );
  await loadedPage(page);
  const featured = section(page, "breadth").getByTestId("featured");
  await featured.scrollIntoViewIfNeeded();
  for (const kind of [/^상한가/, /^거래량 급증/, /^VI 발동/]) {
    await featuredPick(page, kind).click();
    await expect(featuredRows(page).first()).toBeVisible();
    await expect(featured.getByRole("alert")).toHaveCount(0);
  }
  await expect(featuredPick(page, /^신고가/)).toHaveText("신고가");
  await featuredPick(page, /^신고가/).click();
  await expect(featured.getByRole("alert")).toContainText("신고가 목록을 받지 못했습니다");
  await featured.getByRole("button", { name: "다시 시도" }).click();
  await expect(featuredRows(page).first()).toBeVisible();
  await expect(featuredPick(page, /^신고가/)).toHaveText("신고가 13");
  await expect(featured.getByRole("alert")).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("특징 종목 목록이 연속 조회 상한으로 잘리면 고르는 단추에 N+로 보이고 잘리지 않은 목록은 N으로 보인다", async ({ page, scenario }) => {
  const base = marketOverviewBaseline(new URL("http://host/api/market-overview/featured"), "GET")!.body as Record<string, unknown>;
  const limitUp = (base.limitUp as { status: "ok"; value: Record<string, unknown> }).value;
  scenario.reply((url) => url.pathname === "/api/market-overview/featured", {
    body: { ...base, limitUp: { status: "ok", value: { ...limitUp, total: 120, truncated: true } } },
  });
  await loadedPage(page);
  await section(page, "breadth").scrollIntoViewIfNeeded();
  await expect(featuredPick(page, /^상한가/)).toHaveText("상한가 120+");
  await expect(featuredPick(page, /^신고가/)).toHaveText("신고가 13");
});

const emptyNetLeadersReply = (investor: string, receivedAt: number) => ({
  investor,
  receivedAt,
  source: "kiwoom",
  kospi: { netBuy: [], netSell: [] },
  kosdaq: { netBuy: [], netSell: [] },
});

test.describe("순매수 상위 종목 장중 잠정 집계 대기 안내", () => {
  test.describe("장 초반 09:07", () => {
    test.use({ clockStart: "20261222090700" });

    test("정규장 중 네 목록이 모두 비어 있으면 단일 대기 안내를 보이고 종목 목록과 빈 상자 아이콘을 숨긴다", async ({ page, scenario }) => {
      scenario.on(
        (url) => url.pathname === "/api/market-overview/net-leaders",
        (request) => {
          const investor = new URL(request.url()).searchParams.get("investor") ?? "foreign";
          return { body: emptyNetLeadersReply(investor, Math.floor(scenario.now / 1000)) };
        },
      );
      await page.clock.install({ time: scenario.now });
      await loadedPage(page);
      const leaders = section(page, "leaders");
      await leaders.scrollIntoViewIfNeeded();
      const box = leaders.getByTestId("net-leaders");
      await expect(box).toHaveCount(1);
      const waiting = box.locator('.ui-state[data-kind="waiting"]');
      await expect(waiting).toBeVisible();
      await expect(waiting).toContainText("장중 잠정 집계를 기다리는 중입니다");
      await expect(waiting).toContainText("대기 중");
      await expect(waiting.locator(".ui-state-icon")).toHaveCount(0);
      await expect(leaderRows(page)).toHaveCount(0);
    });
  });

  test.describe("장중 09:32 주체별 분기", () => {
    test.use({ clockStart: "20261222093200" });

    test("외국인 목록은 시장마다 판 종목과 산 종목 다섯씩을 유지하고 비어 있는 기관계로 전환하면 단일 대기 안내를 보인다", async ({ page, scenario }) => {
      scenario.on(
        (url) => url.pathname === "/api/market-overview/net-leaders" && url.searchParams.get("investor") === "institution",
        () => ({ body: emptyNetLeadersReply("institution", Math.floor(scenario.now / 1000)) }),
      );
      await page.clock.install({ time: scenario.now });
      await loadedPage(page);
      const leaders = section(page, "leaders");
      await leaders.scrollIntoViewIfNeeded();
      const box = leaders.getByTestId("net-leaders");
      await expect(leaderRows(page)).toHaveCount(20);
      await leaders.getByRole("button", { name: /^기관 전체/ }).click();
      await expect(box.locator('.ui-state[data-kind="waiting"]')).toBeVisible();
      await expect(box.locator('.ui-state[data-kind="waiting"]')).toContainText("장중 잠정 집계를 기다리는 중입니다");
      await expect(leaderRows(page)).toHaveCount(0);
    });
  });

  test.describe("장 마감 뒤 16:00", () => {
    test.use({ clockStart: "20261222160000" });

    test("장 마감 뒤 네 목록이 비어 있으면 시장마다 종목이 없습니다를 보인다", async ({ page, scenario }) => {
      scenario.on(
        (url) => url.pathname === "/api/market-overview/net-leaders",
        (request) => {
          const investor = new URL(request.url()).searchParams.get("investor") ?? "foreign";
          return { body: emptyNetLeadersReply(investor, Math.floor(scenario.now / 1000)) };
        },
      );
      await page.clock.install({ time: scenario.now });
      await loadedPage(page);
      const leaders = section(page, "leaders");
      await leaders.scrollIntoViewIfNeeded();
      const box = leaders.getByTestId("net-leaders");
      await expect(box.locator("section.iv-market")).toHaveCount(2);
      await expect(box.locator('.ui-state[data-kind="waiting"]')).toHaveCount(0);
      for (let i = 0; i < 2; i++) {
        const empty = box.locator("section.iv-market").nth(i).locator('.ui-state[data-kind="none"]');
        await expect(empty).toBeVisible();
        await expect(empty).toContainText("종목이 없습니다");
      }
    });
  });
});

test.describe("390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("가로 넘침이 없고 하단 3칸과 터치 대상 44px 이상을 지킨다", async ({ page }) => {
    await page.goto("/market");
    const phoneScreen = page.getByTestId("phone-market-screen");
    await expect(phoneScreen).toBeVisible();
    await expect(page.getByRole("tablist", { name: "시장 종합 하단 메뉴" }).getByRole("tab")).toHaveText([
      "수급",
      "업종 · 테마",
      "등락 · 공시",
    ]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const small = await phoneScreen
      .locator("button")
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.height < 43.5;
          })
          .map((node) => `${node.className}(${Math.round(node.getBoundingClientRect().height)})`),
      );
    expect(small).toEqual([]);
  });
});
