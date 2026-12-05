import { describe, expect, test } from "vitest";
import {
  canAdvanceStep,
  clearWizardProgress,
  nextWizardStep,
  parseWizardProgress,
  prevWizardStep,
  publicConnectFailureStage,
  readWizardProgress,
  refusalFromLocalProblem,
  refusalFromVaultFailure,
  resumeStep,
  resumeStepNumber,
  stepMark,
  stepsFor,
  stepTitle,
  type WizardFacts,
  writeWizardProgress,
} from "./flow";

const baseFacts = (patch: Partial<WizardFacts> = {}): WizardFacts => ({
  ipConfirmed: false,
  keysStored: false,
  storageChosen: null,
  connected: false,
  lastFailure: null,
  ...patch,
});

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

describe("마법사 단계 구성", () => {
  test("공개는 5단계, 로컬은 3단계이며 셋업 고르기가 필요할 때만 로컬 끝에 끼운다", () => {
    expect(stepsFor("public").map((s) => s.id)).toEqual(["broker", "prepare", "keys", "storage", "connect"]);
    expect(stepsFor("local").map((s) => s.id)).toEqual(["prepare", "keys", "connect"]);
    expect(stepsFor("local").map((s) => s.label)).toEqual(["준비·IP 등록", "키 입력", "연결 테스트"]);
    expect(stepsFor("local", true).map((s) => s.id)).toEqual(["prepare", "keys", "connect", "setup"]);
  });

  test("앞뒤 이동이 단계 경계를 지킨다", () => {
    const pub = stepsFor("public");
    expect(prevWizardStep(pub, "broker")).toBe("broker");
    expect(prevWizardStep(pub, "prepare")).toBe("broker");
    expect(prevWizardStep(pub, "storage")).toBe("keys");
    expect(nextWizardStep(pub, "broker")).toBe("prepare");
    expect(nextWizardStep(pub, "prepare")).toBe("keys");
    expect(nextWizardStep(pub, "connect")).toBe("connect");
  });
});

describe("이탈 복구와 단계 표시", () => {
  test("공개 모드 재개 단계를 사실에서 계산한다", () => {
    expect(resumeStep("public", baseFacts())).toBe("broker");
    expect(resumeStep("public", baseFacts({ brokerChosen: true }))).toBe("prepare");
    expect(resumeStep("public", baseFacts({ brokerChosen: true, ipConfirmed: true }))).toBe("keys");
    expect(resumeStep("public", baseFacts({ brokerChosen: true, ipConfirmed: true, keysStored: true }))).toBe("storage");
    expect(resumeStep("public", baseFacts({ ipConfirmed: true, keysStored: true, storageChosen: "local" }))).toBe("connect");
    expect(resumeStep("public", baseFacts({ keysStored: true, lastFailure: "ip_not_registered" }))).toBe("connect");
    expect(resumeStep("public", baseFacts({ connected: true }))).toBe("connect");
    expect(resumeStepNumber("public", baseFacts({ ipConfirmed: true, keysStored: true }))).toBe(4);
  });

  test("로컬 모드 재개 단계를 사실에서 계산한다", () => {
    expect(resumeStep("local", baseFacts())).toBe("prepare");
    expect(resumeStep("local", baseFacts({ ipConfirmed: true }))).toBe("keys");
    expect(resumeStep("local", baseFacts({ ipConfirmed: true, keysStored: true }))).toBe("connect");
    expect(resumeStep("local", baseFacts({ connected: true }))).toBe("connect");
    expect(resumeStep("local", baseFacts({ connected: true, needsSetupChoice: true }))).toBe("setup");
    expect(resumeStep("local", baseFacts({ keysStored: true, lastFailure: "key_rejected" }))).toBe("connect");
  });

  test("건너뛴 앞 단계는 later로, 끝낸 앞 단계는 done으로 표시한다", () => {
    const pub = stepsFor("public");
    const skipped = baseFacts();
    expect(stepMark(pub, "prepare", "connect", skipped)).toBe("later");
    expect(stepMark(pub, "keys", "connect", skipped)).toBe("later");
    expect(stepMark(pub, "storage", "connect", skipped)).toBe("later");
    expect(stepMark(pub, "connect", "connect", skipped)).toBe("current");
    expect(stepMark(pub, "storage", "keys", skipped)).toBe("upcoming");
    const done = baseFacts({ ipConfirmed: true, keysStored: true, storageChosen: "local" });
    expect(stepMark(pub, "prepare", "connect", done)).toBe("done");
    expect(stepMark(pub, "keys", "connect", done)).toBe("done");
    expect(stepMark(pub, "storage", "connect", done)).toBe("done");
  });

  test("각 단계의 다음 버튼 활성 조건을 판정한다", () => {
    expect(canAdvanceStep("prepare", baseFacts())).toBe(false);
    expect(canAdvanceStep("prepare", baseFacts({ ipConfirmed: true }))).toBe(true);
    expect(canAdvanceStep("keys", baseFacts())).toBe(false);
    expect(canAdvanceStep("keys", baseFacts({ keysStored: true }))).toBe(true);
    expect(canAdvanceStep("storage", baseFacts())).toBe(false);
    expect(canAdvanceStep("storage", baseFacts({ storageChosen: "local" }))).toBe(true);
    expect(canAdvanceStep("connect", baseFacts())).toBe(false);
    expect(canAdvanceStep("connect", baseFacts({ connected: true }))).toBe(true);
  });
});

describe("거절 사유와 진행 저장 검증", () => {
  test("로컬 문제 코드를 원인별 복구 코드로 옮기고 needsAcknowledgement가 켜지면 8050 확인 흐름을 유지한다", () => {
    expect(refusalFromLocalProblem("authBlocked8050")).toBe("ip_not_registered");
    expect(refusalFromLocalProblem("issueIntervalWait", "발급 간격 대기", "kiwoom", true)).toBe("ip_not_registered");
    expect(refusalFromLocalProblem("network", "일시 오류", "kiwoom", true)).toBe("ip_not_registered");
    expect(refusalFromLocalProblem("issueIntervalWait", "발급 간격 대기", "kiwoom", false)).toBe("broker_unavailable");
    expect(refusalFromLocalProblem("keyNeedsCheck", "앱키 오류", "kiwoom", true)).toBe("key_rejected");
    expect(refusalFromLocalProblem("network")).toBe("broker_unavailable");
    expect(refusalFromLocalProblem("authUncertain")).toBe("broker_unavailable");
    expect(refusalFromLocalProblem("network", "OPSP8996 오류", "kis")).toBe("key_in_use");
    expect(refusalFromLocalProblem("pathStopped", "중단됨", "kiwoom", true)).toBe("unknown");
    expect(refusalFromLocalProblem(null)).toBe("unknown");
  });

  test("금고 실패 코드를 원인별 복구 코드와 정확한 연결 단계 인덱스로 옮긴다", () => {
    expect(refusalFromVaultFailure("ip_not_registered")).toBe("ip_not_registered");
    expect(refusalFromVaultFailure("key_rejected")).toBe("key_rejected");
    expect(refusalFromVaultFailure("broker_unavailable")).toBe("broker_unavailable");
    expect(refusalFromVaultFailure("gateway_unreachable")).toBe("gateway_unavailable");
    expect(refusalFromVaultFailure("gateway_key_untrusted")).toBe("gateway_unavailable");
    expect(refusalFromVaultFailure("key_in_use")).toBe("key_in_use");
    expect(refusalFromVaultFailure("busy")).toBe("busy");
    expect(refusalFromVaultFailure("cell_full")).toBe("cell_full");
    expect(refusalFromVaultFailure("not_signed_in")).toBe("signed_out");
    expect(refusalFromVaultFailure("account_mismatch")).toBe("signed_out");
    expect(refusalFromVaultFailure("bad_ticket")).toBe("signed_out");
    expect(refusalFromVaultFailure("ticket")).toBe("signed_out");
    expect(refusalFromVaultFailure("rejected")).toBe("unknown");

    expect(publicConnectFailureStage("ticket")).toBe(0);
    expect(publicConnectFailureStage("bad_ticket")).toBe(0);
    expect(publicConnectFailureStage("gateway_key_untrusted")).toBe(1);
    expect(publicConnectFailureStage("gateway_unreachable")).toBe(2);
    expect(publicConnectFailureStage("key_in_use")).toBe(2);
    expect(publicConnectFailureStage("ip_not_registered")).toBe(3);
    expect(publicConnectFailureStage("key_rejected")).toBe(3);
  });

  test("진행 저장은 accountId별로 분리되고 clearWizardProgress로 지워진다", () => {
    const storage = memoryStorage();
    writeWizardProgress("acct-a", { broker: "kis", ipConfirmedAt: 1700000000, storageChosen: "sync" }, storage);
    expect(readWizardProgress("acct-a", storage)).toEqual({ broker: "kis", ipConfirmedAt: 1700000000, storageChosen: "sync" });
    expect(readWizardProgress("acct-b", storage)).toEqual({ broker: null, ipConfirmedAt: null, storageChosen: null });
    clearWizardProgress("acct-a", storage);
    expect(readWizardProgress("acct-a", storage)).toEqual({ broker: null, ipConfirmedAt: null, storageChosen: null });
  });

  test("진행 저장 파서는 증권사, IP 확인 시각, 보관 선택만 읽고 깨진 값은 비운다", () => {
    expect(parseWizardProgress(JSON.stringify({ broker: "kiwoom", ipConfirmedAt: 1700000000, storageChosen: "sync", secret: "ignored" }))).toEqual({
      broker: "kiwoom",
      ipConfirmedAt: 1700000000,
      storageChosen: "sync",
    });
    expect(parseWizardProgress(JSON.stringify({ broker: "unknown", ipConfirmedAt: "bad", storageChosen: "other" }))).toEqual({
      broker: null,
      ipConfirmedAt: null,
      storageChosen: null,
    });
    expect(parseWizardProgress("{invalid")).toEqual({ broker: null, ipConfirmedAt: null, storageChosen: null });
    expect(parseWizardProgress(null)).toEqual({ broker: null, ipConfirmedAt: null, storageChosen: null });
  });
});

describe("증권사별 단계 제목과 고르기 단계", () => {
  test("증권사를 고르기 전에는 이름 없는 제목이고 고른 뒤에는 그 증권사 이름을 쓴다", () => {
    expect(stepTitle("prepare", null)).toBe("증권사 포털에서 키를 받고 IP를 등록합니다");
    expect(stepTitle("connect", null)).toBe("증권사에 연결해 계좌를 확인합니다");
    expect(stepTitle("prepare", "kiwoom")).toBe("키움 포털에서 키를 받고 IP를 등록합니다");
    expect(stepTitle("prepare", "kis")).toBe("한국투자 포털에서 키를 받고 IP를 확인합니다");
    expect(stepTitle("connect", "kis")).toBe("한국투자에 연결해 계좌를 확인합니다");
    expect(stepTitle("keys", "kis")).toBe("앱키와 시크릿을 붙여넣습니다");
  });

  test("고르기 단계는 증권사를 골랐거나 키가 이미 있으면 끝난 것이다", () => {
    expect(canAdvanceStep("broker", baseFacts())).toBe(false);
    expect(canAdvanceStep("broker", baseFacts({ brokerChosen: true }))).toBe(true);
    expect(canAdvanceStep("broker", baseFacts({ keysStored: true }))).toBe(true);
    expect(canAdvanceStep("broker", baseFacts({ connected: true }))).toBe(true);
  });
});
