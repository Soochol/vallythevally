import type { Page } from "@playwright/test";
import { HEATMAP_PREFS_STORAGE_KEY } from "../src/features/heatmap-page/settings";
import { HEATMAP_TABLE, seedHeatmapThemes, type HeatmapTable } from "./fixtures/heatmap-data";
import { expect, pollSaved, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });
const listGroup = (page: Page, name: string) => main(page).getByRole("region", { name: `${name} 목록` });
const VALUE_BUTTON: Record<string, string> = { "테마 순서": "정렬", "종목 정렬": "정렬", 배치: "배치", "칸 크기": "칸 크기", "색 범위": "색 범위" };

async function valueGroup(page: Page, name: string) {
  const button = VALUE_BUTTON[name]!;
  const dialog = page.getByRole("dialog", { name: button, exact: true });
  if (!(await dialog.isVisible())) await main(page).getByRole("button", { name: new RegExp(`^${button}`) }).click();
  return dialog.getByRole("group", { name });
}

const table = (): HeatmapTable => structuredClone(HEATMAP_TABLE);
const rowCodes = (page: Page, themeName: string) =>
  listGroup(page, themeName).locator(".hm-list-row").evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.code));

test("처음 여는 히트맵은 보드 보기·등락률 기본이고 리스트로 전환하면 내 순서가 기본이다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap");

  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "정렬 등락률" })).toBeVisible();

  await (await valueGroup(page, "배치")).getByRole("button", { name: "테마별" }).click();
  await page.keyboard.press("Escape");
  await expect(main(page).getByRole("region", { name: "반도체 지도" })).toBeVisible();

  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "가중 평균 등락률" })).toHaveAttribute("aria-pressed", "true");
  await expect((await valueGroup(page, "종목 정렬")).getByRole("button", { name: "등락률" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");

  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(main(page).getByRole("tab", { name: "리스트" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("button", { name: "정렬 내 순서" })).toBeVisible();
  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "내 순서" })).toHaveAttribute("aria-pressed", "true");
  await expect((await valueGroup(page, "종목 정렬")).getByRole("button", { name: "내 순서" })).toHaveAttribute("aria-pressed", "true");
});

test("보기별 테마 순서와 종목 정렬이 독립이고 리스트에서 행을 끌어 내 순서로 바뀌어도 히트맵 정렬은 유지된다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table(), {
    revision: 100,
    themes: [
      { id: "chips", name: "반도체", symbols: ["005930", "000660", "028260"] },
      { id: "holdings", name: "지주", symbols: ["086520"] },
    ],
  });
  await page.goto("/heatmap");

  await (await valueGroup(page, "배치")).getByRole("button", { name: "테마별" }).click();
  await page.keyboard.press("Escape");
  await (await valueGroup(page, "테마 순서")).getByRole("button", { name: "거래대금" }).click();
  await (await valueGroup(page, "종목 정렬")).getByRole("button", { name: "이름" }).click();
  await page.keyboard.press("Escape");

  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(main(page).getByRole("button", { name: "정렬 내 순서" })).toBeVisible();
  await (await valueGroup(page, "테마 순서")).getByRole("button", { name: "가중 평균 등락률" }).click();
  await (await valueGroup(page, "종목 정렬")).getByRole("button", { name: "등락률" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["028260", "005930", "000660"]);

  await main(page).getByRole("tab", { name: "히트맵" }).click();
  await expect(main(page).getByRole("button", { name: "정렬 이름" })).toBeVisible();
  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "거래대금" })).toHaveAttribute("aria-pressed", "true");
  await expect((await valueGroup(page, "종목 정렬")).getByRole("button", { name: "이름" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");

  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(main(page).getByRole("button", { name: "정렬 등락률" })).toBeVisible();
  const rowOf = (code: string) => listGroup(page, "반도체").locator(`.hm-list-row[data-code="${code}"]`);
  await rowOf("000660").dragTo(rowOf("028260"), { targetPosition: { x: 40, y: 2 } });
  await expect(main(page).getByRole("button", { name: "정렬 내 순서" })).toBeVisible();
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["000660", "028260", "005930"]);
  await pollSaved(() => scenario.documents.heatmapThemes().themes[0]?.symbols).toEqual(["000660", "028260", "005930"]);

  await main(page).getByRole("tab", { name: "히트맵" }).click();
  await expect(main(page).getByRole("button", { name: "정렬 이름" })).toBeVisible();
  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "거래대금" })).toHaveAttribute("aria-pressed", "true");
  await expect((await valueGroup(page, "종목 정렬")).getByRole("button", { name: "이름" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+z");
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("button", { name: "정렬 이름" })).toBeVisible();
  await pollSaved(() => scenario.documents.heatmapThemes().themes[0]?.symbols).toEqual(["028260", "005930", "000660"]);

  await main(page).getByRole("tab", { name: "리스트" }).click();
  await expect(main(page).getByRole("button", { name: "정렬 등락률" })).toBeVisible();
  await expect.poll(() => rowCodes(page, "반도체")).toEqual(["028260", "005930", "000660"]);
});

test("보기·정렬·배치·크기·색 범위는 쿼리 없이 다시 열어도 복원되고 확대와 검색어는 남지 않는다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap");

  await (await valueGroup(page, "배치")).getByRole("button", { name: "테마별" }).click();
  await page.keyboard.press("Escape");
  await (await valueGroup(page, "칸 크기")).getByRole("button", { name: "같게" }).click();
  await page.keyboard.press("Escape");
  await (await valueGroup(page, "색 범위")).getByRole("button", { name: "±15%" }).click();
  await page.keyboard.press("Escape");
  await (await valueGroup(page, "테마 순서")).getByRole("button", { name: "내 순서" }).click();
  await (await valueGroup(page, "종목 정렬")).getByRole("button", { name: "거래대금" }).click();
  await page.keyboard.press("Escape");

  await main(page).getByRole("tab", { name: "리스트" }).click();
  await (await valueGroup(page, "테마 순서")).getByRole("button", { name: "거래대금" }).click();
  await (await valueGroup(page, "종목 정렬")).getByRole("button", { name: "이름" }).click();
  await page.keyboard.press("Escape");

  await main(page).locator('.hm-chip[data-theme-chip="chips"]').click();
  await expect(main(page).getByRole("region", { name: "반도체 확대" })).toBeVisible();
  await expect(page).toHaveURL(/[?&]zoom=chips(&|$)/);

  const search = main(page).getByRole("searchbox", { name: "종목·테마 검색" });
  await search.fill("삼성전자");
  await expect(search).toHaveValue("삼성전자");

  await page.goto("/heatmap");
  await expect(main(page).getByRole("tab", { name: "리스트" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "반도체 확대" })).toHaveCount(0);
  await expect(listGroup(page, "반도체")).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]zoom=/);
  await expect(main(page).getByRole("searchbox", { name: "종목·테마 검색" })).toHaveValue("");
  await expect(main(page).getByRole("button", { name: "정렬 이름" })).toBeVisible();
  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "거래대금" })).toHaveAttribute("aria-pressed", "true");
  await expect((await valueGroup(page, "종목 정렬")).getByRole("button", { name: "이름" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");

  await main(page).getByRole("tab", { name: "히트맵" }).click();
  await expect(main(page).getByRole("region", { name: "반도체 지도" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "배치 테마별" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "칸 크기 같게" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "색 범위 ±15%" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "정렬 거래대금" })).toBeVisible();
  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "내 순서" })).toHaveAttribute("aria-pressed", "true");
  await expect((await valueGroup(page, "종목 정렬")).getByRole("button", { name: "거래대금" })).toHaveAttribute("aria-pressed", "true");
});

test("주소 쿼리는 저장된 설정보다 우선하며 읽기만으로 덮어쓰지 않고 토글을 바꾸면 저장을 갱신한다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap");

  const initialPrefs = {
    view: "list",
    byView: {
      list: { sort: "traded", order: "traded" },
      board: { sort: "name", order: "custom" },
    },
    map: "themes",
    size: "equal",
    range: 3,
  };
  await page.evaluate(
    ([key, value]) => localStorage.setItem(key, JSON.stringify(value)),
    [HEATMAP_PREFS_STORAGE_KEY, initialPrefs] as const,
  );

  await page.goto("/heatmap?view=board");
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "반도체 지도" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "정렬 이름" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "배치 테마별" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "칸 크기 같게" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "색 범위 ±3%" })).toBeVisible();

  await page.goto("/heatmap?view=board&sort=rate&order=rate&map=all&size=traded&range=15");
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "정렬 등락률" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "배치 통합" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "칸 크기 거래대금" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "색 범위 ±15%" })).toBeVisible();

  const storedAfterVisit = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null") as unknown,
    HEATMAP_PREFS_STORAGE_KEY,
  );
  expect(storedAfterVisit).toEqual(initialPrefs);

  await page.goto("/heatmap");
  await expect(main(page).getByRole("tab", { name: "리스트" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("button", { name: "정렬 거래대금" })).toBeVisible();

  await page.goto("/heatmap?view=board&sort=rate&order=rate&map=all&size=traded&range=15");
  await (await valueGroup(page, "색 범위")).getByRole("button", { name: "±3%" }).click();
  await page.keyboard.press("Escape");

  const storedAfterToggle = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null") as unknown,
    HEATMAP_PREFS_STORAGE_KEY,
  );
  expect(storedAfterToggle).toEqual({
    view: "board",
    byView: {
      list: { sort: "traded", order: "traded" },
      board: { sort: "rate", order: "rate" },
    },
    map: "all",
    size: "traded",
    range: 3,
    look: "calm",
  });

  await page.goto("/heatmap");
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "정렬 등락률" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "배치 통합" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "칸 크기 거래대금" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "색 범위 ±3%" })).toBeVisible();
});
