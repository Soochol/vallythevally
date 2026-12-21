import type { Broker } from "../api/generated/contract/Broker";
import { BROKER_NAMES, type BrokerName } from "./brokerNames";
import { KIWOOM_PORTAL_STEPS, KIWOOM_PORTAL_URL } from "./kiwoomPortal";

export interface BrokerGuide extends BrokerName {
  readonly portalUrl: string;
  readonly keyIssue: string;
  readonly keyIssueShort: string;
  readonly ipRegistrationPath: string;
  readonly ipSteps: readonly string[];
  readonly accountNote: string;
  readonly placementNote: string;
}

export const BROKER_GUIDE: Record<Broker, BrokerGuide> = {
  kiwoom: {
    ...BROKER_NAMES.kiwoom,
    portalUrl: KIWOOM_PORTAL_URL,
    keyIssue: "앱키와 시크릿은 키움 REST API 포털의 계좌 App Key 관리에서 계좌를 등록한 뒤 받습니다.",
    keyIssueShort: "계좌 App Key 관리 탭에서 계좌를 등록하고 키를 받습니다",
    ipRegistrationPath: "계좌 App Key 관리 탭 > IP 등록현황",
    ipSteps: KIWOOM_PORTAL_STEPS,
    accountNote: "키움은 계좌 하나에 앱키 하나입니다. 실시간 종목 자리는 계좌마다 198개이고, 자리를 늘리려면 키움 계좌를 더 만들고 그 계좌의 키를 등록하세요.",
    placementNote: "이 브라우저에서 키움에 직접 연결해 시세를 받고 주문합니다.",
  },
  kis: {
    ...BROKER_NAMES.kis,
    portalUrl: "https://apiportal.koreainvestment.com",
    keyIssue: "앱키와 시크릿은 KIS Developers 포털의 서비스 신청에서 받습니다. 계좌번호(8-2자리)와 HTS ID도 함께 확인해 두세요.",
    keyIssueShort: "서비스 신청에서 키를 받습니다. 계좌번호와 HTS ID도 확인합니다",
    ipRegistrationPath: "앱키 발급 화면 > 허용 IP",
    ipSteps: [
      "KIS Developers 포털에 로그인합니다.",
      "앱키 발급 화면에서 허용 IP(IP 제한) 항목을 엽니다.",
      "위에서 확인한 IP를 추가하고 저장합니다.",
      "이 화면으로 돌아와 확인 칸을 체크합니다.",
    ],
    accountNote: "한국투자 키도 계좌마다 따로 등록합니다. 계좌번호(8-2자리)를 함께 넣어야 계좌 목록에 나옵니다.",
    placementNote: "웹에서는 시세와 조회만 쓸 수 있고, 이 계좌는 데스크톱 앱에서 주문할 수 있습니다.",
  },
  toss: {
    ...BROKER_NAMES.toss,
    portalUrl: "https://tossinvest.com",
    keyIssue: "Client ID(앱키)와 Client Secret(시크릿)은 토스증권 Open API 포털에서 받습니다. 계좌는 연결 뒤 자동으로 불러옵니다.",
    keyIssueShort: "토스증권 Open API에서 앱키와 시크릿을 받습니다",
    ipRegistrationPath: "설정 > Open API > 허용 IP 관리",
    ipSteps: [
      "토스증권 Open API 포털에 로그인합니다.",
      "설정 > Open API > 허용 IP 관리 항목을 엽니다.",
      "위에서 확인한 IP를 추가하고 저장합니다.",
      "이 화면으로 돌아와 확인 칸을 체크합니다.",
    ],
    accountNote: "토스증권은 연결당 실시간 99건까지 받을 수 있고, 관심종목은 75종목까지 담을 수 있습니다.",
    placementNote: "웹에서는 시세와 조회를 키 없는 사용자와 같게 받으며, 이 계좌는 데스크톱 앱에서 주문하고 종목 실시간을 직접 받습니다.",
  },
};
