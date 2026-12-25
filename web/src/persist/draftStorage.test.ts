import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useAccountStore } from "../stores/account";
import { accountDrafts, adoptUnownedDrafts } from "./draftStorage";

let values: Record<string, string>;

beforeEach(() => {
  values = {};
  vi.stubGlobal("localStorage", Object.defineProperties(values, {
    getItem: { value: (key: string) => values[key] ?? null },
    setItem: { value: (key: string, value: string) => { values[key] = value; } },
    removeItem: { value: (key: string) => { delete values[key]; } },
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  useAccountStore.setState({ screenAccount: null });
});

const openScreenOf = (screenAccount: string | null) => useAccountStore.setState({ screenAccount });

describe("계정별 초안 저장소", () => {
  test("계정마다 자기 초안만 읽고 지운다", () => {
    openScreenOf("alice");
    accountDrafts.setItem("vv.unsaved.ui", "a");
    openScreenOf("bob");
    expect(accountDrafts.getItem("vv.unsaved.ui")).toBeNull();
    expect(accountDrafts.keys()).toEqual([]);
    accountDrafts.setItem("vv.unsaved.ui", "b");
    accountDrafts.removeItem("vv.unsaved.ui");
    openScreenOf("alice");
    expect(accountDrafts.keys()).toEqual(["vv.unsaved.ui"]);
    expect(accountDrafts.getItem("vv.unsaved.ui")).toBe("a");
  });

  test("화면 계정이 없으면 원래 키를 그대로 쓰고 계정 것은 보이지 않는다", () => {
    values["vv.account.alice.vv.unsaved.ui"] = "a";
    accountDrafts.setItem("vv.unsaved.ui", "local");
    expect(values["vv.unsaved.ui"]).toBe("local");
    expect(accountDrafts.keys()).toEqual(["vv.unsaved.ui"]);
  });

  test("계정 없이 남은 초안은 지금 계정으로 옮기고, 이미 있는 계정 것은 덮지 않는다", () => {
    Object.assign(values, {
      "vv.unsaved.ui": "old-ui",
      "vv.layout.draft.l1": "old-layout",
      "vv.drawing.completed.d1": "old-done",
      "vv.unsaved.watchlist": "stale",
      "vv.account.alice.vv.unsaved.watchlist": "mine",
      "vally.theme": "editorial-dark",
    });
    openScreenOf("alice");
    adoptUnownedDrafts();
    expect({ ...values }).toEqual({
      "vv.account.alice.vv.unsaved.ui": "old-ui",
      "vv.account.alice.vv.layout.draft.l1": "old-layout",
      "vv.account.alice.vv.drawing.completed.d1": "old-done",
      "vv.account.alice.vv.unsaved.watchlist": "mine",
      "vally.theme": "editorial-dark",
    });
  });

  test.each([
    ["vv.layout.draft.l1", { updatedAt: 100 }, { updatedAt: 200 }],
    ["vv.unsaved.ui", { revision: 100 }, { revision: 200 }],
    ["vv.unsaved.drawing.d1", { order: 1, lastRevision: 9 }, { order: 2, lastRevision: 3 }],
  ])("%s는 옛 탭이 나중에 남긴 것이면 바꾸고 먼저 남긴 것이면 그대로 둔다", (key, earlier, later) => {
    const owned = `vv.account.alice.${key}`;
    openScreenOf("alice");
    Object.assign(values, { [key]: JSON.stringify(later), [owned]: JSON.stringify(earlier) });
    adoptUnownedDrafts();
    expect({ ...values }).toEqual({ [owned]: JSON.stringify(later) });

    values[key] = JSON.stringify(earlier);
    adoptUnownedDrafts();
    expect({ ...values }).toEqual({ [owned]: JSON.stringify(later) });
  });

  test("화면 계정이 없으면 옮기지 않는다", () => {
    values["vv.unsaved.ui"] = "local";
    adoptUnownedDrafts();
    expect({ ...values }).toEqual({ "vv.unsaved.ui": "local" });
  });
});
