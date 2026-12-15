import type { DiffLine } from "./offline";
import { changeSummary } from "./assistState";

interface Props {
  diff: DiffLine[];
  attempts: number;
  stale: boolean;
  onApply: () => void;
  onDiscard: () => void;
}

export function AssistPreview({ diff, attempts, stale, onApply, onDiscard }: Props) {
  const changed = diff.filter((line) => line.kind !== "same");
  return (
    <div className="bt-preview select-text" role="region" aria-label="AI 답 미리보기">
      <p className="bt-preview-head">
        AI가 쓴 코드가 컴파일 검사를 통과했습니다{attempts > 1 ? `(${attempts}번째 답)` : ""}. 적용하기 전에는 코드가 바뀌지 않습니다.
      </p>
      <p className="bt-preview-summary" aria-label="바뀜 요약">
        {changeSummary(diff)}
      </p>
      <ul className="bt-diff" aria-label="바뀐 줄">
        {changed.map((line, index) => (
          <li key={index} data-kind={line.kind} className="bt-num">
            {line.kind === "add" ? "+ " : "- "}
            {line.text}
          </li>
        ))}
      </ul>
      {stale && (
        <p className="bt-banner bt-banner-warning" role="alert">
          기다리는 동안 코드가 바뀌어 적용할 수 없습니다. 버리고 다시 물어 주세요
        </p>
      )}
      <div className="bt-preview-actions">
        <button type="button" className="bt-tool" onClick={onDiscard}>
          버리기
        </button>
        <button type="button" className="bt-tool bt-tool-primary" disabled={stale} onClick={onApply}>
          적용
        </button>
      </div>
    </div>
  );
}
