import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { THEME_MODE_OPTIONS } from "../../persist/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import { menuAfterKey, type SystemMenuId } from "../../lib/settingsMenus";
import { focusAfterLayoutChange, focusAfterMove, menuOfPlace, placeAbove, type SettingsDetail, type SettingsFocus, type SettingsPlace } from "../../lib/settingsPlace";
import { useSelectionStore } from "../../stores/selection";
import { DialogFrame } from "../../ui/DialogParts";
import { ChevronIcon, CloseIcon } from "../../ui/icons";
import { useSettingsDetailTitle } from "./detailTitle";
import { SettingsNavWho } from "./SettingsNavWho";
import { cancelHotkeyRecording } from "./hotkeyRecording";
import { toward } from "../../lib/josa";
import { useSlidingPlate } from "../overlay/slidingPlate";

export interface ShellMenu {
  readonly id: SystemMenuId;
  readonly label: string;
  readonly icon: ReactNode;
  readonly ready: boolean;
  readonly group: string;
}

interface SettingsShellProps {
  readonly place: SettingsPlace;
  readonly firstMenu: SystemMenuId;
  readonly menus: readonly ShellMenu[];
  readonly menuMark?: (id: SystemMenuId, valueId: string) => ReactNode;
  readonly menuHeadActions?: (id: SystemMenuId) => ReactNode;
  readonly headExtra?: ReactNode;
  readonly renderMenu: (id: SystemMenuId) => ReactNode;
  readonly renderDetail: (detail: SettingsDetail) => ReactNode;
}

const DIALOG_TITLE = "시스템 설정";
const PHONE_LIST_BACK = "시스템 설정 목록으로";

const groupsOf = (menus: readonly ShellMenu[]): readonly (readonly ShellMenu[])[] =>
  menus.reduce<ShellMenu[][]>((groups, menu) => {
    const last = groups.at(-1);
    if (last !== undefined && last[0]!.group === menu.group) last.push(menu);
    else groups.push([menu]);
    return groups;
  }, []);

const placeKeyOf = (place: SettingsPlace): string => {
  if (place.at === "home") return "home";
  if (place.at === "menu") return `menu:${place.menu}`;
  return `detail:${place.detail.kind}:${place.detail.kind === "account" ? place.detail.keyId : ""}`;
};

const chosenTab = (box: HTMLElement) => box.querySelector<HTMLElement>("[role=tab][aria-selected=true]");

function MenuTabs({ onKeyDown, children }: { readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void; readonly children: ReactNode }) {
  const { box, plate } = useSlidingPlate<HTMLDivElement>("y", chosenTab);
  return (
    <div ref={box} role="tablist" aria-orientation="vertical" aria-label="시스템 설정 메뉴" onKeyDown={onKeyDown} className="sys-nav-tabs">
      <span ref={plate} className="ind-find-plate sys-nav-plate" aria-hidden="true" />
      {children}
    </div>
  );
}

export function SettingsShell({ place, firstMenu, menus, menuMark, menuHeadActions, headExtra, renderMenu, renderDetail }: SettingsShellProps) {
  const close = useSelectionStore((s) => s.closeDialog);
  const open = useSelectionStore((s) => s.openSystemSettings);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const layout = desktop ? "desktop" : "phone";
  const themeMode = useThemeMode();
  const themeLabel = THEME_MODE_OPTIONS.find((option) => option.value === themeMode)?.label;
  const ids = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const nav = useRef<HTMLElement>(null);
  const panel = useRef<HTMLElement>(null);
  const previous = useRef<SettingsPlace | null>(null);
  const previousLayout = useRef(layout);
  const [cursor, setCursor] = useState<SystemMenuId>(() => menuOfPlace(place, firstMenu));
  const tabId = (id: SystemMenuId) => `${ids}-tab-${id}`;
  const placeMenu = menuOfPlace(place, firstMenu);
  const selected = place.at === "home" ? cursor : placeMenu;
  const current = menus.find((m) => m.id === selected) ?? menus.find((m) => m.id === firstMenu) ?? menus[0]!;
  const detail = place.at === "detail" ? place.detail : null;
  const detailTitle = useSettingsDetailTitle(detail);
  const showList = desktop || place.at === "home";
  const showContent = desktop || place.at !== "home";
  const above = placeAbove(place, layout);
  const placeKey = placeKeyOf(place);

  useEffect(() => {
    if (place.at !== "home") setCursor(placeMenu);
  }, [place.at, placeMenu]);

  useEffect(() => {
    const layoutChanged = previousLayout.current !== layout;
    previousLayout.current = layout;
    const target: SettingsFocus = layoutChanged ? focusAfterLayoutChange(place, layout) : focusAfterMove(previous.current, place, layout);
    previous.current = place;
    const focusTab = () => document.getElementById(tabId(current.id))?.focus();
    switch (target.kind) {
      case "title":
        return title.current?.focus();
      case "tab":
        return focusTab();
      case "opener": {
        if (nav.current?.contains(document.activeElement)) return;
        const opener = panel.current?.querySelector<HTMLElement>(`[data-opens="${CSS.escape(target.key)}"]`);
        if (opener) return opener.focus();
        return desktop ? focusTab() : title.current?.focus();
      }
      case "keep":
        return;
    }
  }, [placeKey, layout]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = menuAfterKey(current.id, e.key, menus);
    if (!next) return;
    e.preventDefault();
    setCursor(next);
    if (desktop) open({ at: "menu", menu: next });
    document.getElementById(tabId(next))?.focus();
  };

  const onClose = (reason?: "escape" | "outside") => {
    if (reason !== "outside" && cancelHotkeyRecording()) return;
    if (reason === "escape" && above !== null) return open(above);
    if (reason === "outside" && desktop && detail !== null) return;
    close();
  };

  const backLabel = detail !== null ? `${toward(current.label)} 돌아가기` : PHONE_LIST_BACK;
  const showBack = above !== null && (detail !== null || !desktop);
  const headActions = detail === null ? menuHeadActions?.(current.id) : null;

  return (
    <DialogFrame solid plain panelClassName={desktop ? "sys-window sys-drops" : "sys-window"} labelledBy={`${ids}-title`} width="phone:h-[85dvh]" onClose={onClose}>
      <div className="sys-dialog flex min-h-0 flex-1 phone:flex-col">
        <h2 id={`${ids}-title`} className="sr-only">{DIALOG_TITLE}</h2>
        {showList && (
          <nav ref={nav} aria-label="시스템 설정 메뉴" className="sys-nav">
            <div className="sys-nav-title">
              <span aria-hidden="true">{DIALOG_TITLE}</span>
              <button type="button" className="icon-btn hidden phone:grid phone:!h-11 phone:!w-11" aria-label="닫기" onClick={close}><CloseIcon /></button>
            </div>
            {!desktop && <SettingsNavWho />}
            <MenuTabs onKeyDown={onKeyDown}>
              {groupsOf(menus).map((group) => (
                <div key={group[0]!.group} role="presentation" className="sys-nav-group">
                  {!desktop && <span aria-hidden="true" className="sys-nav-label">{group[0]!.group}</span>}
                  {group.map((m) => (
                    <button
                      key={m.id}
                      id={tabId(m.id)}
                      type="button"
                      role="tab"
                      disabled={!m.ready}
                      aria-selected={m.id === current.id}
                      aria-describedby={m.id === "general" || m.id === "kiwoom" ? `${ids}-value-${m.id}` : undefined}
                      aria-controls={showContent ? `${ids}-panel` : undefined}
                      tabIndex={m.id === current.id ? 0 : -1}
                      onClick={() => open({ at: "menu", menu: m.id })}
                      className="sys-nav-tab"
                    >
                      <span aria-hidden="true" className="grid w-4 flex-none place-items-center">{m.icon}</span>
                      <span className="min-w-0 flex-1 truncate">{m.label}</span>
                      {!m.ready && <span className="ml-auto flex-none text-xs text-text-3">준비 중</span>}
                      {m.id === "general" && <span id={`${ids}-value-${m.id}`} aria-hidden="true" className="sys-nav-value">{themeLabel}</span>}
                      {menuMark?.(m.id, `${ids}-value-${m.id}`)}
                    </button>
                  ))}
                </div>
              ))}
            </MenuTabs>
          </nav>
        )}
        {showContent && (
          <section
            ref={panel}
            role="tabpanel"
            id={`${ids}-panel`}
            aria-labelledby={detail !== null ? `${ids}-head` : showList ? tabId(current.id) : undefined}
            aria-label={detail !== null || showList ? undefined : current.label}
            className="sys-pane flex min-h-0 min-w-0 flex-1 flex-col"
          >
            <header className="sys-head">
              {showBack && (
                <button type="button" className={desktop ? "sys-back" : "icon-btn !h-11 !w-11 flex-none"} aria-label={backLabel} onClick={() => open(above!)}>
                  <span className="rotate-90"><ChevronIcon size={18} /></span>
                  {detail !== null && desktop && <span aria-hidden="true">{current.label}</span>}
                </button>
              )}
              {detail !== null && desktop && <span aria-hidden="true" className="sys-crumb-sep">/</span>}
              <h2 id={`${ids}-head`} ref={title} tabIndex={-1} className="sys-title">{detail !== null ? detailTitle : current.label}</h2>
              {headExtra}
              <span className="flex-1 phone:hidden" />
              {headActions !== null && headActions !== undefined && <div className="sys-head-actions">{headActions}</div>}
              <button type="button" className="icon-btn flex-none phone:!h-11 phone:!w-11" aria-label="닫기" onClick={close}><CloseIcon /></button>
            </header>
            <div key={detail === null ? current.id : placeKey} className="sys-body min-h-0 flex-1 overflow-y-auto">{detail !== null ? renderDetail(detail) : renderMenu(current.id)}</div>
          </section>
        )}
      </div>
    </DialogFrame>
  );
}
