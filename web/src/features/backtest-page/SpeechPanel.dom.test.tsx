// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../../api/http";
import * as scriptAssistApi from "../../api/scriptAssist";
import { SpeechPanel } from "./SpeechPanel";

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SpeechPanel 429 retry", () => {
  test("retries fetchAssistStatus on 429, shows error note after 3 consecutive 429s, and aborts on unmount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let calls = 0;
    vi.spyOn(scriptAssistApi, "fetchAssistStatus").mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw limited();
      return { availability: "disabled", usage: null, dayResetAt: "2026-12-19T00:00:00Z", monthResetAt: "2027-01-01T00:00:00Z", retryAt: null };
    });

    const first = render(<SpeechPanel source="" canUndo={false} onApply={() => {}} onUndo={() => {}} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("AI 보조 확인 중")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(calls).toBe(2);
    expect(screen.queryByText("AI 보조를 불러오지 못했습니다")).toBeNull();
    first.unmount();

    let failCalls = 0;
    vi.spyOn(scriptAssistApi, "fetchAssistStatus").mockImplementation(async () => {
      failCalls += 1;
      throw limited();
    });
    const second = render(<SpeechPanel source="" canUndo={false} onApply={() => {}} onUndo={() => {}} />);
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
    }
    expect(failCalls).toBe(3);
    expect(screen.getByText("AI 보조를 불러오지 못했습니다")).toBeTruthy();
    second.unmount();

    let abortCalls = 0;
    vi.spyOn(scriptAssistApi, "fetchAssistStatus").mockImplementation(async () => {
      abortCalls += 1;
      throw limited();
    });
    const third = render(<SpeechPanel source="" canUndo={false} onApply={() => {}} onUndo={() => {}} />);
    await act(async () => {
      await Promise.resolve();
    });
    third.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(abortCalls).toBe(1);
  });
});
