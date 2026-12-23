import { describe, expect, test } from "vitest";
import { focusAfterLayoutChange, focusAfterMove, HOME_PLACE, menuOfPlace, placeAbove, placeOfTarget, type SettingsPlace } from "./settingsPlace";

const file = new File(["{}"], "setup.json");
const vaultSync: SettingsPlace = { at: "detail", detail: { kind: "vault-sync" } };
const account: SettingsPlace = { at: "detail", detail: { kind: "account", keyId: "k".repeat(43) } };
const bundle: SettingsPlace = { at: "detail", detail: { kind: "bundle-import", file } };

describe("설정 창의 자리", () => {
  test("메뉴를 주면 그 메뉴, 상세를 주면 그 상세, 아무것도 없으면 처음 자리다", () => {
    expect(placeOfTarget(undefined)).toEqual(HOME_PLACE);
    expect(placeOfTarget("hotkeys")).toEqual({ at: "menu", menu: "hotkeys" });
    expect(placeOfTarget({ kind: "vault-sync" })).toEqual(vaultSync);
  });

  test("상세가 속한 메뉴는 키와 계좌 상세가 증권사 · 계좌이고 셋업 가져오기는 데이터다", () => {
    expect(menuOfPlace({ at: "detail", detail: { kind: "account-add" } }, "general")).toBe("kiwoom");
    expect(menuOfPlace({ at: "detail", detail: { kind: "key-restore" } }, "general")).toBe("kiwoom");
    expect(menuOfPlace(account, "general")).toBe("kiwoom");
    expect(menuOfPlace(vaultSync, "general")).toBe("kiwoom");
    expect(menuOfPlace(bundle, "kiwoom")).toBe("data");
  });

  test("처음 자리는 첫 메뉴이고 메뉴 자리는 그 메뉴다", () => {
    expect(menuOfPlace(HOME_PLACE, "general")).toBe("general");
    expect(menuOfPlace({ at: "menu", menu: "about" }, "general")).toBe("about");
  });

  test("한 단계 위는 상세에서 그 메뉴, 메뉴에서 휴대폰은 목록이고 데스크톱은 닫기다", () => {
    expect(placeAbove(vaultSync, "desktop")).toEqual({ at: "menu", menu: "kiwoom" });
    expect(placeAbove(bundle, "phone")).toEqual({ at: "menu", menu: "data" });
    expect(placeAbove({ at: "menu", menu: "data" }, "phone")).toEqual(HOME_PLACE);
    expect(placeAbove({ at: "menu", menu: "data" }, "desktop")).toBeNull();
    expect(placeAbove(HOME_PLACE, "phone")).toBeNull();
    expect(placeAbove(HOME_PLACE, "desktop")).toBeNull();
  });
});

describe("자리가 바뀔 때 초점", () => {
  test("상세로 들어가면 제목으로 간다", () => {
    expect(focusAfterMove({ at: "menu", menu: "kiwoom" }, vaultSync, "desktop")).toEqual({ kind: "title" });
    expect(focusAfterMove(vaultSync, account, "phone")).toEqual({ kind: "title" });
    expect(focusAfterMove(null, vaultSync, "desktop")).toEqual({ kind: "title" });
  });

  test("상세에서 메뉴로 돌아오면 그 상세를 연 조작으로 간다", () => {
    expect(focusAfterMove(vaultSync, { at: "menu", menu: "kiwoom" }, "desktop")).toEqual({ kind: "opener", key: "vault-sync" });
    expect(focusAfterMove(account, { at: "menu", menu: "kiwoom" }, "phone")).toEqual({ kind: "opener", key: `account:${"k".repeat(43)}` });
    expect(focusAfterMove({ at: "detail", detail: { kind: "account-add", broker: "toss" } }, { at: "menu", menu: "kiwoom" }, "desktop")).toEqual({ kind: "opener", key: "account-add:toss" });
    expect(focusAfterMove(bundle, { at: "menu", menu: "data" }, "desktop")).toEqual({ kind: "opener", key: "bundle-import" });
  });

  test("처음 열 때는 데스크톱이 메뉴 행, 휴대폰의 내용 화면은 제목이다", () => {
    expect(focusAfterMove(null, HOME_PLACE, "desktop")).toEqual({ kind: "tab" });
    expect(focusAfterMove(null, HOME_PLACE, "phone")).toEqual({ kind: "tab" });
    expect(focusAfterMove(null, { at: "menu", menu: "data" }, "desktop")).toEqual({ kind: "tab" });
    expect(focusAfterMove(null, { at: "menu", menu: "data" }, "phone")).toEqual({ kind: "title" });
  });

  test("휴대폰에서 목록으로 돌아오면 방금 누른 행으로, 목록에서 내용으로 들어가면 제목으로 간다", () => {
    expect(focusAfterMove({ at: "menu", menu: "data" }, HOME_PLACE, "phone")).toEqual({ kind: "tab" });
    expect(focusAfterMove(HOME_PLACE, { at: "menu", menu: "data" }, "phone")).toEqual({ kind: "title" });
  });

  test("데스크톱에서 다른 메뉴를 누르면 초점은 그대로다", () => {
    expect(focusAfterMove({ at: "menu", menu: "kiwoom" }, { at: "menu", menu: "data" }, "desktop")).toEqual({ kind: "keep" });
    expect(focusAfterMove(HOME_PLACE, { at: "menu", menu: "data" }, "desktop")).toEqual({ kind: "keep" });
  });

  test("화면 폭이 바뀌면 상세와 휴대폰의 내용 화면은 제목, 나머지는 메뉴 행으로 간다", () => {
    expect(focusAfterLayoutChange(vaultSync, "phone")).toEqual({ kind: "title" });
    expect(focusAfterLayoutChange({ at: "menu", menu: "data" }, "phone")).toEqual({ kind: "title" });
    expect(focusAfterLayoutChange({ at: "menu", menu: "data" }, "desktop")).toEqual({ kind: "tab" });
    expect(focusAfterLayoutChange(HOME_PLACE, "phone")).toEqual({ kind: "tab" });
  });
});
