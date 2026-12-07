import { describe, expect, it } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { beforeConnect } from "./beforeConnect";

const link = (patch: Partial<KiwoomLinkStatus>): KiwoomLinkStatus => ({
  environment: "real", keySource: "file", appKeyTail: "1234", credentialId: null, state: "disconnected", problem: null, message: "서버 문장", retryAt: null, needsAcknowledgement: false,
  step: null, tokenExpiresAt: null, realtimeRegistered: null, symbolCount: null, registeredIp: null, atStart: "connects", ...patch,
});

describe("차트 칸 연결 안내", () => {
  it("연결 안 함은 연결 단추를 주고, 끊어 둔 상태만 다음 시작 안내를 더한다", () => {
    expect(beforeConnect(link({ atStart: "connects" }), null)).toMatchObject({ action: { kind: "connect" }, note: null, canOpenSettings: false });
    expect(beforeConnect(link({ atStart: "keptDisconnected" }), null)).toMatchObject({ action: { kind: "connect" }, note: "연결하면 다음부터 서버를 켤 때 자동으로 연결합니다" });
  });
  it("연결 중은 단계 이름을, 대기 단계는 아무것도 보내지 않는다는 안내와 시각을 준다", () => {
    expect(beforeConnect(link({ state: "connecting", step: "token" }), null)).toMatchObject({ title: "시세에 연결하는 중입니다", detail: "단계 · 토큰", action: null });
    expect(beforeConnect(link({ state: "connecting", step: "issueInterval", retryAt: 900 }), null)).toMatchObject({
      waitingUntil: { retryAt: 900 }, note: "기다리는 동안 아무것도 보내지 않습니다", action: null, canOpenSettings: false,
    });
  });
  it("네트워크 실패는 다시 시도 단추, 8050과 그 밖의 실패는 시스템 설정으로 이끈다", () => {
    expect(beforeConnect(link({ state: "failed", problem: "network" }), null)).toMatchObject({ action: { kind: "retry" }, canOpenSettings: false });
    expect(beforeConnect(link({ state: "failed", problem: "authBlocked8050" }), null)).toMatchObject({ action: null, canOpenSettings: true });
    expect(beforeConnect(link({ state: "failed", problem: "keyNeedsCheck" }), null)).toMatchObject({ action: null, canOpenSettings: true });
  });
  it("키 없음은 세 걸음과 키 등록 시작 단추를 주고, 공급원 미선택 시 중립 문구를 쓴다", () => {
    const neutral = beforeConnect(link({ state: "noKey" }), null)!;
    expect(neutral.title).toBe("증권사 키를 넣으면 시세가 보입니다");
    expect(neutral.detail).toBe("세 걸음이면 증권사에 연결합니다.");
    expect(neutral.steps[0]?.body).toBe("증권사 포털에서 앱키와 시크릿을 발급받습니다.");
    expect(neutral.steps.map((step) => step.title)).toEqual(["포털에서 앱키 받기", "공인 IP 등록", "키 붙여넣기"]);
    expect(neutral).toMatchObject({ settingsLabel: "키 등록 시작", canOpenSettings: true });
    expect(beforeConnect(link({ state: "failed", problem: "authBlocked8050" }), null)!.next).toBe("증권사 포털에서 이 PC의 공인 IP를 등록한 뒤 시스템 설정을 여세요.");
    expect(beforeConnect(link({ state: "noKey" }), "kiwoom")!.title).toBe("키움 키를 넣으면 시세가 보입니다");
    expect(beforeConnect(link({ state: "noKey" }), "kis")!.title).toBe("한투 키를 넣으면 시세가 보입니다");
  });
  it("실패 제목은 원인별로 나뉘고 다음 행동을 말한다", () => {
    expect(beforeConnect(link({ state: "failed", problem: "authBlocked8050" }), null)).toMatchObject({ title: "이 PC의 IP가 거절되었습니다", settingsLabel: "시스템 설정 열기" });
    expect(beforeConnect(link({ state: "failed", problem: "network" }), null)!.title).toBe("시세 연결에 닿지 못했습니다");
    expect(beforeConnect(link({ state: "failed", problem: "pathStopped" }), null)!.title).toBe("실시간 연결이 멈췄습니다");
    expect(beforeConnect(link({ state: "failed", problem: "authBlocked8050" }), null)!.next).not.toBeNull();
    expect(beforeConnect(link({ state: "failed", problem: null }), null)).toMatchObject({ title: "시세에 연결하지 못했습니다", next: "시스템 설정에서 연결 상태를 확인하세요." });
  });
  it("제목·자세히·다음 행동이 같은 말을 되풀이하지 않는다", () => {
    const problems: KiwoomLinkStatus["problem"][] = ["authBlocked8050", "keyNeedsCheck", "issueIntervalWait", "authUncertain", "network", "tokenFileUnusable", "pathStopped", "keyFileUnusable", null];
    for (const problem of problems) {
      const notice = beforeConnect(link({ state: "failed", problem }), null)!;
      const lines = [notice.title, notice.detail, notice.next ?? ""].filter((line) => line !== "").map((line) => line.replace(/[.\s]+$/, ""));
      expect(new Set(lines).size, `${problem}`).toBe(lines.length);
      for (const [index, line] of lines.entries()) {
        for (const other of lines.slice(index + 1)) expect(other.includes(line) || line.includes(other), `${problem}: ${line} / ${other}`).toBe(false);
      }
    }
  });
  it("다음 행동이 없는 실패는 자세한 사유를 보인다", () => {
    expect(beforeConnect(link({ state: "failed", problem: "issueIntervalWait" }), null)).toMatchObject({ next: null, detail: "인증을 다시 받을 수 있을 때까지 기다려야 합니다. 잠시 뒤 시스템 설정에서 확인하세요" });
  });
});
