import { useState } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { ExternalLinkIcon } from "../icons";
import { useClipboardCopy } from "../ui/IpCopyChip";
import type { WizardMode, WizardRefusal } from "./flow";

interface RecoveryCardProps {
  mode: WizardMode;
  broker?: Broker;
  refusal: WizardRefusal;
  ips?: readonly string[];
  direct?: boolean;
  detail?: string | null;
  remainingSeconds?: number;
  busy?: boolean;
  checkingIp?: boolean;
  ipError?: string | null;
  onCheckLocalIp?(): void;
  onRetry?(acknowledged: boolean): void;
  onEditKeys?(): void;
  onRelogin?(): void;
}

function formatWait(seconds: number): string {
  const clamped = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return `${minutes}:${String(rem).padStart(2, "0")}`;
}

export function RecoveryCard({
  mode,
  broker = "kiwoom",
  refusal,
  ips = [],
  direct = false,
  detail = null,
  remainingSeconds = 0,
  busy = false,
  checkingIp = false,
  ipError = null,
  onCheckLocalIp,
  onRetry,
  onEditKeys,
  onRelogin,
}: RecoveryCardProps) {
  const [ipChecked, setIpChecked] = useState(false);
  const [lockChecked, setLockChecked] = useState(false);
  const { copiedText, copy } = useClipboardCopy();
  const waiting = remainingSeconds > 0;
  const hasIps = ips.length > 0;
  const ipPayload = ips.join("\n");
  const copied = hasIps && copiedText === ipPayload;

  if (refusal === "ip_not_registered") {
    const canRetry = ipChecked && lockChecked && !waiting && !busy;
    return (
      <section role="alert" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-danger bg-danger-soft p-4">
        <h3 className="text-m font-semibold text-text">증권사가 이 IP를 거절했습니다</h3>
        <p className="text-s text-text-2">
          {mode === "public" && !direct
            ? "증권사 포털의 허용 IP에 서버 출구 IP가 등록되지 않았습니다."
            : "증권사 포털의 허용 IP에 이 PC의 공인 IP가 등록되지 않았습니다."}{" "}
          거절이 반복되면 계정 단위 잠금으로 번질 수 있어 자동으로 다시 시도하지 않습니다.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {ips.map((ip) => (
            <span key={ip} className="flex h-9 items-center rounded-m border border-[var(--line-strong)] bg-bg px-3 font-mono text-m text-text">
              {ip}
            </span>
          ))}
          {(mode === "local" || direct) && onCheckLocalIp && (
            <button type="button" className="btn" disabled={checkingIp} onClick={onCheckLocalIp}>
              내 공인 IP 확인
            </button>
          )}
          <a
            className="btn-primary"
            href={BROKER_GUIDE[broker].portalUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => { if (hasIps) void copy(ipPayload); }}
          >
            {hasIps ? (copied ? "IP 복사됨 · 포털 열기" : "IP 복사하고 포털 열기") : "포털 열기"} <ExternalLinkIcon size={14} />
          </a>
        </div>
        {ipError && <p role="alert" className="text-s text-danger">{ipError}</p>}
        <fieldset className="flex flex-col gap-1 border-0 p-0">
          <legend className="sr-only">다시 연결하기 전 확인</legend>
          <label className="flex min-h-8 cursor-pointer items-center gap-2 text-m text-text">
            <input type="checkbox" className="size-4 accent-accent" checked={ipChecked} onChange={(e) => setIpChecked(e.target.checked)} />
            <span>포털에 이 IP를 등록했습니다</span>
          </label>
          <label className="flex min-h-8 cursor-pointer items-center gap-2 text-m text-text">
            <input type="checkbox" className="size-4 accent-accent" checked={lockChecked} onChange={(e) => setLockChecked(e.target.checked)} />
            <span>반복 발급 잠금이 풀렸는지 확인했습니다</span>
          </label>
        </fieldset>
        {waiting && (
          <p className="text-s text-text-2">
            발급 간격 대기 · {formatWait(remainingSeconds)} 뒤 다시 연결할 수 있습니다
          </p>
        )}
        {onRetry && (
          <button type="button" className="btn self-start" disabled={!canRetry} onClick={() => onRetry(true)}>
            다시 연결
          </button>
        )}
      </section>
    );
  }

  if (refusal === "key_rejected") {
    return (
      <section role="alert" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-danger bg-danger-soft p-4">
        <h3 className="text-m font-semibold text-text">증권사가 앱키·시크릿을 받지 않았습니다</h3>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-s text-text-2">
          <li>모의투자 키를 넣지 않았는지 확인하세요.</li>
          <li>앱키와 시크릿을 서로 바꿔 넣지 않았는지 확인하세요.</li>
          <li>포털에서 키가 만료되거나 해지되지 않았는지 확인하세요.</li>
        </ul>
        {onEditKeys && (
          <button type="button" className="btn-primary self-start" disabled={busy} onClick={onEditKeys}>
            키 다시 넣기
          </button>
        )}
      </section>
    );
  }

  if (refusal === "gateway_unavailable") {
    return (
      <section role="alert" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-warning bg-warning-soft p-4">
        <h3 className="text-m font-semibold text-text">지금 연결할 수 없습니다</h3>
        <p className="text-s text-text-2">
          {detail ?? "지금 연결할 수 없습니다. 잠시 뒤 다시 시도하세요."}
        </p>
        {onRetry && (
          <button type="button" className="btn-primary self-start" disabled={busy || waiting} onClick={() => onRetry(false)}>
            {waiting ? `${formatWait(remainingSeconds)} 뒤 다시 시도` : "다시 시도"}
          </button>
        )}
      </section>
    );
  }

  if (refusal === "broker_unavailable") {
    return (
      <section role="status" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-warning bg-warning-soft p-4">
        <h3 className="text-m font-semibold text-text">증권사가 지금 응답하지 않습니다</h3>
        <p className="text-s text-text-2">
          잠시 뒤 다시 시도하세요. 저장한 키와 IP 등록은 그대로 두었습니다.
        </p>
        {onRetry && (
          <button type="button" className="btn-primary self-start" disabled={busy || waiting} onClick={() => onRetry(false)}>
            {waiting ? `${formatWait(remainingSeconds)} 뒤 다시 시도` : "다시 시도"}
          </button>
        )}
      </section>
    );
  }

  if (refusal === "key_in_use") {
    return (
      <section role="status" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-warning bg-warning-soft p-4">
        <h3 className="text-m font-semibold text-text">이 키를 다른 곳에서 쓰고 있습니다</h3>
        <p className="text-s text-text-2">
          {mode === "public"
            ? direct
              ? "다른 탭이나 기기에서 같은 키로 연결돼 있습니다. 이 기기로 가져오면 그쪽 연결은 끊깁니다."
              : "다른 탭이나 기기에서 같은 키로 연결돼 있습니다. 다른 기기라면 그쪽 연결이 끊긴 뒤 유예 2분이 지나면 풀립니다."
            : "다른 프로그램이 이 키로 실시간을 쓰고 있습니다. 그 프로그램을 끈 뒤 다시 연결하세요."}
        </p>
        {onRetry && (
          <button type="button" className="btn-primary self-start" disabled={busy} onClick={() => onRetry(false)}>
            {mode === "public" ? "이 기기로 가져오기" : "다시 연결"}
          </button>
        )}
      </section>
    );
  }

  if (refusal === "busy") {
    return (
      <section role="status" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-warning bg-warning-soft p-4">
        <h3 className="text-m font-semibold text-text">다른 탭에서 연결하고 있습니다</h3>
        <p className="text-s text-text-2">같은 계정의 연결 요청이 이미 진행 중입니다. 몇 초 뒤 다시 시도하세요.</p>
        {onRetry && (
          <button type="button" className="btn-primary self-start" disabled={busy} onClick={() => onRetry(false)}>
            다시 시도
          </button>
        )}
      </section>
    );
  }

  if (refusal === "cell_full") {
    return (
      <section role="status" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-warning bg-warning-soft p-4">
        <h3 className="text-m font-semibold text-text">지금 연결 자리가 없습니다</h3>
        <p className="text-s text-text-2">연결 자리가 가득 찼습니다. 잠시 뒤 다시 시도하세요.</p>
        {onRetry && (
          <button type="button" className="btn-primary self-start" disabled={busy} onClick={() => onRetry(false)}>
            다시 시도
          </button>
        )}
      </section>
    );
  }

  if (refusal === "signed_out") {
    return (
      <section role="alert" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-danger bg-danger-soft p-4">
        <h3 className="text-m font-semibold text-text">로그인 상태를 확인하지 못했습니다</h3>
        <p className="text-s text-text-2">세션이 만료됐거나 로그인한 계정이 다릅니다. 다시 로그인한 뒤 이어서 하세요.</p>
        {(onRelogin ?? onRetry) && (
          <button type="button" className="btn-primary self-start" disabled={busy} onClick={() => (onRelogin ? onRelogin() : onRetry?.(false))}>
            다시 로그인
          </button>
        )}
      </section>
    );
  }

  return (
    <section role="alert" aria-label="연결 실패 복구" className="flex flex-col gap-3 rounded-m border border-danger bg-danger-soft p-4">
      <h3 className="text-m font-semibold text-text">연결하지 못했습니다</h3>
      {detail && <p className="text-s text-text-2">{detail}</p>}
      {onRetry && (
        <button type="button" className="btn-primary self-start" disabled={busy || waiting} onClick={() => onRetry(false)}>
          {waiting ? `${formatWait(remainingSeconds)} 뒤 다시 시도` : "다시 시도"}
        </button>
      )}
    </section>
  );
}
