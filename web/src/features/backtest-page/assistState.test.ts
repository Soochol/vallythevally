import { describe, expect, it } from "vitest";
import type { AssistRefusal } from "../../api/generated/AssistRefusal";
import type { AssistUsage } from "../../api/generated/AssistUsage";
import type { ScriptAssistStatus } from "../../api/generated/ScriptAssistStatus";
import { ApiRequestError } from "../../api/http";
import { availabilityFromError, availabilityFromRefusal, availabilityFromStatus, changeSummary, copyFor, secondsLeft } from "./assistState";

const usage = (calls: number): AssistUsage => ({
  spent: { dayCalls: calls, monthCalls: calls, dayTokens: 0, monthTokens: 0 },
  limits: { dayCalls: 30, monthCalls: 300, dayTokens: 300_000, monthTokens: 3_000_000 },
});

const status = (patch: Partial<ScriptAssistStatus>): ScriptAssistStatus => ({
  availability: "ready",
  usage: usage(3),
  dayResetAt: "2026-12-02T00:00:00+09:00",
  monthResetAt: "2027-01-01T00:00:00+09:00",
  retryAt: null,
  ...patch,
});

const refusal = (patch: Partial<AssistRefusal>): AssistRefusal => ({ code: "ai_quota_exceeded", message: "m", retryAt: "2026-12-02T00:00:00+09:00", scope: "dayCalls", usage: null, ...patch });

describe("assist availability", () => {
  it("shows the remaining calls and the retry cost when ready", () => {
    const copy = copyFor(availabilityFromStatus(status({})));
    expect(copy.chip).toBe("AI 보조 · 오늘 27/30회 남음");
    expect(copy.note).toContain("이번 달 297/300회 남음");
    expect(copy.note).toContain("다시 묻는 데 1회 더");
  });

  it("dims the chip when the key is not set and never mentions a missing route", () => {
    const copy = copyFor(availabilityFromStatus(status({ availability: "disabled", usage: null })));
    expect(copy.chip).toBe("AI 보조 꺼짐");
    expect(copy.tone).toBe("off");
    expect(`${copy.chip}${copy.note}`).not.toMatch(/없는 길|404/);
  });

  it("tells the user that a spent global budget did not reduce their own usage", () => {
    const copy = copyFor(availabilityFromStatus(status({ availability: "budgetExhausted", retryAt: "2026-12-02T00:00:00+09:00" })));
    expect(copy.note).toContain("내 사용량은 줄지 않았습니다");
    expect(copy.tone).toBe("danger");
  });

  it("maps load failures without echoing server text", () => {
    expect(availabilityFromError(new ApiRequestError("signed_out", "로그인이 필요합니다"))).toEqual({ kind: "signedOut" });
    const failed = availabilityFromError(new ApiRequestError("not_found", "없는 길입니다"));
    expect(failed).toEqual({ kind: "error", message: "AI 보조를 불러오지 못했습니다" });
    expect(copyFor(failed).note).not.toContain("없는 길");
    expect(copyFor({ kind: "signedOut" }).note).toBe("로그인하면 AI 보조를 쓸 수 있습니다");
  });

  it("maps blocked status and ai_blocked refusals with optional retry time", () => {
    const waiting = copyFor(availabilityFromStatus(status({ availability: "blocked", retryAt: "2026-12-02T09:00:00+09:00" })));
    expect(waiting.chip).toBe("AI 보조 꺼짐");
    expect(waiting.note).toContain("부터 AI 보조를 쓸 수 있습니다");
    const blocked = copyFor(availabilityFromStatus(status({ availability: "blocked", usage: null, retryAt: null })));
    expect(blocked.note).toBe("이 계정은 AI 보조를 쓸 수 없습니다");
    expect(availabilityFromRefusal(refusal({ code: "ai_blocked", scope: null, retryAt: null }))).toEqual({ kind: "blocked", retryAt: null });
  });

  it("turns refusals into availability only when they change what the panel offers", () => {
    expect(availabilityFromRefusal(refusal({}))).toMatchObject({ kind: "quota", scope: "dayCalls" });
    expect(availabilityFromRefusal(refusal({ code: "ai_budget_exhausted", scope: null }))).toMatchObject({ kind: "budget" });
    expect(availabilityFromRefusal(refusal({ code: "ai_busy", scope: null, retryAt: null }))).toEqual({ kind: "paused", retryAt: null });
    expect(availabilityFromRefusal(refusal({ code: "ai_disabled", scope: null, retryAt: null }))).toEqual({ kind: "disabled" });
    expect(availabilityFromRefusal(refusal({ code: "ai_in_flight", scope: null, retryAt: null }))).toBeNull();
    expect(availabilityFromRefusal(refusal({ code: "ai_too_soon", scope: null }))).toBeNull();
  });

  it("counts down to the retry time and never below zero", () => {
    const at = "2026-12-01T10:00:30+09:00";
    const start = new Date("2026-12-01T10:00:00+09:00").getTime();
    expect(secondsLeft(at, start)).toBe(30);
    expect(secondsLeft(at, start + 31_000)).toBe(0);
    expect(secondsLeft(null, start)).toBe(0);
  });

  it("summarizes a preview by added and removed lines", () => {
    expect(changeSummary([{ kind: "same", text: "a" }, { kind: "del", text: "b" }, { kind: "add", text: "c" }, { kind: "add", text: "d" }])).toBe("2줄 추가 · 1줄 삭제");
  });
});
