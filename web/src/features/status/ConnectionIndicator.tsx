import { useKiwoomLinkStore, useSourceBroker } from "../../stores/kiwoomLink";
import { BROKERS } from "../system-settings/brokers";
import { useRealtimeStore } from "../../stores/realtime";
import { openSystemSettings } from "../system-settings/open";
import { type ConnectionView, connectionView } from "./connectionView";
import { countsDownSeconds } from "./linkAction";
import { STATUS_BUTTON } from "./statusButton";
import { useConnectKiwoom } from "./useConnectKiwoom";
import { useServerTime } from "./useServerTime";
import { useBrowserOffline, useConnectionMoments, useSecondsSince } from "../session-moments/useConnectionMoments";

export function useConnectionView(): ConnectionView {
  const connection = useRealtimeStore((s) => s.connection);
  const link = useKiwoomLinkStore((s) => s.status);
  const offline = useBrowserOffline();
  const serverDownSeconds = useSecondsSince(connection.socket !== "open");
  const now = useServerTime(countsDownSeconds(link) ? "second" : "minute");
  const base = connectionView(connection, now, link, useSourceBroker(), { offline, serverDownSeconds });
  return useConnectionMoments(base);
}

const HEADLINE_END = /[:.]\s/;

export const shortConnectionText = (view: ConnectionView): string => (view.tone === "red" ? view.text.split(HEADLINE_END)[0]! : view.text);

/** 연결 상태 점과 문장, 바로 연결 단추(frontend.md §2.2). */
export function ConnectionIndicator({ view, short = false, className = "" }: { view: ConnectionView; short?: boolean; className?: string }) {
  const { busy, error, connect, restart } = useConnectKiwoom();
  const name = BROKERS[useSourceBroker()].shortName;
  const text = short ? shortConnectionText(view) : view.text;
  return (
    <span role="status" className={`flex min-w-0 items-center gap-1.5 ${className}`}>
      <button type="button" className="flex min-w-0 items-center gap-1.5 rounded-s hover:text-text phone:min-h-11 phone:min-w-11" title={`${name} 연결 설정 열기`} onClick={() => openSystemSettings("kiwoom")}>
        <span key={view.pulse?.key} aria-hidden="true" className="conn-dot" data-tone={view.tone} data-pulse-count={view.pulse?.count} />
        <span className={`truncate ${view.tone === "red" ? "font-semibold text-danger" : view.recovered ? "text-success" : ""}`}>{text}</span>
      </button>
      {view.action && (
        <button type="button" aria-label={view.action.kind === "connect" ? `${name}에 연결` : undefined} title={error ?? undefined} className={`${STATUS_BUTTON} phone:h-11 phone:min-w-11 phone:px-3`} disabled={!view.action.enabled || busy} onClick={view.action.kind === "restart" ? restart : connect}>
          {view.action.label}
        </button>
      )}
    </span>
  );
}
