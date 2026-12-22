import type { Locator, Page } from "@playwright/test";
import { HEATMAP_TABLE, heatmapQuote, seedHeatmapThemes, type HeatmapTable } from "./fixtures/heatmap-data";
import { cell, expect, pollSaved, test, withFirstChart, type Scenario } from "./harness";

test.use({ clockStart: "20261109100000" });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] } as const;
const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const VALUE_BUTTON: Record<string, string> = { "테마 순서": "정렬", "종목 정렬": "정렬", 배치: "배치", "칸 크기": "칸 크기", "색 범위": "색 범위" };
async function valueGroup(page: Page, name: string) {
  const button = VALUE_BUTTON[name]!;
  const dialog = page.getByRole("dialog", { name: button, exact: true });
  if (!(await dialog.isVisible())) await main(page).getByRole("button", { name: new RegExp(`^${button}`) }).click();
  return dialog.getByRole("group", { name });
}
const group = (page: Page, name: string) => main(page).getByRole("region", { name: `${name} 지도` });
const tile = (page: Page, code: string) => main(page).locator(`.hm-tile[data-code="${code}"]`);
const legend = (page: Page) => main(page).getByRole("img", { name: /^색 범위/ });
const fill = (target: Locator) => target.evaluate((el) => (el as HTMLElement).style.backgroundColor);
const table = (): HeatmapTable => structuredClone(HEATMAP_TABLE);
const watched = (scenario: Scenario, code: string) => scenario.live.messages.some((m) => m.type === "watch" && m.symbols.includes(code));

test("테마마다 타일 지도가 보이고 칸 색이 등락률 부호를 따른다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board&map=themes");
  await expect(group(page, "반도체").locator(".hm-tile")).toHaveCount(2);
  await expect(group(page, "지주").locator(".hm-tile")).toHaveCount(2);
  await expect(tile(page, "005930")).toHaveAttribute("data-side", "up");
  await expect(tile(page, "028260")).toHaveAttribute("data-side", "up");
  await expect(tile(page, "000660")).toHaveAttribute("data-side", "down");
  await expect(tile(page, "086520")).toHaveAttribute("data-side", "down");
  await expect(tile(page, "005930")).toHaveAccessibleName("삼성전자 +2.00%");
  await expect(tile(page, "086520")).toHaveAccessibleName("에코프로 −4.00%");
  await expect(legend(page)).toHaveAccessibleName("색 범위 −8%에서 +8%");
  await expect(page.getByRole("status", { name: "자료 신선도" })).toContainText("시세");
  await expect(legend(page)).toHaveAttribute("title", /칸 색 = 등락률/);
  await expect(legend(page)).toHaveAttribute("title", /시세 없음/);
  await expect(main(page).getByRole("button", { name: "보기 설정" })).toHaveCount(0);
  for (const label of ["정렬", "배치", "칸 크기", "색 범위"]) await expect(main(page).getByRole("button", { name: new RegExp(`^${label}`) })).toBeVisible();
  const big = (await tile(page, "005930").boundingBox())!;
  const small = (await tile(page, "000660").boundingBox())!;
  expect(big.width * big.height).toBeGreaterThan(small.width * small.height);
});

test("색 범위를 ±3으로 바꾸면 범례와 칸 색이 바뀌고 주소에 남는다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board");
  await expect(tile(page, "005930")).toBeVisible();
  const before = await fill(tile(page, "005930"));
  await (await valueGroup(page, "색 범위")).getByRole("button", { name: "±3%" }).click();
  await expect(legend(page)).toHaveAccessibleName("색 범위 −3%에서 +3%");
  await expect.poll(() => fill(tile(page, "005930"))).not.toBe(before);
  await expect(page).toHaveURL(/[?&]range=3(&|$)/);
  await expect(tile(page, "028260")).toHaveAttribute("data-strong", "true");
  await expect(tile(page, "000660")).toHaveAttribute("data-strong", "false");
  await page.reload();
  await expect(legend(page)).toHaveAccessibleName("색 범위 −3%에서 +3%");
  await expect(main(page).getByRole("button", { name: "색 범위 ±3%" })).toBeVisible();
  await expect((await valueGroup(page, "색 범위")).getByRole("button", { name: "±3%" })).toHaveAttribute("aria-pressed", "true");
});

test("크기 기준과 종목 정렬은 주소에 남고 툴바에서 바로 바뀐다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board&size=equal&sort=name");
  await expect(tile(page, "005930")).toBeVisible();
  const a = (await tile(page, "005930").boundingBox())!;
  const b = (await tile(page, "000660").boundingBox())!;
  expect(a.width * a.height).toBeCloseTo(b.width * b.height, 0);
  const sortGroup = await valueGroup(page, "종목 정렬");
  await expect(sortGroup.getByRole("button", { name: "이름" })).toHaveAttribute("aria-pressed", "true");
  await sortGroup.getByRole("button", { name: "거래대금" }).click();
  await expect(sortGroup.getByRole("button", { name: "거래대금" })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/sort=traded/);
  const sizeGroup = await valueGroup(page, "칸 크기");
  await expect(sizeGroup.getByRole("button", { name: "같게" })).toHaveAttribute("aria-pressed", "true");
  await sizeGroup.getByRole("button", { name: "거래대금" }).click();
  await expect(sizeGroup.getByRole("button", { name: "거래대금" })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/size=traded/);
  await sizeGroup.getByRole("button", { name: "고르게" }).click();
  await expect(page).not.toHaveURL(/size=/);
});

test("실시간 프레임은 칸 색을 바로 바꾸지만 자리는 1분마다 다시 받는 보드로만 바뀐다", async ({ page, scenario }) => {
  const rows = table();
  const asked = seedHeatmapThemes(scenario, rows);
  await page.clock.install({ time: scenario.now });
  await page.goto("/heatmap?view=board&size=equal&order=custom");
  await expect(tile(page, "000660")).toHaveAttribute("data-side", "down");
  await pollSaved(() => watched(scenario, "000660")).toBe(true);
  const fetched = asked.length;
  const first = (await tile(page, "005930").boundingBox())!;
  const second = (await tile(page, "000660").boundingBox())!;
  expect(first.x < second.x || first.y < second.y).toBe(true);

  rows["000660"] = { rate: 5, traded: 200_000 };
  scenario.live.emit({ type: "quotes", venue: "combined", quotes: [heatmapQuote("000660", rows["000660"], "realtime")] });
  await expect(tile(page, "000660")).toHaveAttribute("data-side", "up");
  await expect(tile(page, "000660")).toHaveAccessibleName("SK하이닉스 +5.00%");
  expect(await tile(page, "000660").boundingBox()).toEqual(second);
  expect(await tile(page, "005930").boundingBox()).toEqual(first);
  expect(asked).toHaveLength(fetched);

  await page.clock.runFor(61_000);
  await pollSaved(() => asked.length).toBeGreaterThan(fetched);
  await expect.poll(() => tile(page, "000660").boundingBox()).toEqual(first);
  expect(await tile(page, "005930").boundingBox()).toEqual(second);
});

test("칸을 누르면 마지막 선택 연동 색 차트에 그 종목이 열리고 작업 영역으로 간다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  const layout = scenario.documents.layout();
  const second = { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS } as const;
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: [...withFirstChart(layout, { link: "a", symbol: "005930", venue: "combined" }), second] });
  await page.goto("/");
  await cell(page, 2).click();
  await page.goto("/heatmap?view=board");
  await expect(page.getByRole("button", { name: /^보낼 연동 색/ })).toHaveCount(0);
  await tile(page, "028260").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: 삼성물산/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자/);
});

test("테마 머리에 거래대금 가중 평균과 거래대금 합, 상승·하락 수, 대장주가 보인다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board&map=themes");
  const chips = group(page, "반도체");
  await expect(chips.getByLabel(/^거래대금 가중 평균/)).toHaveAccessibleName("거래대금 가중 평균 +0.80%");
  await expect(chips.getByLabel(/^거래대금 가중 평균/)).toHaveAttribute("data-side", "up");
  const summary = chips.getByLabel("테마 요약");
  await expect(summary).toContainText("거래대금 5,000억");
  await expect(summary).toContainText("상승 1 · 보합 0 · 하락 1");
  await expect(summary).toContainText("대장주 삼성전자");
  await expect(tile(page, "005930")).not.toHaveAttribute("title", /.+/);
  await tile(page, "005930").hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("삼성전자");
  await expect(card).toContainText("005930");
  await expect(card.getByText("등락률", { exact: true }).locator("xpath=following-sibling::dd[1]")).toHaveText("+2.00%");
  await expect(card.getByText("거래대금", { exact: true }).locator("xpath=following-sibling::dd[1]")).toHaveText("3,000억");
  await expect(card.getByText("반도체 안 비중", { exact: true }).locator("xpath=following-sibling::dd[1]")).toHaveText("60.0%");
});

test("테마 순서는 기본이 가중 평균 등락률 높은 순이고 바꾸면 주소에 남는다", async ({ page, scenario }) => {
  const asked = seedHeatmapThemes(scenario, table());
  const titles = () => main(page).locator(".hm-group h2").allTextContents();
  await page.goto("/heatmap?view=board&map=themes");
  await expect.poll(titles).toEqual(["지주", "반도체"]);
  const order = await valueGroup(page, "테마 순서");
  await order.getByRole("button", { name: "내 순서" }).click();
  await expect.poll(titles).toEqual(["반도체", "지주"]);
  await expect(page).toHaveURL(/[?&]order=custom(&|$)/);
  await order.getByRole("button", { name: "거래대금" }).click();
  await expect.poll(titles).toEqual(["반도체", "지주"]);
  await order.getByRole("button", { name: "가중 평균 등락률" }).click();
  await expect.poll(titles).toEqual(["지주", "반도체"]);
  await expect(page).not.toHaveURL(/order=/);
  expect(asked).toEqual(expect.arrayContaining(["rate", "custom", "traded"]));
});

test("시세를 받지 못한 종목은 빈 칸으로 남고 요약에서 뺐다고 알린다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table(), { revision: 100, themes: [{ id: "chips", name: "반도체", symbols: ["005930", "999990"] }] });
  await page.goto("/heatmap?view=board&map=themes");
  await expect(tile(page, "999990")).toHaveAttribute("data-side", "none");
  await expect(group(page, "반도체").getByRole("note")).toHaveText("시세를 받지 못해 요약에서 뺀 종목: 999990");
  await expect(group(page, "반도체").getByLabel("테마 요약")).toContainText("상승 1 · 보합 0 · 하락 0");
});

test("장 시작 전이라 거래대금이 모두 0이면 그 이유로 같은 크기라고 알리고 시세가 아예 없으면 거래대금 안내를 띄우지 않는다", async ({ page, scenario }) => {
  const preOpen: HeatmapTable = Object.fromEntries(Object.entries(table()).map(([code, row]) => [code, { ...row, traded: 0 }]));
  seedHeatmapThemes(scenario, preOpen);
  await page.goto("/heatmap?view=board&map=themes");
  const note = main(page).locator(".hm-toolbar-note");
  await expect(note).toHaveText("장 시작 전이라 거래대금이 아직 없어 같은 크기로 보입니다");
  await expect(main(page).getByText("거래대금을 받지 못해 같은 크기로 보입니다")).toHaveCount(0);
  const sizes = await main(page).locator(".hm-tile").evaluateAll((tiles) => tiles.map((el) => Math.round(el.getBoundingClientRect().width * el.getBoundingClientRect().height)));
  expect(new Set(sizes.slice(0, 2)).size).toBe(1);

  await page.goto("/heatmap?view=board&map=themes&size=equal");
  await expect(note).toHaveCount(0);
});

test("시세가 하나도 없으면 거래대금 안내 없이 빈 칸만 보인다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, {});
  await page.goto("/heatmap?view=board&map=themes");
  await expect(tile(page, "005930")).toHaveAttribute("data-side", "none");
  await expect(group(page, "반도체").getByRole("note")).toContainText("시세를 받지 못해 요약에서 뺀 종목");
  await expect(main(page).locator(".hm-toolbar-note")).toHaveCount(0);
});

test("테마가 없으면 테마를 만들라고 안내한다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table(), { revision: 100, themes: [] });
  await page.goto("/heatmap");
  await expect(main(page).getByText("테마가 없습니다")).toBeVisible();
  await expect(main(page).getByText(/테마마다 목록과 지도를 보여 줍니다/)).toBeVisible();
  await expect(main(page).locator(".hm-tile")).toHaveCount(0);
});

test("히트맵 보기에서 검색하면 맞지 않는 칸이 흐려지고 자리는 그대로이며 보기를 바꿔도 검색어가 남는다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board");
  await expect(tile(page, "005930")).toBeVisible();

  const positions = async () => main(page).locator(".hm-tile").evaluateAll((nodes) =>
    Object.fromEntries(nodes.map((node) => {
      const el = node as HTMLElement;
      return [el.dataset.code, { left: el.style.left, top: el.style.top }];
    })),
  );
  const before = await positions();

  const search = main(page).getByRole("searchbox", { name: "종목·테마 검색" });
  await search.fill("삼성전자");
  await expect(tile(page, "005930")).not.toHaveAttribute("data-dim", "true");
  await expect(tile(page, "005930")).toHaveCSS("opacity", "1");
  await expect(tile(page, "000660")).toHaveAttribute("data-dim", "true");
  await expect(tile(page, "000660")).toHaveCSS("opacity", "0.16");
  await expect(tile(page, "028260")).toHaveAttribute("data-dim", "true");
  await expect(tile(page, "086520")).toHaveAttribute("data-dim", "true");
  await expect(main(page).locator(".hm-search-count")).toHaveText("1건");
  expect(await positions()).toEqual(before);

  await search.fill("반도체");
  await expect(tile(page, "005930")).not.toHaveAttribute("data-dim", "true");
  await expect(tile(page, "000660")).not.toHaveAttribute("data-dim", "true");
  await expect(tile(page, "028260")).toHaveAttribute("data-dim", "true");
  await expect(tile(page, "086520")).toHaveAttribute("data-dim", "true");
  await expect(main(page).locator(".hm-search-count")).toHaveText("2건");

  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(search).toHaveValue("반도체");
  await expect(main(page).getByRole("region", { name: "반도체 목록" }).locator(".hm-list-row")).toHaveCount(2);
  await expect(main(page).getByRole("region", { name: "지주 목록" })).toHaveCount(0);

  await main(page).getByRole("tab", { name: "히트맵" }).click();
  await search.fill("없는종목XYZ");
  await expect(main(page).locator('.hm-tile[data-dim="true"]')).toHaveCount(4);
  await expect(main(page).locator(".hm-search-count")).toHaveText("0건");
});

test("/ 단축키로 검색창에 바로 포커스해 필터링하고 다시 / 를 누르면 기존 검색어가 선택된다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap?view=board");
  await expect(tile(page, "005930")).toBeVisible();

  const search = main(page).getByRole("searchbox", { name: "종목·테마 검색" });
  await expect(search).not.toBeFocused();

  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await page.keyboard.type("삼성전자");
  await expect(search).toHaveValue("삼성전자");
  await expect(main(page).locator(".hm-search-count")).toHaveText("1건");
  await expect(tile(page, "005930")).not.toHaveAttribute("data-dim", "true");
  await expect(tile(page, "000660")).toHaveAttribute("data-dim", "true");

  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).not.toBeFocused();

  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await page.keyboard.type("반도체");
  await expect(main(page).locator(".hm-search-count")).toHaveText("2건");

  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(search).not.toBeFocused();

  await page.keyboard.press("/");
  await page.keyboard.type("삼성물산");
  await expect(search).toHaveValue("삼성물산");
  await search.blur();
  await expect(search).not.toBeFocused();

  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await page.keyboard.type("SK하이닉스");
  await expect(search).toHaveValue("SK하이닉스");
  await expect(main(page).locator(".hm-search-count")).toHaveText("1건");
  await expect(tile(page, "000660")).not.toHaveAttribute("data-dim", "true");
  await expect(tile(page, "005930")).toHaveAttribute("data-dim", "true");
});
