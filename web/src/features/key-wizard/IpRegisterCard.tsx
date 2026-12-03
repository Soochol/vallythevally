import { type ReactNode, useState } from "react";
import { ExternalLinkIcon } from "../icons";
import type { IpToRegister, WizardMode } from "./flow";

export const KIWOOM_PORTAL_URL = "https://openapi.kiwoom.com";

export const KIWOOM_PORTAL_STEPS: readonly string[] = [
  "키움 Open API 포털에 로그인합니다.",
  "앱 관리에서 지정단말기(허용 IP) 항목을 엽니다.",
  "위에서 확인한 IP를 추가하고 저장합니다.",
  "이 화면으로 돌아와 확인 칸을 체크합니다.",
];

interface IpRegisterCardProps {
  mode: WizardMode;
  ipInfo: IpToRegister;
  ipConfirmed: boolean;
  onIpConfirmed(checked: boolean): void;
  keysStored?: boolean;
  onCheckLocalIp?(): void;
  onRetryGatewayIp?(): void;
  checkingIp?: boolean;
  ipError?: string | null;
  lastCheckedText?: string | null;
}

export function IpRegisterCard({
  mode,
  ipInfo,
  ipConfirmed,
  onIpConfirmed,
  keysStored = false,
  onCheckLocalIp,
  onRetryGatewayIp,
  checkingIp = false,
  ipError = null,
  lastCheckedText = null,
}: IpRegisterCardProps) {
  const [copiedIp, setCopiedIp] = useState<string | null>(null);
  const copyIp = async (ip: string) => {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIp(ip);
    } catch {
      setCopiedIp(null);
    }
  };

  const isPublic = mode === "public";
  const checkboxLabel = isPublic ? "포털에 이 IP를 등록했습니다" : "포털에 지금 공인 IP를 등록했습니다";

  return (
    <ol aria-label="키 준비 목록" className="flex flex-col gap-3">
      <CheckItem number={1} title="포털에서 앱키 받기" done={keysStored}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-s text-text-2">
          <p className="min-w-0">
            앱키와 시크릿은 키움 Open API 포털의 앱 관리에서 받습니다.
            {isPublic ? " 모의투자 키는 지원하지 않습니다." : ""}
          </p>
          <a className="btn btn-sm" href={KIWOOM_PORTAL_URL} target="_blank" rel="noopener noreferrer">
            포털 열기 <ExternalLinkIcon size={14} />
          </a>
        </div>
      </CheckItem>

      <CheckItem number={2} title="등록할 IP 확인하고 복사하기" done={copiedIp !== null || ipConfirmed}>
        {isPublic ? (
          <>
            <PathLine nodes={["내 브라우저", "금고", "tikk 게이트웨이", "키움"]} highlightIndex={2} />
            <p className="text-s text-text-2">
              키움에는 여러분 PC가 아니라 tikk 게이트웨이가 접속합니다. 아래 게이트웨이 출구 IP를 등록하세요.
            </p>
            {ipInfo.kind === "gateway" ? (
              <div className="flex flex-col gap-2">
                {ipInfo.ips.length > 1 && (
                  <p className="text-s text-text-2">출구 IP가 여러 개입니다. 아래 IP를 모두 등록하세요.</p>
                )}
                {ipInfo.ips.map((ip) => (
                  <div key={ip} className="flex flex-wrap items-center gap-2">
                    <span className="flex h-9 min-w-0 items-center rounded-m border border-[var(--line-strong)] bg-bg px-3 font-mono text-m text-text">
                      {ip}
                    </span>
                    <button type="button" className="btn" onClick={() => void copyIp(ip)}>
                      {copiedIp === ip ? "복사됨" : "복사"}
                    </button>
                  </div>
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
          </>
        ) : (
          <>
            <PathLine nodes={[ipInfo.kind === "local" && ipInfo.ip ? `이 PC (${ipInfo.ip})` : "이 PC 공인 IP", "키움"]} highlightIndex={0} />
            <p className="text-s text-text-2">
              로컬 서버가 이 PC에서 키움에 직접 접속합니다. 공유기·통신사가 IP를 바꾸면 다시 등록해야 합니다.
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
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex h-9 min-w-0 items-center rounded-m border border-[var(--line-strong)] bg-bg px-3 font-mono text-m text-text">
                      {ipInfo.ip}
                    </span>
                    <button type="button" className="btn" onClick={() => void copyIp(ipInfo.ip!)}>
                      {copiedIp === ipInfo.ip ? "복사됨" : "복사"}
                    </button>
                  </div>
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

      <CheckItem number={3} title="포털 지정단말기에 추가하기" done={ipConfirmed}>
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-m text-text-2">
          {KIWOOM_PORTAL_STEPS.map((step) => (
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

function CheckItem({ number, title, done, children }: { number: number; title: string; done: boolean; children: ReactNode }) {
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
