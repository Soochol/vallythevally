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
  await expect.poll(() => sections(page)).toEqual(["마감 뒤 핵심", "그 밖의 공시와 소식", "며칠째 오른 테마", "방향이 바뀐 테마", "외국인이 계속 산 종목", "기관이 계속 산 종목", "저녁에 움직인 종목", "일정"]);

  await slot(page, "정규장 마감").click();
  await expect(page).toHaveURL(/date=2026-11-09&slot=16/);
  await expect.poll(() => sections(page)).toEqual(["장중 흐름", "오늘의 핵심", "그 밖의 움직임", "크게 오른 종목", "올랐다가 식은 종목"]);
  await expect(brief(page)).toContainText("합성메모리−2.81%");
  await expect(page.getByRole("region", { name: "크게 오른 종목" })).toContainText("까닭을 전한 기사를 찾지 못한 종목NAVER+21.74%");
  await expect(brief(page)).toContainText("기관 −1조 1,266억원");

  await slot(page, "장전").click();
  await expect.poll(() => sections(page)).toEqual(["왜 이렇게 움직였나", "간밤 소식과 이어진 국내 종목", "장중 흐름", "미국 업종", "월가의 풀이", "그 밖의 소식", "일정"]);
  await expect(slot(page, "장전")).toContainText("07:00");
  await expect(brief(page)).toContainText("미국장이 쉬어 11월 6일 금요일에 끝난 장입니다.");
  await expect(brief(page)).toContainText("4.06%+0.03%p");
  await expect(page.getByRole("region", { name: "간밤 소식과 이어진 국내 종목" })).toContainText("국내 등락률은 11월 6일 금 정규장 종가");
  await expect(page.getByRole("region", { name: "일정" })).toContainText("11월 17일 화미정10월 합성수출한국");
});

test("장중 흐름에서 글을 가리키면 그래프의 번호가 켜지고 그래프를 가리키면 그 시각의 값이 뜬다", async ({ page, scenario }) => {
  serveBriefs(scenario);
  await page.goto("/brief?slot=16");
  const plot = page.getByRole("img", { name: "코스피, 코스닥의 장중 등락률" });
  await expect(plot.locator("i")).toHaveText(["1", "2", "3"]);
  await page.getByText("코스피가 그날 가장 낮았습니다.").hover();
  await expect(plot.locator("i[data-pointed]")).toHaveText("2");
  await plot.hover({ position: { x: 1, y: 250 } });
  await expect(page.locator(".tip-drop")).toContainText("코스피 −1.45%");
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

  await brief(page).getByRole("button", { name: "삼성전자" }).click();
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
