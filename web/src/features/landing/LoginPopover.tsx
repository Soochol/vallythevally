import type { ReactNode, RefObject } from "react";
import type { AccountProvider } from "../../api/accountTypes";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { isDesktopApp } from "../../shell";
import { Popover } from "../../ui/Popover";
import { LEGAL_PATHS } from "../account/LegalLinksSection";
import { PROVIDER_NAME } from "../account/provider";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";

const GOOGLE_BUTTON = "h-11 w-full rounded-m bg-raised px-4 text-left text-m font-semibold text-text hover:bg-hover disabled:text-[var(--text-off)]";
const NAVER_BUTTON = "landing-naver-login flex h-11 w-full items-center justify-center gap-2 rounded-m px-4 text-m font-semibold disabled:bg-none disabled:!bg-raised disabled:!text-[var(--text-off)]";
const PHONE_GOOGLE_BUTTON = "landing-sheet-google";
const PHONE_NAVER_BUTTON = "landing-naver-login landing-sheet-naver";
const PROVIDERS = ["google", "naver"] as const satisfies readonly AccountProvider[];

interface ProviderButton {
  label: string;
  className: string;
  phoneClassName: string;
  icon: ReactNode;
}

function NaverSymbol() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="shrink-0">
      <path d="M13.56 10.7L6.18 0H0v20h6.44V9.3L13.82 20H20V0h-6.44z" fill="currentColor" />
    </svg>
  );
}

const PROVIDER_BUTTONS: Record<AccountProvider, ProviderButton> = {
  google: { label: "Google로 로그인", className: GOOGLE_BUTTON, phoneClassName: PHONE_GOOGLE_BUTTON, icon: null },
  naver: { label: "네이버 로그인", className: NAVER_BUTTON, phoneClassName: PHONE_NAVER_BUTTON, icon: <NaverSymbol /> },
};

interface Props {
  anchor: RefObject<HTMLElement | null>;
  failure: string | null;
  leaving: AccountProvider | null;
  error: string | null;
  desktopApp?: boolean;
  onLogin(provider: AccountProvider): void;
  onClose(): void;
}

export function LoginPopover({ anchor, failure, leaving, error, desktopApp = isDesktopApp(), onLogin, onClose }: Props) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const leavingText = leaving === null
    ? null
    : desktopApp
      ? `기본 브라우저에서 ${PROVIDER_NAME[leaving]} 로그인을 진행합니다`
      : `${PROVIDER_NAME[leaving]} 로그인 화면으로 이동합니다`;

  if (!desktop) {
    return (
      <PhoneBottomSheet open title="로그인" ariaLabel="로그인" testId="phone-login-sheet" onClose={onClose}>
        <div className="landing-login-sheet-body">
          {failure && <p role="status" className="text-m text-text-2">{failure}</p>}
          {error && <p role="alert" className="text-m text-danger">{error}</p>}
          <div className="flex flex-col gap-2">
            {PROVIDERS.map((provider) => {
              const { label, phoneClassName, icon } = PROVIDER_BUTTONS[provider];
              return (
                <button key={provider} type="button" className={phoneClassName} disabled={leaving !== null} onClick={() => onLogin(provider)}>
                  {icon}
                  {label}
                </button>
              );
            })}
          </div>
          {leavingText && <p role="status" className="text-m text-text">{leavingText}</p>}
          <p className="text-s text-text-2">로그인하면 이용약관과 개인정보처리방침에 동의합니다.</p>
          <p className="text-s text-text-3">Google과 네이버 로그인은 고유 식별자·이름(닉네임)·이메일을 받아 계정 표시·알림·계정 찾기에 씁니다.</p>
          <p className="text-s text-text-3">Google과 네이버는 서로 다른 계정입니다. 같은 사람이어도 셋업이 따로 저장됩니다.</p>
          <div className="landing-sheet-legal">
            <a href={LEGAL_PATHS.terms} target="_blank" rel="noopener noreferrer" className="landing-sheet-legal-link">이용약관</a>
            <a href={LEGAL_PATHS.privacy} target="_blank" rel="noopener noreferrer" className="landing-sheet-legal-link">개인정보처리방침</a>
          </div>
        </div>
      </PhoneBottomSheet>
    );
  }

  return (
    <Popover role="dialog" aria-label="로그인" anchor={anchor} placement="bottom" onClose={onClose} className="flex w-[300px] flex-col gap-3 p-4">
      <h2 className="text-l font-semibold">로그인</h2>
      {failure && <p role="status" className="text-m text-text-2">{failure}</p>}
      {error && <p role="alert" className="text-m text-danger">{error}</p>}
      <div className="flex flex-col gap-2">
        {PROVIDERS.map((provider) => {
          const { label, className, icon } = PROVIDER_BUTTONS[provider];
          return (
            <button key={provider} type="button" className={className} disabled={leaving !== null} onClick={() => onLogin(provider)}>
              {icon}
              {label}
            </button>
          );
        })}
      </div>
      {leavingText && <p role="status" className="text-m text-text">{leavingText}</p>}
      <p className="text-s text-text-2">
        로그인하면{" "}
        <a href={LEGAL_PATHS.terms} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-text">이용약관</a>
        과{" "}
        <a href={LEGAL_PATHS.privacy} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-text">개인정보처리방침</a>
        에 동의합니다.
      </p>
      <p className="text-s text-text-3">Google과 네이버 로그인은 고유 식별자·이름(닉네임)·이메일을 받아 계정 표시·알림·계정 찾기에 씁니다.</p>
      <p className="text-s text-text-3">Google과 네이버는 서로 다른 계정입니다. 같은 사람이어도 셋업이 따로 저장됩니다.</p>
    </Popover>
  );
}
