import type { Page } from "@playwright/test";
import { HEATMAP_PREFS_STORAGE_KEY } from "../src/features/heatmap-page/settings";
import { HEATMAP_TABLE, seedHeatmapThemes, type HeatmapTable } from "./fixtures/heatmap-data";
import { expectChosen, valueGroup } from "./fixtures/heatmap-view";
import { expect, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const main = (page: Page) => page.getByRole("main", { name: "히트맵", exact: true });

const table = (): HeatmapTable => structuredClone(HEATMAP_TABLE);

test("처음 여는 히트맵은 보드 보기·등락률이 기본이다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, table());
  await page.goto("/heatmap");

  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await expectChosen(page, "종목 정렬", "등락률");

  await (await valueGroup(page, "배치")).getByRole("button", { name: "테마별" }).click();
  await page.keyboard.press("Escape");
  await expect(main(page).getByRole("region", { name: "반도체 지도" })).toBeVisible();

  await expect((await valueGroup(page, "테마 순서")).getByRole("button", { name: "가중 평균 등락률" })).toHaveAttribute("aria-pressed", "true");
  await expect((await valueGroup(page, "종목 정렬")).getByRole("button", { name: "등락률" })).toHaveAttribute("aria-pressed", "true");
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

  await main(page).getByRole("button", { name: "반도체 확대" }).click();
  await expect(main(page).getByRole("region", { name: "반도체 확대" })).toBeVisible();
  await expect(page).toHaveURL(/[?&]zoom=chips(&|$)/);

  const search = main(page).getByRole("searchbox", { name: "종목·테마 검색" });
  await page.keyboard.press("/");
  await page.keyboard.type("로봇");
  await expect(search).toHaveValue("로봇");
  await search.fill("");
  await search.fill("삼성전자");
  await expect(search).toHaveValue("삼성전자");

  await page.goto("/heatmap");
  await expect(main(page).getByRole("region", { name: "반도체 지도" })).toBeVisible();
  await expect(main(page).getByRole("region", { name: "반도체 확대" })).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]zoom=/);
  await expect(main(page).getByRole("searchbox", { name: "종목·테마 검색" })).toHaveValue("");
  await expectChosen(page, "배치", "테마별");
  await expectChosen(page, "칸 크기", "같게");
  await expectChosen(page, "색 범위", "±15%");
  await expectChosen(page, "종목 정렬", "거래대금");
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
      leading: { sort: "rate", order: "rate" },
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
  await expectChosen(page, "종목 정렬", "이름");
  await expectChosen(page, "배치", "테마별");
  await expectChosen(page, "칸 크기", "같게");
  await expectChosen(page, "색 범위", "±3%");

  await page.goto("/heatmap?view=board&sort=rate&order=rate&map=all&size=traded&range=15");
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await expectChosen(page, "종목 정렬", "등락률");
  await expectChosen(page, "배치", "통합");
  await expectChosen(page, "칸 크기", "거래대금");
  await expectChosen(page, "색 범위", "±15%");

  const storedAfterVisit = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null") as unknown,
    HEATMAP_PREFS_STORAGE_KEY,
  );
  expect(storedAfterVisit).toEqual(initialPrefs);

  await page.goto("/heatmap");
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expectChosen(page, "종목 정렬", "이름");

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
      leading: { sort: "rate", order: "rate" },
    },
    map: "all",
    size: "traded",
    range: 3,
    defaultRange: 20,
    look: "calm",
  });

  await page.goto("/heatmap");
  await expect(main(page).getByRole("tab", { name: "히트맵" })).toHaveAttribute("aria-selected", "true");
  await expect(main(page).getByRole("region", { name: "통합 지도" })).toBeVisible();
  await expectChosen(page, "종목 정렬", "등락률");
  await expectChosen(page, "배치", "통합");
  await expectChosen(page, "칸 크기", "거래대금");
  await expectChosen(page, "색 범위", "±3%");
});
