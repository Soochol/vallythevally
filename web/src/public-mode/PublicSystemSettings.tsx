import type { ReactNode } from "react";
import { collectorAllowed, useCollectorAccess } from "../session/collectorApi";
import { DESKTOP_QUERY, useMediaQuery } from "../lib/media";
import { useReplayCoachTour } from "../features/coach/useReplayCoachTour";
import { CollectorBoard } from "../features/collector-board/CollectorBoard";
import { ChartIcon, DatabaseIcon, KeyboardIcon, MonitorIcon, SoundIcon, UserIcon, WalletIcon } from "../ui/icons";
import { SetupBundleSection } from "../features/setup-bundle/SetupBundleSection";
import { CoachReplaySection } from "../features/system-settings/CoachReplaySection";
import { SoundMenuContent, SoundResetButton } from "../features/sound-settings/SoundMenuContent";
import { HotkeysMenuContent } from "../features/system-settings/HotkeysMenuContent";
import { SettingsDetailBody } from "../features/system-settings/SettingsDetailBody";
import { ScreenTab } from "../features/system-settings/ScreenTab";
import { SettingsShell, type ShellMenu } from "../features/system-settings/SettingsShell";
import { shortcutMenu, type SystemMenuId } from "../lib/settingsMenus";
import type { SettingsPlace } from "../lib/settingsPlace";
import { useAccountStore } from "../stores/account";
import { useSelectionStore } from "../stores/selection";
import { DirectKeysHeadActions, DirectKeysPanel } from "../features/direct-feed/DirectKeysPanel";
import { usePublicQuoteLink } from "../features/account-menu/publicQuoteLink";
import { useBrokerRows } from "../features/direct-feed/brokerRows";
import { AccountCountMark } from "../features/system-settings/AccountCountMark";
import { brokerMenuAvailable, readVaultLocation, type VaultLocation } from "../vault-client/config";
import { PublicAccountMenu } from "./PublicAccountMenu";

type PublicMenuId = Extract<SystemMenuId, "general" | "hotkeys" | "sounds" | "data" | "collector" | "account" | "kiwoom">;

const MENUS: readonly (ShellMenu & { readonly id: PublicMenuId })[] = [
  { id: "account", label: "계정", icon: <UserIcon />, ready: true, group: "내 계정" },
  { id: "kiwoom", label: "증권사 · 계좌", icon: <WalletIcon />, ready: true, group: "내 계정" },
  { id: "general", label: "화면", icon: <MonitorIcon />, ready: true, group: "쓰기 편하게" },
  { id: "hotkeys", label: "단축키", icon: <KeyboardIcon />, ready: true, group: "쓰기 편하게" },
  { id: "sounds", label: "소리", icon: <SoundIcon />, ready: true, group: "쓰기 편하게" },
  { id: "data", label: "데이터", icon: <DatabaseIcon />, ready: true, group: "자료" },
  { id: "collector", label: "시세 수신 현황판", icon: <ChartIcon size={16} />, ready: true, group: "자료" },
];

function renderMenuContent(id: SystemMenuId, vault: VaultLocation | null, desktop: boolean, onReplayCoach: () => void): ReactNode {
  switch (id) {
    case "general":
      return <ScreenTab rowsAfter={desktop && <CoachReplaySection onReplay={onReplayCoach} />} />;
    case "hotkeys":
      return desktop ? <HotkeysMenuContent /> : null;
    case "sounds":
      return desktop ? <SoundMenuContent /> : null;
    case "data":
      return <SetupBundleSection />;
    case "collector":
      return <CollectorBoard />;
    case "account":
      return <PublicAccountMenu />;
    case "kiwoom":
      return vault === null ? null : <DirectKeysPanel />;
    default:
      return null;
  }
}

export function PublicSystemSettings({ place }: { place: SettingsPlace }) {
  const vault = readVaultLocation();
  const close = useSelectionStore((s) => s.closeDialog);
  const replayCoachTour = useReplayCoachTour();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const collector = collectorAllowed(useCollectorAccess());
  const quoteTone = usePublicQuoteLink()?.tone ?? "gray";
  const accountCount = useBrokerRows().length;
  const menus = MENUS.filter(
    (m) =>
      (desktop || (m.id !== "hotkeys" && m.id !== "sounds")) &&
      (m.id !== "data" || signedIn) &&
      (m.id !== "collector" || collector) &&
      (m.id !== "kiwoom" || brokerMenuAvailable()),
  );
  return (
    <SettingsShell
      place={place}
      firstMenu={shortcutMenu(true)}
      menus={menus}
      menuMark={(id, valueId) => (id === "kiwoom" ? <AccountCountMark valueId={valueId} count={vault === null ? 0 : accountCount} tone={quoteTone} /> : null)}
      menuHeadActions={(id) => (id === "kiwoom" && vault !== null ? <DirectKeysHeadActions /> : id === "sounds" ? <SoundResetButton /> : null)}
      renderMenu={(id) =>
        renderMenuContent(id, vault, desktop, () => {
          close();
          replayCoachTour();
        })
      }
      renderDetail={(detail) => <SettingsDetailBody detail={detail} vault={vault} />}
    />
  );
}
