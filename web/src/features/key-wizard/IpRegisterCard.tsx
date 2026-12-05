import type { ReactNode } from "react";
import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import type { Broker } from "../../api/generated/contract/Broker";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { ExternalLinkIcon } from "../icons";
import { IpCopyChip, useClipboardCopy } from "../ui/IpCopyChip";
import type { IpToRegister, WizardMode } from "./flow";

export interface DirectIpCheck {
  ip: string | null;
  error: string | null;
  checking: boolean;
  onCheck(): void;
}

interface IpRegisterCardProps {
  mode: WizardMode;
  broker?: Broker;
  ipInfo: IpToRegister;
  ipConfirmed: boolean;
  onIpConfirmed(checked: boolean): void;
  keysStored?: boolean;
  onCheckLocalIp?(): void;
  onRetryGatewayIp?(): void;
  checkingIp?: boolean;
  ipError?: string | null;
  lastCheckedText?: string | null;
  directIp?: DirectIpCheck;
}

export function IpRegisterCard(props: IpRegisterCardProps) {
  const guide = BROKER_GUIDE[props.broker ?? "kiwoom"];
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={`${guide.shortName} 안내`} className="flex flex-col gap-1 rounded-m border border-line bg-surface p-3 text-s text-text-2">
        <li>{guide.placementNote}</li>
        <li>{guide.accountNote}</li>
      </ul>
      <PrepareList {...props} />
    </div>
  );
}

function PrepareList({
  mode,
  broker = "kiwoom",
  ipInfo,
  ipConfirmed,
  onIpConfirmed,
  keysStored = false,
  onCheckLocalIp,
  onRetryGatewayIp,
  checkingIp = false,
  ipError = null,
  lastCheckedText = null,
  directIp,
}: IpRegisterCardProps) {
  const { copiedText, copy } = useClipboardCopy();
  const isPublic = mode === "public";
  const checkboxLabel = isPublic ? "포털에 이 IP를 등록했습니다" : "포털에 지금 공인 IP를 등록했습니다";
  const guide = BROKER_GUIDE[broker];
  const egress = BROKER_PROFILE[broker].egress;
  const showIp = egress !== "not_required";
  const webDirect = BROKER_PROFILE[broker].placement.web === "direct";

  return (
    <ol aria-label="키 준비 목록" className="flex flex-col gap-3">
      <CheckItem number={1} title="포털에서 앱키 받기" done={keysStored}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-s text-text-2">
          <p className="min-w-0">
            {guide.keyIssue}
            {isPublic ? " 모의투자 키는 지원하지 않습니다." : ""}
          </p>
          <a className="btn btn-sm" href={guide.portalUrl} target="_blank" rel="noopener noreferrer">
            포털 열기 <ExternalLinkIcon size={14} />
          </a>
        </div>
      </CheckItem>

      <CheckItem number={2} title="등록할 IP 확인하고 복사하기" done={copiedText !== null || ipConfirmed} show={showIp}>
        {isPublic ? (
          <>
            <PathLine nodes={["내 브라우저", "금고", "tikk 게이트웨이", guide.shortName]} highlightIndex={2} />
            <p className="text-s text-text-2">
              {guide.shortName}에는 여러분 PC가 아니라 tikk 게이트웨이가 접속합니다. 아래 게이트웨이 출구 IP를 등록하세요.
              {egress === "unconfirmed" ? " 이 증권사는 IP 등록이 필요한지 아직 확인하지 못했습니다. 포털에 허용 IP 항목이 없으면 건너뛰어도 됩니다." : ""}
            </p>
            {ipInfo.kind === "gateway" ? (
              <div className="flex flex-col gap-2">
                {ipInfo.ips.length > 1 && (
                  <p className="text-s text-text-2">출구 IP가 여러 개입니다. 아래 IP를 모두 등록하세요.</p>
                )}
                {ipInfo.ips.map((ip) => (
                  <IpCopyChip key={ip} ip={ip} copied={copiedText === ip} onCopy={(value) => void copy(value)} />
                ))}
              </div>
            ) : (
              <div className="flex flex-col items-start gap-2 rounded-m border border-line bg-surface p-3">
                <p role="alert" className="text-s text-warning">
                  출구 IP를 불러오지 못했습니다. 운영 공지에서 게이트웨이 IP를 확인하거나 다시 불러오세요.
                </p>
                {onRetryGatewayIp && (
                  <button type="button" className="btn btn-sm" disabled={checkingIp} onClick={onRetryGatewayIp}>
                    IP 다시 불러오기
                  </button>
                )}
              </div>
            )}
            {webDirect && directIp && (
              <div aria-label="이 PC에서 직접 연결하는 IP" role="group" className="flex flex-col gap-2 rounded-m border border-line bg-surface p-3">
                <PathLine nodes={["내 브라우저", guide.shortName]} highlightIndex={0} />
                <p className="text-s text-text-2">
                  이 PC의 공인 IP를 증권사 포털에 한 번 등록하면 모든 키에 적용됩니다. 다른 PC에서도 쓰려면 그 PC에서도 IP를 확인해 같은 목록에 더하세요.
                </p>
                <button type="button" className="btn btn-sm self-start" disabled={directIp.checking} onClick={directIp.onCheck}>
                  이 PC의 공인 IP 확인
                </button>
                <p className="text-s text-text-3">누를 때만 외부 확인 서비스(api.ipify.org)를 한 번 부릅니다. 키와 토큰은 보내지 않습니다.</p>
                {directIp.ip && <IpCopyChip ip={directIp.ip} copied={copiedText === directIp.ip} onCopy={(value) => void copy(value)} />}
                {directIp.error && <p role="alert" className="text-s text-danger">{directIp.error}</p>}
              </div>
            )}
          </>
        ) : (
          <>
            <PathLine nodes={[ipInfo.kind === "local" && ipInfo.ip ? `이 PC (${ipInfo.ip})` : "이 PC 공인 IP", guide.shortName]} highlightIndex={0} />
            <p className="text-s text-text-2">
              로컬 서버가 이 PC에서 {guide.shortName}에 직접 접속합니다. 공유기·통신사가 IP를 바꾸면 다시 등록해야 합니다.
            </p>
            <div className="flex flex-col items-start gap-2">
              {onCheckLocalIp && (
                <button type="button" className="btn" disabled={checkingIp} onClick={onCheckLocalIp}>
                  내 공인 IP 확인
                </button>
              )}
              <p className="text-s text-text-2">
                누를 때만 서버가 외부 서비스에 한 번 묻습니다. 서버의 공인 IP가 그 서비스에 알려지고, 키와 토큰은 보내지 않습니다.
              </p>
              {ipInfo.kind === "local" && ipInfo.ip && (
                <div className="flex w-full flex-col gap-1">
                  <IpCopyChip ip={ipInfo.ip} copied={copiedText === ipInfo.ip} onCopy={(value) => void copy(value)} />
                  {lastCheckedText && <p className="text-s text-text-2">마지막 확인 <time>{lastCheckedText}</time></p>}
                </div>
              )}
              {ipInfo.kind === "local" && ipInfo.registeredIp && (
                <p className="text-s text-text-2">
                  마지막으로 포털에 등록한 IP <span className="break-all font-mono">{ipInfo.registeredIp}</span>
                </p>
              )}
              {ipInfo.kind === "local" && ipInfo.differs && (
                <p role="alert" className="text-s text-warning">
                  지금 공인 IP와 다릅니다. 공유기·통신사에서 IP가 바뀌었을 수 있습니다
                </p>
              )}
              {ipError && <p role="alert" className="text-m text-danger">{ipError}</p>}
            </div>
          </>
        )}
      </CheckItem>

      <CheckItem number={3} title="포털에 IP 등록하기" done={ipConfirmed} show={showIp}>
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-m text-text-2">
          {guide.ipSteps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p className="text-s text-text-3">메뉴 이름은 실제 화면과 다를 수 있습니다.</p>
        <label className="flex min-h-8 cursor-pointer items-center gap-2 text-m">
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={ipConfirmed}
            onChange={(event) => onIpConfirmed(event.target.checked)}
          />
          <span>{checkboxLabel}</span>
        </label>
      </CheckItem>
    </ol>
  );
}

function PathLine({ nodes, highlightIndex }: { nodes: readonly string[]; highlightIndex: number }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-s text-text-2">
      {nodes.map((node, index) => (
        <span key={node} className="inline-flex items-center gap-1.5">
          {index > 0 && <span aria-hidden="true" className="text-text-3">→</span>}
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

function CheckItem({ number, title, done, show = true, children }: { number: number; title: string; done: boolean; show?: boolean; children: ReactNode }) {
  if (!show) return null;
  return (
    <li className="flex flex-col gap-3 rounded-m border border-line bg-raised p-3">
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="grid size-5 flex-none place-items-center rounded-round bg-accent-soft text-xs font-semibold text-accent">
          {number}
        </span>
        <h3 className="text-m font-semibold">{title}</h3>
        {done && <span className="text-s text-success">끝</span>}
      </div>
      {children}
    </li>
  );
}
