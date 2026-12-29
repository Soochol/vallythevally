import { SlidingPlate } from "../overlay/PagePlate";
import { useEffect, useRef, useState } from "react";
import { usePublicMode } from "../../api/serverMode";
import { SYSTEM_MENUS, type SystemMenuId } from "../../lib/settingsMenus";
import { chooseThemeMode, THEME_MODE_OPTIONS } from "../../persist/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { brokerMenuAvailable } from "../../vault-client/config";
import { AccountAvatar } from "../account-menu/AccountAvatar";
import { LogoutConfirm } from "../account-menu/LogoutConfirm";
import { usePublicQuoteLink } from "../account-menu/publicQuoteLink";
import { useAccountMenuView } from "../account-menu/useAccountMenuView";
import { useOrderAccount } from "../order/useOrderAccount";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import type { PhoneScreenProps } from "../phone-shell/registry";
import type { PhoneDensity } from "../phone-ui/types";
import { Attribution } from "../status/attribution";
import { openSystemSettings } from "../system-settings/open";
import { MeAccountSection } from "./MeAccountSection";
import { PhoneMeMenu } from "./PhoneMeMenu";
import { isPersonalEngineReachable } from "./meAccountModel";
import {
  formatPhoneBrokerStatus,
  formatPhoneQuoteStatus,
  type PhoneMeSheet,
  type PhoneMeView,
} from "./meModel";
import "./phone-me.css";

const PHONE_DENSITY_OPTIONS = [
  { value: "compact", label: "촘촘" },
  { value: "normal", label: "보통" },
  { value: "spacious", label: "여유" },
] as const satisfies readonly { readonly value: PhoneDensity; readonly label: string }[];

const SETTINGS_MENU_IDS: readonly SystemMenuId[] = [...SYSTEM_MENUS.map((menu) => menu.id), "account"];

function PhoneMeSettings({
  active,
  liveActive,
  scrollRef,
  section,
  onOpenStock,
  onSetSection,
}: PhoneScreenProps) {
  const [view, setView] = useState<PhoneMeView>("list");
  const [sheet, setSheet] = useState<PhoneMeSheet>(null);
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const logoutBusy = useRef(false);

  useEffect(() => {
    if (!active || section === null || section === "settings") return;
    const menu = SETTINGS_MENU_IDS.find((id) => id === section);
    if (menu) openSystemSettings(menu);
    onSetSection("settings");
  }, [active, section, onSetSection]);

  const accountMenuView = useAccountMenuView();
  const publicMode = usePublicMode();
  const canOpenBrokerSettings = !publicMode || brokerMenuAvailable();
  const connection = useRealtimeStore((s) => s.connection);
  const link = useKiwoomLinkStore((s) => s.status);
  const publicLink = usePublicQuoteLink();
  const orderAccount = useOrderAccount();
  const themeMode = useThemeMode();
  const density = usePhoneShellStore((s) => s.density);
  const setDensity = usePhoneShellStore((s) => s.setDensity);

  const quoteStatus = formatPhoneQuoteStatus({ connection, link, publicLink, publicMode });
  const brokerReachable = isPersonalEngineReachable({ publicMode, connection });
  const brokerStatusText = formatPhoneBrokerStatus({
    reachable: brokerReachable,
    accountState: orderAccount.current?.state ?? null,
    tail: orderAccount.current?.tail ?? null,
  });

  if (view === "broker") {
    return (
      <div className="phone-shell-screen" data-testid="phone-me-screen" data-me-view="broker">
        <div className="phone-me-subhead">
          <button
            type="button"
            className="phone-me-subhead-back"
            data-testid="phone-me-broker-back"
            onClick={() => setView("list")}
          >
            <ChevronLeftIcon size={16} />
            <span>설정</span>
          </button>
          <h2 className="phone-me-subhead-title">증권사 계좌</h2>
          {canOpenBrokerSettings ? (
            <button
              type="button"
              className="phone-me-subhead-action"
              onClick={() => openSystemSettings("kiwoom")}
            >
              연결 설정
            </button>
          ) : (
            <span className="phone-me-subhead-spacer" aria-hidden="true" />
          )}
        </div>
        <div ref={scrollRef} className="phone-shell-scroll">
          <MeAccountSection
            active={active}
            liveActive={liveActive}
            onOpenStock={(symbol) => onOpenStock(symbol)}
          />
        </div>
      </div>
    );
  }

  const mark = accountMenuView?.trigger.mark ?? { kind: "local" as const };
  const profileTitle = accountMenuView?.head.title ?? "계정";
  const profileSub = accountMenuView?.head.sub ?? "계정 상태를 확인하지 못했습니다";

  return (
    <div className="phone-shell-screen" data-testid="phone-me-screen" data-me-view="list">
      <div ref={scrollRef} className="phone-shell-scroll">
        <div className="phone-me-flat">
          <section aria-label="계정" className="phone-me-profile" data-testid="phone-me-profile">
            <AccountAvatar mark={mark} size={40} />
            <div className="phone-me-profile-meta">
              <strong className="phone-me-profile-title">{profileTitle}</strong>
              <span className="phone-me-profile-sub">{profileSub}</span>
            </div>
          </section>

          <section aria-label="연결" className="phone-me-group">
            <h2 className="phone-me-group-label">연결</h2>
            {canOpenBrokerSettings ? (
              <button
                type="button"
                className="phone-me-row"
                data-testid="phone-me-quote-row"
                onClick={() => openSystemSettings("kiwoom")}
              >
                <span className="phone-me-row-label">시세</span>
                <span className="phone-me-row-end">
                  <span className="phone-me-status-dot" data-tone={quoteStatus.tone} aria-hidden="true" />
                  <span>{quoteStatus.text}</span>
                  <ChevronRightIcon size={16} />
                </span>
              </button>
            ) : (
              <div className="phone-me-row phone-me-row-inline" data-testid="phone-me-quote-row">
                <span className="phone-me-row-label">시세</span>
                <span className="phone-me-row-end">
                  <span className="phone-me-status-dot" data-tone={quoteStatus.tone} aria-hidden="true" />
                  <span>{quoteStatus.text}</span>
                </span>
              </div>
            )}
            <button
              type="button"
              className="phone-me-row"
              data-testid="phone-me-broker-row"
              onClick={() => setView("broker")}
            >
              <span className="phone-me-row-label">증권사 계좌</span>
              <span className="phone-me-row-end">
                <span>{brokerStatusText}</span>
                <ChevronRightIcon size={16} />
              </span>
            </button>
            <p className="phone-me-group-note">
              개인 엔진에 연결한 기기에서 보유 종목과 미체결을 볼 수 있습니다.
            </p>
            {accountMenuView?.key.action && (
              <button
                type="button"
                className="phone-me-row"
                data-testid="phone-me-key-action"
                onClick={() => openSystemSettings("kiwoom")}
              >
                <span className="phone-me-row-label">
                  {accountMenuView.key.action === "register" ? "키 등록 시작" : "고치기"}
                </span>
                <span className="phone-me-row-end">
                  <ChevronRightIcon size={16} />
                </span>
              </button>
            )}
          </section>

          <section aria-label="화면" className="phone-me-group">
            <h2 className="phone-me-group-label">화면</h2>
            <div className="phone-me-row phone-me-row-inline">
              <span className="phone-me-row-label">색상</span>
              <div role="group" aria-label="색상" className="phone-me-seg">
                <SlidingPlate />
                {THEME_MODE_OPTIONS.map((opt) => {
                  const selected = themeMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className="phone-me-seg-btn"
                      aria-pressed={selected}
                      data-selected={selected ? "true" : undefined}
                      onClick={() => chooseThemeMode(opt.value)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="phone-me-row phone-me-row-inline">
              <span className="phone-me-row-label">목록 줄 높이</span>
              <div role="group" aria-label="목록 줄 높이" className="phone-me-seg">
                <SlidingPlate />
                {PHONE_DENSITY_OPTIONS.map((opt) => {
                  const selected = density === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className="phone-me-seg-btn"
                      aria-pressed={selected}
                      data-selected={selected ? "true" : undefined}
                      onClick={() => setDensity(opt.value)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <div role="group" aria-label="계정 관리" className="phone-me-group">
            <h2 className="phone-me-group-label">계정</h2>
            <button
              type="button"
              className="phone-me-row"
              data-testid="phone-me-account-settings-row"
              onClick={() => openSystemSettings(publicMode ? "account" : "general")}
            >
              <span className="phone-me-row-label">계정 설정</span>
              <span className="phone-me-row-end">
                <ChevronRightIcon size={16} />
              </span>
            </button>
            {accountMenuView?.canLogout && (
              <button
                type="button"
                className="phone-me-row phone-me-row-logout"
                data-testid="phone-me-logout-row"
                onClick={() => setConfirmingLogout(true)}
              >
                <span className="phone-me-row-label">로그아웃</span>
              </button>
            )}
          </div>

          <section aria-label="정보" className="phone-me-group">
            <h2 className="phone-me-group-label">정보</h2>
            <button
              type="button"
              className="phone-me-row"
              data-testid="phone-me-legal-row"
              onClick={() => setSheet("legal")}
            >
              <span className="phone-me-row-label">이용약관 · 개인정보처리방침</span>
              <span className="phone-me-row-end">
                <ChevronRightIcon size={16} />
              </span>
            </button>
            <div className="phone-me-row phone-me-row-inline" data-testid="phone-me-opensource-row">
              <span className="phone-me-row-label">오픈소스</span>
              <span className="phone-me-row-end">
                <Attribution text="Lightweight Charts" className="phone-me-attr-link" />
                <ChevronRightIcon size={16} />
              </span>
            </div>
          </section>
        </div>
      </div>

      <PhoneBottomSheet
        open={sheet === "legal"}
        ariaLabel="이용약관 · 개인정보처리방침"
        title="이용약관 · 개인정보처리방침"
        testId="phone-me-legal-sheet"
        onClose={() => setSheet(null)}
      >
        <div className="phone-me-legal-list">
          <a href="/terms.html" target="_blank" rel="noopener" className="phone-me-sheet-link">
            <span>이용약관</span>
            <ChevronRightIcon size={16} />
          </a>
          <a href="/privacy.html" target="_blank" rel="noopener" className="phone-me-sheet-link">
            <span>개인정보처리방침</span>
            <ChevronRightIcon size={16} />
          </a>
        </div>
      </PhoneBottomSheet>

      {confirmingLogout && accountMenuView && (
        <LogoutConfirm
          storage={accountMenuView.key.storage}
          onCancel={() => {
            if (!logoutBusy.current) setConfirmingLogout(false);
          }}
          onDone={() => setConfirmingLogout(false)}
          onBusyChange={(busy) => {
            logoutBusy.current = busy;
          }}
        />
      )}
    </div>
  );
}

export default function PhoneMeScreen(props: PhoneScreenProps) {
  if (props.section === null) return <PhoneMeMenu scrollRef={props.scrollRef} onOpenPlace={props.onOpenPlace} />;
  return <PhoneMeSettings {...props} />;
}
