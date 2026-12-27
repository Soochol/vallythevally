import { type FormEvent, useEffect, useState } from "react";
import { ApiRequestError } from "../../api/http";
import { createRequest } from "../../api/requests";
import { collectScreenDiagnostics, formatScreenDiagnostics, readWebAppVersion, resolveClientAppVersion, screenLabelOf } from "../requests/diagnostics";
import { errorRequestBody, errorRequestDetail } from "../requests/errorRequest";
import { REQUEST_BODY_MAX } from "../requests/requestView";

type SendState = { readonly kind: "idle" } | { readonly kind: "sending" } | { readonly kind: "failed"; readonly reason: string };

export function ShellErrorSend({ error, hidden, onSent }: { readonly error: Error; readonly hidden: boolean; onSent(): void }) {
  const [description, setDescription] = useState("");
  const [appVersion, setAppVersion] = useState(readWebAppVersion);
  const [send, setSend] = useState<SendState>({ kind: "idle" });
  const screenContext = collectScreenDiagnostics(screenLabelOf(location.pathname, location.search), appVersion);
  const sending = send.kind === "sending";

  useEffect(() => {
    let cancelled = false;
    void resolveClientAppVersion().then((resolved) => {
      if (!cancelled) setAppVersion(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending) return;
    setSend({ kind: "sending" });
    createRequest({ kind: "bug", body: errorRequestBody(description, error), screenContext }).then(onSent, (failure: unknown) =>
      setSend({ kind: "failed", reason: failure instanceof ApiRequestError ? failure.message : "연결을 확인하고 다시 보내 주세요" }),
    );
  };

  return (
    <form hidden={hidden} className="shell-error-send" aria-label="오류 보내기" onSubmit={submit}>
      <label>
        <span>설명</span>
        <textarea
          className="ui-field"
          rows={3}
          maxLength={REQUEST_BODY_MAX}
          placeholder="무엇을 하다가 문제가 생겼는지 적어 주세요 (선택)"
          value={description}
          disabled={sending}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      <section aria-label="보낼 내용">
        <h2>보낼 내용</h2>
        <pre>{errorRequestDetail(description, error)}</pre>
        <p className="num">{formatScreenDiagnostics(screenContext)}</p>
      </section>
      {send.kind === "failed" && <p role="status" className="shell-error-failure">보내지 못했습니다. {send.reason}</p>}
      <button type="submit" className="btn-primary btn-lg" disabled={sending}>{sending ? "보내는 중" : "보내기"}</button>
    </form>
  );
}
