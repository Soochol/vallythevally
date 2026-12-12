import type { BrokerSessionState } from "../../api/generated/contract/BrokerSessionState";
import type { EngineState } from "../../feed/enginePort";
import type { GatewayLink } from "../../gateway/protocol";
import type { PresenceKey } from "../../stores/keyPresence";
import type { EnginePoolView } from "../../vault/engine/types";
import { IP_CARD_TITLE, KEY_STATE_TEXT } from "../../vault-client/directFeedCopy";

export type Connection = "connected" | "reconnecting" | "reauth" | "elsewhere" | "ip" | "off" | "lost";

export const CONNECTION_TEXT: Readonly<Record<Exclude<Connection, "lost">, string>> = {
  connected: "연결됨",
  reconnecting: "다시 연결 중",
  reauth: KEY_STATE_TEXT.reconnect,
  elsewhere: KEY_STATE_TEXT.elsewhere,
  ip: IP_CARD_TITLE,
  off: KEY_STATE_TEXT.off,
};

export const APP_ONLY_TEXT = "이 계좌는 데스크톱 앱에서 볼 수 있습니다";
export const NO_ACCOUNTS_TEXT = "연결된 계좌가 없습니다";
export const LOADING_TEXT = "계좌를 읽는 중";
export const LOAD_FAILED_TEXT = "계좌 목록을 읽지 못했습니다";
export const PICK_ACCOUNT_TEXT = "주문창에서 쓸 계좌";
export const LOCKED_ACCOUNT_TEXT = "이 계좌는 데스크톱 앱에서 주문할 수 있습니다";

const clock = (seconds: number): string => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;

export const lostText = (ageSeconds: number | null): string => (ageSeconds === null ? "연결 끊김" : `연결 끊김 · ${clock(ageSeconds)} 전 값`);

export const ageText = (ageSeconds: number): string => `${ageSeconds}초 전`;

export function engineConnection(key: PresenceKey | undefined, pool: EnginePoolView | null, engine: EngineState): Connection {
  if (key === undefined) return "lost";
  if (key.disabled || key.view?.type === "disabled") return "off";
  if (pool?.type === "ip_registration_needed") return "ip";
  if (engine === "off" || engine === "unavailable") return "lost";
  const view = key.view;
  if (view === null || engine === "starting") return "reconnecting";
  switch (view.type) {
    case "ready":
      return "connected";
    case "issuing":
    case "waiting":
      return "reconnecting";
    case "blocked":
      return view.reason === "in_use_elsewhere" ? "elsewhere" : "reauth";
    default:
      return "lost";
  }
}

export function gatewayConnection(link: GatewayLink, session: BrokerSessionState | undefined): Connection {
  if (session === "auth_blocked") return "reauth";
  if (session === "key_in_use_elsewhere") return "elsewhere";
  if (session === "closed") return "lost";
  switch (link) {
    case "open":
      return "connected";
    case "connecting":
    case "backoff":
      return "reconnecting";
    default:
      return "lost";
  }
}

export function shownConnection(connection: Connection, fetchFailed: boolean): Connection {
  return connection === "connected" && fetchFailed ? "lost" : connection;
}

export const connectionText = (connection: Connection, ageSeconds: number | null): string => (connection === "lost" ? lostText(ageSeconds) : CONNECTION_TEXT[connection]);

export const PORTFOLIO_TEXTS: readonly string[] = [
  ...Object.values(CONNECTION_TEXT), APP_ONLY_TEXT, NO_ACCOUNTS_TEXT, LOADING_TEXT, LOAD_FAILED_TEXT, PICK_ACCOUNT_TEXT, LOCKED_ACCOUNT_TEXT, lostText(null), lostText(75), ageText(3),
];
