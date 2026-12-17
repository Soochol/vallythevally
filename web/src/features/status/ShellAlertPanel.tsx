import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import { formatKstClockSeconds } from "../../lib/time";
import { useWatchQuote } from "../../stores/watchQuote";
import { IpRegisterSteps } from "../direct-feed/IpRegisterSteps";
import { PopGroup, PopoverFrame } from "../overlay/PopoverFrame";
import type { ShellAlert, ShellAlertAction } from "./shellAlerts";

const SHOWN_STOPPED_SYMBOLS = 8;

function StoppedSymbolRow({ code }: { readonly code: SymbolCode }) {
  const name = useSymbolInfo(code).data?.name ?? code;
  const { quote } = useWatchQuote(code);
  return (
    <li>
      <span className="shell-alert-symbol">{name}</span>
      {quote !== undefined && <span className="num">{formatKstClockSeconds(quote.t)} 값</span>}
    </li>
  );
}

function StoppedSymbols({ codes }: { readonly codes: readonly SymbolCode[] }) {
  if (codes.length === 0) return null;
  const hidden = codes.length - SHOWN_STOPPED_SYMBOLS;
  return (
    <PopGroup label={`멈춘 종목 ${codes.length}개`} data-testid="shell-alert-stopped">
      <ul className="shell-alert-symbols">
        {codes.slice(0, SHOWN_STOPPED_SYMBOLS).map((code) => (
          <StoppedSymbolRow key={code} code={code} />
        ))}
        {hidden > 0 && <li>외 {hidden}개</li>}
      </ul>
    </PopGroup>
  );
}

function ActionButton({ action }: { readonly action: ShellAlertAction }) {
  return (
    <button type="button" className="btn btn-sm flex-none" onClick={action.run}>
      {action.label}
    </button>
  );
}

function AlertBody({ alert }: { readonly alert: ShellAlert }) {
  return (
    <>
      <p className="shell-alert-text">{alert.text}</p>
      {alert.id === "ip" && <IpRegisterSteps />}
      <StoppedSymbols codes={alert.stopped} />
    </>
  );
}

export function ShellAlertPanel({ alerts, onClose }: { readonly alerts: readonly ShellAlert[]; readonly onClose: () => void }) {
  const only = alerts.length === 1 ? alerts[0]! : null;
  const reconnecting = alerts.some((alert) => alert.reconnecting);
  const footer = reconnecting || (only !== null && only.action !== null) ? (
    <>
      <span className="text-text-2">{reconnecting ? "다시 연결하는 중" : ""}</span>
      {only !== null && only.action !== null && <ActionButton action={only.action} />}
    </>
  ) : undefined;
  return (
    <PopoverFrame head={{ title: only?.title ?? `문제 ${alerts.length}건`, onClose }} footer={footer}>
      {only !== null ? (
        <AlertBody alert={only} />
      ) : (
        alerts.map((alert) => (
          <section key={alert.id} className="shell-alert-section" data-alert={alert.id} aria-label={alert.label}>
            <div className="shell-alert-section-head">
              <strong>{alert.label}</strong>
              {alert.action !== null && <ActionButton action={alert.action} />}
            </div>
            <AlertBody alert={alert} />
          </section>
        ))
      )}
    </PopoverFrame>
  );
}
