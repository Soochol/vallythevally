import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";
import { collectorAllowed, useCollectorAccess } from "../api/collector";
import { DESKTOP_QUERY, useMediaQuery } from "../lib/media";
import { DialogFrame } from "../features/dialog/DialogParts";
import { useReplayCoachTour } from "../features/coach/useReplayCoachTour";
import { CollectorBoard } from "../features/collector-board/CollectorBoard";
import { ChartIcon, ChevronIcon, CloseIcon, CogIcon, DatabaseIcon, KeyboardIcon, UserIcon } from "../features/icons";
import { SetupBundleSection } from "../features/setup-bundle/SetupBundleSection";
import { DensitySection } from "../features/system-settings/DensitySection";
import { HotkeysMenuContent } from "../features/system-settings/HotkeysMenuContent";
import { ThemeSection } from "../features/system-settings/ThemeSection";
import { ZoomHintSection } from "../features/system-settings/ZoomHintSection";
import { cancelHotkeyRecording } from "../features/system-settings/hotkeyRecording";
import { shortcutMenu, type SystemMenuId } from "../features/system-settings/menus";
import { useAccountStore } from "../stores/account";
import { useSelectionStore } from "../stores/selection";
import { BrokerHeadMenu } from "../features/direct-feed/BrokerHeadMenu";
import { DirectKeysPanel } from "../features/direct-feed/DirectKeysPanel";
import { readDirectEnabled } from "../feed/direct/config";
import { KeyConnectPanel } from "../vault-client/KeyConnectPanel";
import { readVaultLocation } from "../vault-client/config";
import { PublicAccountMenu } from "./PublicAccountMenu";

type PublicMenuId = Extract<SystemMenuId, "general" | "hotkeys" | "data" | "collector" | "account" | "kiwoom">;

const MENUS: readonly { id: PublicMenuId; label: string; icon: ReactNode }[] = [
  { id: "general", label: "일반", icon: <CogIcon /> },
  { id: "hotkeys", label: "단축키", icon: <KeyboardIcon /> },
  { id: "data", label: "데이터", icon: <DatabaseIcon /> },
  { id: "collector", label: "수집 현황판", icon: <ChartIcon size={16} /> },
  { id: "account", label: "계정", icon: <UserIcon /> },
  { id: "kiwoom", label: "증권사 · 계좌", icon: <UserIcon /> },
];

function renderMenuContent(
  id: PublicMenuId,
  vault: ReturnType<typeof readVaultLocation>,
  desktop: boolean,
  onReplayCoach: () => void,
): ReactNode {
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
      if (!vault) return null;
      return readDirectEnabled() ? <DirectKeysPanel vault={vault} /> : <KeyConnectPanel vault={vault} />;
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}

export function PublicSystemSettings({ menu }: { menu: SystemMenuId | null }) {
  const vault = readVaultLocation();
  const close = useSelectionStore((s) => s.closeDialog);
  const replayCoachTour = useReplayCoachTour();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const ids = useId();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const collector = collectorAllowed(useCollectorAccess());
  const menus = MENUS.filter((m) => (m.id !== "data" || signedIn) && (m.id !== "collector" || collector) && (m.id !== "kiwoom" || vault !== null));
  const [selected, setSelected] = useState<PublicMenuId>(() => MENUS.find((m) => m.id === (menu ?? shortcutMenu(true)))?.id ?? "general");
  const [view, setView] = useState<"list" | "content">(() => (menu !== null ? "content" : "list"));
  const title = useRef<HTMLHeadingElement>(null);
  const current = menus.find((m) => m.id === selected) ?? menus[0]!;
  const tabId = (id: PublicMenuId) => `${ids}-tab-${id}`;
  const showList = desktop || view === "list";
  const showContent = desktop || view === "content";

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = menus.findIndex((m) => m.id === current.id);
    let nextIdx = -1;
    if (e.key === "ArrowDown") nextIdx = (idx + 1) % menus.length;
    else if (e.key === "ArrowUp") nextIdx = (idx - 1 + menus.length) % menus.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = menus.length - 1;
    if (nextIdx < 0) return;
    e.preventDefault();
    const next = menus[nextIdx]!.id;
    setSelected(next);
    document.getElementById(tabId(next))?.focus();
  };

  return (
    <DialogFrame solid panelClassName="dialog-raised" labelledBy={`${ids}-title`} width="h-[min(680px,calc(100dvh-48px))] w-[min(940px,calc(100vw-48px))] phone:h-[85dvh]" onClose={(reason) => { if (reason !== "outside" && cancelHotkeyRecording()) return; close(); }}>
      <div className="sys-dialog flex min-h-0 flex-1 phone:flex-col">
        <h2 id={`${ids}-title`} className="sr-only">시스템 설정</h2>
        {showList && (
          <nav aria-label="시스템 설정 메뉴" className="sys-nav w-[208px] flex-none overflow-y-auto border-r border-line phone:w-full phone:flex-1 phone:border-r-0">
            <div className="flex items-center justify-between px-2 pb-2 pt-1 phone:h-12 phone:px-4 phone:pb-0">
              <span aria-hidden="true" className="text-m font-semibold">시스템 설정</span>
              <button type="button" className="icon-btn hidden phone:grid phone:!h-11 phone:!w-11" aria-label="닫기" onClick={close}><CloseIcon /></button>
            </div>
            <div role="tablist" aria-orientation="vertical" aria-label="시스템 설정 메뉴" onKeyDown={onKeyDown} className="flex flex-col gap-0.5 phone:gap-0">
              {menus.map((m) => (
                <button
                  key={m.id}
                  id={tabId(m.id)}
                  type="button"
                  role="tab"
                  aria-selected={m.id === current.id}
                  aria-controls={showContent ? `${ids}-panel` : undefined}
                  tabIndex={m.id === current.id ? 0 : -1}
                  onClick={() => { setSelected(m.id); setView("content"); }}
                  className="sys-nav-tab flex items-center gap-2 rounded-s text-left text-text-2 hover:bg-hover hover:text-text aria-selected:bg-hover aria-selected:font-semibold aria-selected:text-text aria-selected:shadow-[inset_2px_0_0_var(--accent)] phone:rounded-none phone:border-t phone:border-line phone:aria-selected:bg-transparent phone:aria-selected:text-text phone:aria-selected:shadow-none"
                >
                  <span aria-hidden="true" className="flex-none">{m.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{m.label}</span>
                </button>
              ))}
            </div>
          </nav>
        )}
        {showContent && (
          <section role="tabpanel" id={`${ids}-panel`} aria-labelledby={showList ? tabId(current.id) : undefined} aria-label={showList ? undefined : current.label} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="sys-head flex flex-none items-center gap-2 border-b border-line">
              {!desktop && (
                <button type="button" className="icon-btn !h-11 !w-11 flex-none" aria-label="시스템 설정 목록으로" onClick={() => setView("list")}><span className="rotate-90"><ChevronIcon size={18} /></span></button>
              )}
              <h2 ref={title} tabIndex={-1} className="min-w-0 truncate text-l font-semibold outline-none phone:flex-1 phone:text-center">{current.label}</h2>
              <span className="flex-1 phone:hidden" />
              {current.id === "kiwoom" && vault !== null && readDirectEnabled() && <BrokerHeadMenu vault={vault} />}
              <button type="button" className="icon-btn flex-none phone:!h-11 phone:!w-11" aria-label="닫기" onClick={close}><CloseIcon /></button>
            </header>
            <div className="sys-body min-h-0 flex-1 overflow-y-auto">
              {renderMenuContent(current.id, vault, desktop, () => {
                close();
                replayCoachTour();
              })}
            </div>
          </section>
        )}
      </div>
    </DialogFrame>
  );
}
