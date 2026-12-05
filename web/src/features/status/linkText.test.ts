import { expect, test } from "vitest";
import type { KiwoomLinkProblem } from "../../api/generated/KiwoomLinkProblem";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { linkUserText } from "./linkText";

const PROBLEMS: KiwoomLinkProblem[] = ["authBlocked8050", "keyNeedsCheck", "issueIntervalWait", "authUncertain", "network", "tokenFileUnusable", "pathStopped", "keyFileUnusable", "upstreamNotAnswering"];
const STATES: KiwoomLinkStatus["state"][] = ["noKey", "disconnected", "connecting", "connected", "failed"];
const FORBIDDEN = /키움|한투|ka\d{5}|\[?\d{4}\]?|점검|장애/;

test("연결 상태 문구는 서버 문장 없이 상태와 사유로만 만들고 증권사 이름·코드·점검·장애가 없다", () => {
  for (const state of STATES) {
    for (const problem of [...PROBLEMS, null]) {
      const text = linkUserText({ state, problem });
      expect(text, `${state}/${problem}`).not.toBeNull();
      expect(text).not.toMatch(FORBIDDEN);
    }
  }
  expect(linkUserText(null)).toBeNull();
  expect(linkUserText({ state: "failed", problem: "authBlocked8050" })).toBe("등록되지 않은 위치에서 접속해 막혔습니다. 시스템 설정에서 접속 IP를 확인하세요");
  expect(linkUserText({ state: "failed", problem: "upstreamNotAnswering" })).toBe("증권사 서버가 지금 응답하지 않습니다. 자동으로 다시 연결합니다");
});
