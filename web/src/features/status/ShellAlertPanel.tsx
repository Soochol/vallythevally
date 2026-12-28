import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import { formatKstClockSeconds } from "../../lib/time";
import { useWatchQuote } from "../../stores/watchQuote";
import { IpRegisterSteps } from "../direct-feed/IpRegisterSteps";
import { PopGroup, PopoverFrame } from "../overlay/PopoverFrame";
import { NewDeviceBody } from "./NewDeviceBody";
import type { ShellAlert, ShellAlertAction, ShellAlertSymbols } from "./shellAlerts";

const SHOWN_ALERT_SYMBOLS = 8;

function AlertSymbolTime({ code }: { readonly code: SymbolCode }) {
  const { quote } = useWatchQuote(code);
  if (quote === undefined) return null;
  return <span className="num">{formatKstClockSeconds(quote.t)} 값</span>;
}

function AlertSymbolRow({ code, showTime }: { readonly code: SymbolCode; readonly showTime: boolean }) {
  const name = useSymbolInfo(code).data?.name ?? code;
  return (
    <li>
      <span className="shell-alert-symbol">{name}</span>
      {showTime && <AlertSymbolTime code={code} />}
    </li>
  );
}

function AlertSymbols({ symbols }: { readonly symbols: ShellAlertSymbols }) {
  if (symbols.codes.length === 0) return null;
  const hidden = symbols.codes.length - SHOWN_ALERT_SYMBOLS;
  return (
    <PopGroup label={symbols.label} data-testid="shell-alert-stopped">
      <ul className="shell-alert-symbols">
        {symbols.codes.slice(0, SHOWN_ALERT_SYMBOLS).map((code) => (
          <AlertSymbolRow key={code} code={code} showTime={symbols.showTime} />
        ))}
        {hidden > 0 && <li>외 {hidden}개</li>}
      </ul>
    </PopGroup>
  );
}

export function ActionButton({ action, onClose }: { readonly action: ShellAlertAction; readonly onClose: () => void }) {
  const run = () => {
    if (action.closeOnRun) onClose();
    action.run();
  };
  return (
    <button type="button" className="btn btn-sm flex-none" disabled={action.enabled === false} onClick={run}>
      {action.label}
    </button>
  );
}

export function AlertText({ alert }: { readonly alert: ShellAlert }) {
  return (
    <>
      {alert.text !== "" && <p className="shell-alert-text">{alert.text}</p>}
      {alert.meta !== null && (
        <p className="shell-alert-meta" data-testid="shell-alert-meta">
          {alert.meta}
        </p>
      )}
    </>
  );
}

export function AlertDetails({ alert, onClose }: { readonly alert: ShellAlert; readonly onClose: () => void }) {
  if (alert.id === "device") return <NewDeviceBody onClose={onClose} />;
  return (
    <>
      {alert.id === "ip" && <IpRegisterSteps />}
      {alert.symbols !== null && <AlertSymbols symbols={alert.symbols} />}
    </>
  );
}

function AlertBody({ alert, onClose }: { readonly alert: ShellAlert; readonly onClose: () => void }) {
  return (
    <>
      <AlertText alert={alert} />
      <AlertDetails alert={alert} onClose={onClose} />
    </>
  );
}

export function ShellAlertPanel({ alerts, onClose }: { readonly alerts: readonly ShellAlert[]; readonly onClose: () => void }) {
  const only = alerts.length === 1 ? alerts[0]! : null;
  const reconnecting = alerts.some((alert) => alert.reconnecting);
  const footer = reconnecting || (only !== null && only.action !== null) ? (
    <>
      <span className="text-text-2">{reconnecting ? "다시 연결하는 중" : ""}</span>
      {only !== null && only.action !== null && <ActionButton action={only.action} onClose={onClose} />}
    </>
  ) : undefined;
  return (
    <PopoverFrame head={{ title: only?.title ?? `문제 ${alerts.length}건`, onClose }} footer={footer}>
      {only !== null ? (
        <AlertBody alert={only} onClose={onClose} />
      ) : (
        alerts.map((alert) => (
          <section key={alert.id} className="shell-alert-section" data-alert={alert.id} aria-label={alert.label}>
            <div className="shell-alert-section-head">
              <strong>{alert.id === "device" ? alert.title : alert.label}</strong>
              {alert.action !== null && <ActionButton action={alert.action} onClose={onClose} />}
            </div>
            <AlertBody alert={alert} onClose={onClose} />
          </section>
        ))
      )}
    </PopoverFrame>
  );
}
