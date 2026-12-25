import type { ReactNode } from "react";
import { PublicSystemSettings } from "../../public-mode/PublicSystemSettings";
import { usePublicMode } from "../../api/serverMode";
import { collectorAllowed, useCollectorAccess } from "../../session/collectorApi";
import { useKiwoomKeys } from "../../session/system";
import { useKiwoomLinkStore, useMockEnvironment } from "../../stores/kiwoomLink";
import { useSelectionStore } from "../../stores/selection";
import { CollectorBoard } from "../collector-board/CollectorBoard";
import { BellIcon, ChartIcon, DatabaseIcon, InfoIcon, KeyboardIcon, MonitorIcon, SoundIcon, UserIcon, WalletIcon } from "../../ui/icons";
import { AccountCountMark } from "./AccountCountMark";
import { GeneralMenuContent } from "./GeneralMenuContent";
import { HotkeysMenuContent } from "./HotkeysMenuContent";
import { KiwoomMenuContent } from "./KiwoomMenuContent";
import { KEY_LIST_REFRESH_MS, menuDotTone } from "./kiwoomKeys";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { FIRST_MENU, type SystemMenuId, visibleMenus } from "../../lib/settingsMenus";
import type { SettingsPlace } from "../../lib/settingsPlace";
import { ReadOnlyMenuContent } from "./ReadOnlyMenuContent";
import { ScreenerStorageSection } from "./ScreenerStorageSection";
import { SettingsDetailBody } from "./SettingsDetailBody";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsShell } from "./SettingsShell";
import { SoundMenuContent, SoundResetButton } from "../sound-settings/SoundMenuContent";

const MENU_ICON: Record<SystemMenuId, ReactNode> = {
  kiwoom: <WalletIcon />,
  general: <MonitorIcon />,
  hotkeys: <KeyboardIcon />,
  sounds: <SoundIcon />,
  data: <DatabaseIcon />,
  collector: <ChartIcon size={16} />,
  account: <UserIcon />,
  about: <InfoIcon />,
  telegram: <BellIcon />,
};

export function SystemSettingsDialog() {
  const dialog = useSelectionStore((s) => s.dialog);
  const publicMode = usePublicMode();
  if (dialog?.kind !== "system-settings") return null;
  return publicMode ? <PublicSystemSettings place={dialog.place} /> : <SystemSettingsBody place={dialog.place} />;
}

function renderMenu(id: SystemMenuId, desktop: boolean): ReactNode {
  switch (id) {
    case "kiwoom":
      return <KiwoomMenuContent />;
    case "collector":
      return <CollectorBoard />;
    case "hotkeys":
      return desktop ? <HotkeysMenuContent /> : null;
    case "sounds":
      return desktop ? <SoundMenuContent /> : null;
    case "general":
      return <GeneralMenuContent />;
    case "data":
      return desktop ? (
        <div className="sys-groups">
          <SettingsGroup title="일봉">
            <ScreenerStorageSection />
          </SettingsGroup>
          <ReadOnlyMenuContent menu="data" />
        </div>
      ) : null;
    case "about":
      return desktop ? <ReadOnlyMenuContent menu="about" /> : null;
    default:
      return null;
  }
}

function SystemSettingsBody({ place }: { place: SettingsPlace }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const keys = useKiwoomKeys(KEY_LIST_REFRESH_MS).data?.keys;
  const tone = menuDotTone(useKiwoomLinkStore((s) => s.status), keys);
  const mock = useMockEnvironment();
  const menus = visibleMenus(collectorAllowed(useCollectorAccess()), { phone: !desktop }).map((m) => ({
    id: m.id,
    label: m.label,
    ready: m.ready,
    group: m.group,
    icon: MENU_ICON[m.id],
  }));
  return (
    <SettingsShell
      place={place}
      firstMenu={FIRST_MENU}
      menus={menus}
      menuMark={(id, valueId) => (id === "kiwoom" ? <AccountCountMark valueId={valueId} count={keys?.length ?? 0} tone={tone} /> : null)}
      headExtra={mock ? <span className="ui-badge flex-none font-medium" data-tone="warning">모의투자</span> : null}
      menuHeadActions={(id) => (id === "sounds" ? <SoundResetButton /> : null)}
      renderMenu={(id) => renderMenu(id, desktop)}
      renderDetail={(detail) => <SettingsDetailBody detail={detail} vault={null} />}
    />
  );
}
