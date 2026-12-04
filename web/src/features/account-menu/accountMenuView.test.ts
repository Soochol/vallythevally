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

  it("signed_out이나 미확인이면 메뉴가 없다", () => {
    expect(view({ state: "signed_out" }, null)).toBeNull();
    expect(view(null, null)).toBeNull();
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
});
