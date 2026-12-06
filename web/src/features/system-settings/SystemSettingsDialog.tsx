import { type KeyboardEvent, type ReactNode, useEffect, useId, useReducer, useRef } from "react";
import { PublicSystemSettings } from "../../public-mode/PublicSystemSettings";
import { usePublicMode } from "../../public-mode/serverMode";
import { collectorAllowed, useCollectorAccess } from "../../api/collector";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useKiwoomKeys } from "../../api/system";
import { useKiwoomLinkStore, useMockEnvironment } from "../../stores/kiwoomLink";
import { useSelectionStore } from "../../stores/selection";
import { DialogFrame } from "../dialog/DialogParts";
import { AccountMenuContent } from "../account/AccountMenuContent";
import { cancelNicknameEdit } from "../account/nicknameEditing";
import { CollectorBoard } from "../collector-board/CollectorBoard";
import { BellIcon, ChartIcon, ChevronIcon, CloseIcon, CogIcon, DatabaseIcon, InfoIcon, KeyboardIcon, UserIcon, WalletIcon } from "../icons";
import { GeneralMenuContent } from "./GeneralMenuContent";
import { HotkeysMenuContent } from "./HotkeysMenuContent";
import { cancelHotkeyRecording } from "./hotkeyRecording";
import { KeyConnectPanel } from "../../vault-client/KeyConnectPanel";
import { readVaultLocation } from "../../vault-client/config";
import { KiwoomMenuContent } from "./KiwoomMenuContent";
import { KEY_LIST_REFRESH_MS, menuDotTone } from "./kiwoomKeys";
import { groupedMenus, menuAfterKey, type SystemMenuId, visibleMenus } from "./menus";
import { focusTarget, navigate, openNavigation } from "./navigation";
import { ReadOnlyMenuContent } from "./ReadOnlyMenuContent";
import { ScreenerStorageSection } from "./ScreenerStorageSection";
import "./system-settings.css";

const vault = readVaultLocation();

const MENU_ICON: Record<SystemMenuId, ReactNode> = {
  kiwoom: <WalletIcon />,
  general: <CogIcon />,
  hotkeys: <KeyboardIcon />,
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
  return publicMode ? <PublicSystemSettings menu={dialog.menu} /> : <SystemSettingsBody menu={dialog.menu} />;
}

function SystemSettingsBody({ menu }: { menu: SystemMenuId | null }) {
  const close = useSelectionStore((s) => s.closeDialog);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const ids = useId();
  const [{ selected, view }, dispatch] = useReducer(navigate, menu, openNavigation);
  const tone = menuDotTone(useKiwoomLinkStore((s) => s.status), useKiwoomKeys(KEY_LIST_REFRESH_MS).data?.keys);
  const title = useRef<HTMLHeadingElement>(null);
  const tabId = (id: SystemMenuId) => `${ids}-tab-${id}`;
  const showList = desktop || view === "list";
  const showContent = desktop || view === "content";
  const mock = useMockEnvironment();
  const menus = visibleMenus(collectorAllowed(useCollectorAccess()));
  const current = menus.find((m) => m.id === selected) ?? menus[0]!;

  useEffect(() => {
    const target = focusTarget({ selected, view }, desktop);
    if (target.kind === "title") title.current?.focus();
    else document.getElementById(tabId(target.menu))?.focus();
  }, [view, desktop]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = menuAfterKey(current.id, e.key, menus);
    if (!next) return;
    e.preventDefault();
    dispatch({ type: "move", menu: next });
    document.getElementById(tabId(next))?.focus();
  };

  return (
    <DialogFrame solid panelClassName="dialog-raised" labelledBy={`${ids}-title`} width="h-[min(680px,calc(100dvh-48px))] w-[min(940px,calc(100vw-48px))] phone:h-[85dvh]" onClose={(reason) => { if (reason !== "outside" && (cancelHotkeyRecording() || cancelNicknameEdit())) return; close(); }}>
      <div className="sys-dialog flex min-h-0 flex-1 phone:flex-col">
        <h2 id={`${ids}-title`} className="sr-only">시스템 설정</h2>
        {showList && (
          <nav aria-label="시스템 설정 메뉴" className="flex w-[208px] flex-none flex-col gap-1 overflow-y-auto border-r border-line p-3 phone:w-full phone:flex-1 phone:border-r-0 phone:p-0">
            <div className="flex items-center justify-between px-2 pb-2 pt-1 phone:h-12 phone:px-4 phone:pb-0">
              <span aria-hidden="true" className="text-m font-semibold">시스템 설정</span>
              <button type="button" className="icon-btn hidden phone:grid phone:!h-11 phone:!w-11" aria-label="닫기" onClick={close}><CloseIcon /></button>
            </div>
            <div role="tablist" aria-orientation="vertical" aria-label="시스템 설정 메뉴" onKeyDown={onKeyDown} className="flex flex-col">
              {groupedMenus(menus).map(({ group, menus: groupMenus }) => (
                <div key={group} role="presentation" className="flex flex-col gap-0.5 phone:gap-0">
                  <div aria-hidden="true" className="px-2 pb-1 pt-3 text-xs font-semibold text-text-3 phone:bg-surface phone:px-4 phone:py-2">{group}</div>
                  {groupMenus.map((m) => (
                    <button
                      key={m.id}
                      id={tabId(m.id)}
                      type="button"
                      role="tab"
                      disabled={!m.ready}
                      aria-selected={m.id === current.id}
                      aria-controls={showContent ? `${ids}-panel` : undefined}
                      tabIndex={m.id === current.id ? 0 : -1}
                      onClick={() => dispatch({ type: "choose", menu: m.id })}
                      className="flex h-9 items-center gap-2 rounded-s px-2 text-left text-text-2 hover:bg-hover hover:text-text disabled:cursor-not-allowed disabled:text-text-3 disabled:hover:bg-transparent aria-selected:bg-accent-soft aria-selected:font-semibold aria-selected:text-text aria-selected:shadow-[inset_2px_0_0_var(--sel-edge)] phone:h-12 phone:rounded-none phone:border-t phone:border-line phone:px-4 phone:aria-selected:bg-transparent phone:aria-selected:text-text phone:aria-selected:shadow-none"
                    >
                      <span aria-hidden="true" className="flex-none">{MENU_ICON[m.id]}</span>
                      <span className="min-w-0 flex-1 truncate">{m.label}</span>
                      {!m.ready && <span className="flex-none text-xs">준비 중</span>}
                      {m.id === "kiwoom" && <span aria-hidden="true" className="conn-dot" data-tone={tone} />}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </nav>
        )}
        {showContent && (
          <section role="tabpanel" id={`${ids}-panel`} aria-labelledby={showList ? tabId(current.id) : undefined} aria-label={showList ? undefined : current.label} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="flex h-12 flex-none items-center gap-2 border-b border-line px-5 phone:px-2">
              {!desktop && (
                <button type="button" className="icon-btn !h-11 !w-11 flex-none" aria-label="시스템 설정 목록으로" onClick={() => dispatch({ type: "back" })}><span className="rotate-90"><ChevronIcon size={18} /></span></button>
              )}
              <h2 ref={title} tabIndex={-1} className="min-w-0 truncate text-l font-semibold outline-none phone:flex-1 phone:text-center">{current.label}</h2>
              {mock && <span className="ui-badge mock-badge flex-none" data-tone="warning">모의투자</span>}
              <span className="flex-1 phone:hidden" />
              <button type="button" className="icon-btn flex-none phone:!h-11 phone:!w-11" aria-label="닫기" onClick={close}><CloseIcon /></button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-4 phone:px-4">
              {current.id === "kiwoom" ? (vault ? <KeyConnectPanel vault={vault} /> : <KiwoomMenuContent />) : current.id === "collector" ? <CollectorBoard /> : current.id === "account" ? <AccountMenuContent /> : current.id === "hotkeys" ? <HotkeysMenuContent /> : current.id === "general" ? <GeneralMenuContent /> : current.id === "data" ? (
                <div className="flex flex-col gap-4">
                  <ScreenerStorageSection />
                  <ReadOnlyMenuContent menu="data" />
                </div>
              ) : current.id === "about" ? <ReadOnlyMenuContent menu="about" /> : null}
            </div>
          </section>
        )}
      </div>
    </DialogFrame>
  );
}
