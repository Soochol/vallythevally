import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import type { ExternalProvider } from "../../api/accountTypes";
import type { LoginLinkOffer } from "../../api/generated/contract/LoginLinkOffer";
import type { LoginProgress } from "../../api/generated/contract/LoginProgress";
import { loginFailureText } from "../../lib/loginFailure";
import { heldLoginToken } from "../../lib/loginLink";
import {
  applyLoginProgress,
  createSeparateAccount,
  followEmailLink,
  forgetPendingMail,
  loginOnThisDevice,
  readLoginLinkOffer,
  requestEmailLogin,
  requestLinkMail,
  type StayingProgress,
} from "../../session/emailLogin";
import { linkStartPath } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { PROVIDER_NAME } from "../account/provider";
import { BrandWordmark } from "../brand";
import { LegalNotice } from "./LegalNotice";
import { MailEntryForm } from "./MailEntryForm";
import { MailSentPanel } from "./MailSentPanel";
import { useMailLogin } from "./useMailLogin";
import "./email-login.css";

const EXTERNAL_WITH_PARTICLE: Readonly<Record<ExternalProvider, string>> = { google: "Google로", naver: "네이버로" };

const APP_LOGIN_REFUSED = "이 로그인을 이어 갈 수 없습니다. 이메일 주소를 확인하거나 앱에서 로그인을 다시 시작하세요.";

async function progressOrNavigate(progress: Promise<LoginProgress>): Promise<StayingProgress | null> {
  const staying = applyLoginProgress(await progress);
  if (staying === null) forgetPendingMail();
  return staying;
}

interface NoticeProps {
  readonly title: ReactNode;
  readonly children?: ReactNode;
  readonly action?: ReactNode;
}

function Notice({ title, children, action }: NoticeProps) {
  return (
    <>
      <div className="login-screen-body">
        <h1 className="login-screen-title">{title}</h1>
        {children}
      </div>
      {action}
    </>
  );
}

const Waiting = () => <p role="status" className="el-text">로그인하는 중입니다</p>;

function Unreachable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <Notice title="서버에 연결하지 못했습니다" action={<button type="button" className="btn-primary el-button" onClick={onRetry}>다시 시도</button>}>
      <p className="el-text">잠시 뒤 다시 시도하세요.</p>
    </Notice>
  );
}

function OfferGone() {
  return (
    <Notice title="로그인하지 못했습니다" action={<button type="button" className="btn-primary el-button" onClick={() => window.location.assign("/")}>다시 로그인</button>}>
      <p className="el-text">시간이 지났습니다. 처음부터 다시 로그인하세요.</p>
    </Notice>
  );
}

function MailStart({ appLogin }: { readonly appLogin: string | null }) {
  const mail = useMailLogin({
    request: (email) => requestEmailLogin({ email, returnTo: "/", appLogin }),
    followsOtherTabs: appLogin === null,
    failureText: appLogin === null ? undefined : { invalid: APP_LOGIN_REFUSED },
  });
  if (mail.pending !== null) {
    return (
      <Notice title="메일을 확인하세요">
        <MailSentPanel mail={mail} />
      </Notice>
    );
  }
  return (
    <Notice title="로그인">
      {appLogin !== null && <p className="el-text">이메일로 로그인하면 앱으로 돌아갑니다.</p>}
      <MailEntryForm mail={mail} />
      <LegalNotice linked />
    </Notice>
  );
}

function LinkFollow({ token, onRestart }: { readonly token: string; readonly onRestart: () => void }) {
  const followed = useQuery({
    queryKey: ["email-link", token],
    queryFn: () => progressOrNavigate(followEmailLink(token)),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  const here = useMutation({ mutationFn: () => progressOrNavigate(loginOnThisDevice(token)) });
  if (followed.isError) return <Unreachable onRetry={() => void followed.refetch()} />;
  const progress = here.data === undefined ? followed.data : here.data;
  if (progress === undefined || progress === null) return <Waiting />;
  switch (progress.state) {
    case "other_browser":
      return (
        <Notice
          title={<>로그인하던 화면에<br />이 숫자를 넣으세요</>}
          action={<button type="button" className="btn el-button" disabled={here.isPending} onClick={() => here.mutate()}>이 기기에서 로그인</button>}
        >
          <p className="login-screen-code num">{progress.code.slice(0, 3)} {progress.code.slice(3)}</p>
          <p className="el-text">요청하지 않았다면 이 화면을 닫으세요. 숫자를 다른 사람에게 알려 주지 마세요.</p>
          {here.isError && <p role="alert" className="el-error">서버에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.</p>}
        </Notice>
      );
    case "refused":
      return <Notice title="로그인하지 못했습니다"><p className="el-text">{loginFailureText(progress.reason)}</p></Notice>;
    default:
      return (
        <Notice
          title={<>이미 썼거나<br />시간이 지난 링크입니다</>}
          action={<button type="button" className="btn-primary el-button" onClick={onRestart}>다시 로그인</button>}
        >
          <p className="el-text">로그인 메일을 다시 받아 주세요.</p>
        </Notice>
      );
  }
}

function LinkOffer({ offer, failure }: { readonly offer: LoginLinkOffer; readonly failure: string | null }) {
  const mail = useMailLogin({ request: () => requestLinkMail(offer), offerId: offer.id });
  const separate = useMutation({ mutationFn: () => progressOrNavigate(createSeparateAccount(offer.id)) });
  const [leaving, setLeaving] = useState(false);

  if (mail.gone || separate.data?.state === "expired") return <OfferGone />;

  if (mail.pending !== null) {
    return (
      <Notice title="메일을 확인하세요">
        <MailSentPanel mail={mail} changeLabel="돌아가기" />
      </Notice>
    );
  }

  const busy = leaving || mail.busy || separate.isPending;
  const candidates = offer.candidates.map((candidate) => PROVIDER_NAME[candidate]).join("·");
  const refusal = separate.data?.state === "refused" ? loginFailureText(separate.data.reason) : null;
  const problem = mail.problem ?? refusal ?? (separate.isError ? "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요." : null) ?? failure;

  return (
    <Notice
      title="이미 쓰던 계정이 있습니다"
      action={
        <div className="el-stack">
          {offer.candidates.map((candidate) =>
            candidate === "email" ? (
              <button key={candidate} type="button" className="btn-primary el-button" disabled={busy} onClick={() => void mail.send(offer.email)}>
                메일로 확인하고 연결
              </button>
            ) : (
              <button
                key={candidate}
                type="button"
                className="btn-primary el-button"
                disabled={busy}
                onClick={() => {
                  setLeaving(true);
                  window.location.assign(linkStartPath(candidate, offer.id));
                }}
              >
                {EXTERNAL_WITH_PARTICLE[candidate]} 확인하고 연결
              </button>
            ),
          )}
          <button type="button" className="btn el-button" disabled={busy} onClick={() => separate.mutate()}>새 계정 만들기</button>
        </div>
      }
    >
      <p className="el-text">
        <span className="el-address">{offer.email}</span> 주소로 만든 {candidates} 계정이 있습니다. 확인하면 {PROVIDER_NAME[offer.verified]} 로그인도 그 계정에 연결합니다.
      </p>
      {problem !== null && <p role="alert" className="el-error">{problem}</p>}
    </Notice>
  );
}

function LinkChoice() {
  const offer = useQuery({ queryKey: ["login-link"], queryFn: readLoginLinkOffer, retry: false });
  const [failure] = useState(() => useAccountStore.getState().loginFailure);
  if (offer.isError) return <Unreachable onRetry={() => void offer.refetch()} />;
  if (offer.data === undefined) return <Waiting />;
  if (offer.data === null) return failure === null ? <Navigate to="/" replace /> : <OfferGone />;
  return <LinkOffer offer={offer.data} failure={failure} />;
}

export function LoginScreen() {
  const [params] = useSearchParams();
  const [token] = useState(() => heldLoginToken());
  const [restarted, setRestarted] = useState(false);
  const appLogin = params.get("app");

  useEffect(() => {
    document.title = "로그인 · retrading";
  }, []);

  const view = restarted
    ? <MailStart appLogin={null} />
    : token !== null
      ? <LinkFollow token={token} onRestart={() => setRestarted(true)} />
      : appLogin !== null
        ? <MailStart appLogin={appLogin} />
        : <LinkChoice />;

  return (
    <main className="login-screen">
      <div className="login-screen-column">
        <BrandWordmark className="login-screen-brand" />
        {view}
      </div>
    </main>
  );
}
