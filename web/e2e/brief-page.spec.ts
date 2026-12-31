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
  await expect.poll(() => sections(page)).toEqual(["며칠째 이어지는 것", "저녁에 더 움직인 종목", "하루 최종 수급", "마감 뒤 나온 공시", "마감 뒤 새 소식", "다음 장까지"]);

  await slot(page, "정규장 마감").click();
  await expect(page).toHaveURL(/date=2026-11-09&slot=16/);
  await expect.poll(() => sections(page)).toEqual(["하루의 흐름", "오른 까닭, 내린 까닭", "올랐다가 식은 종목"]);
  await expect(brief(page)).toContainText("19종목 중 17 오름");
  await expect(brief(page)).toContainText("4종목 모두 내림");
  await expect(brief(page)).toContainText("기관 −1조 1,266억원");
  await expect(page.getByRole("img", { name: "코스피와 코스닥의 하루 등락률" }).locator("i")).toHaveText(["2", "3"]);

  await slot(page, "장전").click();
  await expect.poll(() => sections(page)).toEqual(["지난 미국장", "밤사이 뉴스", "간밤 소식과 이어진 국내 종목", "이번 주와 다음 주"]);
  await expect(brief(page)).toContainText("4.06%+0.03%p");
  await expect(page.getByRole("region", { name: "다음 주", exact: true })).toContainText("17 화미정10월 합성수출한국");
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
