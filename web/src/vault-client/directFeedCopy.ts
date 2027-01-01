import type { KeyOwnerPlace } from "../api/generated/contract/KeyOwnerPlace";
import type { EgressRule } from "../api/generated/contract/profile/EgressRule";
import type { KeyOwner, OwnerDetail } from "../feed/direct/keyOwner";
import { subject } from "../lib/josa";
import { FORBIDDEN_PUBLIC_COPY } from "../lib/publicCopy";

export const SEATS_PER_KEY = 198;
export const WATCH_SYMBOLS_PER_KEY = 150;
export const TOSS_SEAT_LIMIT = 99;
export const TOSS_WATCH_SYMBOLS_LIMIT = 75;
export const TOSS_AUTH_REVOKED_TEXT = "다른 곳에서 토스에 연결함";

export const OWNER_TITLE = "이 키를 어디서 쓸까요";
const OWNER_GENERIC_TEXT = "이 키를 다른 곳에서 쓰고 있습니다";
const OWNER_TAKEN_OVER_TEXT = "다른 곳에서 이 키를 가져가 이 기기에서는 쓰지 않습니다";
export const OWNER_TAKEOVER_ACTION = "여기로 가져오기";

export const IP_GUIDE_TEXT = "이 PC의 공인 IP를 증권사 포털에 한 번 등록하면 모든 키에 적용됩니다. 다른 PC에서도 쓰려면 그 PC에서도 IP를 확인해 같은 목록에 더하세요";
export const IP_CHECK_NOTICE = "외부 확인 서비스를 부릅니다";
export const IP_CHECK_ACTION = "IP 확인";
export const IP_CHECK_FAILED_TEXT = "IP를 확인하지 못했습니다";
export const IP_RECONNECT_ACTION = "다시 연결";

const SEAT_OVERFLOW_ADVICE = "키움 계좌를 더 연결하면 늘어납니다";

export const KEYS_TITLE = "연결한 계좌";
export const KEY_STATE_TEXT = {
  active: "쓰는 중",
  issuing: "토큰 받는 중",
  elsewhere: "다른 곳에서 쓰는 중",
  reconnect: "다시 연결 필요",
  off: "이 기기에서 쓰지 않음",
} as const;
export const KEY_USE_SWITCH_LABEL = "이 기기에서 쓰기";

export const NO_ACCOUNT_DESC = "계좌를 연결하면 실시간 시세를 받고 주문할 수 있습니다";
export const NO_ACCOUNT_RESTORE_HINT = "다른 기기에서 쓰던 키는 그 기기의 증권사 · 계좌 › 다른 기기에서도 쓰기에서 저장하면 여기서 불러올 수 있습니다";
export const NEW_ACCOUNT_TITLE = "새 계좌 연결";
export const SAVED_KEYS_TITLE = "저장해 둔 키가 있습니다";
export const SAVED_KEYS_DESC = "다른 기기에서 저장한 키를 비밀번호로 불러옵니다";
export const SAVED_KEYS_UNCHECKED_TITLE = "저장해 둔 키가 있는지 확인하지 못했습니다";
export const SAVED_KEYS_UNCHECKED_DESC = "잠시 뒤 다시 확인해 주세요";
export const SAVED_KEYS_RECHECK_ACTION = "다시 확인";
export const KEY_RESTORE_ACTION = "불러오기";
export const KEY_RESTORE_TITLE = "키 불러오기";
export const KEY_RESTORE_GUIDE = "키를 저장할 때 정한 비밀번호를 보안 칸에 넣으면 이 기기에서도 키를 쓸 수 있습니다";
export const KEY_RESTORE_RETRY_ACTION = "비밀번호 다시 넣기";
export const KEY_RESTORED_TOAST = "저장해 둔 키를 불러왔습니다";
export const NO_SAVED_KEYS_TEXT = "서버에 저장된 키가 없습니다";
export const SAVED_KEYS_RESET_ACTION = "서버 저장 초기화";
export const SAVED_KEYS_RESET_TOAST = "서버 저장을 초기화했습니다";
export const CONNECT_ACCOUNT_ACTION = "계좌 연결";
export const LOADING_TEXT = "불러오는 중";
export const ENGINE_UNAVAILABLE_TEXT = "이 브라우저에서 직접 연결을 시작하지 못했습니다.";
export const ENGINE_HELD_BY_OLD_TAB_TEXT = "이전 버전으로 열린 다른 탭이 연결을 쓰고 있습니다. 그 탭을 새로고침하거나 닫으면 이어집니다.";
export const WEB_ORDER_TEXT = "웹에서 주문 가능";
export const APP_ORDER_TEXT = "주문은 앱에서";
export const ROW_CONNECTED_TEXT = "연결됨";
export const ROW_APP_CONNECTED_TEXT = "앱에서 연결";
export const REALTIME_STOPPED_TEXT = "실시간 멈춤";
export const ROW_PROBLEM_TEXT = {
  off: "쓰지 않음",
  ip: "IP 등록 필요",
  elsewhere: KEY_STATE_TEXT.elsewhere,
  key: "키 확인 필요",
  reconnect: KEY_STATE_TEXT.reconnect,
  connecting: "연결 중",
} as const;
export const KEY_MANAGE_ACTION = "키 교체 · 삭제";
export const ACCOUNT_SHOW_ACTION = "계좌번호 보이기";
export const ACCOUNT_HIDE_ACTION = "계좌번호 가리기";
export const SYNC_ACTION = "다른 기기에서도 쓰기";
export const IP_REGISTER_TOGGLE_ACTION = "IP 등록";
export const IP_PC_LABEL = "이 PC의 IP";
export const LANE_RELAY_LABEL = "리트레이딩 중계";
export const LANE_BROWSER_LABEL = "이 브라우저";
export const LANE_APP_LABEL = "이 앱";
export const KEYS_SECTION_TITLE = "키";
export const REVEAL_SHOW_ACTION = "보이기";
export const REVEAL_HIDE_ACTION = "가리기";
export const ACCOUNT_UNKNOWN_TEXT = "계좌번호 확인 전";
export const IP_UNCHECKED_TEXT = "확인 전";
export const SYNC_LINK_HINT = "키를 암호화해 서버에 둡니다";
export const SYNC_SAVED_TEXT = "저장됨";
export const IP_FIGURE_LABEL = "이 PC의 공인 IP";
export const IP_COPY_ACTION = "복사";
export const IP_COPIED_TEXT = "복사됨";
export const IP_RECHECK_ACTION = "다시 확인";
export const IP_PORTAL_TITLE = "증권사 포털에 등록";
export const IP_UNCONFIRMED_NOTE = "IP 등록이 꼭 필요한지는 확인되지 않았습니다. 연결이 거절되면 등록하세요";
export const IP_EGRESS_NOTE: Readonly<Record<EgressRule, string | null>> = {
  must_register: null,
  unconfirmed: IP_UNCONFIRMED_NOTE,
  not_required: null,
};
export const IP_RECONNECT_TITLE = "다시 연결";
export const IP_PASTE_HINT = "허용 IP 목록에 붙여넣습니다";
export const IP_RECONNECT_AFTER_HINT = "등록한 뒤 누릅니다";
const IP_REGISTER_ACTION = "등록하러 가기 ↗";
export const ipRegisterLabel = (brokerName: string): string => `${brokerName} ${IP_REGISTER_ACTION}`;
const PORTAL_OPEN_ACTION = "포털 열기";
export const ADD_PICK_BROKER_HINT = "연결할 증권사를 고르세요";
export const ADD_IP_PATH_LABEL = "IP 등록할 곳";
export const addPortalStepHeading = (shortName: string, mustRegisterIp: boolean): string =>
  mustRegisterIp ? `1. ${shortName} 포털에서 IP를 등록하고 키를 받습니다` : `1. ${shortName} 포털에서 키를 받습니다`;
export const addPasteStepHeading = (shortName: string): string => `2. ${shortName} 키를 붙여넣습니다`;
export const KEY_REPLACED_TOAST = "키를 바꿨습니다";
export const KEY_REMOVED_TOAST = "키를 삭제했습니다";
export const ACCOUNT_CONNECTED_TOAST = "계좌를 연결했습니다";
export const ipNoticeText = `${IP_CHECK_NOTICE}. 키는 보내지 않습니다`;
export const laneDirectLabel = (brokerName: string): string => `${brokerName} 직접`;
export const laneSeatsText = (seats: number): string => `실시간 ${seats}종목`;
export const laneLimitText = (limit: number): string => `실시간 ${limit}건까지`;
export const portalLabel = (brokerName: string): string => `${brokerName} ${PORTAL_OPEN_ACTION}`;

export const ipRefusedText = (shortName: string): string =>
  `${subject(shortName)} 이 PC의 IP를 거절했습니다. 등록한 뒤 다시 연결하세요`;

export const ipPortalPathLabel = (shortName: string): string => `${shortName} 포털에서 등록할 곳`;

export const seatTotal = (keys: number): number => SEATS_PER_KEY * keys;
export const seatOverflowText = (keys: number): string => `실시간은 ${seatTotal(keys)}종목까지입니다. ${SEAT_OVERFLOW_ADVICE}`;
export const seatUsageText = (used: number, keys: number): string => `${used} / ${seatTotal(keys)}종목 사용 중`;

export const watchlistCapToast = (cap: number): string =>
  `관심종목은 ${cap}종목까지 넣을 수 있습니다. ${SEAT_OVERFLOW_ADVICE}`;

export const watchlistOverCapNotice = (cap: number): string =>
  `관심종목이 현재 한도(${cap}종목)를 넘었습니다. 기존 종목은 유지되며 새 종목은 넣을 수 없습니다.`;

export const watchlistAtCapNotice = (cap: number): string =>
  `관심종목이 한도(${cap}종목)에 찼습니다. ${SEAT_OVERFLOW_ADVICE}`;

export const watchlistPartialAddToast = (targetName: string, added: number, blocked: number, cap: number): string =>
  `${targetName}에 ${added.toLocaleString("ko-KR")}종목을 넣었습니다 (한도 ${cap}종목으로 ${blocked.toLocaleString("ko-KR")}종목 제외)`;

const PLACE_NAME: Readonly<Record<KeyOwnerPlace, string>> = {
  app: "앱",
  web: "다른 브라우저",
  gateway: "다른 기기",
};

const sinceText = (sinceMs: number): string =>
  new Date(sinceMs).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Seoul" });

export function ownerText(owner: KeyOwner, detail: OwnerDetail | null): string {
  if (owner === "taken_over") return OWNER_TAKEN_OVER_TEXT;
  if (detail?.place === undefined) return OWNER_GENERIC_TEXT;
  const place = PLACE_NAME[detail.place];
  const since = detail.sinceMs === undefined ? "" : `, ${sinceText(detail.sinceMs)} 부터`;
  return `${OWNER_GENERIC_TEXT}(${place}${since})`;
}

export const KIWOOM_SEAT_TEXTS: readonly string[] = [
  SEAT_OVERFLOW_ADVICE,
  seatOverflowText(2),
  watchlistCapToast(WATCH_SYMBOLS_PER_KEY),
  watchlistAtCapNotice(WATCH_SYMBOLS_PER_KEY),
];

export const DIRECT_TEXTS: readonly string[] = [
  OWNER_TITLE, OWNER_GENERIC_TEXT, OWNER_TAKEN_OVER_TEXT, OWNER_TAKEOVER_ACTION, IP_GUIDE_TEXT, IP_CHECK_NOTICE, IP_CHECK_ACTION, IP_CHECK_FAILED_TEXT, IP_RECONNECT_ACTION,
  KEYS_TITLE, ...Object.values(KEY_STATE_TEXT), KEY_USE_SWITCH_LABEL,
  NO_ACCOUNT_DESC, NO_ACCOUNT_RESTORE_HINT, NEW_ACCOUNT_TITLE, SAVED_KEYS_TITLE, SAVED_KEYS_DESC, SAVED_KEYS_UNCHECKED_TITLE, SAVED_KEYS_UNCHECKED_DESC, SAVED_KEYS_RECHECK_ACTION, KEY_RESTORE_ACTION, KEY_RESTORE_TITLE, KEY_RESTORE_GUIDE, KEY_RESTORE_RETRY_ACTION, KEY_RESTORED_TOAST, NO_SAVED_KEYS_TEXT, SAVED_KEYS_RESET_ACTION, SAVED_KEYS_RESET_TOAST, CONNECT_ACCOUNT_ACTION, LOADING_TEXT, ENGINE_UNAVAILABLE_TEXT, ENGINE_HELD_BY_OLD_TAB_TEXT, WEB_ORDER_TEXT, APP_ORDER_TEXT, ROW_CONNECTED_TEXT, ROW_APP_CONNECTED_TEXT, REALTIME_STOPPED_TEXT, TOSS_AUTH_REVOKED_TEXT, ...Object.values(ROW_PROBLEM_TEXT),
  KEY_MANAGE_ACTION, ACCOUNT_SHOW_ACTION, ACCOUNT_HIDE_ACTION, SYNC_ACTION, IP_REGISTER_TOGGLE_ACTION, IP_PC_LABEL,
  LANE_RELAY_LABEL, LANE_BROWSER_LABEL, LANE_APP_LABEL, KEYS_SECTION_TITLE, REVEAL_SHOW_ACTION, REVEAL_HIDE_ACTION, ACCOUNT_UNKNOWN_TEXT,
  IP_UNCHECKED_TEXT, SYNC_LINK_HINT, SYNC_SAVED_TEXT, IP_FIGURE_LABEL, IP_COPY_ACTION, IP_COPIED_TEXT, IP_RECHECK_ACTION, IP_PORTAL_TITLE, IP_UNCONFIRMED_NOTE, IP_RECONNECT_TITLE, IP_PASTE_HINT, IP_RECONNECT_AFTER_HINT, ipRegisterLabel("예시"), portalLabel("예시"), ipRefusedText("예시"), ipPortalPathLabel("예시"),
  ADD_PICK_BROKER_HINT, ADD_IP_PATH_LABEL, addPortalStepHeading("예시", true), addPortalStepHeading("예시", false), addPasteStepHeading("예시"), KEY_REPLACED_TOAST, KEY_REMOVED_TOAST, ACCOUNT_CONNECTED_TOAST, ipNoticeText, laneSeatsText(SEATS_PER_KEY), laneLimitText(40),
  seatUsageText(3, 2),
  watchlistOverCapNotice(WATCH_SYMBOLS_PER_KEY),
  watchlistPartialAddToast("기본", 2, 3, WATCH_SYMBOLS_PER_KEY),
  ownerText("elsewhere", { place: "app", sinceMs: 1_700_000_000_000 }),
  ownerText("elsewhere", { place: "web" }),
  ownerText("elsewhere", { place: "gateway", sinceMs: 1_700_000_000_000 }),
  ownerText("elsewhere", null),
  ownerText("taken_over", null),
];

export const FORBIDDEN_WORDS = FORBIDDEN_PUBLIC_COPY;
