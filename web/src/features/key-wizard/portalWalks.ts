import type { Broker } from "../../api/generated/contract/Broker";

export interface PortalButton {
  readonly text: string;
  readonly look: "button" | "tab" | "menu";
  readonly row?: string;
}

export type PortalSpot = "page_bottom" | "app_key_row" | "app_secret_row";

interface PortalActionText {
  readonly stage: string;
  readonly instruction: string;
  readonly note?: string;
  readonly warning?: string;
}

export interface PressAction extends PortalActionText {
  readonly kind: "press";
  readonly buttons: readonly PortalButton[];
  readonly spot?: PortalSpot;
}

export interface CompareIpAction extends PortalActionText {
  readonly kind: "compare_ip";
  readonly tableName: string;
}

export type PortalAction = PressAction | CompareIpAction;

const ONE_TIME_DOWNLOAD = "한 번만 내려받을 수 있습니다. 받은 파일을 지우지 마세요.";

const KIWOOM_WALK: readonly PortalAction[] = [
  {
    kind: "press",
    stage: "로그인",
    buttons: [{ text: "간편인증", look: "tab" }, { text: "ID", look: "tab" }],
    instruction: "영웅문S# 앱으로 QR을 찍거나 ID로 로그인합니다.",
    note: "이미 로그인했으면 다음으로 넘어가세요.",
  },
  {
    kind: "press",
    stage: "사용 신청",
    buttons: [{ text: "API 사용신청", look: "menu" }],
    instruction: "화면 오른쪽 위의 API 사용신청을 누릅니다.",
  },
  {
    kind: "press",
    stage: "사용 신청",
    buttons: [{ text: "신청", look: "button" }],
    instruction: "API 신청/해지 탭에서 약관에 동의하고 신청을 누릅니다.",
    note: "이미 신청한 계정이면 다음으로 넘어가세요.",
  },
  {
    kind: "press",
    stage: "계좌 등록",
    buttons: [{ text: "계좌 App Key 관리", look: "tab" }],
    instruction: "가운데 탭 계좌 App Key 관리를 누릅니다.",
    warning: "실전 계좌의 키는 이 탭에서 받습니다. 옆의 모의투자 탭과 헷갈리지 마세요.",
  },
  {
    kind: "press",
    stage: "계좌 등록",
    buttons: [{ text: "계좌 등록하기", look: "button" }],
    spot: "page_bottom",
    instruction: "맨 아래로 내려 계좌 등록하기를 누르고 쓸 계좌를 등록합니다.",
  },
  {
    kind: "compare_ip",
    stage: "IP 확인",
    tableName: "IP 등록현황",
    instruction: "위쪽 IP 등록현황에 이 IP가 있으면 다음으로 넘어갑니다.",
    note: "계좌를 등록한 PC의 IP는 저절로 들어갑니다. 없으면 IP 주소등록 칸에 붙여 넣고 추가를 누르세요.",
  },
  {
    kind: "press",
    stage: "키 받기",
    buttons: [{ text: "다운로드", look: "button", row: "App Key" }],
    spot: "app_key_row",
    instruction: "표 오른쪽 끝, App Key 줄의 다운로드를 누릅니다.",
    note: "버튼이 흐리면 이미 받은 계좌입니다. 그때 받은 키를 쓰세요.",
    warning: ONE_TIME_DOWNLOAD,
  },
  {
    kind: "press",
    stage: "키 받기",
    buttons: [{ text: "다운로드", look: "button", row: "App Secret" }],
    spot: "app_secret_row",
    instruction: "바로 아래 App Secret 줄의 다운로드도 누릅니다.",
    warning: ONE_TIME_DOWNLOAD,
  },
];

export const PORTAL_WALK: Record<Broker, readonly PortalAction[] | null> = {
  kiwoom: KIWOOM_WALK,
  kis: null,
  toss: null,
};

export const stagesOf = (walk: readonly PortalAction[]): readonly string[] => [...new Set(walk.map((action) => action.stage))];
