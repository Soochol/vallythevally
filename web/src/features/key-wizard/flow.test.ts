import { describe, expect, test } from "vitest";
import {
  canAdvanceStep,
  isSkippableStep,
  nextWizardStep,
  parseBrokerRefusal,
  parseWizardProgress,
  prevWizardStep,
  refusalFromLocalProblem,
  refusalFromVaultFailure,
  resumeStep,
  resumeStepNumber,
  stepMark,
  stepsFor,
  type WizardFacts,
} from "./flow";

const baseFacts = (patch: Partial<WizardFacts> = {}): WizardFacts => ({
  ipConfirmed: false,
  keysStored: false,
  storageChosen: null,
  connected: false,
  lastFailure: null,
  ...patch,
});

describe("마법사 단계 구성", () => {
  test("공개는 4단계, 로컬은 3단계이며 셋업 고르기가 필요할 때만 로컬 끝에 끼운다", () => {
    expect(stepsFor("public").map((s) => s.id)).toEqual(["prepare", "keys", "storage", "connect"]);
    expect(stepsFor("local").map((s) => s.id)).toEqual(["prepare", "keys", "connect"]);
    expect(stepsFor("local", true).map((s) => s.id)).toEqual(["prepare", "keys", "connect", "setup"]);
  });

  test("앞뒤 이동과 건너뛰기 가능 여부가 단계 경계를 지킨다", () => {
    const pub = stepsFor("public");
    expect(prevWizardStep(pub, "prepare")).toBe("prepare");
    expect(prevWizardStep(pub, "storage")).toBe("keys");
    expect(nextWizardStep(pub, "prepare")).toBe("keys");
    expect(nextWizardStep(pub, "connect")).toBe("connect");
    expect(isSkippableStep("prepare")).toBe(true);
    expect(isSkippableStep("storage")).toBe(true);
    expect(isSkippableStep("setup")).toBe(false);
  });
});

describe("이탈 복구와 단계 표시", () => {
  test("공개 모드 재개 단계를 사실에서 계산한다", () => {
    expect(resumeStep("public", baseFacts())).toBe("prepare");
    expect(resumeStep("public", baseFacts({ ipConfirmed: true }))).toBe("keys");
    expect(resumeStep("public", baseFacts({ ipConfirmed: true, keysStored: true }))).toBe("storage");
    expect(resumeStep("public", baseFacts({ ipConfirmed: true, keysStored: true, storageChosen: "local" }))).toBe("connect");
    expect(resumeStep("public", baseFacts({ keysStored: true, lastFailure: "ip_not_registered" }))).toBe("connect");
    expect(resumeStep("public", baseFacts({ connected: true }))).toBe("connect");
    expect(resumeStepNumber("public", baseFacts({ ipConfirmed: true, keysStored: true }))).toBe(3);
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
  test("게이트웨이 와이어 거절 문자열은 정의된 셋만 통과한다", () => {
    expect(parseBrokerRefusal("ip_not_registered")).toBe("ip_not_registered");
    expect(parseBrokerRefusal("key_rejected")).toBe("key_rejected");
    expect(parseBrokerRefusal("broker_down")).toBe("broker_down");
    expect(parseBrokerRefusal("auth_blocked")).toBeNull();
    expect(parseBrokerRefusal(null)).toBeNull();
    expect(parseBrokerRefusal(8050)).toBeNull();
  });

  test("로컬 문제 코드를 원인별 복구 코드로 옮긴다", () => {
    expect(refusalFromLocalProblem("authBlocked8050")).toBe("ip_not_registered");
    expect(refusalFromLocalProblem("keyNeedsCheck")).toBe("key_rejected");
    expect(refusalFromLocalProblem("network")).toBe("broker_unavailable");
    expect(refusalFromLocalProblem("issueIntervalWait")).toBe("broker_unavailable");
    expect(refusalFromLocalProblem("authUncertain")).toBe("broker_unavailable");
    expect(refusalFromLocalProblem("network", "OPSP8996 오류", "kis")).toBe("key_in_use");
    expect(refusalFromLocalProblem("pathStopped")).toBe("unknown");
    expect(refusalFromLocalProblem(null)).toBe("unknown");
  });

  test("금고 실패 코드를 원인별 복구 코드로 옮긴다", () => {
    expect(refusalFromVaultFailure("ip_not_registered")).toBe("ip_not_registered");
    expect(refusalFromVaultFailure("key_rejected")).toBe("key_rejected");
    expect(refusalFromVaultFailure("broker_unavailable")).toBe("broker_unavailable");
    expect(refusalFromVaultFailure("gateway_unreachable")).toBe("broker_unavailable");
    expect(refusalFromVaultFailure("key_in_use")).toBe("key_in_use");
    expect(refusalFromVaultFailure("busy")).toBe("busy");
    expect(refusalFromVaultFailure("cell_full")).toBe("cell_full");
    expect(refusalFromVaultFailure("not_signed_in")).toBe("signed_out");
    expect(refusalFromVaultFailure("account_mismatch")).toBe("signed_out");
    expect(refusalFromVaultFailure("ticket")).toBe("signed_out");
    expect(refusalFromVaultFailure("rejected")).toBe("unknown");
  });

  test("진행 저장 파서는 IP 확인 시각과 보관 선택만 읽고 깨진 값은 비운다", () => {
    expect(parseWizardProgress(JSON.stringify({ ipConfirmedAt: 1700000000, storageChosen: "sync", secret: "ignored" }))).toEqual({
      ipConfirmedAt: 1700000000,
      storageChosen: "sync",
    });
    expect(parseWizardProgress(JSON.stringify({ ipConfirmedAt: "bad", storageChosen: "other" }))).toEqual({
      ipConfirmedAt: null,
      storageChosen: null,
    });
    expect(parseWizardProgress("{invalid")).toEqual({ ipConfirmedAt: null, storageChosen: null });
    expect(parseWizardProgress(null)).toEqual({ ipConfirmedAt: null, storageChosen: null });
  });
});
