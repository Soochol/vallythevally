import { IpCopyChip } from "../ui/IpCopyChip";
import { IP_GUIDE_TEXT } from "./copy";

export interface DirectIpCheck {
  ip: string | null;
  error: string | null;
  checking: boolean;
  onCheck(): void;
}

export function PathLine({ nodes, highlightIndex }: { nodes: readonly string[]; highlightIndex: number }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-s text-text-2">
      {nodes.map((node, index) => (
        <span key={node} className="inline-flex items-center gap-1.5">
          {index > 0 && (
            <span aria-hidden="true" className="text-text-3">
              →
            </span>
          )}
          <span
            className={
              index === highlightIndex
                ? "rounded-s border border-warning bg-bg px-2 py-0.5 font-semibold text-warning"
                : "rounded-s border border-[var(--line-strong)] bg-bg px-2 py-0.5 font-semibold text-text"
            }
          >
            {node}
          </span>
        </span>
      ))}
    </div>
  );
}

interface DirectIpSectionProps {
  source?: string;
  destination: string;
  directIp: DirectIpCheck;
  copiedText: string | null;
  onCopy(value: string): void;
  checkLabel?: string;
  notice?: string;
}

export function DirectIpSection({ source = "내 브라우저", destination, directIp, copiedText, onCopy, checkLabel = "이 PC의 공인 IP 확인", notice = "누를 때만 외부 확인 서비스(api.ipify.org)를 한 번 부릅니다. 키와 토큰은 보내지 않습니다." }: DirectIpSectionProps) {
  return (
    <div aria-label="이 PC에서 직접 연결하는 IP" role="group" className="flex flex-col gap-2 rounded-m border border-line bg-surface p-3">
      <PathLine nodes={[source, destination]} highlightIndex={0} />
      <p className="text-s text-text-2">{IP_GUIDE_TEXT}.</p>
      <button type="button" className="btn btn-sm self-start" disabled={directIp.checking} onClick={directIp.onCheck}>
        {checkLabel}
      </button>
      <p className="text-s text-text-3">{notice}</p>
      {directIp.ip && <IpCopyChip ip={directIp.ip} copied={copiedText === directIp.ip} onCopy={onCopy} />}
      {directIp.error && (
        <p role="alert" className="text-s text-danger">
          {directIp.error}
        </p>
      )}
    </div>
  );
}
