import { expect, test } from "vitest";
import { ApiRequestError } from "../../api/http";
import { RANKING_FAILED_TEXT, rankingFailureDetail } from "./useRankingFeed";

const NOW = 1_800_000_000;
const SERVER_TEXT = "키움이 점검 중이거나 응답하지 못하는 것으로 보입니다(ka10032 HTTP 503)";
const FORBIDDEN = /키움|한투|ka\d{5}|HTTP|점검|장애/;

test("순위 실패 문구에는 서버 문장이 붙지 않고 원인별 중립 문구를 쓴다", () => {
  const errors = [
    new ApiRequestError("kiwoom_unavailable", SERVER_TEXT, { reason: "upstream_maintenance", retryAt: NOW + 30 }),
    new ApiRequestError("kiwoom_unavailable", SERVER_TEXT, { reason: "rate_limited" }),
    new ApiRequestError("kiwoom_unavailable", SERVER_TEXT, { reason: "kiwoom_timeout" }),
    new ApiRequestError("kiwoom_unavailable", SERVER_TEXT, { reason: "not_connected" }),
    new ApiRequestError("kiwoom_unavailable", SERVER_TEXT),
    new ApiRequestError("network", SERVER_TEXT),
    new ApiRequestError("kiwoom_auth_failed", SERVER_TEXT, { manualActionRequired: true }),
    new Error(SERVER_TEXT),
  ];
  for (const error of errors) {
    expect(rankingFailureDetail(error, NOW)).not.toMatch(FORBIDDEN);
    expect(`${RANKING_FAILED_TEXT}. ${rankingFailureDetail(error, NOW)}`).not.toMatch(FORBIDDEN);
  }
  expect(rankingFailureDetail(errors[0], NOW)).toBe("30초 뒤 다시 시도하세요");
  expect(rankingFailureDetail(errors[6], NOW)).toBe("시스템 설정에서 연결 상태를 확인하세요");
});
