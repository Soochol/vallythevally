import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../../api/http";
import { failureText } from "./failureText";

afterEach(() => vi.useRealTimers());

describe("failureText", () => {
  test("한도·대기열 거절은 서버 문장 뒤에 남은 초를 붙인다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const limited = new ApiRequestError("kiwoom_unavailable", "백테스트 실행이 너무 잦습니다. 잠시 뒤 다시 실행하세요", { reason: "rate_limited", retryAt: 1_800_000_007 });
    expect(failureText(limited, "대체")).toBe("백테스트 실행이 너무 잦습니다. 잠시 뒤 다시 실행하세요 (7초 뒤 가능)");
    vi.setSystemTime(1_800_000_020_000);
    expect(failureText(limited, "대체")).toContain("(1초 뒤 가능)");
  });

  test("다시 시도 시각이 없으면 서버 문장만, 서버 오류가 아니면 대체 문장을 쓴다", () => {
    expect(failureText(new ApiRequestError("conflict", "새 실행이 들어와 멈췄습니다"), "대체")).toBe("새 실행이 들어와 멈췄습니다");
    expect(failureText(new Error("x"), "대체")).toBe("대체");
  });
});
