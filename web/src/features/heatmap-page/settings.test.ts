import { expect, test } from "vitest";
import { DEFAULT_SETTINGS, HEATMAP_VIEWS, MAP_LAYOUTS, parseSettings, withSettings } from "./settings";

test("주소에 없거나 잘못된 값은 기본값이다", () => {
  expect(DEFAULT_SETTINGS.view).toBe("list");
  expect(DEFAULT_SETTINGS.map).toBe("all");
  expect(DEFAULT_SETTINGS.zoom).toBeNull();
  expect(HEATMAP_VIEWS).toEqual(["list", "board"]);
  expect(MAP_LAYOUTS).toEqual(["all", "themes"]);
  expect(parseSettings(new URLSearchParams(""))).toEqual(DEFAULT_SETTINGS);
  expect(parseSettings(new URLSearchParams("range=4&size=x&sort=&view=flow&order=name&map=grid&zoom=&source=kiwoom&theme=kiwoom-1"))).toEqual(DEFAULT_SETTINGS);
});

test("색 범위·크기·정렬·보기·테마 순서·배치·확대를 주소에서 읽는다", () => {
  expect(parseSettings(new URLSearchParams("range=3&size=equal&sort=custom&view=board&order=custom&map=themes&zoom=chips"))).toEqual({
    range: 3,
    size: "equal",
    sort: "custom",
    view: "board",
    order: "custom",
    map: "themes",
    zoom: "chips",
  });
  expect(parseSettings(new URLSearchParams("view=list&sort=traded"))).toEqual({ ...DEFAULT_SETTINGS, view: "list", sort: "traded" });
});

test("기본값과 예전 키움 출처 파라미터는 주소에서 빼고 zoom이 null 문자열로 남지 않는다", () => {
  const zoomed = withSettings(
    new URLSearchParams("code=1&range=3&source=kiwoom&theme=kiwoom-1"),
    { ...DEFAULT_SETTINGS, range: 15, sort: "name", view: "board", map: "themes", zoom: "chips" },
  );
  expect(zoomed.get("range")).toBe("15");
  expect(zoomed.get("sort")).toBe("name");
  expect(zoomed.get("view")).toBe("board");
  expect(zoomed.get("map")).toBe("themes");
  expect(zoomed.get("zoom")).toBe("chips");
  expect(zoomed.get("code")).toBe("1");
  expect(zoomed.has("source")).toBe(false);
  expect(zoomed.has("theme")).toBe(false);

  const cleared = withSettings(zoomed, DEFAULT_SETTINGS);
  expect(cleared.has("map")).toBe(false);
  expect(cleared.has("zoom")).toBe(false);
  expect(cleared.toString()).toBe("code=1");
});
