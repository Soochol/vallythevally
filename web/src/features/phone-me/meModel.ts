import type { Connection } from "../../api/connection";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { OrdersState } from "../../api/generated/OrdersState";
import type { QuoteLink } from "../account-menu/accountMenuView";
import type { ConnectionTone } from "../status/connectionView";

export type PhoneMeView = "list" | "broker";
export type PhoneMeSheet = null | "legal";

export interface PhoneQuoteStatus {
  readonly tone: ConnectionTone;
  readonly text: "연결됨" | "연결 중" | "연결 안 됨";
}

export interface PhoneQuoteStatusInput {
  readonly connection: Connection;
  readonly link: Pick<KiwoomLinkStatus, "state"> | null;
  readonly publicLink?: QuoteLink | null;
  readonly publicMode: boolean;
}

function publicQuoteStatus(state: QuoteLink["state"] | null): PhoneQuoteStatus {
  switch (state) {
    case "connected":
      return { tone: "mint", text: "연결됨" };
    case "connecting":
      return { tone: "amber", text: "연결 중" };
    case "failed":
      return { tone: "red", text: "연결 안 됨" };
    case "noKey":
    case "disconnected":
    case null:
      return { tone: "gray", text: "연결 안 됨" };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

export function formatPhoneQuoteStatus({
  connection,
  link,
  publicLink = null,
  publicMode,
}: PhoneQuoteStatusInput): PhoneQuoteStatus {
  if (publicMode) {
    return publicQuoteStatus(publicLink?.state ?? null);
  }
  if (connection.socket !== "open") {
    return connection.socket === "closed"
      ? { tone: "red", text: "연결 안 됨" }
      : { tone: "amber", text: "연결 중" };
  }
  if (link !== null) {
    switch (link.state) {
      case "noKey":
      case "disconnected":
        return { tone: "gray", text: "연결 안 됨" };
      case "connecting":
        return { tone: "amber", text: "연결 중" };
      case "failed":
        return { tone: "red", text: "연결 안 됨" };
      case "connected":
        break;
      default: {
        const _exhaustive: never = link.state;
        return _exhaustive;
      }
    }
  }
  switch (connection.status.realtime) {
    case "live":
      return { tone: "mint", text: "연결됨" };
    case "reconnecting":
      return { tone: "amber", text: "연결 중" };
    case "notConnected":
      return { tone: "gray", text: "연결 안 됨" };
    case "halted":
      return { tone: "red", text: "연결 안 됨" };
    default: {
      const _exhaustive: never = connection.status.realtime;
      return _exhaustive;
    }
  }
}

export interface PhoneBrokerStatusInput {
  readonly reachable: boolean;
  readonly accountState: OrdersState | null;
  readonly tail: string | null;
}

export function formatPhoneBrokerStatus({
  reachable,
  accountState,
  tail,
}: PhoneBrokerStatusInput): string {
  if (!reachable || accountState !== "on") return "연결 안 됨";
  const trimmed = tail?.trim() ?? "";
  return trimmed !== "" ? `끝 ${trimmed}` : "연결됨";
}
