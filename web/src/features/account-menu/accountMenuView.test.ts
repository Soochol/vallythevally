import { describe, expect, it } from "vitest";
import type { AccountStatus } from "../../api/accountTypes";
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

const view = (status: AccountStatus | null, linkStatus: KiwoomLinkStatus | null, chosenNickname: string | null = null) =>
  accountMenuView({ status, link: linkStatus, publicMode: true, chosenNickname });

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
  });

  it("signed_out이면 메뉴가 없고 상태를 모르면 설정 전용 메뉴다", () => {
    expect(view({ state: "signed_out" }, null)).toBeNull();
    const unknown = view(null, null)!;
    expect(unknown.items.map((item) => item.id)).toEqual(["kiwoom", "general"]);
    expect([unknown.canLogout, unknown.trigger.label]).toEqual([false, "설정"]);
  });

  it("설정 단축키 힌트는 단축키가 여는 첫 설정 항목에만 붙는다", () => {
    const local = accountMenuView({ status: { state: "local_only" }, link: null, publicMode: false, chosenNickname: null, settingsKey: "Alt+," })!;
    expect(local.items.map((item) => [item.id, item.hint])).toEqual([["kiwoom", "Alt+,"], ["general", null]]);
    const withKey = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, settingsKey: "Alt+," })!;
    expect(withKey.items.map((item) => [item.id, item.hint])).toEqual([["account", null], ["kiwoom", null], ["general", "Alt+,"]]);
    expect(view(signedIn, null)!.items.every((item) => item.hint === null)).toBe(true);
  });

  it("키가 없으면 register, 빨강이면 fix다", () => {
    expect(view(signedIn, link("noKey"))!.key.action).toBe("register");
    expect(view(signedIn, link("failed", "authBlocked8050"))!.key.action).toBe("fix");
    expect(view(signedIn, link("connected"))!.key.action).toBeNull();
  });

  it("연결 카드의 둘째 줄은 연결된 상태와 제목을 되풀이하는 상태에서 없고 설명이 따로 있을 때만 있다", () => {
    expect(view(signedIn, link("connected"))!.key.detail).toBeNull();
    expect(view(signedIn, link("noKey"))!.key.detail).toBeNull();
    const direct = accountMenuView({ status: signedIn, link: null, publicLink: { state: "connected", tone: "mint", detail: "내 키로 시세를 직접 받습니다" }, publicMode: true, chosenNickname: null })!;
    expect(direct.key.detail).toBeNull();
    const off = accountMenuView({ status: signedIn, link: null, publicLink: { state: "disconnected", tone: "gray", detail: "이 화면은 내 키로 시세를 직접 받지 않습니다" }, publicMode: true, chosenNickname: null })!;
    expect(off.key.detail).toBe("이 화면은 내 키로 시세를 직접 받지 않습니다");
  });

  it("닉네임이 없으면 공급자 이름과 로그인 수단을 보이고 계정 번호는 넣지 않는다", () => {
    const head = view(signedIn, null)!.head;
    expect(head.title).toBe("Google 계정");
    expect(head.sub).toBe("Google 로그인");
    expect(view(signedIn, null, "수진")!.head.title).toBe("수진");
  });

  it("정한 닉네임이 없으면 로그인 때 받은 이름을 본인 메뉴에만 쓰고 정한 닉네임이 있으면 그쪽이 먼저다", () => {
    const withNickname = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, nickname: "별빛" })!;
    expect(withNickname.head.title).toBe("별빛");
    expect(withNickname.trigger.label).toContain("별빛 계정 메뉴");
    expect(withNickname.trigger.mark).toMatchObject({ kind: "initials", text: "별" });
    expect(accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: "수진", nickname: "별빛" })!.head.title).toBe("수진");
    expect(accountMenuView({ status: { state: "local_only" }, link: null, publicMode: true, chosenNickname: null, nickname: "별빛" })!.head.title).toBe("이 PC 전용");
  });

  it("공백과 제어 문자가 섞인 제공자 닉네임도 내 정보와 같게 정규화한다", () => {
    const padded = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, nickname: "  별\u200B빛  " })!;
    expect(padded.head.title).toBe("별빛");
    expect(padded.trigger.mark).toMatchObject({ kind: "initials", text: "별" });
    const controlOnly = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, nickname: " \u200B\u0000 " })!;
    expect(controlOnly.head.title).toBe("Google 계정");
    expect(controlOnly.trigger.mark).toMatchObject({ kind: "seed" });

    const zwjEmoji = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, nickname: "👨‍👩‍👧 가족" })!;
    expect(zwjEmoji.head.title).toBe("👨‍👩‍👧 가족");
    expect(zwjEmoji.trigger.mark).toMatchObject({ kind: "initials", text: "👨‍👩‍👧" });

    const orphanZwj = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, nickname: "\u200D별빛" })!;
    expect(orphanZwj.head.title).toBe("별빛");
    expect(orphanZwj.trigger.mark).toMatchObject({ kind: "initials", text: "별" });

    const orphanTag = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, nickname: "\u{E0067}\u{E007F}별빛" })!;
    expect(orphanTag.head.title).toBe("별빛");
    expect(orphanTag.trigger.mark).toMatchObject({ kind: "initials", text: "별" });

    const orphanLatin = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, nickname: "\u200DAlice" })!;
    expect(orphanLatin.head.title).toBe("Alice");
    expect(orphanLatin.trigger.mark).toMatchObject({ kind: "initials", text: "AL" });

    const invisibleVs = accountMenuView({ status: signedIn, link: null, publicMode: true, chosenNickname: null, nickname: "\u200D\uFE0F" })!;
    expect(invisibleVs.head.title).toBe("Google 계정");
    expect(invisibleVs.trigger.mark).toMatchObject({ kind: "seed" });
  });
});
