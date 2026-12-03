import { describe, expect, test } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { canAdvance, firstStep, isSkippable, nextStep, previousStep, stepMark, wizardSteps } from "./wizardSteps";

const link = (patch: Partial<KiwoomLinkStatus>): KiwoomLinkStatus => ({ state: "noKey", keySource: "none", registeredIp: null, problem: null, message: "", ...patch }) as KiwoomLinkStatus;
const facts = (patch: Partial<KiwoomLinkStatus>, portalIpConfirmed = false, needsSetupChoice = false) => ({ link: link(patch), portalIpConfirmed, needsSetupChoice });
const ids = (withChoice: boolean) => wizardSteps(withChoice).map((s) => s.id);

describe("로컬 마법사 단계 진행 규칙", () => {
  test("단계는 준비·IP 등록, 키 입력, 연결 테스트 셋이고 셋업 고르기가 필요할 때만 끝에 끼운다", () => {
    expect(ids(false)).toEqual(["prepare", "keys", "connect"]);
    expect(ids(true)).toEqual(["prepare", "keys", "connect", "setup"]);
    expect(wizardSteps(false).map((s) => s.label)).toEqual(["준비·IP 등록", "키 입력", "연결 테스트"]);
  });

  test("첫 단계는 현재 사실에서 계산해 이탈 복구한다", () => {
    expect(firstStep(link({ state: "noKey", keySource: "none" }), false)).toBe("prepare");
    expect(firstStep(link({ state: "noKey", keySource: "none" }), false, true)).toBe("keys");
    expect(firstStep(link({ state: "noKey", keySource: "none", registeredIp: { ip: "203.0.113.7", at: 1 } }), false)).toBe("keys");
    expect(firstStep(link({ state: "disconnected", keySource: "env" }), false)).toBe("connect");
    expect(firstStep(link({ state: "disconnected", keySource: "file" }), false)).toBe("connect");
    expect(firstStep(link({ state: "failed", keySource: "file", problem: "authBlocked8050" }), false)).toBe("connect");
    expect(firstStep(link({ state: "connected", keySource: "file" }), false)).toBe("connect");
    expect(firstStep(link({ state: "connected", keySource: "file" }), true)).toBe("setup");
  });

  test("각 단계의 다음 버튼 활성 조건을 판정한다", () => {
    expect(canAdvance("prepare", facts({ keySource: "none" }, false))).toBe(false);
    expect(canAdvance("prepare", facts({ keySource: "none" }, true))).toBe(true);
    expect(canAdvance("keys", facts({ keySource: "none" }))).toBe(false);
    expect(canAdvance("keys", facts({ state: "disconnected", keySource: "file" }))).toBe(true);
    expect(canAdvance("connect", facts({ state: "disconnected", keySource: "file" }))).toBe(false);
    expect(canAdvance("connect", facts({ state: "connected", keySource: "file" }))).toBe(true);
    expect(canAdvance("setup", facts({ state: "connected" }, true, true))).toBe(false);
    expect(canAdvance("setup", facts({ state: "connected" }, true, false))).toBe(true);
  });

  test("건너뛰기와 앞뒤 이동이 경계를 지킨다", () => {
    expect((["prepare", "keys", "connect", "setup"] as const).map(isSkippable)).toEqual([true, true, true, false]);
    expect(previousStep("prepare")).toBe("prepare");
    expect(previousStep("keys")).toBe("prepare");
    expect(previousStep("connect")).toBe("keys");
    expect(previousStep("setup", true)).toBe("connect");
    expect(nextStep("prepare", false)).toBe("keys");
    expect(nextStep("keys", false)).toBe("connect");
    expect(nextStep("connect", true)).toBe("setup");
    expect(nextStep("setup", true)).toBe("setup");
  });

  test("건너뛴 앞 단계는 나중에, 끝낸 앞 단계는 끝으로 표시한다", () => {
    const steps = wizardSteps(false);
    const skipped = facts({ state: "noKey", keySource: "none" });
    expect(stepMark(steps, "prepare", "connect", skipped)).toBe("later");
    expect(stepMark(steps, "keys", "connect", skipped)).toBe("later");
    expect(stepMark(steps, "connect", "connect", skipped)).toBe("current");
    expect(stepMark(steps, "keys", "prepare", skipped)).toBe("upcoming");
    expect(stepMark(steps, "keys", "connect", facts({ keySource: "env", state: "connected" }))).toBe("done");
    expect(stepMark(steps, "prepare", "connect", facts({ keySource: "file", state: "connected" }))).toBe("done");
    expect(stepMark(steps, "prepare", "connect", facts({ keySource: "file", state: "disconnected" }))).toBe("later");
    expect(stepMark(steps, "prepare", "connect", facts({ keySource: "file", state: "disconnected" }, true))).toBe("done");
  });
});
