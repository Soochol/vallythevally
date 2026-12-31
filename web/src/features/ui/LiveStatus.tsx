import type { DataCadence } from "../../lib/dataAge";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { PauseIcon, PlayIcon } from "../../ui/icons";
import { formatClock } from "../market-window/format";

export type LiveStatusState = "live" | "loading" | "failed" | "idle";

export interface LiveStatusProps {
  fetchedAt?: number | null;
  cadence?: DataCadence;
  failure?: string | null;
  loading?: boolean;
  live?: boolean;
  stopped: boolean;
  loadingLabel?: string;
  statusTestId?: string;
  dotTestId?: string;
  className?: string;
  quiet?: boolean;
  onToggle?(): void;
}

export function LivePauseButton({ stopped, onToggle }: { readonly stopped: boolean; onToggle(): void }) {
  const label = stopped ? "이어 받기" : "멈추기";
  return (
    <button type="button" className="icon-btn ui-live-pause" aria-label={label} title={label} onClick={onToggle}>
      {stopped ? <PlayIcon size={12} /> : <PauseIcon size={14} />}
    </button>
  );
}

export function LiveStatus({
  fetchedAt = null,
  cadence,
  failure = null,
  loading = false,
  live = false,
  stopped,
  loadingLabel = "받는 중",
  statusTestId,
  dotTestId,
  className = "",
  quiet = false,
  onToggle,
}: LiveStatusProps) {
  const state: LiveStatusState = failure !== null ? "failed" : loading ? "loading" : live ? "live" : "idle";
  const title = failure !== null ? `받지 못했습니다 · ${failure}` : loading ? loadingLabel : stopped ? "멈춤" : undefined;
  return (
    <span className={className ? `ui-live-status ${className}` : "ui-live-status"} data-quiet={quiet && state === "live" ? "" : undefined} data-testid={statusTestId}>
      <span className="ui-live-dot" data-testid={dotTestId} data-state={state} title={title} aria-hidden="true" />
      {fetchedAt !== null && (
        <>
          <span className="ui-live-time">
            <span className="sr-only">받은 시각 </span>
            {formatClock(fetchedAt)}
          </span>
          {cadence !== undefined && <DataAgeNote recordedAt={fetchedAt} cadence={cadence} />}
        </>
      )}
      {onToggle !== undefined && <LivePauseButton stopped={stopped} onToggle={onToggle} />}
    </span>
  );
}
