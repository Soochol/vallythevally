import { describe, expect, test } from "vitest";
import {
  applySettingsToPrefs,
  applyViewSortPatch,
  DEFAULT_PREFS,
  DEFAULT_SETTINGS,
  defaultSettingsFor,
  HEATMAP_PREFS_STORAGE_KEY,
  HEATMAP_VIEWS,
  loadHeatmapPrefs,
  MAP_LAYOUTS,
  parseDesktopSettings,
  parseSettings,
  parseStoredPrefs,
  saveHeatmapPrefs,
  switchViewPrefs,
  VIEW_DEFAULTS,
  withSettings,
  withViewSort,
  type StoredHeatmapPrefs,
} from "./settings";

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.get(key) ?? null;
    },
    key(index) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key) {
      store.delete(key);
    },
    setItem(key, value) {
      store.set(key, value);
    },
  };
}

function throwingStorage(): Storage {
  const fail = () => {
    throw new Error("storage blocked");
  };
  return {
    length: 0,
    clear: fail,
    getItem: fail,
    key: fail,
    removeItem: fail,
    setItem: fail,
  };
}

describe("기본값과 주소 파싱", () => {
  test("기본 보기는 히트맵이고 보기별 기본 정렬·순서가 분리된다", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      view: "board",
      sort: "rate",
      order: "rate",
      map: "all",
      size: "even",
      range: 20,
      look: "calm",
      zoom: null,
    });
    expect(VIEW_DEFAULTS).toEqual({
      list: { sort: "rate", order: "rate" },
      board: { sort: "rate", order: "rate" },
      leading: { sort: "rate", order: "rate" },
    });
    expect(defaultSettingsFor("list")).toEqual({
      view: "list",
      sort: "rate",
      order: "rate",
      map: "all",
      size: "even",
      range: 20,
      look: "calm",
      zoom: null,
    });
    expect(defaultSettingsFor("board")).toEqual(DEFAULT_SETTINGS);
    expect(HEATMAP_VIEWS).toEqual(["leading", "board", "list"]);
    expect(MAP_LAYOUTS).toEqual(["all", "themes"]);
    expect(parseSettings(new URLSearchParams(""))).toEqual(DEFAULT_SETTINGS);
    expect(
      parseSettings(
        new URLSearchParams("range=4&size=x&sort=&view=flow&order=name&map=grid&zoom=&source=kiwoom&theme=kiwoom-1"),
      ),
    ).toEqual(DEFAULT_SETTINGS);
  });

  test("주소에 모든 값이 있으면 저장 설정보다 우선하고 잘못된 주소 값만 저장 설정으로 떨어진다", () => {
    const stored: StoredHeatmapPrefs = {
      view: "list",
      byView: {
        list: { sort: "traded", order: "traded" },
        board: { sort: "name", order: "custom" },
        leading: { sort: "rate", order: "rate" },
      },
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
    };

    expect(parseSettings(new URLSearchParams(""), stored)).toEqual({
      view: "list",
      sort: "traded",
      order: "traded",
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
      zoom: null,
    });

    expect(parseSettings(new URLSearchParams("view=board"), stored)).toEqual({
      view: "board",
      sort: "name",
      order: "custom",
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
      zoom: null,
    });

    expect(
      parseSettings(
        new URLSearchParams("range=3&size=traded&sort=rate&view=board&order=rate&map=all&zoom=chips"),
        stored,
      ),
    ).toEqual({
      range: 3,
      look: "calm",
      size: "traded",
      sort: "rate",
      view: "board",
      order: "rate",
      map: "all",
      zoom: "chips",
    });

    expect(
      parseSettings(new URLSearchParams("view=bogus&sort=nope&order=nope&map=nope&size=nope&range=99&zoom= "), stored),
    ).toEqual({
      view: "list",
      sort: "traded",
      order: "traded",
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
      zoom: null,
    });
  });

  test("withSettings는 보기별 기본값과 예전 파라미터를 빼고 왕복 일치한다", () => {
    const boardZoomed = withSettings(
      new URLSearchParams("code=1&range=3&source=kiwoom&theme=kiwoom-1"),
      { ...DEFAULT_SETTINGS, range: 15, sort: "name", view: "board", map: "themes", zoom: "chips" },
    );
    expect(boardZoomed.has("view")).toBe(false);
    expect(boardZoomed.get("range")).toBe("15");
    expect(boardZoomed.get("sort")).toBe("name");
    expect(boardZoomed.has("order")).toBe(false);
    expect(boardZoomed.get("map")).toBe("themes");
    expect(boardZoomed.get("zoom")).toBe("chips");
    expect(boardZoomed.get("code")).toBe("1");
    expect(boardZoomed.has("source")).toBe(false);
    expect(boardZoomed.has("theme")).toBe(false);
    expect(parseSettings(boardZoomed)).toEqual({
      ...DEFAULT_SETTINGS,
      range: 15,
      look: "calm",
      sort: "name",
      view: "board",
      map: "themes",
      zoom: "chips",
    });

    const listDefaults = withSettings(
      new URLSearchParams("sort=custom&order=custom&sector=chips"),
      defaultSettingsFor("list"),
    );
    expect(listDefaults.toString()).toBe("view=list");
    expect(parseSettings(listDefaults)).toEqual(defaultSettingsFor("list"));

    const listCustom = withSettings(
      new URLSearchParams(""),
      { ...defaultSettingsFor("list"), sort: "custom", order: "custom" },
    );
    expect(listCustom.get("view")).toBe("list");
    expect(listCustom.get("sort")).toBe("custom");
    expect(listCustom.get("order")).toBe("custom");
    expect(parseSettings(listCustom)).toEqual({ ...defaultSettingsFor("list"), sort: "custom", order: "custom" });

    const cleared = withSettings(boardZoomed, DEFAULT_SETTINGS);
    expect(cleared.toString()).toBe("code=1");
  });
});

test("PC는 저장했거나 주소로 연 리스트를 히트맵으로 연다", () => {
  const stored: StoredHeatmapPrefs = { ...DEFAULT_PREFS, view: "list", byView: { ...DEFAULT_PREFS.byView, list: { sort: "name", order: "custom" } } };
  expect(parseDesktopSettings(new URLSearchParams(""), stored)).toEqual(DEFAULT_SETTINGS);
  expect(parseDesktopSettings(new URLSearchParams("view=list&sort=name&size=equal"))).toEqual({ ...DEFAULT_SETTINGS, size: "equal" });
  expect(parseDesktopSettings(new URLSearchParams("view=leading")).view).toBe("leading");
});

test("처음 값을 그대로 저장해 둔 색 범위는 지금의 처음 값으로 옮기고 고른 값은 지킨다", () => {
  const range = (saved: object) => parseStoredPrefs(JSON.stringify(saved)).range;
  expect(range({ range: 8 })).toBe(20);
  expect(range({ range: 15 })).toBe(15);
  expect(range({ range: 8, defaultRange: 20 })).toBe(8);
  expect(range({ range: 20, defaultRange: 20 })).toBe(20);
});

describe("모양", () => {
  test("고른 모양은 주소와 저장 설정에 남고 모르는 값은 고요로 떨어진다", () => {
    const led = { ...DEFAULT_SETTINGS, look: "led" } as const;
    const params = withSettings(new URLSearchParams(""), led);
    expect(params.toString()).toBe("look=led");
    expect(parseSettings(params)).toEqual(led);

    const stored = applySettingsToPrefs(DEFAULT_PREFS, led);
    expect(parseStoredPrefs(JSON.stringify(stored)).look).toBe("led");
    expect(parseSettings(new URLSearchParams(""), stored).look).toBe("led");
    expect(switchViewPrefs(stored, led, "list").settings.look).toBe("led");
    expect(parseStoredPrefs(JSON.stringify({ ...stored, look: "water" })).look).toBe("calm");
  });
});

describe("저장 설정 파싱과 스토리지 입출력", () => {
  test("null·깨진 JSON·비객체는 기본값으로 떨어진다", () => {
    expect(parseStoredPrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parseStoredPrefs("{broken")).toEqual(DEFAULT_PREFS);
    expect(parseStoredPrefs("null")).toEqual(DEFAULT_PREFS);
    expect(parseStoredPrefs("42")).toEqual(DEFAULT_PREFS);
    expect(parseStoredPrefs('"board"')).toEqual(DEFAULT_PREFS);
    expect(parseStoredPrefs("[]")).toEqual(DEFAULT_PREFS);
  });

  test("유효한 JSON을 복원하고 잘못된 개별 필드만 기본값으로 대체하며 zoom·query는 무시한다", () => {
    const valid: StoredHeatmapPrefs = {
      view: "list",
      byView: {
        list: { sort: "traded", order: "rate" },
        board: { sort: "name", order: "custom" },
        leading: { sort: "rate", order: "rate" },
      },
      map: "themes",
      size: "equal",
      range: 3,
      look: "calm",
    };
    expect(parseStoredPrefs(JSON.stringify(valid))).toEqual(valid);

    const partial = parseStoredPrefs(
      JSON.stringify({
        view: "bad",
        byView: {
          list: { sort: "traded", order: "bad" },
          board: { sort: 123, order: "custom" },
        },
        map: "themes",
        size: "equal",
        range: "3",
        zoom: "chips",
        query: "삼성",
      }),
    );
    expect(partial).toEqual({
      view: "board",
      byView: {
        list: { sort: "traded", order: "rate" },
        board: { sort: "rate", order: "custom" },
        leading: { sort: "rate", order: "rate" },
      },
      map: "themes",
      size: "equal",
      range: 20,
      look: "calm",
    });
    expect("zoom" in partial).toBe(false);
    expect("query" in partial).toBe(false);
  });

  test("loadHeatmapPrefs와 saveHeatmapPrefs는 정상·null·예외 스토리지를 안전하게 처리한다", () => {
    const storage = memoryStorage();
    expect(loadHeatmapPrefs(storage)).toEqual(DEFAULT_PREFS);

    const next: StoredHeatmapPrefs = {
      view: "list",
      byView: {
        list: { sort: "name", order: "traded" },
        board: { sort: "traded", order: "custom" },
        leading: { sort: "rate", order: "rate" },
      },
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
    };
    saveHeatmapPrefs(next, storage);
    expect(storage.getItem(HEATMAP_PREFS_STORAGE_KEY)).toBe(JSON.stringify({ ...next, defaultRange: 20 }));
    expect(loadHeatmapPrefs(storage)).toEqual(next);

    expect(loadHeatmapPrefs(null)).toEqual(DEFAULT_PREFS);
    expect(() => saveHeatmapPrefs(next, null)).not.toThrow();

    const blocked = throwingStorage();
    expect(loadHeatmapPrefs(blocked)).toEqual(DEFAULT_PREFS);
    expect(() => saveHeatmapPrefs(next, blocked)).not.toThrow();
  });
});

describe("보기별 정렬·순서 독립 전환", () => {
  test("applySettingsToPrefs와 switchViewPrefs는 다른 보기의 정렬·순서를 건드리지 않는다", () => {
    const boardChanged = applySettingsToPrefs(DEFAULT_PREFS, {
      ...DEFAULT_SETTINGS,
      sort: "traded",
      order: "custom",
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
    });
    expect(boardChanged).toEqual({
      view: "board",
      byView: {
        list: { sort: "rate", order: "rate" },
        board: { sort: "traded", order: "custom" },
        leading: { sort: "rate", order: "rate" },
      },
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
    });

    const toList = switchViewPrefs(
      boardChanged,
      { ...DEFAULT_SETTINGS, sort: "traded", order: "custom", map: "themes", size: "equal", range: 15, zoom: "chips" },
      "list",
    );
    expect(toList.settings).toEqual({
      view: "list",
      sort: "rate",
      order: "rate",
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
      zoom: null,
    });
    expect(toList.prefs.view).toBe("list");
    expect(toList.prefs.byView.board).toEqual({ sort: "traded", order: "custom" });

    const listSetRate = applySettingsToPrefs(toList.prefs, {
      ...toList.settings,
      sort: "rate",
      order: "rate",
    });
    expect(listSetRate.byView.list).toEqual({ sort: "rate", order: "rate" });
    expect(listSetRate.byView.board).toEqual({ sort: "traded", order: "custom" });

    const listDraggedToCustom = applySettingsToPrefs(listSetRate, {
      ...toList.settings,
      sort: "custom",
      order: "rate",
    });
    expect(listDraggedToCustom.byView.list).toEqual({ sort: "custom", order: "rate" });
    expect(listDraggedToCustom.byView.board).toEqual({ sort: "traded", order: "custom" });

    const backToBoard = switchViewPrefs(
      listDraggedToCustom,
      { ...toList.settings, sort: "custom", order: "rate" },
      "board",
    );
    expect(backToBoard.settings).toEqual({
      view: "board",
      sort: "traded",
      order: "custom",
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
      zoom: null,
    });
    expect(backToBoard.prefs.byView.list).toEqual({ sort: "custom", order: "rate" });
  });

  test("applyViewSortPatch와 withViewSort는 대상 보기의 정렬·순서만 갱신하고 다른 설정을 건드리지 않는다", () => {
    const start: StoredHeatmapPrefs = {
      view: "board",
      byView: {
        list: { sort: "custom", order: "custom" },
        board: { sort: "name", order: "traded" },
        leading: { sort: "rate", order: "rate" },
      },
      map: "themes",
      size: "equal",
      range: 15,
      look: "calm",
    };
    const updated = applyViewSortPatch(start, "list", { sort: "rate" });
    expect(updated).toEqual({
      ...start,
      byView: {
        list: { sort: "rate", order: "custom" },
        board: { sort: "name", order: "traded" },
        leading: { sort: "rate", order: "rate" },
      },
    });

    const params = withViewSort(new URLSearchParams("view=list&sort=custom&range=3&zoom=chips"), "list", { sort: "rate" });
    expect(params.toString()).toBe("view=list&range=3&zoom=chips");

    const restored = withViewSort(params, "list", { sort: "custom", order: "traded" });
    expect(restored.get("sort")).toBe("custom");
    expect(restored.get("order")).toBe("traded");
    expect(restored.get("range")).toBe("3");
    expect(restored.get("zoom")).toBe("chips");
  });
});
