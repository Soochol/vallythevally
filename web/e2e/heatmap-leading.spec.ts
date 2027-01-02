import type { Page } from "@playwright/test";
import type { LeadingSector } from "../src/api/generated/LeadingSector";
import type { LeadingSectorMember } from "../src/api/generated/LeadingSectorMember";
import type { IntradaySectorsDay } from "../src/api/generated/IntradaySectorsDay";
import type { LeadingSectors } from "../src/api/generated/LeadingSectors";
import type { StockStoryArticle } from "../src/api/generated/StockStoryArticle";
import { HEATMAP_TABLE, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { floatBarSettled } from "./fixtures/heatmap-view";
import { expect, test, type Scenario } from "./harness";
import { phoneChoice } from "./phone";

test.use({ clockStart: "20261109100000" });

const TODAY = "2026-11-09";
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const tab = (page: Page) => page.getByRole("tab", { name: "주도섹터", exact: true });
const stars = (page: Page, sector: string) => page.getByRole("button", { name: new RegExp(`^${sector} 호재 별`) });

const member = (symbol: string, name: string, changeRate: number, highRate: number, tradedMillionWon: number): LeadingSectorMember => ({ symbol, name, price: 50_000, changeRate, highRate, tradedMillionWon });

function sector(name: string, date: string, met: readonly boolean[], members: LeadingSectorMember[]): LeadingSector {
  const star = (index: number) => ({ met: met[index] ?? false, reason: `${name} 이유 ${index + 1}` });
  return {
    name,
    summary: `${name} 공장을 짓기로 해, 주문이 늘 수 있습니다`,
    article: { press: "가나일보", url: "https://news.example/1", date },
    stars: { recent: star(0), settled: star(1), direct: star(2), money: star(3), newMarket: star(4) },
    members,
  };
}

const SECTORS: LeadingSector[] = [
  sector("반도체", TODAY, [true, true, false, true], [
    member("005930", "삼성전자", 12, 13, 300_000),
    member("000660", "SK하이닉스", 9, 11, 200_000),
    member("086520", "에코프로", 1, 9, 10_000),
    member("028260", "삼성물산", -2, 1, 5_000),
  ]),
  sector("의료AI/미용", TODAY, [true, true, true, true, true], [member("010140", "삼성중공업", 7, 9, 1_000)]),
  sector("지주", "2026-10-28", [false, true, true], [member("028260", "삼성물산", 2, 12, 50_000), member("009540", "HD한국조선해양", 6, 9, 20_000)]),
];

function seed(scenario: Scenario, answer: LeadingSectors) {
  seedHeatmapThemes(scenario, HEATMAP_TABLE);
  scenario.on("/api/heatmap/leading-sectors", () => ({ body: answer }));
}

const answerOf = (isToday: boolean): LeadingSectors => ({ today: TODAY, isToday, isShownDay: isToday, latest: { date: TODAY, asOf: Date.parse(`${TODAY}T10:00:00+09:00`) / 1000, sectors: SECTORS }, intraday: null });

const ROBOT_ARTICLE: StockStoryArticle = { date: TODAY, seq: "7", pressCode: "24", categoryCode: "02" };
const INTRADAY: IntradaySectorsDay = {
  date: TODAY,
  asOf: Date.parse(`${TODAY}T10:00:00+09:00`) / 1000,
  sectors: [
    { name: "원전", since: 1, reason: null, members: [member("009540", "HD한국조선해양", 5, 9, 20_000)] },
    { name: "로봇", since: 1, reason: { summary: "로봇 투자 계획 발표", press: "가나일보", date: TODAY, article: { kind: "news", article: ROBOT_ARTICLE } }, members: [member("010140", "삼성중공업", 9, 12, 1_000), member("028260", "삼성물산", -1, 8, 500)] },
    { name: "이차전지", since: 1, reason: { summary: "배터리 공급과잉이 풀릴 수 있습니다", press: "다라일보", date: "2026-11-06", article: { kind: "web", url: "https://news.example/2" } }, members: [member("086520", "에코프로", 7, 10, 10_000)] },
  ],
};
const yesterday = (answer: LeadingSectors): LeadingSectors => ({ ...answer, isToday: false, isShownDay: false, latest: { ...answer.latest!, date: "2026-11-06" } });

test("주도섹터 탭은 오늘 소식과 지난 소식을 나누고 별이 많은 섹터부터 보인다", async ({ page, scenario }) => {
  seed(scenario, answerOf(true));
  await page.goto("/heatmap");
  await tab(page).click();
  await expect(page).toHaveURL(/view=leading/);
  const today = main(page).getByRole("region", { name: "오늘 나온 소식", exact: true });
  await expect(today.getByRole("heading", { level: 2 })).toHaveText(["의료AI/미용", "반도체"]);
  await expect(main(page).getByRole("region", { name: "3주 안에 나온 소식", exact: true }).getByRole("heading", { level: 2 })).toHaveText(["지주"]);
  const chips = today.getByRole("region", { name: "반도체", exact: true });
  await expect(chips.getByRole("listitem")).toHaveText([/^삼성전자/, /^SK하이닉스/, /^에코프로/]);
  await expect(chips.getByRole("link")).toHaveText("반도체 공장을 짓기로 해, 주문이 늘 수 있습니다");
  await expect(chips.getByRole("link")).toHaveAttribute("href", "https://news.example/1");
});

test("별을 가리키면 다섯 질문의 이유가 열리고 떠나면 닫힌다", async ({ page, scenario }) => {
  seed(scenario, answerOf(true));
  await page.goto("/heatmap?view=leading");
  await expect(stars(page, "반도체")).toHaveAccessibleName("반도체 호재 별 다섯 개 가운데 3개, 이유 보기");
  await expect(stars(page, "반도체").locator("[data-filled]")).toHaveCount(3);
  await stars(page, "반도체").hover();
  const why = page.getByRole("tooltip");
  await expect(why.getByRole("listitem")).toHaveText(["새 소식반도체 이유 1", "확정반도체 이유 2", "직접반도체 이유 3", "돈반도체 이유 4", "새 시장반도체 이유 5"]);
  await expect(why.locator("[data-met]")).toHaveCount(3);
  await main(page).getByRole("heading", { name: "지주" }).hover();
  await expect(why).toHaveCount(0);
});

test("섹터를 누르면 바둑판은 남고 오른쪽에 별의 이유와 모든 종목이 보인다", async ({ page, scenario }) => {
  seed(scenario, answerOf(true));
  await page.goto("/heatmap?view=leading");
  await expect(main(page).getByRole("region", { name: "의료AI/미용 목록" })).toBeVisible();
  const opener = main(page).getByRole("button", { name: "반도체", exact: true });
  const detail = main(page).getByRole("region", { name: "반도체 목록" });
  await opener.click();
  await expect(opener).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/[?&]sector=/);
  await expect(detail.getByRole("list", { name: "호재의 별" }).getByRole("listitem")).toHaveText(["새 소식반도체 이유 1", "확정반도체 이유 2", "직접반도체 이유 3", "돈반도체 이유 4", "새 시장반도체 이유 5"]);
  await expect(detail.getByRole("list", { name: "종목" }).getByRole("listitem")).toHaveText([/^삼성전자/, /^SK하이닉스/, /^에코프로/, /^삼성물산/]);
  await expect(main(page).getByRole("region", { name: "지주", exact: true })).toBeVisible();
});

test("오른쪽 종목 막대는 지금 등락률과 고가를 겹쳐 보이고, 누르면 차트로 간다", async ({ page, scenario }) => {
  seed(scenario, answerOf(true));
  await page.goto(`/heatmap?view=leading&sector=${encodeURIComponent("반도체")}`);
  const row = main(page).getByRole("button", { name: "에코프로 +1.00%, 고가 +9.00%" });
  const share = (part: string) => row.locator(`[data-part="${part}"]`).evaluate((bar) => bar.getBoundingClientRect().width / bar.parentElement!.getBoundingClientRect().width);
  expect(await share("now")).toBeCloseTo(1 / 30, 2);
  expect(await share("high")).toBeCloseTo(9 / 30, 2);
  await row.click();
  await expect(page).toHaveURL(/\/chart$/);
});

test("주도섹터와 히트맵을 오가도 탭은 제자리에 있고, 쓰지 못하는 단추는 주도섹터에서 숨는다", async ({ page, scenario }) => {
  seed(scenario, answerOf(true));
  await page.goto("/heatmap");
  const view = main(page).getByRole("button", { name: "보기", exact: true });
  await expect(view).toBeVisible();
  await floatBarSettled(page);
  const before = await tab(page).boundingBox();
  await tab(page).click();
  await expect(view).toBeHidden();
  await expect(main(page).getByRole("button", { name: "테마 추가" })).toBeHidden();
  expect(await tab(page).boundingBox()).toEqual(before);
});

test("지난 날짜의 분석은 날짜를 밝히고 오늘 소식이라고 부르지 않는다", async ({ page, scenario }) => {
  seed(scenario, answerOf(false));
  await page.goto("/heatmap?view=leading");
  await expect(main(page).getByText("11월 9일 분석")).toBeVisible();
  await expect(main(page).getByRole("region", { name: "당일 나온 소식", exact: true })).toBeVisible();
  await expect(main(page).getByText("오늘 나온 소식")).toHaveCount(0);
});

test("장중에는 오른 섹터를 평균 상승률 순서로 보이고 이유를 못 찾은 섹터는 확인 중이라고 알린다", async ({ page, scenario }) => {
  seed(scenario, { ...yesterday(answerOf(false)), intraday: INTRADAY });
  await page.goto("/heatmap?view=leading");
  const found = main(page).getByRole("region", { name: "장중 주도섹터", exact: true });
  await expect(found.getByRole("heading", { level: 2 })).toHaveText(["이차전지", "원전", "로봇"]);
  await expect(found.getByRole("region", { name: "이차전지", exact: true })).toContainText("이어지는 소식(11월 6일) 배터리 공급과잉이 풀릴 수 있습니다");
  await expect(found.getByRole("region", { name: "원전", exact: true })).toContainText("이유 확인 중");
  const robots = found.getByRole("region", { name: "로봇", exact: true });
  await expect(robots).toContainText("평균 +4.00%, 2종목 중 1종목 상승");
  await expect(robots).toContainText("오늘 소식 로봇 투자 계획 발표");
  await expect(main(page).getByText("지주")).toHaveCount(0);
});

test("장중 소식을 누르면 기사가 창 안에서 열린다", async ({ page, scenario }) => {
  seed(scenario, { ...yesterday(answerOf(false)), intraday: INTRADAY });
  scenario.on("/api/news/article", () => ({ body: { id: "7", pressName: "가나일보", title: "로봇", bodyHtml: "<p>로봇 공장을 짓습니다</p>" } }));
  await page.goto("/heatmap?view=leading");
  await main(page).getByRole("region", { name: "로봇", exact: true }).getByRole("button", { name: "로봇 투자 계획 발표" }).click();
  const dialog = page.getByRole("dialog", { name: "로봇 투자 계획 발표" });
  await expect(dialog).toContainText("가나일보 · 11월 9일");
  await expect(dialog).toContainText("로봇 공장을 짓습니다");
});

test("저녁 분석이 나오면 별을 보이고, 분석에 없는 장중 섹터는 아래에 남긴다", async ({ page, scenario }) => {
  const [, robots] = INTRADAY.sectors;
  seed(scenario, { ...answerOf(true), intraday: { ...INTRADAY, sectors: [robots!] } });
  await page.goto("/heatmap?view=leading");
  await expect(stars(page, "반도체")).toBeVisible();
  await expect(main(page).getByRole("region", { name: "장중에 오른 섹터", exact: true }).getByRole("heading", { level: 2 })).toHaveText(["로봇"]);
});

test("분석이 없으면 없다고 알리고, 받지 못하면 다시 시도할 수 있다", async ({ page, scenario }) => {
  seed(scenario, { today: TODAY, isToday: false, isShownDay: false, latest: null, intraday: null });
  await page.goto("/heatmap?view=leading");
  await expect(main(page).getByText("주도섹터 분석이 아직 없습니다")).toBeVisible();
  scenario.on("/api/heatmap/leading-sectors", () => ({ status: 503, body: { error: { code: "internal", message: "주도섹터를 읽지 못했습니다", reason: null, retryAt: null, manualActionRequired: false } } }));
  await page.reload();
  await expect(main(page).getByRole("alert")).toContainText("주도섹터를 받지 못했습니다");
  scenario.on("/api/heatmap/leading-sectors", () => ({ body: answerOf(true) }));
  await main(page).getByRole("button", { name: "다시 시도" }).click();
  await expect(main(page).getByRole("region", { name: "반도체", exact: true })).toBeVisible();
});

test.describe("휴대폰", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("주도섹터를 한 줄에 하나씩 보이고 별을 누르면 이유가 열린다", async ({ page, scenario }) => {
    seed(scenario, answerOf(true));
    await page.goto("/heatmap");
    await phoneChoice(page, "히트맵 보기").getByRole("radio", { name: "주도섹터", exact: true }).click();
    const first = (await page.getByRole("region", { name: "의료AI/미용", exact: true }).boundingBox())!;
    const second = (await page.getByRole("region", { name: "반도체", exact: true }).boundingBox())!;
    expect(second.x).toBe(first.x);
    expect(second.y).toBeGreaterThan(first.y + first.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await stars(page, "반도체").tap();
    await expect(page.getByRole("tooltip").getByRole("listitem")).toHaveCount(5);
  });
});