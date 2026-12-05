import type { AccountStatus } from "../../api/generated/AccountStatus";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { ConnectionTone } from "../status/connectionView";
import { PROVIDER_NAME, shortAccountId } from "../account/provider";
import { linkDotTone } from "../system-settings/linkDot";
import { linkStateText, systemButtonSentence } from "../system-settings/kiwoomKeys";
import { shortcutMenu, type SystemMenuId } from "../system-settings/menus";
import { avatarMark, type AvatarMark } from "./avatarMark";
import { linkUserText } from "../status/linkText";

export type KeyStorage = "browser_vault" | "keychain";
export type KeyAction = "start_wizard" | "fix" | null;
export type AccountMenuItemId = "account" | "kiwoom" | "general";

export interface AccountMenuItem {
  id: AccountMenuItemId;
  label: string;
  menu: SystemMenuId;
  hint: string | null;
}

export type AccountMenuHead =
  | { local: false; title: string; sub: string; canRename: true }
  | { local: true; title: string; sub: string; canRename: false };

export interface AccountMenuView {
  trigger: { label: string; mark: AvatarMark; dot: Exclude<ConnectionTone, "gray" | "mint"> | null };
  head: AccountMenuHead;
  key: { tone: ConnectionTone; title: string; detail: string; storage: KeyStorage; action: KeyAction };
  items: readonly AccountMenuItem[];
  canLogout: boolean;
}

export interface AccountMenuInput {
  status: AccountStatus | null;
  link: KiwoomLinkStatus | null;
  publicMode: boolean;
  displayName: string | null;
  nickname?: string | null;
  settingsKey?: string | null;
}

const ITEMS: Record<AccountMenuItemId, AccountMenuItem> = {
  account: { id: "account", label: "계정 설정", menu: "account", hint: null },
  kiwoom: { id: "kiwoom", label: "증권사 · 계좌", menu: "kiwoom", hint: null },
  general: { id: "general", label: "일반 · 화면 설정", menu: "general", hint: null },
};

const withSettingsKey = (items: readonly AccountMenuItem[], settingsKey: string | null, publicMode: boolean): readonly AccountMenuItem[] =>
  items.map((item) => (item.menu === shortcutMenu(publicMode) ? { ...item, hint: settingsKey } : item));

function keyAction(link: KiwoomLinkStatus | null, tone: ConnectionTone): KeyAction {
  if (link?.state === "noKey") return "start_wizard";
  return tone === "red" ? "fix" : null;
}

function keyCard(link: KiwoomLinkStatus | null, publicMode: boolean): AccountMenuView["key"] {
  const tone = linkDotTone(link);
  const storage: KeyStorage = publicMode ? "browser_vault" : "keychain";
  const title = link === null ? "시세 연결 확인 중" : `시세 연결 ${linkStateText(link)}`;
  const detail = link?.state === "failed" ? linkUserText(link) ?? systemButtonSentence(link) : systemButtonSentence(link);
  return { tone, title, detail, storage, action: keyAction(link, tone) };
}

export function accountMenuView({ status, link, publicMode, displayName: chosenName, nickname = null, settingsKey = null }: AccountMenuInput): AccountMenuView | null {
  if (status?.state === "signed_out") return null;
  const displayName = chosenName ?? nickname;
  const mark = avatarMark(status, displayName) ?? { kind: "local" as const };
  const tone = linkDotTone(link);
  const dot = tone === "amber" || tone === "red" ? tone : null;
  const sentence = dot === null ? "" : ` · ${systemButtonSentence(link)}`;
  const key = keyCard(link, publicMode);
  const settingsItems = withSettingsKey([ITEMS.kiwoom, ITEMS.general], settingsKey, publicMode);
  if (status === null) {
    return {
      trigger: { label: `설정${sentence}`, mark, dot },
      head: { local: true, title: "설정", sub: "계정 상태를 확인하지 못했습니다", canRename: false },
      key,
      items: settingsItems,
      canLogout: false,
    };
  }
  if (status.state === "local_only") {
    return {
      trigger: { label: `설정${sentence}`, mark, dot },
      head: { local: true, title: "이 PC 전용", sub: "계정 서버를 쓰지 않습니다", canRename: false },
      key,
      items: settingsItems,
      canLogout: false,
    };
  }
  const provider = PROVIDER_NAME[status.provider];
  const title = displayName ?? `${provider} 계정`;
  const accountNumber = status.accountId === "" ? "" : ` · 번호 ${shortAccountId(status.accountId)}`;
  return {
    trigger: { label: `${title} 계정 메뉴${sentence}`, mark, dot },
    head: { local: false, title, sub: `${provider} 로그인${accountNumber}`, canRename: true },
    key,
    items: withSettingsKey([ITEMS.account, ITEMS.kiwoom, ITEMS.general], settingsKey, publicMode),
    canLogout: true,
  };
}
