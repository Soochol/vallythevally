import { describe, expect, test } from "vitest";
import { ApiRequestError } from "../../api/http";
import { deleteFailureText, formatSignedInAt } from "./accountMenu";

describe("계정 메뉴", () => {
  test("시각은 한국 시각 YYYY-MM-DD HH:MM으로 적는다", () => {
    expect(formatSignedInAt(1_762_650_000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  test("계정 삭제 실패는 429 한도 초과일 때 중립 재시도 문구를 돌려준다", () => {
    expect(deleteFailureText(new ApiRequestError("internal", "서버 문구", { reason: "rate_limited", serverCode: "rate_limited" }))).toBe(
      "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.",
    );
    expect(deleteFailureText(null)).toContain("계정을 지우지 못했습니다");
  });
});
