import { describe, expect, it } from "vitest";
import type { AccountStatus } from "../../api/generated/AccountStatus";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { accountMenuView } from "./accountMenuView";

const signedIn: AccountStatus = {
  state: "signed_in",
  provider: "google",
  accountId: "3f9a12c0deadbeef",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

const link = (state: KiwoomLinkStatus["state"], problem: KiwoomLinkStatus["problem"] = null): KiwoomLinkStatus =>
  ({ state, problem, message: "" }) as KiwoomLinkStatus;

const view = (status: AccountStatus | null, linkStatus: KiwoomLinkStatus | null, displayName: string | null = null) =>
  accountMenuView({ status, link: linkStatus, publicMode: true, displayName });

describe("accountMenuView", () => {
  it("점은 amber와 red일 때만 보인다", () => {
    expect(view(signedIn, link("connected"))!.trigger.dot).toBeNull();
    expect(view(signedIn, link("noKey"))!.trigger.dot).toBeNull();
    expect(view(signedIn, null)!.trigger.dot).toBeNull();
    expect(view(signedIn, link("connecting"))!.trigger.dot).toBe("amber");
    expect(view(signedIn, link("failed", "authBlocked8050"))!.trigger.dot).toBe("red");
  });

  it("점이 있으면 접근성 이름에 상태 문장이 들어간다", () => {
    expect(view(signedIn, link("failed", "authBlocked8050"))!.trigger.label).toContain("시세 연결 오류");
    expect(view(signedIn, link("connected"))!.trigger.label).not.toContain("시세 연결");
  });

  it("local_only는 로그아웃과 계정 항목이 없다", () => {
    const local = view({ state: "local_only" }, link("connected"))!;
    expect(local.canLogout).toBe(false);
    expect(local.items.map((item) => item.id)).toEqual(["kiwoom", "general"]);
    expect(local.trigger.mark).toEqual({ kind: "local" });
    expect(local.head.canRename).toBe(false);
  });

  it("signed_out이면 메뉴가 없고 상태를 모르면 설정 전용 메뉴다", () => {
    expect(view({ state: "signed_out" }, null)).toBeNull();
    const unknown = view(null, null)!;
    expect(unknown.items.map((item) => item.id)).toEqual(["kiwoom", "general"]);
    expect([unknown.canLogout, unknown.head.canRename, unknown.trigger.label]).toEqual([false, false, "설정"]);
  });

  it("설정 단축키 힌트는 단축키가 여는 첫 설정 항목에만 붙는다", () => {
    const local = accountMenuView({ status: signedIn, link: null, publicMode: false, displayName: null, settingsKey: "Alt+," })!;
    expect(local.items.map((item) => [item.id, item.hint])).toEqual([["account", null], ["kiwoom", "Alt+,"], ["general", null]]);
    const withKey = accountMenuView({ status: signedIn, link: null, publicMode: true, displayName: null, settingsKey: "Alt+," })!;
    expect(withKey.items.map((item) => [item.id, item.hint])).toEqual([["account", null], ["kiwoom", null], ["general", "Alt+,"]]);
    expect(view(signedIn, null)!.items.every((item) => item.hint === null)).toBe(true);
  });

  it("키가 없으면 start_wizard, 빨강이면 fix다", () => {
    expect(view(signedIn, link("noKey"))!.key.action).toBe("start_wizard");
    expect(view(signedIn, link("failed", "authBlocked8050"))!.key.action).toBe("fix");
    expect(view(signedIn, link("connected"))!.key.action).toBeNull();
  });

  it("표시 이름이 없으면 공급자 이름과 계정 번호를 보인다", () => {
    const head = view(signedIn, null)!.head;
    expect(head.title).toBe("Google 계정");
    expect(head.sub).toBe("Google 로그인 · 번호 3f9a12c0");
    expect(view(signedIn, null, "수진")!.head.title).toBe("수진");
  });

  it("표시 이름이 없으면 로그인 때 받은 닉네임을 쓰고 표시 이름이 있으면 그쪽이 먼저다", () => {
    const withNickname = accountMenuView({ status: signedIn, link: null, publicMode: true, displayName: null, nickname: "별빛" })!;
    expect(withNickname.head.title).toBe("별빛");
    expect(withNickname.trigger.label).toContain("별빛 계정 메뉴");
    expect(withNickname.trigger.mark).toMatchObject({ kind: "initials", text: "별" });
    expect(accountMenuView({ status: signedIn, link: null, publicMode: true, displayName: "수진", nickname: "별빛" })!.head.title).toBe("수진");
    expect(accountMenuView({ status: { state: "local_only" }, link: null, publicMode: true, displayName: null, nickname: "별빛" })!.head.title).toBe("이 PC 전용");
  });
});
