import { useEffect, useRef, useState } from "react";
import {
  applyLoginProgress,
  forgetPendingMail,
  type MailFailure,
  type MailOutcome,
  type PendingMail,
  recallPendingMail,
  rememberPendingMail,
  type StayingProgress,
  submitEmailCode,
} from "../../session/emailLogin";
import { loginFailureText } from "../../lib/loginFailure";
import { LOGIN_PATH } from "../../lib/loginLink";
import { readSession } from "../../session/session";

export type CodeState = "open" | "spent" | "blocked" | "expired";

const UNREACHABLE_TEXT = "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.";

const MAIL_FAILURE_TEXT: Readonly<Record<MailFailure, string>> = {
  limited: "메일을 여러 번 보냈습니다. 잠시 뒤 다시 받으세요.",
  mail_failed: "메일을 보내지 못했습니다. 잠시 뒤 다시 시도하세요.",
  disabled: "지금은 메일 로그인을 쓸 수 없습니다.",
  invalid: "이메일 주소를 확인하세요.",
  gone: "시간이 지났습니다. 처음부터 다시 로그인하세요.",
  unreachable: UNREACHABLE_TEXT,
};

async function signedInNow(): Promise<boolean> {
  try {
    return (await readSession()).state === "signed_in";
  } catch {
    return false;
  }
}

function showSignedInScreen(): void {
  forgetPendingMail();
  if (window.location.pathname === LOGIN_PATH) window.location.replace("/");
  else window.location.reload();
}

interface Options {
  request(email: string): Promise<MailOutcome>;
  offerId?: string;
  followsOtherTabs?: boolean;
  failureText?: Partial<Record<MailFailure, string>>;
}

export interface MailLogin {
  readonly pending: PendingMail | null;
  readonly draft: string;
  readonly codeState: CodeState;
  readonly problem: string | null;
  readonly busy: boolean;
  readonly gone: boolean;
  readonly resendReady: boolean;
  setDraft(email: string): void;
  send(email: string): Promise<void>;
  resend(): Promise<void>;
  change(): void;
  submit(code: string): Promise<void>;
}

export function useMailLogin({ request, offerId, followsOtherTabs = false, failureText }: Options): MailLogin {
  const [pending, setPending] = useState<PendingMail | null>(() => {
    const recalled = recallPendingMail();
    return recalled !== null && recalled.offerId === (offerId ?? null) ? recalled : null;
  });
  const [draft, setDraft] = useState(() => pending?.email ?? "");
  const [codeState, setCodeState] = useState<CodeState>("open");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  const [resendReady, setResendReady] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (pending === null) return;
    const expiry = window.setTimeout(() => {
      setCodeState("expired");
      setProblem(null);
      forgetPendingMail();
    }, Math.max(0, pending.expiresAtMs - Date.now()));
    const cooldown = pending.resendAtMs - Date.now();
    setResendReady(cooldown <= 0);
    const resendable = window.setTimeout(() => setResendReady(true), Math.max(0, cooldown));
    return () => {
      window.clearTimeout(expiry);
      window.clearTimeout(resendable);
    };
  }, [pending]);

  const following = followsOtherTabs && pending !== null;
  useEffect(() => {
    if (!following) return;
    let checking = false;
    const check = async () => {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      if (await signedInNow()) showSignedInScreen();
      checking = false;
    };
    const onReturn = () => void check();
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [following]);

  const once = async (work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const send = (email: string) => once(async () => {
    const outcome = await request(email);
    if (outcome.kind === "failed") {
      if (outcome.failure === "gone") {
        forgetPendingMail();
        setGone(true);
      }
      setProblem(failureText?.[outcome.failure] ?? MAIL_FAILURE_TEXT[outcome.failure]);
      return;
    }
    rememberPendingMail(outcome.pending);
    setCodeState("open");
    setPending(outcome.pending);
  });

  const stay = (progress: StayingProgress) => {
    switch (progress.state) {
      case "wrong_code":
        setProblem(`숫자가 맞지 않습니다. ${progress.attemptsLeft}번 더 넣을 수 있습니다.`);
        return;
      case "code_spent":
        setCodeState("spent");
        return;
      case "code_blocked_today":
        setCodeState("blocked");
        return;
      case "refused":
        setProblem(loginFailureText(progress.reason));
        return;
      case "expired":
      case "other_browser":
        setCodeState("expired");
        forgetPendingMail();
        return;
      default: {
        const _exhaustive: never = progress;
        return _exhaustive;
      }
    }
  };

  const submit = (code: string) => once(async () => {
    try {
      const staying = applyLoginProgress(await submitEmailCode(code));
      if (staying === null) forgetPendingMail();
      else if (followsOtherTabs && staying.state === "expired" && (await signedInNow())) showSignedInScreen();
      else stay(staying);
    } catch {
      setProblem(UNREACHABLE_TEXT);
    }
  });

  return {
    pending,
    draft,
    codeState,
    problem,
    busy,
    gone,
    resendReady,
    setDraft,
    send,
    resend: () => (pending === null ? Promise.resolve() : send(pending.email)),
    change: () => {
      forgetPendingMail();
      setPending(null);
      setCodeState("open");
      setProblem(null);
    },
    submit,
  };
}
