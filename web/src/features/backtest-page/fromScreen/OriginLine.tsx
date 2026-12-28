import type { StrategyOrigin } from "../../../api/generated/StrategyOrigin";
import { screenName } from "./origin";
import type { OriginStatus } from "./useOriginStatus";

interface Props {
  origin: StrategyOrigin;
  status: OriginStatus;
  buyChanged: boolean;
  disabled: boolean;
  refusal: readonly string[];
  onRestore: () => void;
  onReimport: () => void;
}

export function OriginLine({ origin, status, buyChanged, disabled, refusal, onRestore, onReimport }: Props) {
  const kept = status.kind !== "deleted";
  return (
    <div className="bt-origin" role="group" aria-label="출처 조건식">
      <p>
        <span className="bt-origin-kind">조건검색 조건식</span>
        <span>
          <b>{screenName(origin.name)}</b>
          {kept && buyChanged && "에서 바꿈"}
        </span>
        {kept && buyChanged && (
          <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={onRestore}>
            조건식대로
          </button>
        )}
      </p>
      {status.kind === "changed" && (
        <p className="bt-origin-changed" role="status">
          <span>조건식이 바뀌었습니다</span>
          <button type="button" className="btn btn-sm" disabled={disabled} onClick={onReimport}>
            다시 가져오기
          </button>
        </p>
      )}
      {status.kind === "unreadable" && <p className="bt-muted">조건식이 바뀌었는지 확인하지 못했습니다</p>}
      {refusal.length > 0 && (
        <ul className="bt-refusal" role="alert">
          {refusal.map((reason, at) => (
            <li key={at}>{reason}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
