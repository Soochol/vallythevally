import type { ReactNode, RefObject } from "react";
import type { AccountProvider, ExternalProvider } from "../../api/accountTypes";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { isDesktopApp } from "../../shell";
import { Popover } from "../../ui/Popover";
import { LEGAL_PATHS } from "../account/LegalLinksSection";
import { PROVIDER_NAME } from "../account/provider";
import { LegalNotice } from "../email-login/LegalNotice";
import { MailEntryForm } from "../email-login/MailEntryForm";
import { MailSentPanel } from "../email-login/MailSentPanel";
import type { MailLogin } from "../email-login/useMailLogin";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";

const GOOGLE_BUTTON = "landing-google-login flex h-11 w-full items-center justify-center gap-2 rounded-m px-4 text-m font-semibold";
const NAVER_BUTTON = "landing-naver-login flex h-11 w-full items-center justify-center gap-2 rounded-m px-4 text-m font-semibold disabled:bg-none disabled:!bg-raised disabled:!text-[var(--text-off)]";
const PHONE_GOOGLE_BUTTON = "landing-google-login landing-sheet-google";
const PHONE_NAVER_BUTTON = "landing-naver-login landing-sheet-naver";

interface ProviderButton {
  label: string;
  className: string;
  phoneClassName: string;
  compactLabel: string;
  compactClassName: string;
  icon: (size: number) => ReactNode;
}

function GoogleSymbol({ size }: { readonly size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="landing-google-symbol shrink-0">
      <path fill="var(--google-red)" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="var(--google-blue)" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="var(--google-yellow)" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="var(--google-green)" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function NaverSymbol({ size }: { readonly size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className="shrink-0">
      <path d="M13.56 10.7L6.18 0H0v20h6.44V9.3L13.82 20H20V0h-6.44z" fill="currentColor" />
    </svg>
  );
}

const PROVIDER_BUTTONS: Record<ExternalProvider, ProviderButton> = {
  google: {
    label: "Google로 로그인",
    className: GOOGLE_BUTTON,
    phoneClassName: PHONE_GOOGLE_BUTTON,
    compactLabel: "Google",
    compactClassName: "el-provider landing-google-login",
    icon: (size) => <GoogleSymbol size={size} />,
  },
  naver: {
    label: "네이버 로그인",
    className: NAVER_BUTTON,
    phoneClassName: PHONE_NAVER_BUTTON,
    compactLabel: "네이버",
    compactClassName: "el-provider landing-naver-login",
    icon: (size) => <NaverSymbol size={size} />,
  },
};

interface Props {
  anchor: RefObject<HTMLElement | null>;
  failure: string | null;
  leaving: AccountProvider | null;
  error: string | null;
  methods: readonly AccountProvider[] | null;
  mail: MailLogin;
  desktopApp?: boolean;
  onLogin(provider: AccountProvider): void;
  onClose(): void;
}

export function LoginPopover({ anchor, failure, leaving, error, methods, mail, desktopApp = isDesktopApp(), onLogin, onClose }: Props) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const sent = mail.pending !== null;
  const title = sent ? "메일을 확인하세요" : "로그인";
  const offersEmail = methods?.includes("email") ?? false;
  const external = methods?.filter((provider): provider is ExternalProvider => provider !== "email") ?? [];
  const leavingText = leaving === null
    ? null
    : desktopApp
      ? `기본 브라우저에서 ${PROVIDER_NAME[leaving]} 로그인을 진행합니다`
      : `${PROVIDER_NAME[leaving]} 로그인 화면으로 이동합니다`;

  const externalButtons = external.map((provider) => {
    const button = PROVIDER_BUTTONS[provider];
    return (
      <button
        key={provider}
        type="button"
        aria-label={offersEmail ? button.label : undefined}
        className={offersEmail ? button.compactClassName : desktop ? button.className : button.phoneClassName}
        disabled={leaving !== null}
        onClick={() => onLogin(provider)}
      >
        {button.icon(offersEmail ? 12 : 16)}
        {offersEmail ? button.compactLabel : button.label}
      </button>
    );
  });

  const content = sent ? (
    <MailSentPanel mail={mail} />
  ) : (
    <>
      {failure && <p role="status" className="text-m text-text-2">{failure}</p>}
      {error && <p role="alert" className="text-m text-danger">{error}</p>}
      {offersEmail && (desktopApp ? (
        <button type="button" className="btn-primary el-button" disabled={leaving !== null} onClick={() => onLogin("email")}>이메일로 로그인</button>
      ) : (
        <MailEntryForm mail={mail} />
      ))}
      {external.length > 0 && (offersEmail ? (
        <div className="el-or"><span>또는</span>{externalButtons}</div>
      ) : (
        <div className="flex flex-col gap-2">{externalButtons}</div>
      ))}
      {leavingText && <p role="status" className="text-m text-text">{leavingText}</p>}
      <LegalNotice linked={desktop} />
      {!desktop && (
        <div className="landing-sheet-legal">
          <a href={LEGAL_PATHS.terms} target="_blank" rel="noopener noreferrer" className="landing-sheet-legal-link">이용약관</a>
          <a href={LEGAL_PATHS.privacy} target="_blank" rel="noopener noreferrer" className="landing-sheet-legal-link">개인정보처리방침</a>
        </div>
      )}
    </>
  );

  if (!desktop) {
    return (
      <PhoneBottomSheet open title={title} ariaLabel="로그인" testId="phone-login-sheet" onClose={onClose}>
        <div className="landing-login-sheet-body">{content}</div>
      </PhoneBottomSheet>
    );
  }

  return (
    <Popover role="dialog" aria-label="로그인" anchor={anchor} placement="bottom" onClose={onClose} className="login-pop flex w-[320px] flex-col gap-3">
      <h2 className="text-l font-semibold">{title}</h2>
      {content}
    </Popover>
  );
}
