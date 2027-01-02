import type { Page } from "@playwright/test";
import type { MoveReasons } from "../src/api/generated/MoveReasons";
import { chartHead, chartSymbol } from "./chart-head";
import { BUSINESS, OLDER_STORIES, serveStockPage, SCENED_STORY, STOCK, STORY } from "./fixtures/stock-page-data";
import { chartReady, serveMarketData } from "./ui-audit-data";
import { expect, openChart, SEARCH_BUTTON_TITLE, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const ADDRESS = `/stock/${STOCK}`;
const ENTRY = "open-stock-page";

const plot = (page: Page) => page.getByTestId("stock-price-plot");
const events = (page: Page) => page.getByTestId("stock-event");
const sections = (page: Page) => page.getByTestId("stock-page").locator("section").evaluateAll((found) => found.map((section) => section.getAttribute("aria-label")));

test("이야기가 있는 종목은 내러티브, 기본적 지표, 가격과 수급 차례로 보이고 5년 주가에 해마다 영업이익이 붙는다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  await page.goto(ADDRESS);

  await expect(page.getByTestId("stock-story")).toContainText(["숫자가 받쳐 주는 상승", STORY.title, STORY.lead].join(""));
  await expect(page.getByRole("region", { name: "기본적 지표" })).toBeVisible();
  await expect(page.getByTestId("stock-bands")).toBeVisible();
  await expect(plot(page).locator("[data-year='2023']")).toContainText("−6.6조");
  await expect(plot(page).locator("[data-year='2026']")).toContainText("254조");
  await expect(events(page)).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "이야기 날짜" })).toHaveCount(0);
  expect(await sections(page)).toEqual(["주가", "받쳐 주는 점과 걸리는 점", "다음에 확인할 것", "기본적 지표", "가격과 수급"]);
  await expect(page.getByTestId("stock-page")).toContainText("기사와 공시를 바탕으로 쓴 글입니다. 투자 권유가 아닙니다. 2026년 11월 9일 기준입니다.");
});

test("장면이 있는 이야기는 그래프에서 장면을 넘겨 보고 까닭과 아직 모르는 것을 읽는다", async ({ page, scenario }) => {
  serveStockPage(scenario, SCENED_STORY);
  await page.goto(ADDRESS);
  const flow = page.getByRole("region", { name: "지나온 흐름" });
  const scene = page.getByTestId("stock-scene");
  await expect(flow.getByRole("heading", { level: 2 })).toHaveText("1년 동안 무슨 일이 있었나");
  await expect(scene).toContainText("1. 11월 10일부터 3월 31일까지");
  await expect(scene).toContainText("새 메모리로 더 벌겠다");
  await expect(flow.getByRole("button", { name: "이전" })).toBeDisabled();

  await flow.getByRole("button", { name: "다음" }).click();
  await expect(scene).toContainText(SCENED_STORY.yearScenes[1]!.title);
  await expect(scene).toContainText("4월 1일부터 7월 31일까지");
  await expect(scene).toContainText("57.2조 → 89.5조");
  await expect(scene).toContainText("2026년 1분기부터 2026년 2분기까지 2번 발표");
  const box = (await page.getByTestId("stock-scene-plot").boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.95, box.y + 100);
  await expect(scene).toContainText(SCENED_STORY.yearScenes[2]!.title);
  await expect(flow.getByRole("button", { name: "다음" })).toBeDisabled();

  await flow.getByRole("radio", { name: "5년" }).click();
  await expect(flow.getByRole("heading", { level: 2 })).toHaveText("5년 동안 무슨 일이 있었나");
  await expect(scene).toContainText("1. 2022년 1월부터 2024년 1월까지");
  await expect(scene).toContainText("6,000억 → 2.4조");

  await expect(page.getByRole("region", { name: "지금은 왜 이런가" })).toContainText(SCENED_STORY.why!);
  await page.getByRole("region", { name: "지금은 왜 이런가" }).getByRole("button", { name: /^남은 현금/ }).click();
  await expect(page.getByTestId("stock-figure-name")).toContainText("남은 현금");
  await expect(page.getByRole("region", { name: "기본적 지표" })).toBeInViewport();
  const questions = page.getByRole("region", { name: "아직 정해지지 않은 것" }).getByRole("listitem");
  await expect(questions).toHaveCount(2);
  await expect(questions.first().getByText("2027년 1월 말", { exact: true })).toBeVisible();
  expect(await sections(page)).toEqual(["지나온 흐름", "지금은 왜 이런가", "아직 정해지지 않은 것", "기본적 지표", "가격과 수급"]);
  await expect(plot(page)).toHaveCount(0);
});

test("맨 위에 무엇으로 버는 회사인지와 매출 구성을 보이고, 지난 글 뒤의 큰일을 제목 아래에 적는다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY, OLDER_STORIES, {}, [{ receiptNo: "20261105000001", date: "2026-11-05", line: "HBM 공급계약", weight: "rewrite" }, { receiptNo: "20261020000001", date: "2026-10-20", line: "지난 글에 든 일", weight: "rewrite" }], BUSINESS);
  await page.goto(ADDRESS);
  const business = page.getByRole("region", { name: "무엇으로 버는 회사인가" });
  await expect(business).toContainText(BUSINESS.line);
  await expect(business.getByRole("listitem")).toHaveText(["반도체 65%메모리216조, 1년 전보다 20% 늘어남", "가전 35%TV, 냉장고115조", "기타 1% 미만1.3조"]);
  await expect(business).toContainText("2025년 매출, 사업별. 사업끼리 사고판 금액이 들어 있어 비율은 어림값입니다");
  await expect(business.getByRole("link", { name: "회사 보고서" })).toHaveAttribute("href", /rcpNo=20260310000001/);
  await expect(page.getByRole("group", { name: "달라진 것" }).getByRole("listitem")).toHaveText(["11월 5일 HBM 공급계약"]);
});

test("글 뒤에 실적이 나오면 목록에 붙고 질문의 답이 먼저 나온다", async ({ page, scenario }) => {
  serveStockPage(scenario, SCENED_STORY, [], {
    announcedProfits: [{ year: 2026, quarter: 4, announcedAt: "2027-01-08", operatingProfit: 110e12, receiptNo: "20270108000001" }],
    filings: [{ date: "2026-12-09", name: "공급계약 체결", isSubsidiary: false, isCorrection: false, receiptNo: "20261209000001" }, { date: "2026-10-01", name: "소송 제기", isSubsidiary: false, isCorrection: false, receiptNo: "20261001000001" }],
  }, [{ receiptNo: "20261209000001", date: "2026-12-09", line: "1,200억원 공급계약, 지난해 매출의 12%", weight: "rewrite" }]);
  await page.goto(ADDRESS);
  const after = page.getByRole("region", { name: "이 글 뒤에 생긴 일" });
  await expect(after.getByRole("listitem")).toHaveText([/1월 8일실적4분기 영업이익 110조/, /12월 9일공시1,200억원 공급계약, 지난해 매출의 12%/]);
  await expect(after.getByRole("link", { name: "1,200억원 공급계약, 지난해 매출의 12% 공시 새 탭" })).toHaveAttribute("href", /rcpNo=20261209000001/);
  const first = page.getByRole("region", { name: "아직 정해지지 않은 것" }).getByRole("listitem").first();
  await expect(first).toContainText("1월 8일에 답이 나왔습니다");
  await expect(first).toContainText("4분기 영업이익 110조");
});

test("지난 이야기로 넘기면 이유와 사건도 그때 글로 바뀌고 목록에서 골라 돌아온다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY, OLDER_STORIES);
  await page.goto(ADDRESS);
  const story = page.getByTestId("stock-story");
  const dates = page.getByRole("navigation", { name: "이야기 날짜" });
  await expect(dates).toContainText("2026년 11월 9일");
  await expect(dates.getByRole("button", { name: "다음 이야기" })).toBeDisabled();
  await expect(story).not.toContainText("지난 이야기입니다");
  await expect(page.getByRole("group", { name: "달라진 것" })).toContainText("11월 2일 글 뒤에 새로 나온 실적과 큰 공시는 없습니다");
  await page.getByRole("button", { name: /HBM 공급 계약을 맺었다/ }).click();
  await expect(events(page)).toHaveCount(2);

  await dates.getByRole("button", { name: "이전 이야기" }).click();
  await expect(story).toContainText(OLDER_STORIES[0]!.title);
  await expect(story).toContainText("지난 이야기입니다. 주가와 실적은 지금 값입니다.");
  await expect(page.getByRole("region", { name: "걸리는 점과 받쳐 주는 점" })).toBeVisible();
  await expect(events(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: /HBM 공급 계약을 맺었다/ })).toHaveAttribute("aria-pressed", "false");
  await dates.getByRole("button", { name: "이전 이야기" }).click();
  await expect(story).toContainText(OLDER_STORIES[1]!.title);
  await expect(dates.getByRole("button", { name: "이전 이야기" })).toBeDisabled();

  await dates.getByRole("button", { name: "2026년 10월 26일 기준" }).click();
  const list = page.getByRole("menu", { name: "이야기 목록" });
  await expect(list.getByRole("menuitemradio")).toHaveCount(3);
  await list.getByRole("menuitemradio", { name: new RegExp(STORY.title) }).click();
  await expect(list).toHaveCount(0);
  await expect(story).toContainText(STORY.title);
});

test("점을 누르면 3개월로 바뀌고 같은 출처의 사건만 또렷하다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  await page.goto(ADDRESS);
  const contract = page.getByRole("button", { name: /HBM 공급 계약을 맺었다/ });
  await contract.click();

  await expect(contract).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("radiogroup", { name: "주가 기간" }).getByRole("radio", { name: "3개월" })).toBeChecked();
  await expect(events(page)).toHaveCount(2);
  await expect(page.locator("[data-testid=stock-event][data-lit=true]")).toHaveAttribute("data-direction", "up");
  await expect(plot(page)).toBeInViewport();
  await expect(page.getByRole("button", { name: /분기 이익이 늘었다/ })).toHaveCount(0);
});

test("사건이 없는 날의 기사는 다음 거래일에 새 점으로 찍고 제목을 보인다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  await page.goto(ADDRESS);
  await page.getByRole("button", { name: /경쟁사가 공장을 늘린다/ }).click();

  const article = page.getByTestId("stock-article-mark");
  await expect(article).toHaveCount(1);
  await expect(page.locator("[data-testid=stock-event][data-lit=false]")).toHaveCount(2);
  await article.hover({ force: true });
  await expect(page.locator(".tip-drop")).toContainText("2026년 11월 2일");
  await expect(page.locator(".tip-drop")).toContainText("경쟁사, 메모리 공장 증설합성신문 10월 31일");
});

test("주가가 내린 유형이면 걸리는 점이 먼저 나온다", async ({ page, scenario }) => {
  serveStockPage(scenario, { ...STORY, type: "이익은 느는데 외면받음" });
  await page.goto(ADDRESS);
  await expect(page.getByRole("region", { name: "걸리는 점과 받쳐 주는 점" }).getByRole("heading", { level: 2 })).toHaveText(["걸리는 점", "받쳐 주는 점"]);
});

test("출처를 누르면 기사가 앱 안에서 열린다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  scenario.reply((url) => url.pathname === "/api/news/article", { body: { id: "a", pressName: "합성일보", title: "제목", bodyHtml: "<p>공급 계약 본문입니다.</p>" } });
  await page.goto(ADDRESS);
  await page.getByRole("button", { name: "합성일보 11월 5일 삼성전자, HBM 공급 계약 체결" }).first().click();
  await expect(page.getByRole("dialog", { name: "삼성전자, HBM 공급 계약 체결" })).toContainText("공급 계약 본문입니다.");
});

test("이야기가 없는 종목은 이유를 짐작하지 않고 숫자만 보인다", async ({ page, scenario }) => {
  serveStockPage(scenario, null);
  await page.goto(ADDRESS);

  const story = page.getByTestId("stock-story");
  await expect(story).toContainText("아직 쓴 이야기가 없습니다");
  await expect(story).toContainText("현재가는 52주 범위의 아래에서 43% 자리에 있습니다. 3분기 영업이익은 107조로 1년 전 12.2조보다 많습니다.");
  await expect(plot(page)).toHaveAttribute("data-tone", "flat");
  await expect(page.getByRole("region", { name: "기본적 지표" })).toBeVisible();
  await expect(page.getByTestId("stock-bands")).toBeVisible();
  expect(await sections(page)).toEqual(["주가", "기본적 지표", "가격과 수급"]);
});

test("이야기를 읽지 못하면 없다고 하지 않고 다시 시도하게 한다", async ({ page, scenario }) => {
  serveStockPage(scenario, null);
  scenario.reply((url) => url.pathname === `/api/symbols/${STOCK}/story`, { status: 400, body: { error: { code: "bad_request", message: "합성 실패" } } });
  await page.goto(ADDRESS);
  await expect(page.getByText("이야기를 불러오지 못했습니다")).toBeVisible();
  await expect(plot(page)).toBeVisible();
  await expect(page.getByText("아직 쓴 이야기가 없습니다")).toHaveCount(0);
});

test("차트에서 보기는 그 종목을 차트에 연다", async ({ page, scenario }) => {
  serveStockPage(scenario, null);
  await page.goto(ADDRESS);
  await page.getByRole("button", { name: "차트에서 보기" }).click();
  await expect(page).toHaveURL(/\/chart/);
  await expect(chartSymbol(page)).toContainText("삼성전자");
});

test("종목 한눈에 보기에서 카드로 옮겨 가 종목 분석을 연다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  serveMarketData(scenario);
  await page.goto(`/chart?symbol=${STOCK}`);
  await chartReady(page);
  await chartSymbol(page).hover();
  await page.clock.fastForward(400);
  const entry = page.getByTestId("symbol-card").getByTestId(ENTRY);
  await entry.hover();
  await page.clock.fastForward(1_000);
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`${ADDRESS}$`));
  await expect(page.getByTestId("symbol-card")).toHaveCount(0);
  await expect(page.getByTestId("stock-story")).toBeVisible();
});

test("왜 움직였지 카드에서 종목 분석을 연다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  scenario.reply((url) => url.pathname === `/api/symbols/${STOCK}/move-reason`, { body: { symbol: STOCK, direction: null, items: [] } satisfies MoveReasons });
  await openChart(page, `/chart?symbol=${STOCK}`);
  await chartHead(page).getByTestId("move-reason-badge").click();
  await page.getByRole("dialog", { name: "왜 움직였지?" }).getByTestId(ENTRY).click();
  await expect(page).toHaveURL(new RegExp(`${ADDRESS}$`));
  await expect(page.getByTestId("stock-story")).toBeVisible();
});

test("종목 찾기 미리보기에서 종목 분석을 연다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  await openChart(page, "/chart");
  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("삼성전자");
  await dialog.getByTestId(ENTRY).click();
  await expect(page).toHaveURL(new RegExp(`${ADDRESS}$`));
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("stock-story")).toBeVisible();
});

test("지표를 누르면 그래프가 바뀌고 줄은 제자리에 있다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  await page.goto(ADDRESS);
  const figures = page.getByRole("region", { name: "기본적 지표" });
  const rows = figures.locator("button[aria-pressed]");
  await expect(figures.getByRole("button", { name: /^PER/ })).toBeVisible();
  await expect(figures.getByRole("button", { name: /^영업이익/ }).first()).toHaveAttribute("aria-pressed", "true");
  await expect(figures.getByRole("button", { name: /^영업현금흐름/ })).toContainText("306조네 분기 합, 1년 전 62.1조");
  const placeOf = () => rows.first().evaluate((row) => row.getBoundingClientRect().top - row.closest("section")!.getBoundingClientRect().top);
  const place = await placeOf();
  for (const row of await rows.all()) {
    await row.click();
    await expect(row).toHaveAttribute("aria-pressed", "true");
    await expect(figures.getByTestId("stock-figure-name")).toContainText((await row.locator("span").innerText()));
    expect(await placeOf()).toBe(place);
  }
  await figures.getByRole("button", { name: /^PER/ }).click();
  await expect(figures.getByRole("img", { name: /^주가와 주당순이익, PER/ })).toBeVisible();
  await figures.getByRole("radio", { name: "테마 비교" }).click();
  await expect(figures.getByRole("img", { name: /^테마 종목 PER/ })).toBeVisible();
});

test("재고를 항목으로 나누고 부문을 고르면 그 부문의 재고로 바뀐다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  await page.goto(ADDRESS);
  const figures = page.getByRole("region", { name: "기본적 지표" });
  await figures.getByRole("button", { name: /^재고/ }).click();
  await expect(figures.getByTestId("stock-figure-name")).toContainText("완제품반제품·재공품원재료·저장품");
  await expect(figures.getByRole("img", { name: /^회사 전체 재고, .*2026년 3분기/ })).toBeVisible();
  await expect(figures.getByText("가장 많이 는 것은 반제품·재공품입니다")).toBeVisible();
  const height = await figures.evaluate((section) => section.getBoundingClientRect().height);
  await figures.getByRole("combobox", { name: "재고를 볼 부문" }).click();
  await page.getByRole("menuitemradio", { name: "휴대폰 부문" }).click();
  await expect(figures.getByRole("img", { name: /^휴대폰 부문 재고/ })).toBeVisible();
  expect(await figures.evaluate((section) => section.getBoundingClientRect().height)).toBe(height);
});

test("기간을 바꾸면 수익률 비교와 가격대별 순매수의 문장이 따라 바뀐다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  await page.goto(ADDRESS);
  const market = page.getByRole("region", { name: "가격과 수급" });
  await expect(market.getByRole("heading", { name: /^1년 동안 삼성전자는/ })).toBeVisible();
  await expect(market.getByRole("img", { name: /^수익률 비교, 삼성전자 .*코스피 .*테마/ })).toBeVisible();
  await market.getByRole("radiogroup", { name: "수익률 기간" }).getByRole("radio", { name: "5년" }).click();
  await expect(market.getByRole("heading", { name: /^5년 동안 삼성전자는/ })).toBeVisible();
  await market.getByRole("radiogroup", { name: "매물대 기간" }).getByRole("radio", { name: "3개월" }).click();
  await expect(market.getByRole("heading", { name: /^3개월 동안 개인은/ })).toBeVisible();
  await expect(market.getByTestId("stock-bands")).toContainText("보유율");
});

test("로그인하지 않은 방문자는 막힌 자료를 묻지 않고 본다", async ({ page, scenario }) => {
  serveStockPage(scenario, STORY);
  scenario.publicMode.visitorAccess = "charts";
  scenario.publicMode.enable(null);
  await page.goto(ADDRESS);
  await expect(page.getByTestId("stock-story")).toContainText(STORY.title);
  await expect(page.getByTestId("stock-bands")).toContainText("만주");
  await expect(page.getByTestId("stock-bands")).not.toContainText("보유율");
  const asked = scenario.requests.map((request) => new URL(request.url()).pathname);
  expect(asked.filter((path) => path === "/api/heatmap/board" || path.endsWith("/investor-days") || path.endsWith("/foreign-holdings"))).toEqual([]);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  for (const [name, story] of [["있는", STORY], ["없는", null]] as const) {
    test(`이야기가 ${name} 종목이 가로로 넘치지 않는다`, async ({ page, scenario }) => {
      serveStockPage(scenario, story, OLDER_STORIES);
      await page.goto(ADDRESS);
      await expect(page.getByTestId("phone-header-title").filter({ visible: true })).toHaveText("종목 분석");
      await expect(page.getByTestId("stock-story")).not.toContainText("현재가는 52주");
      await expect(page.getByRole("table", { name: "기간별 주가" })).toBeVisible();
      await expect(page.getByRole("table", { name: "수익률 비교" })).toBeVisible();
      await expect(page.getByRole("table", { name: "가격대별 순매수" })).toBeVisible();
      await expect(plot(page)).toHaveCount(0);
      await expect(page.getByTestId("stock-page").locator(".stock-plot")).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    });
  }

  test("장면이 있는 이야기는 그래프 대신 장면 표를 보이고 줄을 눌러 글을 읽는다", async ({ page, scenario }) => {
    serveStockPage(scenario, SCENED_STORY);
    await page.goto(ADDRESS);
    const flow = page.getByRole("region", { name: "지나온 흐름" });
    const scenes = flow.getByRole("table", { name: "장면 표" });
    const scene = page.getByTestId("stock-scene");
    await expect(scenes.locator("thead th")).toHaveText(["장면", "기간", "주가", "외국인"]);
    await expect(scenes.locator("tbody tr")).toHaveCount(SCENED_STORY.yearScenes.length);
    await expect(flow.getByRole("table")).toHaveCount(1);
    await expect(page.getByTestId("stock-scene-plot")).toHaveCount(0);
    await expect(scene).toContainText(SCENED_STORY.yearScenes[0]!.title);

    await scenes.getByRole("button", { name: SCENED_STORY.yearScenes[1]!.name }).click();
    await expect(scene).toContainText(SCENED_STORY.yearScenes[1]!.title);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  });

  test("기본적 지표는 고른 지표의 표를 보이고 부문과 보는 방법을 고른다", async ({ page, scenario }) => {
    serveStockPage(scenario, STORY);
    await page.goto(ADDRESS);
    const figures = page.getByRole("region", { name: "기본적 지표" });
    await expect(figures.getByRole("table", { name: "영업이익 표" }).locator("thead th")).toHaveText(["분기", "영업이익", "1년 전"]);
    await figures.getByRole("button", { name: /^재고/ }).click();
    await expect(figures.getByRole("table", { name: "회사 전체 재고 표" }).locator("tbody tr").last()).toContainText("합계");
    await figures.getByRole("combobox", { name: "재고를 볼 부문" }).click();
    await page.getByRole("menuitemradio", { name: "휴대폰 부문" }).click();
    await expect(figures.getByRole("table", { name: "휴대폰 부문 재고 표" })).toBeVisible();
    await figures.getByRole("button", { name: /^PER/ }).click();
    await expect(figures.getByRole("table", { name: "주가와 PER 표" }).locator("thead th")).toHaveText(["연도", "주가", "주당순이익", "PER"]);
    await figures.getByRole("radio", { name: "1년" }).click();
    await expect(figures.getByRole("table", { name: "주가와 PER 표" }).locator("thead th").first()).toHaveText("월");
    await figures.getByRole("radio", { name: "테마 비교" }).click();
    await expect(figures.getByRole("table", { name: "테마 종목 PER 표" })).toBeVisible();
    await expect(figures.getByRole("img")).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  });

  test("점을 누르면 3개월 주가 표와 그날 있었던 일을 보인다", async ({ page, scenario }) => {
    serveStockPage(scenario, STORY);
    await page.goto(ADDRESS);
    await expect(page.getByRole("table", { name: "기간별 주가" }).locator("thead th")).toHaveText(["연도", "종가", "등락률", "영업이익"]);
    await page.getByRole("button", { name: /HBM 공급 계약을 맺었다/ }).click();
    await expect(page.getByRole("radiogroup", { name: "주가 기간" }).getByRole("radio", { name: "3개월" })).toBeChecked();
    await expect(events(page)).toHaveCount(2);
    await expect(page.locator("[data-testid=stock-event][data-lit=true]")).toHaveAttribute("data-direction", "up");
    await expect(page.getByTestId("stock-event-told")).toContainText(STORY.events[1]!.text);
    await page.getByRole("table", { name: "그날 있었던 일" }).getByRole("button", { name: "26.10.20" }).click();
    await expect(page.getByTestId("stock-event-told")).toContainText(STORY.events[0]!.text);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  });

  test("무엇으로 버는 회사인지와 이유 숫자를 좁은 화면에 줄로 보인다", async ({ page, scenario }) => {
    serveStockPage(scenario, { ...STORY, why: SCENED_STORY.why }, [], {}, [], BUSINESS);
    await page.goto(ADDRESS);
    const now = page.getByRole("region", { name: "지금은 왜 이런가" });
    await expect(now.getByRole("button", { name: /^영업이익률/ })).toBeVisible();
    await expect(page.getByRole("region", { name: "무엇으로 버는 회사인가" }).getByRole("listitem")).toHaveCount(BUSINESS.parts.length);
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  });

  test("차트에서 보기는 종목 화면을 위에 열고 닫으면 종목 분석이 남아 있다", async ({ page, scenario }) => {
    serveStockPage(scenario, STORY);
    await page.goto(ADDRESS);
    await page.getByRole("button", { name: "차트에서 보기" }).click();
    await expect(page).toHaveURL(new RegExp(`screen=stock.*code=${STOCK}`));
    await expect(page.getByTestId("stock-story")).toBeAttached();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${ADDRESS}$`));
    await expect(page.getByTestId("stock-story")).toBeVisible();
  });
});
