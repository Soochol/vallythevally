import { describe, expect, it } from "vitest";
import {
  extractRequestId,
  opsRequestStatusBadge,
  REQUEST_KINDS,
  requestKindLabel,
  requestKindPlaceholder,
  userRequestStatusBadge,
} from "./requestView";

describe("요청사항 표시 모델", () => {
  it("종류 목록과 이름·안내 문구가 일치한다", () => {
    expect(REQUEST_KINDS.map((item) => item.id)).toEqual(["feature", "bug", "other"]);
    expect(requestKindLabel("feature")).toBe("기능 요청");
    expect(requestKindLabel("bug")).toBe("오류");
    expect(requestKindLabel("other")).toBe("기타");
    for (const item of REQUEST_KINDS) {
      expect(requestKindPlaceholder(item.id)).toBe(item.placeholder);
    }
  });

  it("사용자와 운영자의 상태 배지가 구분된다", () => {
    expect(userRequestStatusBadge("waiting")).toEqual({ label: "답변 대기", tone: "neutral" });
    expect(userRequestStatusBadge("answered")).toEqual({ label: "답변 옴", tone: "success" });
    expect(userRequestStatusBadge("done")).toEqual({ label: "완료", tone: "neutral" });

    expect(opsRequestStatusBadge("waiting")).toEqual({ label: "답변 필요", tone: "warning" });
    expect(opsRequestStatusBadge("answered")).toEqual({ label: "답변함", tone: "neutral" });
    expect(opsRequestStatusBadge("done")).toEqual({ label: "완료", tone: "neutral" });
  });

  it("주소 경로에서 요청 ID를 추출한다", () => {
    expect(extractRequestId("/requests")).toBeNull();
    expect(extractRequestId("/requests/")).toBeNull();
    expect(extractRequestId("/requests/req-42")).toBe("req-42");
    expect(extractRequestId("/requests/req%2042/")).toBe("req 42");
    expect(extractRequestId("/requests/other", "param-9")).toBe("param-9");
  });
});
