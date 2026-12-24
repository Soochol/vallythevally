import { useId } from "react";
import type { MailLogin } from "./useMailLogin";
import "./email-login.css";

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function MailEntryForm({ mail }: { readonly mail: MailLogin }) {
  const id = useId();
  const email = mail.draft.trim();
  const valid = EMAIL_SHAPE.test(email);
  return (
    <form
      className="el-stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void mail.send(email);
      }}
    >
      <label className="el-label" htmlFor={id}>이메일</label>
      <input
        id={id}
        className="el-input"
        type="email"
        name="email"
        autoComplete="email"
        placeholder="name@example.com"
        value={mail.draft}
        onChange={(event) => mail.setDraft(event.target.value)}
      />
      <button type="submit" className="btn-primary el-button" disabled={!valid || mail.busy}>메일로 계속하기</button>
      {mail.problem !== null && <p role="alert" className="el-error">{mail.problem}</p>}
    </form>
  );
}
