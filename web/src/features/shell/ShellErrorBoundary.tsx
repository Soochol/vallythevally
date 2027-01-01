import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from "react";
import { usePublicMode } from "../../api/serverMode";
import { suspendSetup } from "../../persist/boot";
import { requestDefaultOpen } from "../../persist/defaultOpen";
import { useAccountStore } from "../../stores/account";
import { checkNewBuild, useNewBuildStore } from "../../stores/newBuild";
import { BrandLogo } from "../brand";
import { isPageShown } from "../page-rail/pages";
import { errorText } from "../requests/errorRequest";
import { ShellErrorSend } from "./ShellErrorSend";
import "./shellStates.css";

export const SHELL_ERROR_TITLE = "화면을 그리다 문제가 생겼습니다";
export const OLD_BUILD_TITLE = "새 버전이 나왔습니다";

type CopyState = "idle" | "copied" | "failed";

const COPY_LABEL: Record<CopyState, string> = { idle: "오류 내용 복사", copied: "복사했습니다", failed: "복사하지 못했습니다" };

export function ShellErrorScreen({ error, reload = () => location.reload() }: { error: Error; reload?: () => void }) {
  const [copy, setCopy] = useState<CopyState>("idle");
  const report = errorText(error);
  const [sending, setSending] = useState<"unopened" | "folded" | "open" | "sent">("unopened");
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const canSend = sending !== "unopened" || isPageShown("requests", publicMode, { signedIn });
  const newBuild = useNewBuildStore((s) => s.version !== null);
  const oldBuild = newBuild && sending === "unopened";
  useEffect(() => void checkNewBuild(), []);
  const copyReport = () => navigator.clipboard.writeText(report).then(() => setCopy("copied"), () => setCopy("failed"));
  const openDefault = () => {
    suspendSetup();
    requestDefaultOpen();
    reload();
  };
  return (
    <main role="alert" aria-labelledby="shell-error-title" className="shell-error">
      <div className="shell-error-card">
        <span className="shell-error-brand"><BrandLogo /></span>
        <h1 id="shell-error-title">{oldBuild ? OLD_BUILD_TITLE : SHELL_ERROR_TITLE}</h1>
        <p>{oldBuild
          ? "이 탭은 이전 버전이라 화면을 그리지 못했습니다. 새로 고침하면 새 버전으로 열립니다. 저장된 레이아웃과 관심종목은 그대로입니다."
          : "저장된 레이아웃과 관심종목은 지워지지 않았습니다. 다시 불러와도 같은 문제가 나면 기본 화면으로 열어 보세요. 기본 화면에서 바꾼 것은 저장하지 않습니다."}</p>
        <div className="shell-error-actions">
          <button type="button" className="btn-primary btn-lg" onClick={reload}>{oldBuild ? "새로 고침" : "다시 불러오기"}</button>
          {!oldBuild && <button type="button" className="btn btn-lg" onClick={openDefault}>기본 화면으로 열기</button>}
          {!oldBuild && <button type="button" className="btn-ghost btn-lg" onClick={() => void copyReport()}>{COPY_LABEL[copy]}</button>}
          {!oldBuild && canSend && (
            <button type="button" className="btn-ghost btn-lg" aria-expanded={sending === "sent" ? undefined : sending === "open"} disabled={sending === "sent"} onClick={() => setSending(sending === "open" ? "folded" : "open")}>
              {sending === "sent" ? "보냈습니다" : "오류 보내기"}
            </button>
          )}
        </div>
        {(sending === "open" || sending === "folded") && <ShellErrorSend error={error} hidden={sending === "folded"} onSent={() => setSending("sent")} />}
        <details className="shell-error-detail"><summary>자세히</summary><pre>{report}</pre></details>
      </div>
    </main>
  );
}

export class ShellErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    suspendSetup();
    console.error(SHELL_ERROR_TITLE, error, info.componentStack);
  }

  render() {
    return this.state.error ? <ShellErrorScreen error={this.state.error} /> : this.props.children;
  }
}
