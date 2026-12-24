import { useEffect, useRef, useState } from "react";
import type { CodeState, MailLogin } from "./useMailLogin";
import "./email-login.css";

const CODE_LENGTH = 6;

const CODE_STATE_TEXT: Readonly<Record<Exclude<CodeState, "open">, string>> = {
  spent: "5번 틀려서 이 숫자는 쓸 수 없습니다. 메일을 다시 받으세요.",
  blocked: "오늘은 숫자를 더 넣을 수 없습니다. 메일의 로그인 단추를 누르세요.",
  expired: "시간이 지났습니다. 메일을 다시 받으세요.",
};

interface Props {
  readonly mail: MailLogin;
  readonly changeLabel?: string;
}

export function MailSentPanel({ mail, changeLabel = "바꾸기" }: Props) {
  const [code, setCode] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const takesCode = mail.codeState === "open";
  const needsNewMail = mail.codeState === "spent" || mail.codeState === "expired";
  const message = mail.problem ?? (mail.codeState === "open" ? null : CODE_STATE_TEXT[mail.codeState]);

  useEffect(() => {
    if (takesCode) input.current?.focus({ preventScroll: true });
  }, [takesCode, mail.pending]);

  const type = (value: string) => {
    const digits = value.replace(/\D/g, "").slice(0, CODE_LENGTH);
    setCode(digits);
    if (digits.length === CODE_LENGTH && !mail.busy) void mail.submit(digits).then(() => setCode(""));
  };

  return (
    <div className="el-stack">
      <p className="el-text">
        <span className="el-address">{mail.pending?.email}</span>{" "}
        <button type="button" className="el-link" disabled={mail.busy} onClick={mail.change}>{changeLabel}</button>
      </p>
      {takesCode && (
        <>
          <p className="el-text">메일의 로그인 단추를 누르거나, 숫자 6자리를 넣으세요.</p>
          <input
            ref={input}
            className="el-input el-code num"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="숫자 6자리"
            readOnly={mail.busy}
            value={code}
            onChange={(event) => type(event.target.value)}
          />
        </>
      )}
      {message !== null && <p role="alert" className="el-error">{message}</p>}
      {needsNewMail ? (
        <button type="button" className="btn-primary el-button" disabled={mail.busy} onClick={() => void mail.resend()}>메일 다시 받기</button>
      ) : (
        <>
          <p className="el-hint">메일이 없으면 스팸함도 확인하세요.</p>
          <p className="el-hint">
            <button type="button" className="el-link" disabled={!mail.resendReady || mail.busy} onClick={() => void mail.resend()}>다시 받기</button>
          </p>
        </>
      )}
    </div>
  );
}
