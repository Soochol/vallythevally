import type { KeyOwnerPlace } from "../api/generated/contract/KeyOwnerPlace";
import type { KeyOwner, OwnerDetail } from "../feed/direct/keyOwner";
import { FORBIDDEN_PUBLIC_COPY } from "../lib/publicCopy";

export const SEATS_PER_KEY = 198;
export const WATCH_SYMBOLS_PER_KEY = 150;

export const OWNER_TITLE = "이 키를 어디서 쓸까요";
export const OWNER_GENERIC_TEXT = "이 키를 다른 곳에서 쓰고 있습니다";
export const OWNER_TAKEN_OVER_TEXT = "다른 곳에서 이 키를 가져가 이 기기에서는 쓰지 않습니다";
export const OWNER_TAKEOVER_ACTION = "여기로 가져오기";

export const IP_CARD_TITLE = "이 PC에서는 직접 연결할 수 없습니다";
export const IP_CARD_TEXT = "이 PC에서는 직접 연결할 수 없습니다. 이 PC의 IP를 등록하면 모든 키에 적용됩니다";
export const IP_GUIDE_TEXT = "이 PC의 공인 IP를 증권사 포털에 한 번 등록하면 모든 키에 적용됩니다. 다른 PC에서도 쓰려면 그 PC에서도 IP를 확인해 같은 목록에 더하세요";
export const IP_CHECK_NOTICE = "외부 확인 서비스를 부릅니다";
export const IP_CHECK_ACTION = "IP 확인";
export const IP_CHECK_FAILED_TEXT = "IP를 확인하지 못했습니다";
export const IP_RECONNECT_ACTION = "다시 연결";

export const SEAT_OVERFLOW_ADVICE = "같은 증권사 키를 더하면 늘어납니다";
export const SEAT_GROW_TEXT = "실시간 종목을 늘리려면 계좌를 더하고 그 계좌의 키를 등록하세요";
export const SEAT_POPOVER_LABEL = "실시간 자리";

export const KEYS_TITLE = "연결한 계좌";
export const KEY_STATE_TEXT = {
  active: "쓰는 중",
  issuing: "토큰 받는 중",
  elsewhere: "다른 곳에서 쓰는 중",
  reconnect: "다시 연결 필요",
  off: "이 기기에서 쓰지 않음",
} as const;
export const KEY_USE_SWITCH_LABEL = "이 기기에서 쓰기";

export const NO_ACCOUNT_TITLE = "연결된 계좌가 없습니다";
export const CONNECT_ACCOUNT_ACTION = "계좌 연결";
export const LOADING_TEXT = "불러오는 중";
export const ENGINE_UNAVAILABLE_TEXT = "이 브라우저에서 직접 연결을 시작하지 못했습니다.";
export const APP_ORDER_TEXT = "주문은 앱에서";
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
export const IP_DETAIL_TITLE = "이 PC의 IP";
export const SEATS_FIGURE_TITLE = "쓸 수 있는 실시간 자리";
export const SEATS_FIGURE_HINT = `키 하나에 ${SEATS_PER_KEY}개씩 늘어납니다`;
export const LANE_RELAY_LABEL = "tikk 중계";
export const LANE_BROWSER_LABEL = "이 브라우저";
export const LANE_APP_LABEL = "이 앱";
export const KEYS_SECTION_TITLE = "키";
export const REVEAL_SHOW_ACTION = "보이기";
export const REVEAL_HIDE_ACTION = "가리기";
export const ACCOUNT_UNKNOWN_TEXT = "계좌번호 확인 전";
export const IP_LINK_HINT = "증권사 포털에 등록해야 직접 연결됩니다";
export const IP_UNCHECKED_TEXT = "확인 전";
export const SYNC_LINK_HINT = "키를 암호화해 서버에 둡니다";
export const SYNC_SAVED_TEXT = "저장됨";
export const IP_FIGURE_LABEL = "이 PC의 공인 IP";
export const IP_COPY_ACTION = "복사";
export const IP_COPIED_TEXT = "복사됨";
export const IP_RECHECK_ACTION = "다시 확인";
export const IP_PORTAL_TITLE = "증권사 포털에 등록";
export const IP_PORTAL_HINT = "허용 IP 목록에 더합니다. 다른 PC에서 쓰려면 그 PC의 IP도 더합니다";
export const IP_RECONNECT_TITLE = "다시 연결";
export const IP_RECONNECT_HINT = "등록한 뒤 누르면 모든 키를 다시 연결합니다";
export const IP_PASTE_HINT = "허용 IP 목록에 붙여넣습니다";
export const IP_RECONNECT_AFTER_HINT = "등록한 뒤 누릅니다";
const IP_REGISTER_ACTION = "등록하러 가기 ↗";
export const ipRegisterLabel = (brokerName: string, brokerCount: number): string => (brokerCount > 1 ? `${brokerName} ${IP_REGISTER_ACTION}` : IP_REGISTER_ACTION);
const PORTAL_OPEN_ACTION = "포털 열기";
export const ADD_STEP_ISSUE = "포털에서 따라 하기";
export const ADD_STEP_IP = "이 PC의 IP 확인";
export const ADD_STEP_PASTE = "아래에 붙여넣기";
export const KEY_REPLACED_TOAST = "키를 바꿨습니다";
export const KEY_REMOVED_TOAST = "키를 삭제했습니다";
export const ACCOUNT_CONNECTED_TOAST = "계좌를 연결했습니다";
export const ipNoticeText = `${IP_CHECK_NOTICE}. 키는 보내지 않습니다`;
export const laneDirectLabel = (brokerName: string): string => `${brokerName} 직접`;
export const laneSeatsText = (seats: number): string => `실시간 자리 ${seats}개`;
export const laneLimitText = (limit: number): string => `실시간 ${limit}건까지`;
export const portalLabel = (brokerName: string, among: number): string => (among > 1 ? `${brokerName} 포털` : PORTAL_OPEN_ACTION);

export const SEAT_OVERFLOW_LABEL = "실시간 자리가 없는 종목";
export const seatTotal = (keys: number): number => SEATS_PER_KEY * keys;
export const seatChipText = (keys: number): string => `실시간 · 계좌 ${keys}개 · ${SEATS_PER_KEY}×${keys}`;
export const seatOverflowText = (keys: number): string => `실시간은 ${seatTotal(keys)}종목까지입니다. ${SEAT_OVERFLOW_ADVICE}`;
export const seatUsageText = (used: number, keys: number, overflow: number): string => `자리 ${used} / ${seatTotal(keys)}${overflow > 0 ? ` · 넘친 종목 ${overflow}` : ""}`;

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

export const DIRECT_TEXTS: readonly string[] = [
  OWNER_TITLE, OWNER_GENERIC_TEXT, OWNER_TAKEN_OVER_TEXT, OWNER_TAKEOVER_ACTION,  IP_CARD_TITLE, IP_CARD_TEXT, IP_GUIDE_TEXT, IP_CHECK_NOTICE, IP_CHECK_ACTION, IP_CHECK_FAILED_TEXT, IP_RECONNECT_ACTION,
  SEAT_OVERFLOW_ADVICE, SEAT_GROW_TEXT, SEAT_POPOVER_LABEL, KEYS_TITLE, ...Object.values(KEY_STATE_TEXT), KEY_USE_SWITCH_LABEL,
  NO_ACCOUNT_TITLE, CONNECT_ACCOUNT_ACTION, LOADING_TEXT, ENGINE_UNAVAILABLE_TEXT, APP_ORDER_TEXT, ...Object.values(ROW_PROBLEM_TEXT),
  KEY_MANAGE_ACTION, ACCOUNT_SHOW_ACTION, ACCOUNT_HIDE_ACTION, SYNC_ACTION, IP_DETAIL_TITLE,
  SEATS_FIGURE_TITLE, SEATS_FIGURE_HINT, LANE_RELAY_LABEL, LANE_BROWSER_LABEL, LANE_APP_LABEL, KEYS_SECTION_TITLE, REVEAL_SHOW_ACTION, REVEAL_HIDE_ACTION, ACCOUNT_UNKNOWN_TEXT,
  IP_LINK_HINT, IP_UNCHECKED_TEXT, SYNC_LINK_HINT, SYNC_SAVED_TEXT, IP_FIGURE_LABEL, IP_COPY_ACTION, IP_COPIED_TEXT, IP_RECHECK_ACTION, IP_PORTAL_TITLE, IP_PORTAL_HINT, IP_RECONNECT_TITLE, IP_RECONNECT_HINT, IP_PASTE_HINT, IP_RECONNECT_AFTER_HINT, ipRegisterLabel("예시", 2), PORTAL_OPEN_ACTION,
  ADD_STEP_ISSUE, ADD_STEP_IP, ADD_STEP_PASTE, KEY_REPLACED_TOAST, KEY_REMOVED_TOAST, ACCOUNT_CONNECTED_TOAST, ipNoticeText, laneSeatsText(SEATS_PER_KEY), laneLimitText(40),
  seatChipText(2), seatOverflowText(2), seatUsageText(3, 2, 1),
  watchlistCapToast(WATCH_SYMBOLS_PER_KEY),
  watchlistOverCapNotice(WATCH_SYMBOLS_PER_KEY),
  watchlistAtCapNotice(WATCH_SYMBOLS_PER_KEY),
  watchlistPartialAddToast("기본", 2, 3, WATCH_SYMBOLS_PER_KEY),
  ownerText("elsewhere", { place: "app", sinceMs: 1_700_000_000_000 }),
  ownerText("elsewhere", { place: "web" }),
  ownerText("elsewhere", { place: "gateway", sinceMs: 1_700_000_000_000 }),
  ownerText("elsewhere", null),
  ownerText("taken_over", null),
];

export const FORBIDDEN_WORDS = FORBIDDEN_PUBLIC_COPY;
