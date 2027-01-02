import type { Page } from "@playwright/test";
import { serveBriefs } from "./fixtures/brief-data";
import { expect, test } from "./harness";
import { expectNoHorizontalScroll, PHONE, phoneView } from "./phone";

const brief = (page: Page) => page.getByTestId("brief-page");
const slot = (page: Page, name: string) => page.getByRole("group", { name: "시황 시각" }).getByRole("button", { name });
const headline = (page: Page) => brief(page).locator("header h2").first();
const sections = (page: Page) => brief(page).locator(".brief-section").evaluateAll((found) => found.map((section) => section.getAttribute("aria-label")));

test("옆 막대에서 열면 그날 가장 늦은 시황이 보이고 시각을 누르면 다른 시황으로 바뀐다", async ({ page, scenario }) => {
  serveBriefs(scenario);
  await page.goto("/heatmap");
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "시황", exact: true }).click();

  await expect(headline(page)).toHaveText("마감 뒤 합성전자가 장비를 사기로 했다");
  await expect(brief(page)).toContainText("11월 9일 월요일");
  await expect.poll(() => sections(page)).toEqual(["마감 뒤 핵심", "마감 뒤 공시와 소식", "며칠째 오른 테마", "방향이 바뀐 테마", "외국인이 계속 산 종목", "기관이 계속 산 종목", "저녁에 움직인 종목", "일정"]);
  const evening = page.getByRole("region", { name: "마감 뒤 공시와 소식" });
  await expect(evening.getByRole("heading", { level: 3 })).toHaveText(["주의할 일", "계약·투자"]);
  await expect(evening.getByRole("listitem").filter({ hasText: "합성 장비 공급계약" })).toContainText("+1.34%→+2.05%");
  await expect(brief(page).locator("header").first()).toContainText("삼성전자정규장 종가 → 저녁+1.34%→+2.05%");

  await slot(page, "정규장 마감").click();
  await expect(page).toHaveURL(/date=2026-11-09&slot=16/);
  await expect.poll(() => sections(page)).toEqual(["장중 흐름", "오늘의 핵심", "오늘의 테마", "많이 사고판 종목", "장중 기업 소식", "크게 오른 종목"]);
  await expect(brief(page)).toContainText("합성메모리−2.81%");
  await expect(page.getByRole("region", { name: "크게 오른 종목" })).toContainText("카카오+21.33%+6.07%");
  await expect(brief(page)).toContainText("기관 −1조 1,266억원");
  await expect(page.getByRole("table", { name: "오른 테마" }).getByRole("row", { name: /합성보안/ })).toContainText("합성 해킹 소식 합성일보+6.44%17/19");
  await expect(page.getByRole("region", { name: "많이 사고판 종목" })).toContainText("코스피 외국인카카오+172억원삼성전자−609억원");

  await slot(page, "장전").click();
  await expect.poll(() => sections(page)).toEqual(["이어진 국내 종목", "마감 뒤 국내 기업 소식", "그 밖의 소식", "일정"]);
  await expect(slot(page, "장전")).toContainText("07:00");
  const [first, last, title] = await Promise.all([slot(page, "장전"), slot(page, "하루 마감"), brief(page).locator(".page-frame-title")].map((part) => part.boundingBox()));
  expect(last?.x).toBe(first?.x);
  expect(last?.y).toBeGreaterThan(first?.y ?? 0);
  expect(title?.x).toBeGreaterThan((first?.x ?? 0) + (first?.width ?? 0));
  await expect(brief(page)).toContainText("미국장이 쉬어 11월 6일 금요일에 끝난 장입니다.");
  await expect(brief(page)).toContainText("4.06%+0.03%p");
  await expect(brief(page)).toContainText("인용한 기사와 공시 3건");
  await expect(page.getByRole("region", { name: "이어진 국내 종목" })).toContainText("11월 6일 금 정규장 종가");
  await expect(page.getByRole("region", { name: "일정" })).toContainText("11월 17일 화미정10월 합성수출한국");
});

test("장전 이야기의 줄을 누르면 그 대목이 펼쳐지고 해외 기사는 원문으로 잇는다", async ({ page, scenario }) => {
  serveBriefs(scenario);
  await page.goto("/brief?slot=06");
  const story = page.getByRole("region", { name: "간밤의 이야기" });
  await expect(story.getByRole("img")).toContainText("02:50 −0.60%");
  await expect(story.getByRole("img").locator("b.brief-number")).toHaveText(["1"]);
  const step = story.getByRole("button", { name: /합성 금속 관세가 먼저 나왔습니다/ });
  await expect(step).toContainText("합성금속 +10.11%");
  await expect(story.getByText("합성 정부가 관세를 정했습니다.")).toBeHidden();
  await step.click();
  await expect(story.getByText("합성 정부가 관세를 정했습니다.")).toBeVisible();
  await expect(story.getByRole("link", { name: "합성타임스 05:31 Synthetic Metals Jump 새 탭" })).toHaveAttribute("href", "https://example.com/metals");

  const linked = page.getByRole("region", { name: "이어진 국내 종목" });
  await expect(linked.getByText("합성 금속이 전선의 재료입니다.")).toBeVisible();

  await story.getByRole("img").hover({ position: { x: 1, y: 100 } });
  await expect(page.locator(".tip-drop")).toContainText("10년 금리 4.02%");
});

test("장전 지표를 누르면 아래 그래프가 그 지표로 바뀌고 그래프가 없는 지표는 눌리지 않는다", async ({ page, scenario }) => {
  serveBriefs(scenario);
  await page.goto("/brief?slot=06");
  const gauges = page.getByRole("group", { name: "그래프로 볼 지표" });
  await expect(gauges.getByRole("button", { name: /합성500/ })).toHaveAttribute("aria-pressed", "true");
  const before = await page.getByRole("img", { name: "합성500, 미국 10년 금리의 간밤 흐름" }).boundingBox();
  await gauges.getByRole("button", { name: /유가/ }).click();
  const oil = page.getByRole("img", { name: "유가(WTI)의 간밤 흐름" });
  await expect(oil).toContainText("12:00 +2.50%");
  await expect(oil).toContainText("정산가 기준");
  expect((await oil.boundingBox())?.height).toBe(before?.height);
  await expect(gauges.getByRole("button", { name: /원\/달러/ })).toBeDisabled();
});

test("장중 흐름은 보도된 일과 지수가 꺾인 곳을 시간 순서로 섞고, 글을 가리키면 그래프의 번호가 켜진다", async ({ page, scenario }) => {
  serveBriefs(scenario);
  await page.goto("/brief?slot=16");
  const plot = page.getByRole("img", { name: "코스피, 코스닥의 장중 등락률" });
  await expect(plot.locator("i")).toHaveText(["1", "2", "3"]);
  const low = page.getByRole("region", { name: "장중 흐름" }).getByRole("listitem").nth(1);
  await expect(low).toContainText("11:40코스피 그날 저점 −1.92%그때까지 코스피 순매수 외국인 −3,200억원 · 기관 −7,309억원");
  await low.hover();
  await expect(plot.locator("i[data-pointed]")).toHaveText("2");
  await plot.hover({ position: { x: 1, y: 250 } });
  await expect(page.locator(".tip-drop")).toContainText("코스피 −1.45%");
  await page.getByRole("img", { name: "코스피 외국인과 기관의 순매수 누적" }).hover({ position: { x: 1, y: 30 } });
  await expect(page.locator(".tip-drop")).toContainText("외국인 −700억원");
});

test("이전 시황으로 가면 그날 나온 시각만 누를 수 있다", async ({ page, scenario }) => {
  serveBriefs(scenario);
  await page.goto("/brief");
  await expect(page.getByRole("button", { name: "다음 시황" })).toBeDisabled();
  await page.getByRole("button", { name: "이전 시황" }).click();
  await expect(headline(page)).toHaveText("금요일 시황");
  await expect(slot(page, "장전")).toBeDisabled();
  await expect(slot(page, "하루 마감")).toHaveAttribute("aria-pressed", "true");
});

test("언론사를 누르면 기사가 앱 안에서 열리고 종목을 누르면 차트로 간다", async ({ page, scenario }) => {
  serveBriefs(scenario);
  scenario.reply((url) => url.pathname === "/api/news/article", { body: { id: "a", pressName: "합성일보", title: "제목", bodyHtml: "<p>공급 계약 본문입니다.</p>" } });
  await page.goto("/brief?slot=20");
  await page.getByRole("button", { name: "합성일보 09:12 합성전자, 공급 계약 체결" }).first().click();
  const article = page.getByRole("dialog", { name: "합성전자, 공급 계약 체결" });
  await expect(article).toContainText("공급 계약 본문입니다.");
  await article.getByRole("button", { name: "닫기" }).click();

  await brief(page).getByRole("button", { name: "삼성전자" }).first().click();
  await expect(page).toHaveURL(/\/chart/);
});

test("시황이 아직 없으면 언제 나오는지 알리고 받지 못하면 다시 시도하게 한다", async ({ page, scenario }) => {
  await page.goto("/brief");
  await expect(page.getByText("아직 나온 시황이 없습니다")).toBeVisible();
  scenario.reply((url) => url.pathname === "/api/market-briefs", { status: 503, body: { error: { code: "internal", message: "시황을 읽지 못했습니다" } } });
  await page.reload();
  await expect(page.getByText("시황을 불러오지 못했습니다")).toBeVisible();
  serveBriefs(scenario);
  await page.getByRole("button", { name: "다시 시도" }).click();
  await expect(headline(page)).toBeVisible();
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("시장 탭의 시황에서 세 시각이 가로로 넘치지 않는다", async ({ page, scenario }) => {
    serveBriefs(scenario);
    await page.goto("/");
    await phoneView(page, "시황").click();
    for (const name of ["장전", "정규장 마감", "하루 마감"]) {
      await slot(page, name).click();
      await expect(slot(page, name)).toHaveAttribute("aria-pressed", "true");
      await expectNoHorizontalScroll(page);
    }
  });
});
