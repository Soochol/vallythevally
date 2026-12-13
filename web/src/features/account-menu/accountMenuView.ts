import type { AccountStatus } from "../../api/accountTypes";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { resolveNickname } from "../../persist/profile";
import type { ConnectionTone } from "../status/connectionView";
import { PROVIDER_NAME, shortAccountId } from "../account/provider";
import { linkDotTone } from "../system-settings/linkDot";
import { systemButtonSentence } from "../system-settings/kiwoomKeys";
import { shortcutMenu, type SystemMenuId } from "../../lib/settingsMenus";
import { avatarMark, type AvatarMark } from "./avatarMark";
import { linkUserText } from "../status/linkText";

export type KeyStorage = "browser_vault" | "keychain";
export type KeyAction = "start_wizard" | "fix" | null;
export type AccountMenuItemId = "account" | "kiwoom" | "general";

export interface QuoteLink {
  state: KiwoomLinkStatus["state"];
  tone: ConnectionTone;
  detail: string;
}

export interface AccountMenuItem {
  id: AccountMenuItemId;
  label: string;
  menu: SystemMenuId;
  hint: string | null;
}

export interface AccountMenuHead {
  local: boolean;
  title: string;
  sub: string;
}

export interface AccountMenuView {
  trigger: { label: string; mark: AvatarMark; dot: Exclude<ConnectionTone, "gray" | "mint"> | null };
  head: AccountMenuHead;
  key: { tone: ConnectionTone; title: string; detail: string | null; storage: KeyStorage; action: KeyAction };
  items: readonly AccountMenuItem[];
  canLogout: boolean;
}

export interface AccountMenuInput {
  status: AccountStatus | null;
  link: KiwoomLinkStatus | null;
  publicLink?: QuoteLink | null;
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

function serverQuoteLink(link: KiwoomLinkStatus): QuoteLink {
  const detail = link.state === "failed" ? linkUserText(link) ?? systemButtonSentence(link) : systemButtonSentence(link);
  return { state: link.state, tone: linkDotTone(link), detail };
}

function keyAction(quote: QuoteLink | null): KeyAction {
  if (quote?.state === "noKey") return "start_wizard";
  return quote?.tone === "red" ? "fix" : null;
}

function keyCard(quote: QuoteLink | null, publicMode: boolean): AccountMenuView["key"] {
  const storage: KeyStorage = publicMode ? "browser_vault" : "keychain";
  const title = quote === null ? "시세 연결 확인 중" : systemButtonSentence(quote);
  const explanation = quote?.detail ?? systemButtonSentence(null);
  const detail = quote?.tone === "mint" || explanation === title ? null : explanation;
  return { tone: quote?.tone ?? "gray", title, detail, storage, action: keyAction(quote) };
}

export function accountMenuView({ status, link, publicLink = null, publicMode, displayName: chosenName, nickname = null, settingsKey = null }: AccountMenuInput): AccountMenuView | null {
  if (status?.state === "signed_out") return null;
  const displayName = resolveNickname(chosenName, nickname);
  const mark = avatarMark(status, displayName) ?? { kind: "local" as const };
  const quote = publicLink ?? (link === null ? null : serverQuoteLink(link));
  const tone = quote?.tone;
  const dot = tone === "amber" || tone === "red" ? tone : null;
  const sentence = dot === null ? "" : ` · ${systemButtonSentence(quote)}`;
  const key = keyCard(quote, publicMode);
  const settingsItems = withSettingsKey([ITEMS.kiwoom, ITEMS.general], settingsKey, publicMode);
  if (status === null) {
    return {
      trigger: { label: `설정${sentence}`, mark, dot },
      head: { local: true, title: "설정", sub: "계정 상태를 확인하지 못했습니다" },
      key,
      items: settingsItems,
      canLogout: false,
    };
  }
  if (status.state === "local_only") {
    return {
      trigger: { label: `설정${sentence}`, mark, dot },
      head: { local: true, title: "이 PC 전용", sub: "이 PC에 저장합니다" },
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
    head: { local: false, title, sub: `${provider} 로그인${accountNumber}` },
    key,
    items: withSettingsKey(publicMode ? [ITEMS.account, ITEMS.kiwoom, ITEMS.general] : [ITEMS.kiwoom, ITEMS.general], settingsKey, publicMode),
    canLogout: publicMode,
  };
}
