import { describe, expect, test } from "vitest";
import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import { brokerChips } from "./brokerCards";

describe("증권사 고르기 카드 칩", () => {
  test("키움은 지원 칩과 IP 등록·토큰 하나 주의 칩을 보인다", () => {
    expect(brokerChips(BROKER_PROFILE.kiwoom)).toEqual({
      support: ["웹에서 주문 가능", "주문 유형 3종", "체결 통보", "NXT", "정정"],
      caution: ["IP 등록 필요", "토큰 하나만 유효"],
    });
  });

  test("한투는 IP 등록 여부 미확인과 연결 중 시크릿 보관을 주의 칩으로 보인다", () => {
    expect(brokerChips(BROKER_PROFILE.kis).caution).toEqual(["IP 등록 여부 미확인", "연결 중 시크릿 보관"]);
  });

  test("체결 통보가 없는 증권사와 정정이 없는 증권사는 해당 칩을 뺀다", () => {
    const profile = { ...BROKER_PROFILE.kiwoom, trading: { ...BROKER_PROFILE.kiwoom.trading, fillNotice: "polling" as const, amend: "none" as const, venues: ["krx" as const] } };
    expect(brokerChips(profile).support).toEqual(["웹에서 주문 가능", "주문 유형 3종"]);
  });

  test("웹 직결이 없는 증권사는 앱에서 주문하는 칩을 보인다", () => {
    expect(brokerChips(BROKER_PROFILE.kis).support[0]).toBe("앱에서 주문");
    expect(brokerChips({ ...BROKER_PROFILE.kis, placement: { web: "direct" as const, app: "direct" as const } }).support[0]).toBe("웹에서 주문 가능");
  });

  test("IP 등록이 필요 없고 토큰이 여럿 살 수 있는 증권사는 주의 칩이 없다", () => {
    const profile = { ...BROKER_PROFILE.kiwoom, egress: "not_required" as const, secretRetention: "token_only" as const, token: { ...BROKER_PROFILE.kiwoom.token, singleLive: false } };
    expect(brokerChips(profile).caution).toEqual([]);
  });
});
