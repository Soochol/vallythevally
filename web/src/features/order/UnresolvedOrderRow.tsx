import { useEffect, useState } from "react";
import { ORDER_NO_MAX_LENGTH } from "../../api/generated/orderNoLimit";
import { formatPrice } from "../../lib/format";
import { SIDE_LABEL } from "../../lib/orderSide";
import type { UnresolvedLine, UnresolvedStage } from "../../orders/order/unresolved";
import {
  acceptedText,
  ORDER_NO_PATTERN,
  UNRESOLVED_ABSENT_ARM_MS,
  UNRESOLVED_ACKNOWLEDGED_TEXT,
  UNRESOLVED_BY_USER_TEXT,
  UNRESOLVED_CANDIDATES_FAILED_TEXT,
  UNRESOLVED_CHECKING_TEXT,
  UNRESOLVED_CONFIRM_ABSENT,
  UNRESOLVED_CONFIRM_AGAIN,
  UNRESOLVED_CONFIRM_OUTSIDE,
  UNRESOLVED_CONFIRM_PLACED,
  UNRESOLVED_DISMISS,
  UNRESOLVED_FAILED_TEXT,
  UNRESOLVED_MANUAL_TEXT,
  UNRESOLVED_NO_CANDIDATE_TEXT,
  UNRESOLVED_NOT_PLACED_TEXT,
  UNRESOLVED_ORDER_NO_LABEL,
  UNRESOLVED_OUTSIDE_TEXT,
  UNRESOLVED_PICK_TEXT,
  UNRESOLVED_PLACED_TEXT,
  UNRESOLVED_RECORDING_TEXT,
  UNRESOLVED_RETRY,
  UNRESOLVED_SUBMIT,
} from "./unresolvedText";

export interface OrderCandidate {
  readonly orderNo: string;
  readonly quantity: number;
  readonly price: number;
  readonly filled: boolean;
}

interface Props {
  readonly line: UnresolvedLine;
  readonly candidates: () => Promise<readonly OrderCandidate[]>;
  readonly onResolve: (key: string, orderNo: string | null) => Promise<boolean>;
  readonly onResolveOutside: (key: string) => Promise<boolean>;
  readonly onDismiss: (key: string) => void;
}

const describe = (line: UnresolvedLine): string => {
  const figures = [`${line.quantity.toLocaleString("ko-KR")}주`, line.price === null ? null : `${formatPrice(line.price, false)}원`].filter((figure) => figure !== null).join(" · ");
  return `${SIDE_LABEL[line.side]} ${line.symbol} ${figures}`;
};

const resultText = (line: UnresolvedLine): string => {
  const closed = line.closed;
  if (closed === null) return "";
  if (closed.kind === "acknowledged") return UNRESOLVED_ACKNOWLEDGED_TEXT;
  const base = closed.kind === "not_placed" ? UNRESOLVED_NOT_PLACED_TEXT : closed.orderNo === null ? UNRESOLVED_PLACED_TEXT : acceptedText(closed.orderNo);
  return line.by === "user" ? `${base} · ${UNRESOLVED_BY_USER_TEXT}` : base;
};

type PickingState =
  | { readonly kind: "idle" }
  | { readonly kind: "loaded"; readonly items: readonly OrderCandidate[] }
  | { readonly kind: "failed" };

export function UnresolvedOrderRow({ line, candidates, onResolve, onResolveOutside, onDismiss }: Props) {
  const [picking, setPicking] = useState<PickingState>({ kind: "idle" });
  const [typed, setTyped] = useState("");
  const [armed, setArmed] = useState(false);
  const [failedStage, setFailedStage] = useState<UnresolvedStage | null>(null);
  const [busy, setBusy] = useState(false);
  const failed = failedStage === line.stage;

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), UNRESOLVED_ABSENT_ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const settle = async (orderNo: string | null) => {
    const stageAtCall = line.stage;
    setBusy(true);
    setFailedStage(null);
    const done = await onResolve(line.key, orderNo).catch(() => false);
    setBusy(false);
    setArmed(false);
    if (done) setPicking({ kind: "idle" });
    else setFailedStage(stageAtCall);
  };

  const settleOutside = async () => {
    const stageAtCall = line.stage;
    setBusy(true);
    setFailedStage(null);
    const done = await onResolveOutside(line.key).catch(() => false);
    setBusy(false);
    if (!done) setFailedStage(stageAtCall);
  };

  const openPicking = async () => {
    if (busy) return;
    setBusy(true);
    setFailedStage(null);
    try {
      const items = await candidates();
      setPicking({ kind: "loaded", items });
    } catch {
      setPicking({ kind: "failed" });
    } finally {
      setBusy(false);
    }
  };

  const pressAbsent = () => {
    if (!armed) return setArmed(true);
    void settle(null);
  };

  return (
    <li className="flex flex-col gap-1.5 border-t border-line px-2 py-1.5 text-s" data-testid="unresolved-order-row" data-stage={line.stage}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{describe(line)}</span>
        {line.stage === "checking" && (
          <span className="flex flex-none items-center gap-1.5 text-warning" data-testid="unresolved-checking" role="status">
            <span aria-hidden="true" className="inline-block size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
            {UNRESOLVED_CHECKING_TEXT}
          </span>
        )}
        {line.stage === "recording" && (
          <span className="flex-none text-text-2" data-testid="unresolved-recording" role="status">{UNRESOLVED_RECORDING_TEXT}</span>
        )}
        {line.stage === "resolved" && (
          <>
            <span className="flex-none text-text-2" data-testid="unresolved-result" role="status">{resultText(line)}</span>
            <button type="button" className="mw-status-button" onClick={() => onDismiss(line.key)}>{UNRESOLVED_DISMISS}</button>
          </>
        )}
      </div>
      {line.stage === "manual" && (
        <div className="flex flex-col gap-1.5">
          <p className="text-warning" data-testid="unresolved-manual-note">{UNRESOLVED_MANUAL_TEXT}</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="mw-status-button" data-testid="unresolved-confirm-placed" disabled={busy} onClick={() => void openPicking()}>{UNRESOLVED_CONFIRM_PLACED}</button>
            <button type="button" className="mw-status-button" data-testid="unresolved-confirm-absent" data-armed={armed ? "" : undefined} disabled={busy} onClick={pressAbsent}>{armed ? UNRESOLVED_CONFIRM_AGAIN : UNRESOLVED_CONFIRM_ABSENT}</button>
          </div>
          {picking.kind === "failed" && (
            <div className="flex items-center gap-2" data-testid="unresolved-picker">
              <p className="text-danger" data-testid="unresolved-candidates-failed" role="alert">{UNRESOLVED_CANDIDATES_FAILED_TEXT}</p>
              <button type="button" className="mw-status-button" data-testid="unresolved-candidates-retry" disabled={busy} onClick={() => void openPicking()}>{UNRESOLVED_RETRY}</button>
            </div>
          )}
          {picking.kind === "loaded" && (
            <div className="flex flex-col gap-1" data-testid="unresolved-picker">
              {picking.items.length > 0 ? (
                <>
                  <p className="text-text-2">{UNRESOLVED_PICK_TEXT}</p>
                  {picking.items.map((candidate) => (
                    <button key={candidate.orderNo} type="button" className="mw-status-button justify-start" data-testid="unresolved-candidate" disabled={busy} onClick={() => void settle(candidate.orderNo)}>
                      {candidate.orderNo} · {candidate.quantity.toLocaleString("ko-KR")}주 · {formatPrice(candidate.price, false)}원 · {candidate.filled ? "체결" : "미체결"}
                    </button>
                  ))}
                </>
              ) : (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (ORDER_NO_PATTERN.test(typed)) void settle(typed);
                  }}
                >
                  <label className="flex items-center gap-1.5 text-text-2">
                    <span>{UNRESOLVED_NO_CANDIDATE_TEXT}</span>
                    <input
                      className="w-32 rounded-s border border-line bg-surface px-1.5 py-0.5 text-text"
                      data-testid="unresolved-manual-no"
                      aria-label={UNRESOLVED_ORDER_NO_LABEL}
                      inputMode="numeric"
                      value={typed}
                      onChange={(event) => setTyped(event.target.value.replace(/[^0-9]/g, "").slice(0, ORDER_NO_MAX_LENGTH))}
                    />
                  </label>
                  <button type="submit" className="mw-status-button" disabled={busy || !ORDER_NO_PATTERN.test(typed)}>{UNRESOLVED_SUBMIT}</button>
                </form>
              )}
            </div>
          )}
          {failed && <p className="text-danger" data-testid="unresolved-failed" role="alert">{UNRESOLVED_FAILED_TEXT}</p>}
        </div>
      )}
      {line.stage === "outside" && (
        <div className="flex flex-col gap-1.5">
          <p className="text-warning" data-testid="unresolved-outside-note">{UNRESOLVED_OUTSIDE_TEXT}</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="mw-status-button" data-testid="unresolved-confirm-outside" disabled={busy} onClick={() => void settleOutside()}>{UNRESOLVED_CONFIRM_OUTSIDE}</button>
          </div>
          {failed && <p className="text-danger" data-testid="unresolved-failed" role="alert">{UNRESOLVED_FAILED_TEXT}</p>}
        </div>
      )}
    </li>
  );
}
