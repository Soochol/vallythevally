import type { ReactNode } from "react";
import { collectorAllowed, useCollectorAccess } from "../session/collectorApi";
import { DESKTOP_QUERY, useMediaQuery } from "../lib/media";
import { useReplayCoachTour } from "../features/coach/useReplayCoachTour";
import { CollectorBoard } from "../features/collector-board/CollectorBoard";
import { ChartIcon, CogIcon, DatabaseIcon, KeyboardIcon, UserIcon, WalletIcon } from "../ui/icons";
import { SetupBundleSection } from "../features/setup-bundle/SetupBundleSection";
import { DensitySection } from "../features/system-settings/DensitySection";
import { HotkeysMenuContent } from "../features/system-settings/HotkeysMenuContent";
import { SettingsDetailBody } from "../features/system-settings/SettingsDetailBody";
import { SettingsShell, type ShellMenu } from "../features/system-settings/SettingsShell";
import { ThemeSection } from "../features/system-settings/ThemeSection";
import { ZoomHintSection } from "../features/system-settings/ZoomHintSection";
import { shortcutMenu, type SystemMenuId } from "../lib/settingsMenus";
import type { SettingsPlace } from "../lib/settingsPlace";
import { useAccountStore } from "../stores/account";
import { useSelectionStore } from "../stores/selection";
import { DirectKeysPanel } from "../features/direct-feed/DirectKeysPanel";
import { readDirectEnabled } from "../feed/direct/config";
import { usePublicQuoteLink } from "../features/account-menu/publicQuoteLink";
import { readVaultLocation, type VaultLocation } from "../vault-client/config";
import { PublicAccountMenu } from "./PublicAccountMenu";

type PublicMenuId = Extract<SystemMenuId, "general" | "hotkeys" | "data" | "collector" | "account" | "kiwoom">;

const MENUS: readonly (ShellMenu & { readonly id: PublicMenuId })[] = [
  { id: "kiwoom", label: "증권사 · 계좌", icon: <WalletIcon />, ready: true, group: "연결" },
  { id: "general", label: "화면", icon: <CogIcon />, ready: true, group: "화면" },
  { id: "hotkeys", label: "단축키", icon: <KeyboardIcon />, ready: true, group: "화면" },
  { id: "account", label: "계정", icon: <UserIcon />, ready: true, group: "계정" },
  { id: "data", label: "데이터", icon: <DatabaseIcon />, ready: true, group: "계정" },
  { id: "collector", label: "수집 현황판", icon: <ChartIcon size={16} />, ready: true, group: "계정" },
];

function renderMenuContent(id: SystemMenuId, vault: VaultLocation | null, desktop: boolean, onReplayCoach: () => void): ReactNode {
  switch (id) {
    case "general":
      return (
        <div className="sys-stack">
          <ThemeSection />
          <DensitySection />
          <ZoomHintSection />
          {desktop && (
            <section aria-label="화면 안내" className="sys-section border-t border-line">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-m font-semibold text-text">화면 안내</h3>
                  <p className="text-s mt-0.5 text-text-2">주요 기능과 레이아웃 틀·관심종목 묶음·키 연결 위치를 다시 둘러봅니다.</p>
                </div>
                <button type="button" className="btn flex-none" onClick={onReplayCoach}>
                  화면 안내 다시 보기
                </button>
              </div>
            </section>
          )}
        </div>
      );
    case "hotkeys":
      return <HotkeysMenuContent />;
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
  const menus = MENUS.filter((m) => (m.id !== "data" || signedIn) && (m.id !== "collector" || collector) && (m.id !== "kiwoom" || (vault !== null && readDirectEnabled())));
  return (
    <SettingsShell
      place={place}
      firstMenu={shortcutMenu(true)}
      menus={menus}
      menuMark={(id) => (id === "kiwoom" ? <span aria-hidden="true" className="conn-dot" data-tone={quoteTone} /> : null)}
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
