import { openSystemSettings } from "../system-settings/open";
import type { ConnectionView } from "./connectionView";
import type { LinkActionView } from "./linkAction";
import { useConnectionViewStore } from "./connectionViewStore";
import { STATUS_BUTTON } from "./statusButton";
import { useConnectKiwoom } from "./useConnectKiwoom";

export function useConnectionView(): ConnectionView {
  return useConnectionViewStore((s) => s.view);
}

const HEADLINE_END = /[:.]\s/;

export const shortConnectionText = (view: ConnectionView): string => (view.tone === "red" ? view.text.split(HEADLINE_END)[0]! : view.text);

const BRIEF_ACTION_LABEL: Record<LinkActionView["kind"], string> = { connect: "연결", retry: "재시도", restart: "재연결" };

/** 연결 상태 점과 문장, 바로 연결 단추(frontend.md §2.2). */
export function ConnectionIndicator({ view, short = false, brief = false, className = "" }: { view: ConnectionView; short?: boolean; brief?: boolean; className?: string }) {
  const { busy, error, connect, restart } = useConnectKiwoom();
  const text = brief ? view.brief : short ? shortConnectionText(view) : view.text;
  return (
    <span role="status" className={`flex min-w-0 items-center gap-1.5 ${className}`}>
      <button type="button" className="flex min-w-0 items-center gap-1.5 rounded-s hover:text-text phone:min-h-11 phone:min-w-11" title="시세 연결 설정 열기" aria-label={brief ? view.text : undefined} onClick={() => openSystemSettings("kiwoom")}>
        <span key={view.pulse?.key} aria-hidden="true" className="conn-dot" data-tone={view.tone} data-pulse-count={view.pulse?.count} />
        <span className={`truncate ${view.tone === "red" ? "font-semibold text-danger" : view.recovered ? "text-success" : ""}`}>{text}</span>
      </button>
      {view.action && (
        <button type="button" aria-label={view.action.kind === "connect" ? "시세에 연결" : brief ? view.action.label : undefined} title={error ?? undefined} className={`${STATUS_BUTTON} phone:h-11 phone:min-w-11 ${brief ? "phone:px-2" : "phone:px-3"}`} disabled={!view.action.enabled || busy} onClick={view.action.kind === "restart" ? restart : connect}>
          {brief ? BRIEF_ACTION_LABEL[view.action.kind] : view.action.label}
        </button>
      )}
    </span>
  );
}
