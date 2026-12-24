import { type MouseEvent, type ReactNode, useState } from "react";
import type { AccountProvider } from "../../api/accountTypes";
import { browserDeviceSigner } from "../../feed/ticket";
import { logoutOtherDevices } from "../../session/accountActions";
import { readSession, useLinkedProvidersStore, useSessionProfileStore } from "../../session/session";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { CheckIcon } from "../../ui/icons";
import { confirmDevice, deviceText, finishRefusal, type NewDevice, refuseDevice, type RefusalProgress, useNewDeviceStore } from "../../vault-client/newDevices";
import { rememberedVersion, rememberVersion, resetSyncBlob, vaultSyncProblemText } from "../../vault-client/sync";
import { PortalLink } from "../direct-feed/PortalLinks";
import { openSystemSettings } from "../system-settings/open";

interface LoginSecurity {
  readonly title: string;
  readonly note: string;
  readonly url: string | null;
}

const GOOGLE_SECURITY_URL = "https://myaccount.google.com/security";
const NAVER_SECURITY_URL = "https://nid.naver.com/user2/help/myInfoV2?menu=security";
const MAIL_SECURITY_URLS: Readonly<Record<string, string>> = { "gmail.com": GOOGLE_SECURITY_URL, "naver.com": NAVER_SECURITY_URL };

const LOGIN_SECURITY: Readonly<Record<AccountProvider, (email: string | null) => LoginSecurity>> = {
  google: () => ({ title: "Google 비밀번호 변경", note: "로그인에 쓰는 계정입니다", url: GOOGLE_SECURITY_URL }),
  naver: () => ({ title: "네이버 비밀번호 변경", note: "로그인에 쓰는 계정입니다", url: NAVER_SECURITY_URL }),
  email: (email) => {
    const domain = email?.split("@").at(-1)?.toLowerCase() ?? "";
    return { title: "메일 계정 비밀번호 변경", note: "로그인 메일을 받는 곳입니다", url: Object.hasOwn(MAIL_SECURITY_URLS, domain) ? MAIL_SECURITY_URLS[domain]! : null };
  },
};

const downloadedAt = (ms: number): string =>
  new Date(ms).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const REPEATED_CLICK = 2;

const onFirstClick = (answer: () => void) => (event: MouseEvent) => {
  if (event.detail < REPEATED_CLICK) answer();
};

class ActionRefused extends Error {}

async function requireSameAccount(account: string): Promise<void> {
  const session = await readSession();
  if (session.state !== "signed_in" || session.accountId !== account) throw new ActionRefused("로그인한 계정이 바뀌었습니다. 새로고침해 주세요.");
}

async function deleteServerKeys(account: string): Promise<void> {
  const written = await resetSyncBlob(browserDeviceSigner(), rememberedVersion(account));
  if (!written.ok && written.latestVersion !== null) throw new ActionRefused("다른 기기가 방금 저장했습니다. 다시 눌러 주세요.");
  rememberVersion(account, null);
}

function Step({ order, done = false, title, note, children }: { readonly order: number; readonly done?: boolean; readonly title: string; readonly note: string; readonly children?: ReactNode }) {
  return (
    <li data-done={done ? "" : undefined}>
      <span className="device-step-mark num">{done ? <CheckIcon size={14} /> : order}</span>
      <span className="device-step-text">
        <b>{title}</b>
        <small>{note}</small>
      </span>
      {!done && <span className="device-step-actions">{children}</span>}
    </li>
  );
}

function RefusalSteps({ account, item, progress, onClose }: { readonly account: string; readonly item: NewDevice; readonly progress: RefusalProgress; readonly onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const linkedProviders = useLinkedProvidersStore((state) => state.providers);
  const email = useSessionProfileStore((state) => state.email);
  const securities = linkedProviders.map((provider) => ({ provider, ...LOGIN_SECURITY[provider](email) }));
  const keys = useKeyPresenceStore((state) => state.keys);
  const brokers = [...new Set(keys.map((key) => key.broker))];

  const run = async (work: () => Promise<void>, done: Partial<RefusalProgress>, problemText: (error: unknown) => string) => {
    setBusy(true);
    setProblem(null);
    try {
      await requireSameAccount(account);
      await work();
      refuseDevice(account, item.deviceKey, done);
    } catch (error) {
      setProblem(error instanceof ActionRefused ? error.message : problemText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ol className="device-steps">
        <Step order={1} done={progress.othersLoggedOut} title={progress.othersLoggedOut ? "다른 기기를 로그아웃했습니다" : "다른 기기 로그아웃"} note="이 기기만 남깁니다">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(logoutOtherDevices, { othersLoggedOut: true }, () => "다른 기기를 로그아웃하지 못했습니다. 다시 눌러 주세요.")}>
            로그아웃
          </button>
        </Step>
        <Step order={2} done={progress.blobDeleted} title={progress.blobDeleted ? "서버의 키를 지웠습니다" : "서버의 키 지우기"} note="이 기기의 키는 남습니다">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(() => deleteServerKeys(account), { blobDeleted: true }, vaultSyncProblemText)}>
            지우기
          </button>
        </Step>
        <Step order={3} title="증권사 키 재발급" note="받은 새 키는 여기에 다시 등록합니다">
          {brokers.length > 0 ? (
            brokers.map((broker) => <PortalLink key={broker} broker={broker} />)
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onClose();
                openSystemSettings("kiwoom");
              }}
            >
              키 설정
            </button>
          )}
        </Step>
        {securities.map((security, index) => (
          <Step key={security.provider} order={4 + index} title={security.title} note={security.note}>
            {security.url !== null && (
              <a className="btn btn-sm" href={security.url} target="_blank" rel="noopener noreferrer">
                열기
              </a>
            )}
          </Step>
        ))}
      </ol>
      {problem !== null && (
        <p role="alert" className="device-problem">
          {problem}
        </p>
      )}
      <div className="device-actions">
        <button type="button" className="btn-primary" disabled={busy} onClick={onFirstClick(() => finishRefusal(account, item.deviceKey))}>
          모두 했음
        </button>
      </div>
    </>
  );
}

export function NewDeviceBody({ onClose }: { readonly onClose: () => void }) {
  const account = useNewDeviceStore((state) => state.account);
  const item = useNewDeviceStore((state) => state.ledger.waiting.at(-1) ?? null);
  if (account === null || item === null) return null;
  if (item.refusal !== null) return <RefusalSteps key={item.deviceKey} account={account} item={item} progress={item.refusal} onClose={onClose} />;
  return (
    <>
      <dl className="device-facts">
        <dt>시각</dt>
        <dd className="num">{downloadedAt(item.atMs)}</dd>
        <dt>기기</dt>
        <dd>{deviceText(item.device)}</dd>
      </dl>
      <p className="shell-alert-text">내가 한 일이 아니면 계정을 도둑맞았을 수 있습니다.</p>
      <div key={item.deviceKey} className="device-actions">
        <button type="button" className="btn" onClick={onFirstClick(() => refuseDevice(account, item.deviceKey))}>
          내가 아님
        </button>
        <button type="button" className="btn-primary" onClick={onFirstClick(() => confirmDevice(account, item.deviceKey))}>
          내가 했음
        </button>
      </div>
    </>
  );
}
