import type { KiwoomLinkProblem } from "../../api/generated/KiwoomLinkProblem";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";

const PROBLEM_TEXT: Record<KiwoomLinkProblem, string> = {
  authBlocked8050: "등록되지 않은 위치에서 접속해 막혔습니다. 시스템 설정에서 접속 IP를 확인하세요",
  keyNeedsCheck: "키를 다시 확인해야 합니다. 시스템 설정에서 앱키와 시크릿을 확인하세요",
  issueIntervalWait: "인증을 다시 받을 수 있을 때까지 기다려야 합니다. 잠시 뒤 시스템 설정에서 확인하세요",
  authUncertain: "인증 결과를 확인하지 못했습니다. 시스템 설정에서 연결 상태를 확인하세요",
  network: "네트워크를 확인한 뒤 다시 시도하세요",
  upstreamNotAnswering: "증권사 서버가 지금 응답하지 않습니다. 자동으로 다시 연결합니다",
  tokenFileUnusable: "저장된 인증 정보를 읽지 못했습니다. 시스템 설정에서 다시 연결하세요",
  pathStopped: "실시간 연결이 멈췄습니다. 서버를 다시 켠 뒤 화면을 새로 고치세요",
  keyFileUnusable: "저장된 키 파일을 읽지 못했습니다. 시스템 설정에서 파일 위치와 권한을 확인하세요",
};

const STATE_TEXT: Record<Exclude<KiwoomLinkStatus["state"], "failed">, string> = {
  noKey: "시세 키를 등록하면 시세가 보입니다",
  disconnected: "시세에 연결하지 않았습니다",
  connecting: "시세에 연결하는 중입니다",
  connected: "시세에 연결되어 있습니다",
};

export const LINK_FAILED_TEXT = "시세에 연결하지 못했습니다. 시스템 설정에서 연결 상태를 확인하세요";

export function linkUserText(link: Pick<KiwoomLinkStatus, "state" | "problem"> | null | undefined): string | null {
  if (!link) return null;
  if (link.state !== "failed") return STATE_TEXT[link.state];
  return link.problem === null ? LINK_FAILED_TEXT : PROBLEM_TEXT[link.problem];
}
