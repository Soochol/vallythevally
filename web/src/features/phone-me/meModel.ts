import type { AccountStatus } from "../../api/generated/AccountStatus";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { Connection } from "../../feed/marketSocket";
import type { QuoteLink } from "../account-menu/accountMenuView";
import type { ConnectionTone } from "../status/connectionView";
import { syncView } from "../status/syncView";

export type MeSectionId = "account" | "journal" | "accumulate" | "backtest";

export interface MeSectionMeta {
  readonly id: MeSectionId;
  readonly label: string;
}

export const ME_SECTIONS: readonly MeSectionMeta[] = [
  { id: "account", label: "계좌" },
  { id: "journal", label: "일지" },
  { id: "accumulate", label: "모으기" },
  { id: "backtest", label: "백테스트" },
];

export const DEFAULT_ME_SECTION: MeSectionId = "account";

export function parseMeSection(section: string | null): MeSectionId {
  if (section === "account" || section === "journal" || section === "accumulate" || section === "backtest") {
    return section;
  }
  return DEFAULT_ME_SECTION;
}

export interface MeHeaderStatus {
  readonly tone: ConnectionTone;
  readonly text: string;
}

export interface MeHeaderStatusInput {
  readonly connection: Connection;
  readonly link: KiwoomLinkStatus | null;
  readonly publicLink?: QuoteLink | null;
  readonly account: AccountStatus | null;
  readonly publicMode: boolean;
}

function publicConnectionState(state: QuoteLink["state"] | null): MeHeaderStatus {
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
      return { tone: "gray", text: "실시간 아님" };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

function neutralConnectionState(
  connection: Connection,
  link: KiwoomLinkStatus | null,
  publicMode: boolean,
  publicLink: QuoteLink | null,
): MeHeaderStatus {
  if (publicMode) {
    return publicConnectionState(publicLink?.state ?? null);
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
      return { tone: "gray", text: "실시간 아님" };
    case "halted":
      return { tone: "red", text: "실시간 아님" };
    default: {
      const _exhaustive: never = connection.status.realtime;
      return _exhaustive;
    }
  }
}

function neutralSyncLabel(account: AccountStatus | null): string | null {
  const view = syncView(account);
  if (view === null) return null;
  if (view.label === "동기화됨") return "동기화됨";
  if (view.label === "올리는 중") return "동기화 중";
  if (view.label === "로그인 필요") return "로그인 필요";
  if (view.label === "셋업 선택 필요") return "동기화 대기";
  return "동기화 안 됨";
}

export function formatMeHeaderStatus({
  connection,
  link,
  publicLink = null,
  account,
  publicMode,
}: MeHeaderStatusInput): MeHeaderStatus {
  const conn = neutralConnectionState(connection, link, publicMode, publicLink);
  const syncLabel = neutralSyncLabel(account);
  if (syncLabel === null) return conn;
  return {
    tone: conn.tone,
    text: `${conn.text} · ${syncLabel}`,
  };
}
