import { ClockIcon, LockIcon } from "../../ui/icons";
import { REPLAY_UNLOCK_LABEL } from "./statusText";

export function ReplayLockRow({ playing, onExit }: { readonly playing: boolean; readonly onExit: () => void }) {
  return (
    <div className="od-qty od-qty-lock" data-testid="order-replay-lock" role="status">
      <span className="od-qty-lock-icon" aria-hidden="true"><LockIcon size={14} /></span>
      <b className="od-qty-lock-text">복기 중 · 주문 잠금</b>
      <button type="button" className="btn btn-sm od-qty-lock-exit" data-testid="order-replay-exit" data-clock-spin={playing ? "playing" : "active"} onClick={onExit}>
        <ClockIcon size={14} />
        {REPLAY_UNLOCK_LABEL}
      </button>
    </div>
  );
}
