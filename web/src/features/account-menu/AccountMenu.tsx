import { type KeyboardEvent, lazy, type RefObject, Suspense, useEffect, useRef, useState } from "react";
import { chooseThemeMode, type ThemeMode } from "../../persist/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import { useReplayCoachTour } from "../coach/useReplayCoachTour";
import { ExternalLinkIcon, GearIcon, InfoIcon, KeyboardIcon, MoonIcon, SunIcon, UserIcon, WalletIcon } from "../../ui/icons";

const AccountMenuLevelHead = lazy(() => import("./AccountMenuLevelHead"));
import { useWizardStore } from "../../stores/setupWizardOpen";
import { openSystemSettings } from "../system-settings/open";
import { Kbd } from "../ui/Kbd";
import { rovingTarget } from "../ui/roving";
import { ATTRIBUTION_URL } from "../status/attribution";
import { AccountAvatar } from "./AccountAvatar";
import type { AccountMenuItemId, AccountMenuView, KeyStorage } from "./accountMenuView";
import { LogoutConfirm } from "./LogoutConfirm";
import "./account-menu.css";

const ITEM_SELECTOR = '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled), .acct-me-rule > summary, .acct-body[data-sheet] button:not(:disabled)';

const STORAGE_TEXT: Record<KeyStorage, string> = { browser_vault: "키는 브라우저 금고에 보관", keychain: "키는 PC 키체인에 보관" };

const ITEM_GLYPHS: Record<AccountMenuItemId, typeof UserIcon> = { account: UserIcon, kiwoom: WalletIcon, general: GearIcon };

const THEMES: readonly { mode: ThemeMode; label: string; Glyph: typeof SunIcon }[] = [
  { mode: "dark", label: "다크", Glyph: MoonIcon },
  { mode: "light", label: "화이트", Glyph: SunIcon },
];

const VARIANTS = {
  menu: { itemRole: "menuitem", themeRole: "menuitemradio", themeSelection: "checked", showKeyHints: true, showHotkeys: true, showChartCredit: true },
  sheet: { itemRole: undefined, themeRole: undefined, themeSelection: "pressed", showKeyHints: false, showHotkeys: false, showChartCredit: false },
} as const;

export function moveMenuFocus(root: HTMLElement | null, key: string): boolean {
  if (root === null) return false;
  const items = [...root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)];
  const current = items.findIndex((item) => item === document.activeElement);
  const next = rovingTarget(items.map(() => false), current, key);
  if (next === null) return false;
  items[next]?.focus({ preventScroll: true });
  return true;
}

interface Props {
  view: AccountMenuView;
  onDone(): void;
  panel?: RefObject<HTMLElement | null>;
  showReplay?: boolean;
  sheet?: boolean;
}

export function AccountMenuBody({ view, onDone, panel, showReplay = true, sheet = false }: Props) {
  const mode = useThemeMode();
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const logoutBusy = useRef(false);
  const logoutItem = useRef<HTMLButtonElement>(null);
  const focusBack = useRef(false);
  const replayCoachTour = useReplayCoachTour();
  const { head, key, items } = view;
  const variant = VARIANTS[sheet ? "sheet" : "menu"];
  const itemRole = variant.itemRole;

  const cancelConfirm = () => {
    if (logoutBusy.current) return;
    focusBack.current = true;
    setConfirmingLogout(false);
  };

  useEffect(() => {
    if (confirmingLogout || !focusBack.current) return;
    focusBack.current = false;
    logoutItem.current?.focus({ preventScroll: true });
  }, [confirmingLogout]);

  const run = (action: () => void) => { onDone(); action(); };

  const startKeyAction = () => {
    if (key.action === "start_wizard") run(() => useWizardStore.getState().show());
    else run(() => openSystemSettings("kiwoom"));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && moveMenuFocus(panel?.current ?? event.currentTarget, event.key)) event.preventDefault();
  };

  const defaultHead = (
    <div className="acct-head">
      <AccountAvatar mark={view.trigger.mark} size={28} badge />
      <div className="acct-head-text">
        <b title={head.title}>{head.title}</b>
        <span>{head.sub}</span>
      </div>
    </div>
  );

  const showLevelCard = !sheet && !head.local;

  return (
    <>
    <div className="acct-body" data-sheet={sheet ? "" : undefined} onKeyDown={onKeyDown}>
      {showLevelCard ? (
        <Suspense fallback={defaultHead}>
          <AccountMenuLevelHead title={head.title} fallback={defaultHead} />
        </Suspense>
      ) : (
        defaultHead
      )}
      <section aria-label="시세 연결" className="acct-key" data-tone={key.tone}>
        <div className="acct-key-line">
          <span className="conn-dot" data-tone={key.tone} aria-hidden="true" />
          <span>{key.title}</span>
          <span className="acct-key-storage">{STORAGE_TEXT[key.storage]}</span>
        </div>
        {key.detail !== null && <p>{key.detail}</p>}
        {key.action !== null && (
          <button type="button" role={itemRole} className="btn acct-key-action" onClick={startKeyAction}>
            {key.action === "start_wizard" ? "키 등록 시작" : "고치기"}
          </button>
        )}
      </section>
      <div className="acct-items">
        {items.map((item) => {
          const Glyph = ITEM_GLYPHS[item.id];
          return (
            <button key={item.id} type="button" role={itemRole} className="acct-item" onClick={() => run(() => openSystemSettings(item.menu))}>
              <span className="acct-item-label"><span className="grid w-4 flex-none place-items-center" aria-hidden="true"><Glyph size={14} /></span>{item.label}</span>
              {variant.showKeyHints && item.hint && <Kbd aria-hidden="true">{item.hint}</Kbd>}
            </button>
          );
        })}
        {variant.showHotkeys && (
          <button type="button" role={itemRole} className="acct-item" onClick={() => run(() => openSystemSettings("hotkeys"))}>
            <span className="acct-item-label"><span className="grid w-4 flex-none place-items-center" aria-hidden="true"><KeyboardIcon size={14} /></span>단축키</span>
          </button>
        )}
        {showReplay && (
          <button type="button" role={itemRole} className="acct-item" onClick={() => run(replayCoachTour)}>
            <span className="acct-item-label"><span className="grid w-4 flex-none place-items-center" aria-hidden="true"><InfoIcon size={14} /></span>화면 안내 다시 보기</span>
          </button>
        )}
      </div>
      <div className="acct-theme-row">
        <span aria-hidden="true">화면</span>
        <div role="group" aria-label="화면 색" className="acct-theme">
          {THEMES.map(({ mode: value, label, Glyph }) => (
            <button key={value} type="button" role={variant.themeRole} aria-checked={variant.themeSelection === "checked" ? mode === value : undefined} aria-pressed={variant.themeSelection === "pressed" ? mode === value : undefined} data-selected={mode === value ? "" : undefined} className="acct-theme-item" onClick={() => chooseThemeMode(value)}>
              <Glyph size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
      {view.canLogout && (
        <div className="acct-items acct-items-last">
          <button ref={logoutItem} type="button" role={itemRole} className="acct-item acct-logout" onClick={() => setConfirmingLogout(true)}>
            <span className="acct-item-label"><span className="grid w-4 flex-none place-items-center" aria-hidden="true"><ExternalLinkIcon size={14} /></span>로그아웃</span>
          </button>
        </div>
      )}
      {variant.showChartCredit && (
        <a role={itemRole} href={ATTRIBUTION_URL} target="_blank" rel="noopener" className="acct-credit">Charts by TradingView</a>
      )}
    </div>
    {confirmingLogout && (
      <LogoutConfirm
        storage={key.storage}
        onCancel={cancelConfirm}
        onDone={onDone}
        onBusyChange={(busy) => { logoutBusy.current = busy; }}
      />
    )}
    </>
  );
}
