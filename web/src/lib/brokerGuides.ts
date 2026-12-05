import type { Broker } from "../api/generated/contract/Broker";
import { KIWOOM_PORTAL_STEPS, KIWOOM_PORTAL_URL } from "./kiwoomPortal";

export interface BrokerGuide {
  readonly name: string;
  readonly shortName: string;
  readonly keyLabelPrefix: string;
  readonly portalUrl: string;
  readonly keyIssue: string;
  readonly ipSteps: readonly string[];
}

export const BROKER_GUIDE: Record<Broker, BrokerGuide> = {
  kiwoom: {
    name: "키움증권",
    shortName: "키움",
    keyLabelPrefix: "키움",
    portalUrl: KIWOOM_PORTAL_URL,
    keyIssue: "앱키와 시크릿은 키움 Open API 포털의 앱 관리에서 받습니다.",
    ipSteps: KIWOOM_PORTAL_STEPS,
  },
  kis: {
    name: "한국투자증권",
    shortName: "한국투자",
    keyLabelPrefix: "한투",
    portalUrl: "https://apiportal.koreainvestment.com",
    keyIssue: "앱키와 시크릿은 KIS Developers 포털의 서비스 신청에서 받습니다. 계좌번호(8-2자리)와 HTS ID도 함께 확인해 두세요.",
    ipSteps: [
      "KIS Developers 포털에 로그인합니다.",
      "앱키 발급 화면에서 허용 IP(IP 제한) 항목을 엽니다.",
      "위에서 확인한 IP를 추가하고 저장합니다.",
      "이 화면으로 돌아와 확인 칸을 체크합니다.",
    ],
  },
};
