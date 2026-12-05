import { expect, test } from "vitest";
import { ApiRequestError } from "../../api/http";
import { cellErrorView, keptBarsView, olderErrorView } from "./cellError";
import { UPSTREAM_MAINTENANCE } from "../status/upstreamOutage";

const maintenance = (retryAt: number | null) => new ApiRequestError("kiwoom_unavailable", "서버 문장", { reason: UPSTREAM_MAINTENANCE as string as ApiRequestError["reason"], retryAt });
const NOW = 1_000_000;

test("unknown_symbol은 정해진 문장과 종목 검색 버튼", () => {
  expect(cellErrorView(new ApiRequestError("unknown_symbol", "서버 문장"), "005930")).toEqual({
    title: "종목 005930을 찾을 수 없습니다",
    detail: "상장 폐지되었거나 코드가 바뀌었을 수 있습니다.",
    actions: ["search"],
  });
});

test("kiwoom_unavailable은 서버 문장과 다시 시도 버튼", () => {
  expect(cellErrorView(new ApiRequestError("kiwoom_unavailable", "키움 조회가 응답하지 않습니다."), "005930")).toEqual({
    title: "차트를 불러오지 못했습니다",
    detail: "키움 조회가 응답하지 않습니다.",
    actions: ["retry"],
  });
});

test("서버에 닿지 못해도 다시 시도할 수 있다", () => {
  expect(cellErrorView(new ApiRequestError("network", "서버에 연결하지 못했습니다"), "005930").actions).toEqual(["retry"]);
});

test("사람이 고쳐야 하는 실패는 다시 시도 대신 시스템 설정 열기 버튼을 준다", () => {
  const stopped = new ApiRequestError("kiwoom_auth_failed", "키움 인증 실패", { reason: "auth_blocked", manualActionRequired: true });
  expect(cellErrorView(stopped, "005930")).toEqual({ title: "조회가 멈췄습니다", detail: "키움 인증 실패", actions: ["systemSettings"] });
  const path = new ApiRequestError("internal", "응답 형식이 다릅니다", { reason: "protocol", manualActionRequired: true });
  expect(cellErrorView(path, "005930").actions).toEqual(["systemSettings"]);
});

test("과거 페이지 실패는 서버 문장을 붙이고, 사람이 고쳐야 할 때만 다시 시도를 두지 않는다", () => {
  expect(olderErrorView(new ApiRequestError("kiwoom_unavailable", "키움 조회에 실패했습니다. 잠시 뒤 다시 시도하세요"), "005930")).toEqual({
    text: "과거 봉을 받지 못했습니다. 키움 조회에 실패했습니다. 잠시 뒤 다시 시도하세요",
    retry: true,
  });
  expect(olderErrorView(new ApiRequestError("kiwoom_auth_failed", "키움 인증에 실패했습니다. 운영자가 설정을 확인해야 합니다", { manualActionRequired: true }), "005930")).toEqual({
    text: "과거 봉을 받지 못했습니다. 키움 인증에 실패했습니다. 운영자가 설정을 확인해야 합니다",
    retry: false,
  });
});

test("점검 응답은 점검 문구와 기다릴 시간을 보이고 다시 시도 버튼을 둔다", () => {
  expect(cellErrorView(maintenance(NOW + 45), "005930", NOW)).toEqual({ title: "키움이 점검 중인 것으로 보입니다", detail: "45초 뒤 다시 시도할 수 있습니다", actions: ["retry"] });
});

test("공용 조회 한도는 몰렸다는 문구로, 서버에 닿지 못한 실패는 연결 문구로 보인다", () => {
  const limited = new ApiRequestError("kiwoom_unavailable", "서버 문장", { reason: "rate_limited", retryAt: NOW + 3 });
  expect(cellErrorView(limited, "005930", NOW)).toEqual({ title: "공용 조회가 몰렸습니다", detail: "3초 뒤 다시 시도하세요", actions: ["retry"] });
  expect(cellErrorView(new ApiRequestError("network", "서버에 연결하지 못했습니다"), "005930", NOW).title).toBe("서버에 연결하지 못했습니다");
});

test("봉을 유지한 칸의 줄은 점검 원인과 다시 시도를 준다", () => {
  expect(keptBarsView(maintenance(null), "005930", NOW)).toEqual({ text: "키움 점검·장애로 새로 받지 못했습니다. 보던 봉을 그대로 보여 드립니다. 실시간이 아닙니다.", retry: true });
  const stopped = new ApiRequestError("kiwoom_auth_failed", "키움 인증 실패", { reason: "auth_blocked", manualActionRequired: true });
  expect(keptBarsView(stopped, "005930", NOW).retry).toBe(false);
});
